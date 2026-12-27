/**
 * Riven picker: for every perfect riven a weapon can roll, which mod of the player's build it should
 * replace.
 *
 * Rivens: all four layouts (+2, +2 -1, +3, +3 -1), at most one spliced stat, rank 8. The positives
 * are at their largest roll. The negative is tried at both ends of its roll and the better score
 * counts: a stat that hurts is best at its smallest roll, one that helps here at its largest.
 *
 * Many stats do nothing to damage (zoom, recoil, ammo, projectile speed, punch through, a faction
 * other than the target's, and what the attack fired has no use for: idleStats), so rivens are
 * grouped by the effects that do: each group is scored once with the exact engine and the result
 * applies to every riven in it. A riven's run of kills is given
 * up once it is proven too slow to matter (pruning.ts), which changes no row and no count.
 *
 * A riven carrying a combined element (Viral) can make one of the build's element mods (the Cold
 * or Toxin one) redundant: after the best replacement is known, each of those mods is also tried
 * against every other mod that fits the weapon.
 *
 * Capacity is not checked: the riven takes the replaced mod's slot whatever the drain. It only
 * takes a standard slot: the Exilus and stance mods (`fixed`) always stay. A build that already
 * holds a riven (`replaceRiven`) can only swap that riven: every other mod stays (#358).
 */
import { fireModeChoices, hitZoneOf, resolveBuild, type Build, type BuildMod } from './build.ts';
import { makeScorer, scaleTarget, runOnPool, type ScoreFloor } from './bruteforce.ts';
import { elementalOrders, modElement } from './element-orders.ts';
import type { ScaledEnemy } from './enemy.ts';
import { DEFAULT_KILLS } from './damage.ts';
import type { MoreFightBounds } from './run-bound.ts';
import { bitsOf, numberOf, SharedFloor } from './pruning.ts';
import { hasRivenSlot, LARGEST_ROLL, perfectRiven, rivenEffects, rivenLayout, rivenWeights, RIVEN_ATTRIBUTES, rollableStats, SMALLEST_ROLL, unrollablePhysical, type RivenSpec } from './riven.ts';
import { pickFireMode, searchableMods } from './search.ts';
import { BASE_ELEMENTS, ELEMENT_COMBINATIONS, PHYSICAL_TYPES, type BaseElement, type Snapshot, type WeaponData } from '../types.ts';
import { vectorModel, type GpuModel, type ModelItem, type ModelPlan } from './gpu-model.ts';
import { InputError } from '../errors.ts';
import { availableParallelism } from 'node:os';
import { currentModName, loadSnapshot } from '../data.ts';
import { lookup } from '../lookup.ts';
import { byCodeUnit } from '../sort.ts';

export interface RivenPickerRequest {
  weapon: string;
  /** The build's mods (Build tab), riven excluded. */
  mods: BuildMod[];
  /** The build already holds a riven (left out of `mods`): the new one takes its slot and every mod stays. */
  replaceRiven?: boolean;
  /** Mods the riven cannot replace (Exilus, stance slot); Exilus mods in `mods` count as fixed too. */
  fixed?: BuildMod[];
  /** Everything else of the build: arcanes, buffs, Incarnon, conditions... (its riven is ignored). */
  base?: Partial<Build>;
  enemy?: string;
  level?: number;
  steelPath?: boolean;
  eximus?: boolean;
  objective?: 'ttk' | 'dps' | 'kpm' | 'group';
  /** Kills in the run the time to kill is averaged over (default 10, see HitOptions.kills). */
  kills?: number;
  /** How many of the best riven groups to report (default 200). */
  limit?: number;
  /** Only rivens with all of these positive stats (ids), e.g. a riven the player owns. */
  stats?: string[];
  /** Only rivens with this negative stat. */
  malus?: string;
  /** Also report this many of the best +3 -1 rivens with the negative at its largest roll (RivenPickerResult.largest). Only with `replaceRiven` and no `swaps`. */
  largest?: number;
  /**
   * The riven search's shortlist (riven-search.ts) reads the rows only until it has this many sets of positives with a
   * row that is not in `ran` (runKey): rows below that are given up, `picks` and `largest` alike. No `stats` or `malus` with it.
   */
  shortlist?: { sets: number; ran: string[] };
  /** Stats (ids) no riven may carry as a positive (#351 point 5), e.g. ones the player never rolls for. */
  rivenExclude?: string[];
  /** Stats (ids) no riven may carry as its negative. */
  rivenExcludeMalus?: string[];
  /** GPU finish: score only these rivens exactly (the GPU's best), with its counts over all rivens. */
  rivens?: RolledRiven[];
  gpu?: { rivens: number; replacedCounts: Record<string, number>; elapsedMs: number; adapter?: string };
  workers?: number;
  snapshotPath?: string;
  /** With no mode in `base`: one pass per attack of the weapon (fireModeChoices), the best kept. */
  bestMode?: boolean;
  /** Aborting it stops the worker threads; the picker then rejects with the signal's reason. */
  signal?: AbortSignal;
  /** false: skip the element-mod swap (elementSwap), e.g. when a brute force picks the mods around the riven anyway. Default true. */
  swaps?: boolean;
  /** Give hopeless runs of kills up early (pruning.ts); default true. The answer is the same either way. */
  prune?: boolean;
  /** Also give them up by one fight of the run (docs/performance_research.md, appendix B); default: as `prune`. The answer is the same either way; with a `shortlist`, every row it can read is. */
  fightBounds?: boolean | MoreFightBounds;
}

/** A riven the weapon can roll: two or three positive stats, with or without a negative one. */
export interface RolledRiven {
  stats: string[];
  malus?: string;
}

/** One riven at one set of values: what tells two runs of the riven search apart. */
export const runKey = ({ stats, values, rivenSlot }: { stats: string[]; values: Record<string, number>; rivenSlot?: number }): string => `${stats.join(',')} ${JSON.stringify(values)} ${String(rivenSlot)}`;

/** A riven's set of positives, whatever their order. */
export const setKey = (stats: string[]): string => [...stats].sort(byCodeUnit).join(',');

interface ElementSwap { out: string; in: string; score: number; timeToKill: number | null }

export interface RivenPick extends RolledRiven {
  /** "+2", "+2 -1", "+3" or "+3 -1". */
  layout: string;
  /** Every stat's value as its card prints it (RivenSpec.values). */
  values: Record<string, number>;
  /** The riven's stat lines at those values. */
  lines: string[];
  /** The build mod the riven replaces ("Riven" when it swaps the build's riven). */
  replaces: string;
  score: number;
  timeToKill: number | null;
  /** With a combined element on the riven: one of its element mods swapped for another mod. */
  swap?: ElementSwap;
  /** Rivens with the same effect on this target (they differ in stats that do nothing here). */
  equivalent: number;
  /** A few of those, as "+a +b -c". */
  examples: string[];
}

