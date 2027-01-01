/**
 * What a search's base (the weapon with its arcanes, buffs, shards and Incarnon perks, without mods) gives the leaf ceiling
 * (leaf-ceiling.ts): the bonus sums at the most and at the least its own stacks can count in any build of the search and at
 * any time of a run, both resolved by build.ts itself. One resolve is not enough: Merciless counts no stacks before the
 * first kill and earns them during the run. Proof: docs/performance_research.md, appendix C.
 */
import type { Build, ResolvedBuild } from './build.ts';
import { resolveCounted } from './build.ts';
import { arcaneBuildUp, arcaneEffectsAt, runKillSources } from './arcanes.ts';
import { FIXED_BY_STACKS } from './damage.ts';
import { CONDITIONAL_POOLS } from './leaf-ceiling-mirror.ts';
import { normalizeName } from '../data.ts';
import { lookup } from '../lookup.ts';
import type { Snapshot } from '../types.ts';

/** The base at both ends of its stacks. The same object twice when nothing moves. */
export interface BaseEnds { most: ResolvedBuild; least: ResolvedBuild }

/** Pools the stacks of the base may move: where more is more damage. */
const RAISED = new Set<string>([...CONDITIONAL_POOLS, 'critChanceFlat', 'critDamageFlat', 'statusChanceFlat']);
/** What else the ceiling reads from the base, which stacks must leave alone. */
const SAME = ['forcedProcs', 'extraHits', 'elementBonuses', 'impactProcs', 'debuffs', 'baseStats', 'ammo', 'elementMultipliers', 'vulnerable'] as const satisfies readonly (keyof ResolvedBuild)[];
/** Conditions a build can be unable to meet, which then count no stacks (build.ts resolveGated). */
const canBeIdle = (condition: string): boolean => condition === 'on_critical_hit' || /^on_(?:\w+_)?status_effect$/.test(condition);

/** Both ends of the base; or `why` they do not bound what lies between them. */
export function baseEnds(snapshot: Snapshot, input: Build): { ends?: BaseEnds; why: string | null } {
  const special = readsTheBuild(snapshot, input);
  if (special) return { why: special };
  const counted = resolveCounted(snapshot, input);
  const pinned = input.sourceStacks ?? {};
  const earned = new Set(runKillSources(snapshot, input, counted).map((source) => source.name));
  const built = new Set(arcaneBuildUp(snapshot, input, counted).map((source) => source.name));
  const moving = counted.conditionalSources.filter(({ name, stacks, conditions }) => !(name in pinned)
    && (earned.has(name) || (stacks > 0 && (built.has(name) || conditions.some(canBeIdle)))));
  const byPellets = !input.conditions?.pelletsPerShot && counted.weapon.type === 'Shotgun' && (input.arcanes ?? []).some((entry) => (typeof entry === 'string' ? entry : entry.name) === 'Shotgun Chipflip');
  if (!moving.length && !byPellets) return { ends: { most: counted, least: counted }, why: null };
  // Every arcane's conditional effects are bonuses; nothing is known of other sources' signs.
  const other = moving.find((source) => !/arcane/i.test(source.kind));
  if (other) return { why: `stacks of ${other.name}` };
  // Shotgun Chipflip waits for the pellets the mods bring: with it at the most, without it at the least.
  const at = (stacks: Record<string, number>, pellets: number): ResolvedBuild => resolveCounted(snapshot, {
    ...input, sourceStacks: { ...pinned, ...stacks }, ...(byPellets ? { conditions: { ...input.conditions, pelletsPerShot: pellets } } : {}),
  });
  const most = at(Object.fromEntries(moving.filter(({ name }) => earned.has(name)).map(({ name, cap, stacks }) => [name, Math.max(cap, stacks)])), Infinity);
  const least = at(Object.fromEntries(moving.map(({ name }) => [name, 0])), 0);
  const moved = movedBeside(most, least);
  return moved === null ? { ends: { most, least }, why: null } : { why: `stacks that move ${moved}` };
}

/** What differs between the two ends besides pools where more is more damage; null when nothing does. */
function movedBeside(most: ResolvedBuild, least: ResolvedBuild): string | null {
  for (const key of new Set([...Object.keys(most.bonusTotals), ...Object.keys(least.bonusTotals)])) {
    const high = lookup(most.bonusTotals, key) ?? 0;
    const low = lookup(least.bonusTotals, key) ?? 0;
    if (high !== low && (!RAISED.has(key) || high < low)) return key;
  }
  const lowered = Object.keys(least.factionBonus).find((key) => (lookup(most.factionBonus, key) ?? 0) < (lookup(least.factionBonus, key) ?? 0));
  if (lowered !== undefined) return `the damage to ${lowered}`;
  return FIXED_BY_STACKS.find((key) => most[key] !== least[key]) ?? SAME.find((key) => JSON.stringify(most[key]) !== JSON.stringify(least[key])) ?? null;
}

/** A source of the base whose value build.ts works out from the modded build. */
function readsTheBuild(snapshot: Snapshot, input: Build): string | null {
  for (const entry of input.arcanes ?? []) {
    const { name, rank } = typeof entry === 'string' ? { name: entry, rank: undefined } : entry;
    if (normalizeName(name) === normalizeName('Primary Compression')) return 'Primary Compression, which reads the modded blast radius';
    const arcane = lookup(snapshot.arcanes, name);
    if (arcane && arcaneEffectsAt(arcane, rank).some((effect) => effect.op === 'convert')) return 'an arcane that converts damage';
  }
  const picked = new Set((input.incarnon ?? []).map((choice) => normalizeName(choice.slice(choice.indexOf(':') + 1))));
  const gated = (lookup(snapshot.incarnons, input.weapon) ?? []).some((perk) => picked.has(normalizeName(perk.name)) && perk.effects.some((effect) => effect.critChanceBelow !== undefined));
  return gated ? 'an Incarnon perk that reads the crit chance' : null;
}