export interface RivenPickerResult {
  weapon: string;
  enemy: string;
  level: number;
  objective: 'ttk' | 'dps' | 'kpm' | 'group';
  baseline: { score: number; timeToKill: number | null };
  /** Rivens enumerated, effect groups scored, builds evaluated. */
  rivens: number;
  groups: number;
  evaluated: number;
  /** Of `evaluated`: builds given up part-way, proven too slow to matter (pruning.ts). Varies a little with thread timing; the rows never do. */
  givenUp: number;
  workers: number;
  elapsedMs: number;
  /** The best riven groups, best first: one row per distinct effect on this target. */
  picks: RivenPick[];
  /** With RivenPickerRequest.largest: the +3 -1 rivens with the negative at its largest roll, whatever its smallest would score. */
  largest?: RivenPick[];
  /** Where the rivens were scored, when not on the server's threads ("GPU: <adapter>"). */
  device?: string;
  /** For every build mod, how many of all rivens replace it. */
  replacedCounts: Record<string, number>;
  /** The attack the build fires (null: the arsenal profile); set when the picker chose it (bestMode). */
  mode?: string | null;
  assumptions: string[];
}

/** The request's mods split into the slots a riven can take and the ones it cannot (Exilus, stance). */
function splitMods(snapshot: Snapshot, request: RivenPickerRequest): { mods: BuildMod[]; fixed: BuildMod[] } {
  const known = (mod: BuildMod): boolean => Boolean(mod.name && snapshot.mods[mod.name]);
  const current = (mods: BuildMod[]): BuildMod[] => mods.map((mod) => ({ ...mod, name: currentModName(mod.name) }));
  const all = current(request.mods).filter(known);
  const mods = all.filter((mod) => !snapshot.mods[mod.name].isExilus);
  if (!mods.length && !request.replaceRiven) throw new InputError('the build has no mods to replace', 'invalid_argument');
  return { mods, fixed: [...current(request.fixed ?? []).filter(known), ...all.filter((mod) => snapshot.mods[mod.name].isExilus)] };
}

/** The name a riven has in the build's mod list (riven.ts rivenMod). */
const RIVEN_MOD = 'Riven';

/** Rows reported unless the request says. */
const DEFAULT_LIMIT = 200;

/** Placeholder for the riven while elemental orders are tried. */
const RIVEN_SLOT = '\u0000riven';

/** Stats that never change damage in this engine. */
const NEUTRAL_TARGETS = new Set(['zoom', 'recoil', 'ammoMax', 'projectileSpeed', 'punchThrough']);

/**
 * The riven stats (ids) that do nothing on the attack this build fires, whatever its mods are, so the rivens stay the
 * same choice in a brute force that changes the mods around them:
 * - Weak point damage and crit chance with weak point hits off (hitZoneOf, the Headshots switch): only a head hit reads them (hit.ts).
 * - Impact, Puncture and Slash the attack has none of: the bonus is a share of the type's own base (build.ts physicalDamage).
 *   Not on Coda Motovore, whose wheel goes by the bonuses themselves (motovoreWheel).
 * - Magazine and Ammo Efficiency on an Incarnon form, which fires its own charges (firingOf, ammoOf).
 * - Magazine and Reload Speed on an attack without a magazine or a reload: a percentage of nothing.
 */
export function idleStats(snapshot: Snapshot, weapon: WeaponData, base: Partial<Build>): Set<string> {
  const { baseStats, incarnonFormActive, shellReload } = resolveBuild(snapshot, { ...base, weapon: weapon.name, mods: [], riven: undefined });
  const idle = new Set<string>();
  if (hitZoneOf(base) !== 'head') ['weakpoint-damage', 'weakpoint-crit'].forEach((id) => idle.add(id));
  if (weapon.name !== 'Coda Motovore') PHYSICAL_TYPES.filter((type) => (lookup(baseStats, type) ?? 0) <= 0).forEach((type) => idle.add(type));
  if (incarnonFormActive) ['magazine', 'ammo-efficiency'].forEach((id) => idle.add(id));
  if (baseStats.magazineSize === 0) idle.add('magazine');
  if (baseStats.reloadTime === 0 && !baseStats.reloadDelay && !shellReload) idle.add('reload');
  return idle;
}

/** Every way to take `size` items of the list, in order. */
function choose<T>(list: readonly T[], size: number): T[][] {
  if (size === 0) return [[]];
  return list.flatMap((first, i) => choose(list.slice(i + 1), size - 1).map((rest) => [first, ...rest]));
}

/** Every riven the weapon can roll: two or three positives (at most one spliced), with one negative or none. */
export function enumerateRivens(snapshot: Snapshot, weaponName: string): RolledRiven[] {
  const weapon = snapshot.weapons[weaponName];
  const { positives: attributes, negatives: maluses } = rollableStats(snapshot, weapon);
  return [...choose(attributes, 3), ...choose(attributes, 2)]
    .filter((positives) => positives.filter((attribute) => attribute.spliced).length <= 1)
    .flatMap((positives) => {
      const stats = positives.map((attribute) => attribute.id);
      return [...maluses.filter((malus) => !positives.includes(malus)).map((malus) => ({ stats, malus: malus.id })), { stats }];
    });
}

/** What a riven does to damage against one faction, as a key per riven and per negative stat. */
interface DamageKeys {
  /** Rivens with the same key score the same. */
  of: (riven: RolledRiven) => string;
  /** The riven's negative stat changes damage here; false without one. */
  malusCounts: (riven: RolledRiven) => boolean;
  /** The key's parts: each stat that changes damage here, the negative one last. */
  parts: (riven: RolledRiven) => StatPart[];
}

/** What one stat of a riven does here (DamageKeys). */
interface StatPart { id: string; key: string; negative: boolean }

/** Mod effects that lock a weapon stat ("Fire Rate cannot be modified": Cannonade; "Multishot cannot be modified": Acuity), and the riven stat that does nothing then (build.ts firingOf, chancesOf). */
const LOCKS: Record<string, string> = { fireRateLock: 'fire-rate', multishotLock: 'multishot' };

/** The riven stats (ids) these mods lock. */
const lockedStats = (snapshot: Snapshot, mods: BuildMod[]): string[] => mods.flatMap((mod) =>
  (lookup(snapshot.mods, mod.name)?.effects ?? []).flatMap((effect) => (effect.condition ? [] : lookup(LOCKS, effect.target) ?? [])));

const joinedKey = (parts: StatPart[]): string => parts.map(({ key }) => key).sort((a, b) => (a < b ? -1 : Number(a > b))).join('|');

/** The key of a riven with the locked stats left out, its negative's roll included when that one still counts. */
function lockedKey(parts: StatPart[], locked: string[], malusRoll: number): string {
  const left = parts.filter(({ id }) => !locked.includes(id));
  return left.some(({ negative }) => negative) ? `${joinedKey(left)} ${String(malusRoll)}` : joinedKey(left);
}

function damageKeys(snapshot: Snapshot, weapon: WeaponData, { faction, base }: { faction: string; base: Partial<Build> }): DamageKeys {
  const idle = idleStats(snapshot, weapon, base);
  const known = new Map<string, string>();
  // A stat's value depends only on the layout and its sign, so each is worked out once for all rivens.
  const statKey = (riven: RolledRiven, id: string, negative: boolean): string => {
    const name = `${rivenLayout(riven)} ${negative ? '-' : '+'}${id}`;
    let key = known.get(name);
    if (key === undefined) {
      const { values } = perfectRiven(snapshot, weapon, riven, SMALLEST_ROLL);
      const { effects } = rivenEffects(snapshot, weapon, negative ? { stats: [], malus: id, values } : { stats: [id], values });
      key = idle.has(id) ? '' : effects
        .filter((effect) => !NEUTRAL_TARGETS.has(String(effect.target)))
        .filter((effect) => effect.target !== 'factionDamage' || effect.faction === faction)
        .map((effect) => `${effect.target}:${effect.element ?? ''}:${effect.faction ?? ''}:${effect.value.toFixed(6)}`)
        .join('|');
      known.set(name, key);
    }
    return key;
  };
  const parts = (riven: RolledRiven): StatPart[] => [
    ...riven.stats.map((id) => ({ id, key: statKey(riven, id, false), negative: false })),
    ...(riven.malus ? [{ id: riven.malus, key: statKey(riven, riven.malus, true), negative: true }] : []),
  ].filter(({ key }) => key !== '');
  return { parts, of: (riven) => joinedKey(parts(riven)), malusCounts: (riven) => parts(riven).some(({ negative }) => negative) };
}

/** One effect group to score: its representative riven. */
interface GroupJob {
  riven: RolledRiven;
  /** The rolls of the negative stat to try; one when it does nothing here. */
  malusRolls: number[];
  /** Whether the request's filters let any riven of the group become a row. */
  wanted: boolean;
  /** What each of the riven's stats does here (lockedKey). */
  parts: StatPart[];
  /** The number of its set of positives (setKey), for RivenPickerRequest.shortlist. */
  set: number;
  /** Whether a riven of the group is a +3 -1 one asked for at its largest negative (RivenPickerRequest.largest). */
  largest: boolean;
}

export interface RivenShardJob {
  kind: 'riven';
  request: RivenPickerRequest;
  groups: GroupJob[];
  shard: number;
  /** The floor the shards share (SharedFloor); without it a shard prunes by its own groups alone. */
  floor?: ArrayBufferLike;
  /** The same for the rows of RivenPickerRequest.largest. */
  largestFloor?: ArrayBufferLike;
  /** The best row of every set of positives, shared by the shards (BestSets), for `picks` and for `largest`. */
  sets?: ArrayBufferLike;
  largestSets?: ArrayBufferLike;
}

/** A group's best placement, before the picker turns it into a row. */
interface ScoredRiven extends RolledRiven {
  malusRoll: number;
  replaces: string;
  score: number;
  timeToKill: number | null;
  swap?: ElementSwap;
}

export interface RivenShardResult {
  picks: ScoredRiven[];
  /** For every pick, the mod the counts name: the one replaced at the roll that scores best before any element swap. */
  counted: string[];
  largest: ScoredRiven[];
  evaluated: number;
  givenUp: number;
}

type Objective = NonNullable<RivenPickerRequest['objective']>;

/** What every riven of a shard is scored against; `evaluated` counts the builds scored. */
interface ShardContext {
  snapshot: Snapshot;
  request: RivenPickerRequest;
  weapon: Snapshot['weapons'][string];
  scaled: ScaledEnemy;
  objective: Objective;
  fixed: BuildMod[];
  /** Mods not in the build, for the element swap. */
  pool: string[];
  evaluated: number;
  /** The builds given up below the score they had to reach. */
  givenUp: number;
  /** Scores known where a kept mod locks a stat, by lockedKey and kept mods (lockedScore). */
  known: Map<string, KnownScore>;
  /** The slot the last riven took: tried first for the next one, so the others have a score to reach. */
  lastSlot: number;
}

/** The riven being scored and the element it places in the elemental order. */
interface ShardRiven {
  riven: RivenSpec;
  element: BaseElement | undefined;
  parts: StatPart[];
  malusRoll: number;
}

/** A placement's score, or the score it is proven to stay below (`score` null). */
interface KnownScore { score: number | null; below: number }

function timeToKillOf(objective: Objective, score: number): number | null {
  return objective === 'ttk' && score > 0 && Number.isFinite(score) ? 1 / score : null;
}

/** The elements on the riven's stats, in stat order. */
function rivenElements(riven: RivenSpec): (string | undefined)[] {
  return riven.stats.map((id) => RIVEN_ATTRIBUTES.find((attribute) => attribute.id === id)?.element);
}

/** The first base element among the riven's stats: what decides its place in the elemental order. */
const baseElementOf = (riven: RivenSpec): BaseElement | undefined =>
  rivenElements(riven).find((entry) => entry && (BASE_ELEMENTS as readonly string[]).includes(entry)) as BaseElement | undefined;

/**
 * placedScore, asked once for all rivens that differ only in a stat a kept mod locks. They stay rows of their own: the
 * stat counts again where the riven replaces that mod, and in a brute force that drops it.
 */
function lockedScore(context: ShardContext, shardRiven: ShardRiven, kept: BuildMod[], bar: number): number {
  const { snapshot, request, fixed, known } = context;
  const locked = request.prune === false ? [] : lockedStats(snapshot, [...kept, ...fixed]);
  if (!locked.length) return placedScore(context, shardRiven, kept, bar);
  const key = `${lockedKey(shardRiven.parts, locked, shardRiven.malusRoll)} ${kept.map((mod) => mod.name).join('|')}`;
  const before = known.get(key);
  if (before && (before.score !== null || bar >= before.below)) return before.score ?? -Infinity;
  const score = placedScore(context, shardRiven, kept, bar);
  known.set(key, score === -Infinity ? { score: null, below: bar } : { score, below: 0 });
  return score;
}

/**
 * The riven takes slot i; players arrange mods freely, so every distinct elemental order of the
 * kept mods plus the riven is tried, the riven placed by its own element. The best score counts;
 * -Infinity when every order is proven to stay below `bar`.
 */
function placedScore(context: ShardContext, shardRiven: ShardRiven, kept: BuildMod[], bar: number): number {
  const { snapshot, request, scaled, objective, fixed } = context;
  const elementOf = (name: string): BaseElement | null => (name === RIVEN_SLOT ? shardRiven.element ?? null : modElement(snapshot.mods[name]));
  const floor: ScoreFloor | undefined = request.prune === false ? undefined : { score: bar, givenUp: 0 };
  let top = -Infinity;
  for (const order of elementalOrders([...kept, { name: RIVEN_SLOT }], elementOf, [])) {
    const slot = order.findIndex((mod) => mod.name === RIVEN_SLOT);
    const base = { ...(request.base ?? {}), riven: shardRiven.riven, rivenSlot: slot };
    const scorer = makeScorer(snapshot, context.weapon.name, base, { scaled, objective, attenuation: null, mode: 'steady', kills: request.kills ?? DEFAULT_KILLS, fightBounds: request.fightBounds ?? request.prune !== false });
    top = Math.max(top, scorer([...order.filter((mod) => mod.name !== RIVEN_SLOT), ...fixed], null, floor));
    if (floor) floor.score = Math.max(bar, top);
    context.evaluated++;
  }
  context.givenUp += floor?.givenUp ?? 0;
  return top;
}

interface Replacement { replaces: string; kept: BuildMod[]; score: number }

/** The build mod whose slot the riven takes best, and the mods that stay; the build's own riven when it has one. Null when no slot reaches `bar`. */
function bestReplacement(context: ShardContext, shardRiven: ShardRiven, bar: number): Replacement | null {
  const { mods, replaceRiven } = context.request;
  if (replaceRiven) {
    const score = lockedScore(context, shardRiven, mods, bar);
    return score === -Infinity ? null : { replaces: RIVEN_MOD, kept: mods, score };
  }
  let best: (Replacement & { slot: number }) | null = null;
  const slots = [...mods.keys()].sort((a, b) => Number(b === context.lastSlot) - Number(a === context.lastSlot));
  for (const slot of slots) {
    const kept = mods.filter((_, i) => i !== slot);
    const score = lockedScore(context, shardRiven, kept, Math.max(bar, best?.score ?? 0));
    const better = score > (best?.score ?? -Infinity) || (best !== null && score === best.score && slot < best.slot);
    if (better) best = { replaces: mods[slot].name, kept, score, slot };
  }
  if (best) context.lastSlot = best.slot;
  return best;
}

/** The best mod from the pool in place of `out` (one of the kept element mods), when it beats `toBeat`. */
function swapFor(context: ShardContext, shardRiven: ShardRiven, { kept, out, toBeat }: { kept: BuildMod[]; out: BuildMod; toBeat: number }): ElementSwap | undefined {
  let swap: ElementSwap | undefined;
  const clashes = (candidate: string): boolean => Boolean(lookup(context.snapshot.mods, candidate)?.incompatible
    .some((name) => kept.some((mod) => mod.name === name)));
  for (const candidate of context.pool.filter((name) => !clashes(name))) {
    const score = lockedScore(context, shardRiven, kept.map((mod) => (mod === out ? { name: candidate } : mod)), swap?.score ?? toBeat);
    if (score > (swap?.score ?? toBeat)) swap = { out: out.name, in: candidate, score, timeToKill: timeToKillOf(context.objective, score) };
  }
  return swap;
}

/** The combined element (Viral) among the riven's stats, if any. */
const combinedElement = (riven: RivenSpec): string | undefined => rivenElements(riven).find((element) => element && ELEMENT_COMBINATIONS[element]);

/** A combined element on the riven: maybe one of the build's element mods for it is now spare. */
function elementSwap(context: ShardContext, shardRiven: ShardRiven, kept: BuildMod[], toBeat: number): ElementSwap | undefined {
  const combined = combinedElement(shardRiven.riven);
  if (!combined) return undefined;
  const parts: readonly string[] = ELEMENT_COMBINATIONS[combined];
  let swap: ElementSwap | undefined;
  for (const out of kept) {
    const element = modElement(context.snapshot.mods[out.name]);
    if (!element || !parts.includes(element)) continue;
    swap = swapFor(context, shardRiven, { kept, out, toBeat: swap?.score ?? toBeat }) ?? swap;
  }
  return swap;
}

/** What a riven is worth: its best placement, or that with one element mod swapped. */
const bestScore = ({ score, swap }: { score: number; swap?: { score: number } }): number => Math.max(score, swap?.score ?? -Infinity);

/** The scores a riven has to reach: the same riven's at its other roll, and the lowest a row may have. */
interface Bars { reached: number; floor: number }

/** The riven at this roll of its negative stat, in its best slot; null when it never kills or stays below what it has to reach. */
function scoreAtRoll(context: ShardContext, { riven, parts }: Pick<GroupJob, 'riven' | 'parts'>, malusRoll: number, { reached, floor }: Bars): ScoredRiven | null {
  const { request } = context;
  const spec = perfectRiven(context.snapshot, context.weapon, riven, malusRoll);
  const shardRiven = { riven: spec, element: baseElementOf(spec), parts, malusRoll };
  const swaps = request.swaps !== false && combinedElement(spec) !== undefined;
  // The counts name the mod every riven replaces, so there the floor of the rows must not hide a slot.
  const counted = !request.replaceRiven && !request.gpu;
  let bar = counted ? reached : Math.max(reached, floor);
  // A swap starts from the best slot, however low the riven scores there without it.
  if (swaps) bar = 0;
  const placed = bestReplacement(context, shardRiven, bar);
  if (!placed) return null;
  const swap = swaps ? elementSwap(context, shardRiven, placed.kept, Math.max(placed.score, reached, floor)) : undefined;
  return { ...riven, malusRoll, replaces: placed.replaces, score: placed.score, timeToKill: timeToKillOf(context.objective, placed.score), ...(swap ? { swap } : {}) };
}

/** The group's riven at the better roll of its negative stat, and at the last one tried (its largest). */
function scoreGroup(context: ShardContext, { riven, parts, malusRolls, largest }: GroupJob, floors: { rows: number; largest: number }): { best: ScoredRiven | null; placed: ScoredRiven | null; last: ScoredRiven | null } {
  let best: ScoredRiven | null = null;
  let last: ScoredRiven | null = null;
  // Swaps below the rows' floor are given up, and that floor depends on the other threads' progress: the counts go by the plain slot.
  let placed: ScoredRiven | null = null;
  for (const [i, malusRoll] of malusRolls.entries()) {
    const reached = best ? bestScore(best) : 0;
    // A row of its own at the largest roll need not beat the smallest one.
    const alone = largest && i === malusRolls.length - 1;
    const bars = alone ? { reached: Math.min(Math.max(reached, floors.rows), floors.largest), floor: 0 } : { reached, floor: floors.rows };
    last = scoreAtRoll(context, { riven, parts }, malusRoll, bars);
    if (last && (!best || bestScore(last) > reached)) best = last;
    if (last && (!placed || last.score > placed.score)) placed = last;
  }
  return { best, placed, last };
}

/**
 * The best score of every set of positives (RivenPickerRequest.shortlist), and the one that is `count`-th among them: the
 * shortlist never reads a row below it. Scores only rise, so a floor read late is only a lower one.
 */
class BestSets {
  readonly #best: BigInt64Array;
  readonly #count: number;
  #floor = 0;
  #age = 0;

  constructor(buffer: ArrayBufferLike, count: number) {
    this.#best = new BigInt64Array(buffer);
    this.#count = count;
  }

  add(set: number, score: number): void {
    const bits = bitsOf(score);
    let known = Atomics.load(this.#best, set);
    while (score > 0 && bits > known) {
      const found = Atomics.compareExchange(this.#best, set, known, bits);
      if (found === known) break;
      known = found;
    }
  }

  /** 0 while fewer sets have a row. Worked out again every 16th time: it reads every set. */
  floor(): number {
    if (this.#age++ % 16 === 0) {
      const top = this.#best.slice().sort((a, b) => Number(b > a) - Number(b < a));
      this.#floor = top.length < this.#count ? 0 : numberOf(top[this.#count - 1]);
    }
    return this.#floor;
  }
}

/** The best scores of a shard's rows, best first, as many as it publishes from. */
class ShardRows {
  readonly #best: number[] = [];
  readonly #shared: SharedFloor;
  readonly #sets: BestSets | undefined;

  constructor(floor: ArrayBufferLike | undefined, shard: number, limit: number, sets?: BestSets) {
    this.#shared = new SharedFloor(floor ?? SharedFloor.buffer(1), floor ? shard : 0, limit);
    this.#sets = sets;
  }

  /** What a row must score to be among the best of all shards, and to be read by the riven search's shortlist when that is what they are for. */
  floor(): number {
    return Math.max(this.#shared.value(), this.#sets?.floor() ?? 0);
  }

  /** `set`: the row's set of positives, when the shortlist can take the row (it has not run). */
  add(score: number, set?: number): void {
    if (set !== undefined) this.#sets?.add(set, score);
    const { rank } = this.#shared;
    this.#best.push(score);
    this.#best.sort((a, b) => b - a);
    this.#best.length = Math.min(this.#best.length, rank);
    if (this.#best.length === rank) this.#shared.publish(this.#best[rank - 1]);
  }
}

function shardContext(snapshot: Snapshot, request: RivenPickerRequest): ShardContext {
  const weapon = snapshot.weapons[request.weapon];
  const enemy = snapshot.enemies[request.enemy ?? 'Bombard'];
  const { mods, fixed = [] } = request;
  return {
    snapshot, request, weapon, fixed, evaluated: 0, givenUp: 0, lastSlot: 0, known: new Map(),
    scaled: scaleTarget(snapshot, { steelPath: request.steelPath, eximus: request.eximus }, enemy, request.level ?? 150),
    objective: request.objective ?? 'ttk',
    pool: searchableMods(snapshot, weapon).map((mod) => mod.name).filter((name) => ![...mods, ...fixed].some((mod) => mod.name === name)),
  };
}

/** Fewer groups than this are scored in the order they come: finding a better one costs some 50 runs of kills. */
const WORTH_ORDERING = 1000;

/**
 * The groups with the likely best first, so the rows' floor is high early and gives the rest up sooner. The guess: each
 * stat is scored on a riven of its own, and a riven gains what its stats gain, each by its layout's weight. Only an
 * order: the rows are those of any other (docs/formulas.md section 14, "The riven picker's floor"). With a mod to
 * replace, every riven's best slot is counted and the floor gives nothing up, so there the order stays.
 */
function likelyBestFirst(snapshot: Snapshot, request: RivenPickerRequest, groups: GroupJob[]): GroupJob[] {
  if (!request.replaceRiven || request.prune === false || groups.length < WORTH_ORDERING) return groups;
  const context = shardContext(snapshot, request);
  const full = rivenWeights(['', '', ''], 'any');
  const scoreOf = (riven: RolledRiven, id?: string): number => {
    const { values } = perfectRiven(snapshot, context.weapon, riven, SMALLEST_ROLL);
    const spec: RivenSpec = { stats: riven.stats.filter((stat) => stat === id), malus: riven.malus === id ? id : undefined, values, rank: 8 };
    return Math.log(Math.max(Number.MIN_VALUE, placedScore(context, { riven: spec, element: baseElementOf(spec), parts: [], malusRoll: SMALLEST_ROLL }, request.mods, 0)));
  };
  const without = scoreOf(groups[0].riven);
  const gains = new Map<string, number>();
  const gainOf = (riven: RolledRiven, { id, negative }: StatPart): number => {
    const name = `${negative ? '-' : '+'}${id}`;
    let gain = gains.get(name);
    if (gain === undefined) {
      const own = rivenWeights(riven.stats, riven.malus);
      gain = (scoreOf(riven, id) - without) / (negative ? own.malus / full.malus : own.bonus / full.bonus);
      gains.set(name, gain);
    }
    return gain;
  };
  const guess = ({ riven, parts }: GroupJob): number => {
    const own = rivenWeights(riven.stats, riven.malus);
    return parts.reduce((sum, part) => sum + gainOf(riven, part) * (part.negative ? own.malus / full.malus : own.bonus / full.bonus), 0);
  };
  return groups.map((group) => ({ group, gain: guess(group) })).sort((a, b) => b.gain - a.gain).map(({ group }) => group);
}

/** Scores a slice of the effect groups exactly (one worker's share). */
export function rivenShard(snapshot: Snapshot, job: RivenShardJob): RivenShardResult {
  const { request } = job;
  const context = shardContext(snapshot, request);
  const { shortlist } = request;
  const setsOf = (buffer: ArrayBufferLike | undefined): BestSets | undefined => (shortlist && buffer ? new BestSets(buffer, shortlist.sets) : undefined);
  const rows = new ShardRows(job.floor, job.shard, request.limit ?? DEFAULT_LIMIT, setsOf(job.sets));
  const largestRows = new ShardRows(job.largestFloor, job.shard, request.largest ?? 1, setsOf(job.largestSets));
  const ran = new Set(shortlist?.ran);
  // Only a row the shortlist can still take counts for its set.
  const openSet = ({ set }: GroupJob, { malusRoll, ...riven }: ScoredRiven): number | undefined =>
    (ran.size && ran.has(runKey({ stats: riven.stats, values: perfectRiven(snapshot, context.weapon, riven, malusRoll).values })) ? undefined : set);
  const picks: ScoredRiven[] = [];
  const counted: string[] = [];
  const largest: ScoredRiven[] = [];
  for (const group of job.groups) {
    const { best, placed, last } = scoreGroup(context, group, { rows: rows.floor(), largest: largestRows.floor() });
    if (best) picks.push(best);
    if (placed) counted.push(placed.replaces);
    if (best && group.wanted) rows.add(bestScore(best), openSet(group, best));
    if (last && group.largest) {
      largest.push(last);
      largestRows.add(bestScore(last), openSet(group, last));
    }
  }
  return { picks, counted, largest, evaluated: context.evaluated, givenUp: context.givenUp };
}

const rivenKey = (riven: RolledRiven): string => `${riven.stats.join(',')}/${riven.malus ?? ''}`;

/** GPU finish: only the rivens the GPU ranked best, checked against what the weapon can roll. */
function requestedRivens(every: RolledRiven[], request: RivenPickerRequest): RolledRiven[] {
  if (!request.rivens) return every;
  const known = new Map(every.map((riven) => [rivenKey(riven), riven]));
  return request.rivens.map((riven) => known.get(rivenKey(riven))).filter((riven): riven is RolledRiven => Boolean(riven));
}

/** The rivens left once the excluded stats are gone; an unknown id is the caller's mistake. */
export function withoutExcluded<T extends RolledRiven>(rivens: T[], { rivenExclude = [], rivenExcludeMalus = [] }: { rivenExclude?: string[]; rivenExcludeMalus?: string[] }): T[] {
  const unknown = [...rivenExclude, ...rivenExcludeMalus].filter((id) => !RIVEN_ATTRIBUTES.some((attribute) => attribute.id === id));
  if (unknown.length) throw new InputError(`unknown riven stat: ${unknown.join(', ')} (known: ${RIVEN_ATTRIBUTES.map((attribute) => attribute.id).join(', ')})`, 'invalid_argument');
  if (!rivenExclude.length && !rivenExcludeMalus.length) return rivens;
  return rivens.filter((riven) => !riven.stats.some((id) => rivenExclude.includes(id)) && !(riven.malus && rivenExcludeMalus.includes(riven.malus)));
}

/** The assumption naming the stats left out, or none. */
export function exclusionNote({ rivenExclude = [], rivenExcludeMalus = [] }: { rivenExclude?: string[]; rivenExcludeMalus?: string[] }): string[] {
  const parts = [
    ...(rivenExclude.length ? [`as positives: ${rivenExclude.join(', ')}`] : []),
    ...(rivenExcludeMalus.length ? [`as the negative: ${rivenExcludeMalus.join(', ')}`] : []),
  ];
  return parts.length ? [`Rivens with these stats left out, ${parts.join('; ')}`] : [];
}

/** The assumption naming the physical damage stats this weapon's rivens cannot roll, or none. */
export function physicalNote(snapshot: Snapshot, weaponName: string): string[] {
  const types = unrollablePhysical(snapshot, snapshot.weapons[weaponName]);
  return types.length ? [`Rivens with ${types.join(', ')} damage left out: under 25% of the damage in every attack of the weapon and its variants, so its rivens usually cannot roll it (wiki)`] : [];
}

/** Rivens grouped by what they do to damage. */
function effectGroups(rivens: RolledRiven[], keys: DamageKeys): RolledRiven[][] {
  const groups = new Map<string, RolledRiven[]>();
  for (const riven of rivens) {
    const key = keys.of(riven);
    const members = groups.get(key);
    if (members) members.push(riven);
    else groups.set(key, [riven]);
  }
  return [...groups.values()];
}

/** The request's filters: every stat asked for, and the negative asked for. */
const rowFilter = ({ stats = [], malus }: RivenPickerRequest) => (riven: RolledRiven): boolean => stats.every((id) => riven.stats.includes(id))
  && (!malus || riven.malus === malus);

/** "+a +b -c" */
export const rivenLabel = ({ stats, malus }: RolledRiven): string => [...stats.map((id) => `+${id}`), ...(malus ? [`-${malus}`] : [])].join(' ');

/** Small requests run here; big ones on the warm worker threads (snapshot loaded once each). */
function workerCount(snapshot: Snapshot, request: RivenPickerRequest, groups: number): number {
  const loadable = request.snapshotPath !== undefined || snapshot === loadSnapshot();
  return loadable ? Math.max(1, Math.min(request.workers ?? availableParallelism(), 64, Math.ceil(groups / 50))) : 1;
}

/** A row before its card lines: the riven shown, and the roll its negative was scored at. */
type RivenRow = ScoredRiven & Pick<RivenPick, 'equivalent' | 'examples'>;

/** The scored groups with a wanted riven, one row each, best first. */
function pickRows(groups: RolledRiven[][], scored: ScoredRiven[], wanted: (riven: RolledRiven) => boolean): RivenRow[] {
  const byRepresentative = new Map(scored.map((pick) => [rivenKey(pick), pick]));
  return groups.flatMap((members): RivenRow[] => {
    const result = byRepresentative.get(rivenKey(members[0]));
    const matching = members.filter(wanted);
    if (!result || !matching.length) return [];
    return [{ ...result, stats: matching[0].stats, malus: matching[0].malus, equivalent: matching.length, examples: matching.slice(1, 6).map(rivenLabel) }];
  }).sort((a, b) => bestScore(b) - bestScore(a));
}

/** For every build mod, how many of all rivens replace it: every riven of a group does as its representative. */
function countReplaced(groups: RolledRiven[][], shards: RivenShardResult[], mods: BuildMod[], replaceRiven: boolean): Record<string, number> {
  const byRepresentative = new Map(shards.flatMap(({ picks, counted }) => picks.map((pick, i) => [rivenKey(pick), counted[i]])));
  const counts: Record<string, number> = Object.fromEntries((replaceRiven ? [RIVEN_MOD] : mods.map((mod) => mod.name)).map((name) => [name, 0]));
  for (const members of groups) {
    // With the build's riven as the only slot, a group given up takes it like any other.
    const replaces = byRepresentative.get(rivenKey(members[0])) ?? (replaceRiven ? RIVEN_MOD : undefined);
    if (replaces !== undefined) counts[replaces] = (lookup(counts, replaces) ?? 0) + members.length;
  }
  return counts;
}

/** A +3 -1 riven: what RivenPickerRequest.largest lists. */
const isThreePlusOne = (riven: RolledRiven): boolean => riven.stats.length === 3 && riven.malus !== undefined;

/** " on <adapter>" style suffix, empty without an adapter. */
function adapterSuffix(gpu: NonNullable<RivenPickerRequest['gpu']>, separator: string): string {
  return gpu.adapter ? `${separator}${gpu.adapter}` : '';
}

function assumptionsOf(request: RivenPickerRequest, enemyName: string, level: number, scored: number): string[] {
  const assumptions = [
    'Rivens: every layout (+2, +2 -1, +3, +3 -1) at rank 8, disposition 1.2 (wiki); the positives at the best roll (1.1), the negative at its smallest (0.9) or largest (1.1), whichever scores better here',
    'At most one spliced stat per riven; capacity is not checked (the riven takes the replaced slot)',
    `Scored with a fast estimate of the status build-up against ${enemyName} level ${String(level)}`,
  ];
  if (request.gpu) {
    assumptions.unshift(`GPU pre-filter${adapterSuffix(request.gpu, ' on ')}: all ${request.gpu.rivens.toLocaleString('en-US')} rivens `
      + `scored with a reduced model; the best ${scored.toLocaleString('en-US')} exactly. The replaced-mod shares come from the reduced model.`);
  }
  return assumptions;
}

/** Scores the groups here (one worker) or split over the worker pool. */
async function scoreShards(snapshot: Snapshot, { request, groups, workers, signal }: { request: RivenPickerRequest; groups: GroupJob[]; workers: number; signal?: AbortSignal }): Promise<RivenShardResult[]> {
  const setCount = request.shortlist && request.prune !== false ? 1 + groups.reduce((most, { set }) => Math.max(most, set), 0) : undefined;
  if (workers === 1) {
    const own = (): ArrayBufferLike | undefined => (setCount === undefined ? undefined : SharedFloor.buffer(setCount));
    return [rivenShard(snapshot, { kind: 'riven', request, groups, shard: 0, sets: own(), largestSets: own() })];
  }
  const floor = SharedFloor.sharedBuffer(workers);
  const largestFloor = SharedFloor.sharedBuffer(workers);
  const sets = setCount === undefined ? undefined : SharedFloor.sharedBuffer(setCount);
  const largestSets = setCount === undefined ? undefined : SharedFloor.sharedBuffer(setCount);
  // Every worker gets some of each kind of riven: the ones given up are quick, and good ones raise the floor early.
  // Rivens that differ only in a locked stat go to the same one (lockedScore).
  const locked = lockedStats(snapshot, [...request.mods, ...(request.fixed ?? [])]);
  const twins = groups.map(({ parts }) => lockedKey(parts, locked, SMALLEST_ROLL));
  const turn = new Map([...new Set(twins)].map((key, i) => [key, i % workers]));
  return runOnPool<RivenShardResult>(request.snapshotPath, Array.from({ length: workers }, (_, shard): RivenShardJob => (
    { kind: 'riven', request, groups: groups.filter((_group, i) => turn.get(twins[i]) === shard), shard, floor, largestFloor, sets, largestSets })), signal);
}

/** The request checked against the snapshot, with its defaults filled in. */
function pickerSetup(snapshot: Snapshot, request: RivenPickerRequest) {
  const weapon = lookup(snapshot.weapons, request.weapon);
  if (!weapon) throw new InputError(`unknown weapon: ${request.weapon}`, 'unknown_weapon');
  if (!hasRivenSlot(weapon)) throw new InputError(`${weapon.name} has no riven slot`, 'invalid_argument');
  const enemyName = request.enemy ?? 'Bombard';
  const enemy = lookup(snapshot.enemies, enemyName);
  if (!enemy) throw new InputError(`unknown enemy: ${enemyName}`, 'unknown_enemy');
  const { mods, fixed } = splitMods(snapshot, request);
  const objective = request.objective ?? 'ttk';
  // The room is priced per build in the search and the brute force; the picker scores thousands of rivens and does not carry it.
  if ((objective as string) === 'mission') throw new InputError('the riven picker does not support the mission objective (use ttk, dps, kpm or group)', 'invalid_argument');
  const level = request.level ?? 150;
  const base: Partial<Build> = { ...(request.base ?? {}), riven: undefined, mods: [] };
  const job = { ...request, signal: undefined, mods, fixed, base, objective, enemy: enemyName };
  return {
    weapon, enemy, enemyName, mods, fixed, objective, level, base, job,
    kills: request.kills ?? DEFAULT_KILLS, limit: request.limit ?? DEFAULT_LIMIT, faction: (enemy.faction ?? '').toLowerCase(),
  };
}

/** Plans, scores every effect group on the warm worker threads, and reports the best rivens. */
export async function rivenPicker(snapshot: Snapshot, request: RivenPickerRequest): Promise<RivenPickerResult> {
  const modes = request.bestMode ? fireModeChoices(lookup(snapshot.weapons, request.weapon), request.base) : [];
  if (modes.length > 1) {
    const tries: { mode: string | undefined; result: RivenPickerResult }[] = [];
    for (const mode of modes) tries.push({ mode, result: await rivenPicker(snapshot, { ...request, bestMode: false, base: { ...request.base, mode } }) });
    return pickFireMode(tries, ({ picks }) => (picks.length ? bestScore(picks[0]) : -Infinity));
  }
  const started = performance.now();
  const { weapon, enemy, enemyName, mods, fixed, objective, level, base, job, kills, limit, faction } = pickerSetup(snapshot, request);
  const rivens = withoutExcluded(requestedRivens(enumerateRivens(snapshot, weapon.name), request), request);
  const keys = damageKeys(snapshot, weapon, { faction, base });
  const groups = effectGroups(rivens, keys);
  const wanted = rowFilter(request);
  const sets = new Map<string, number>();
  const setOf = (riven: RolledRiven): number => {
    const key = setKey(riven.stats);
    const known = sets.get(key) ?? sets.size;
    sets.set(key, known);
    return known;
  };
  const jobs = groups.map((members): GroupJob => ({
    riven: members[0], malusRolls: keys.malusCounts(members[0]) ? [SMALLEST_ROLL, LARGEST_ROLL] : [SMALLEST_ROLL],
    parts: keys.parts(members[0]), set: setOf(members[0]), wanted: members.some(wanted), largest: request.largest !== undefined && members.some(isThreePlusOne),
  }));

  const workers = workerCount(snapshot, request, groups.length);
  const shards = await scoreShards(snapshot, { request: job, groups: likelyBestFirst(snapshot, job, jobs), workers, signal: request.signal });

  // Every riven of a group shares its representative's result.
  const scored = shards.flatMap((shard) => shard.picks);
  const asPick = ({ malusRoll, ...row }: RivenRow): RivenPick => {
    const spec = perfectRiven(snapshot, weapon, row, malusRoll);
    return { ...row, layout: rivenLayout(row), values: spec.values, lines: rivenEffects(snapshot, weapon, spec).lines };
  };
  const picks = pickRows(groups, scored, wanted).slice(0, limit).map(asPick);
  const largest = request.largest === undefined ? undefined
    : pickRows(groups, shards.flatMap((shard) => shard.largest), isThreePlusOne).slice(0, request.largest).map(asPick);

  const scaled = scaleTarget(snapshot, { steelPath: request.steelPath, eximus: request.eximus }, enemy, level);
  const baselineScore = makeScorer(snapshot, weapon.name, base, { scaled, objective, attenuation: null, mode: 'steady', kills })([...mods, ...fixed], null);
  const { gpu } = request;
  return {
    weapon: weapon.name,
    enemy: enemyName,
    level,
    objective,
    baseline: { score: baselineScore, timeToKill: objective === 'ttk' && baselineScore > 0 ? 1 / baselineScore : null },
    rivens: gpu?.rivens ?? rivens.length,
    groups: groups.length,
    evaluated: shards.reduce((sum, shard) => sum + shard.evaluated, 0),
    givenUp: shards.reduce((sum, shard) => sum + shard.givenUp, 0),
    workers,
    elapsedMs: Math.round(performance.now() - started + (gpu?.elapsedMs ?? 0)),
    picks,
    ...(largest ? { largest } : {}),
    replacedCounts: gpu?.replacedCounts ?? countReplaced(groups, shards, mods, request.replaceRiven === true),
    assumptions: [...assumptionsOf(request, enemyName, level, rivens.length), ...physicalNote(snapshot, weapon.name), ...exclusionNote(request)],
    ...(gpu ? { device: `GPU${adapterSuffix(gpu, ': ')}` } : {}),
  };
}

export interface RivenGpuModel extends GpuModel {
  /** Build mods first (the replaceable slots), then the empty vector and one vector per riven stat, sign and layout. */
  slots: number;
  /** Per riven, four candidate indices: three positive stat vectors and the negative one, the empty vector where it has none. */
  rivenIndex: number[];
  rivenSpecs: RolledRiven[];
}

/** The model's vector for a stat a riven does not have. */
const NO_STAT = 'none';

/** One vector of the GPU model: a stat as rolled on this layout. The browser reads the stat back from the name (gpu-search.js rivenAt). */
const statVector = (riven: RolledRiven, id: string, sign: '+' | '-'): string => `${sign}${id} ${rivenLayout(riven)}`;

/**
 * The GPU riven picker's model: the build mods and one vector per riven stat, sign and layout, so a
 * riven is the sum of up to four vectors (see src/web/gpu-search.js). The negative is at its smallest
 * roll: this is the pre-filter, and the exact pass tries both.
 */
export function rivenGpuModel(snapshot: Snapshot, request: RivenPickerRequest): RivenGpuModel {
  const weapon = lookup(snapshot.weapons, request.weapon);
  if (!weapon) throw new InputError(`unknown weapon: ${request.weapon}`, 'unknown_weapon');
  if (!hasRivenSlot(weapon)) throw new InputError(`${weapon.name} has no riven slot`, 'invalid_argument');
  const enemyName = request.enemy ?? 'Bombard';
  if (!lookup(snapshot.enemies, enemyName)) throw new InputError(`unknown enemy: ${enemyName}`, 'unknown_enemy');
  const { mods, fixed } = splitMods(snapshot, request);
  const rivens = enumerateRivens(snapshot, weapon.name);
  // With a riven in the build, its (empty) slot is the only one: the build's mods stay as fixed ones.
  const slots: ModelItem[] = request.replaceRiven ? [{ name: RIVEN_MOD, mods: [] }] : mods.map((mod) => ({ name: mod.name, mods: [mod] }));
  const vectors = new Map<string, ModelItem>();
  const addVector = (riven: RolledRiven, id: string, sign: '+' | '-'): void => {
    const name = statVector(riven, id, sign);
    if (vectors.has(name)) return;
    const { values } = perfectRiven(snapshot, weapon, riven, SMALLEST_ROLL);
    const element = RIVEN_ATTRIBUTES.find((entry) => entry.id === id)?.element;
    vectors.set(name, sign === '-' ? { name, riven: { stats: [], malus: id, values } } : {
      name,
      riven: { stats: [id], values },
      // A base element on the riven takes part in the elemental order like a mod's.
      element: element && BASE_ELEMENTS.includes(element as never) ? BASE_ELEMENTS.indexOf(element as never) : -1,
    });
  };
  for (const riven of rivens) {
    riven.stats.forEach((id) => { addVector(riven, id, '+'); });
    if (riven.malus) addVector(riven, riven.malus, '-');
  }
  const items: ModelItem[] = [...slots, { name: NO_STAT, mods: [] }, ...vectors.values()];
  const plan: ModelPlan = {
    weapon: weapon.name, enemy: enemyName, fixed: request.replaceRiven ? [...mods, ...fixed] : fixed, exilus: null,
    base: { ...(request.base ?? {}), riven: undefined, mods: [] },
    level: request.level ?? 150, eximus: Boolean(request.eximus), overguard: undefined, steelPath: Boolean(request.steelPath),
    simulate: true, objective: request.objective ?? 'ttk', kills: request.kills ?? DEFAULT_KILLS, requireStatus: [], capacity: 1e9, maxForma: null, freeSlots: 0,
  };
  const model = vectorModel(snapshot, plan, items, { keep: 0, requires: items.map(() => -1) });
  const position = new Map(items.map((item, i) => [item.name, i]));
  const indexOf = (name: string): number => {
    const index = position.get(name);
    if (index === undefined) throw new Error(`no model item ${name}`);
    return index;
  };
  return {
    ...model,
    slots: slots.length,
    rivenIndex: rivens.flatMap((riven) => [
      ...[0, 1, 2].map((i) => indexOf(i < riven.stats.length ? statVector(riven, riven.stats[i], '+') : NO_STAT)),
      indexOf(riven.malus ? statVector(riven, riven.malus, '-') : NO_STAT),
    ]),
    rivenSpecs: rivens,
  };
}
