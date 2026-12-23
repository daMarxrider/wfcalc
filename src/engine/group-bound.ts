/**
 * A ceiling for every build below a node of the brute force's walk (#351): if even that ceiling
 * needs more trigger pulls than fit into the seconds the floor allows, no build below the node can
 * be kept, and none of them has to be resolved or priced. Claim, assumptions and proof:
 * docs/group-bound.md.
 *
 * The ceiling is the pull ceiling of run-bound.ts (#407) with every number replaced by the most it
 * can be for any completion of the node: the sums of the bonus pools from the mods chosen so far
 * plus, pool by pool, the best of the mods still allowed. The statuses a completion can cause are
 * taken from the finite set of element pairings its mods allow, one case each.
 *
 * It is written against build.ts and damage.ts and has to follow them: `covers` refuses every plan
 * and every mod whose effects it does not mirror, and those keep today's path.
 */
import type { Build, BuildMod, ResolvedBuild } from './build.ts';
import { quantizeCritBase, resolveCounted } from './build.ts';
import type { ScaledEnemy } from './enemy.ts';
import { healthModifier, pullsBy, shieldTakes } from './dot.ts';
import { hitProfile } from './hit.ts';
import { overloadMultiplies } from './overload.ts';
import { isBatteryWeapon, NEXT_SHOT, shellReload } from './traits.ts';
import { creditedPulls, fewestPulls, type PullCeiling } from './run-bound.ts';
import { automaticAttenuation, resolveAttenuation, type AttenuationProfile } from './attenuation.ts';
import { caseCeiling, DOTS, type CaseTarget, type Scalars } from './group-bound-case.ts';
import { COMBINED_ADDS, elementBit, isRead, mirrorOf, P, POOL_INDEX, POOLS, READ_BUT_INERT, tableValue, typeIndex, virtualMirror, virtualMod, type Forced, type Mirror, type MirrorContext, type VirtualMod } from './group-bound-mirror.ts';
import { hasRivenSlot, rivenEffects } from './riven.ts';
import { BASE_ELEMENTS, DAMAGE_TYPES, ELEMENT_COMBINATIONS, PHYSICAL_TYPES, type BaseElement, type DamageType, type Snapshot } from '../types.ts';
import { lookup } from '../lookup.ts';

export { KEYS_READ, virtualMod, type VirtualMod } from './group-bound-mirror.ts';

/** Base pools a covered plan may carry as constants (from the weapon's own traits). */
const BASE_CONSTANTS = new Set(['critChanceFlat', 'critDamageFlat', 'statusChanceFlat', 'fireRateMult', 'overguardDamage', 'overguardDamageMult', 'weakPointCritChance', 'weakPointDamage',
  'weakPointOverride', 'headshotMultiplier', 'headshotMultiplierMult', 'bodyshotMultiplier', 'ammoEfficiency', 'physicalMod:impact', 'physicalMod:puncture', 'physicalMod:slash']);
/** What `Build` fields a covered plan's base may set. The riven is followed as a mod of every build (rivenOf). */
const BASE_FIELDS = new Set(['riven', 'rivenSlot', 'weapon', 'mods', 'comboHits', 'conditions', 'stackMode', 'hit', 'headshot', 'quantize', 'extraStatusTypes', 'sourceStacks', 'debuffs', 'elementBonus', 'mode', 'aoeDistance', 'frame', 'abilityStrength']);
const MAX_SLOTS = 12;

/** What a covered plan fixes for every build of its walk. */
interface Frame extends CaseTarget {
  snapshot: Snapshot;
  /** GroupBoundOptions.exactKills. */
  exactKills: boolean;
  mirrors: Mirror[];
  /** The mods every build carries: the fixed mods and the Exilus mod. */
  always: Mirror[];
  alwaysOpaque: boolean;
  /** The pools of the weapon without mods. */
  base: Float64Array;
  stats: ResolvedBuild['baseStats'];
  /** The weapon's own amount of each physical type, each combined type (COMBINED_ADDS order) and each base element. */
  physical: number[];
  combined: number[];
  elemental: number[];
  /** Constants of build.ts chancesOf, critMultiplierOf and firingOf. */
  flat: { critChance: number; critDamage: number; statusChance: number; fireRateMult: number };
  critBase: number;
  comboSteps: number;
  multishotFloor: number;
  statusTypesGiven: number | null;
  /** Status types every build has: the weapon's physical types and what the player says others add. */
  statusTypesSure: number;
  innate: BaseElement[];
  innateMask: number;
  baseForced: Forced[];
  /** The largest Gladiator and Vigilante bonus at each count of pieces (build.ts setValue). */
  gladiator: number[];
  vigilante: number[];
  /** Per suffix of the candidates (from index s on), per pool, the best k of them summed: top[s][pool * STRIDE + k]. */
  topPlain: Float64Array[];
  topPerType: Float64Array[];
  /** Per suffix, per pool: every malus of its mods summed (the least the free slots can add). */
  suffixLow: Float64Array[];
  /** The pools some candidate touches: the others keep the sums of the chosen mods. */
  touched: number[];
  /** `perMod`: the most base elements one of them adds (1 for every mod of the game; a riven can have two). */
  suffix: { elements: number; perMod: number; opaque: boolean; lock: boolean; forced: Forced[]; marks: number; gladiator: number; vigilante: number }[];
  pairings: Map<number, Pairing[]>;
  /** Buffers one node's work is done in. */
  work: { pools: Float64Array; lows: Float64Array; amounts: Float64Array; least: Float64Array; typed: Float64Array; floor: Float64Array; forced: Forced[] };
}

/** One way the base elements of a build pair up: the damage type each element's damage ends up as. */
interface Pairing { typeOf: Int8Array }

export interface GroupBound {
  /**
   * True when every build that adds at most `free` of the candidates from index `start` on to the
   * chosen ones is proven to need more than `allowed` seconds for its run of kills.
   */
  tooSlow(chosen: readonly number[], start: number, free: number, allowed: number): boolean;
  /** The cases behind that answer, each with its pull ceiling and the pulls its trigger fires in `allowed` seconds; null when nothing is claimed. For the tests. */
  cases(chosen: readonly number[], start: number, free: number, allowed: number): GroupCase[] | null;
}

export interface GroupCase { most: PullCeiling; available: number }

/** What the walk gives: the plan's fields the ceiling reads. */
export interface GroupBoundPlan {
  weapon: string;
  base: Partial<Build>;
  fixed: BuildMod[];
  exilus: BuildMod | null;
  candidates: string[];
  /** Candidates that are not mods of the snapshot, by the name `candidates` has them under (the stats of a riven, group-bound-riven.ts). */
  virtual?: Record<string, VirtualMod>;
  kills: number;
  attenuation?: string | AttenuationProfile | null;
}

/** The plan's base without its riven: the weapon without mods is resolved from this, and the riven counts as a mod. */
function bareBase(base: Partial<Build>): Partial<Build> {
  const { riven: _riven, rivenSlot: _slot, ...bare } = base;
  return bare;
}

/**
 * The base's riven as a mod every build of the walk carries; null without one. build.ts addRivenSource
 * gives it the mods' place among the sources, wherever `rivenSlot` puts it: its effects go into the
 * same pools as a mod's and its elements pair in slot order, which every case's orders include.
 */
function rivenOf(snapshot: Snapshot, plan: GroupBoundPlan): VirtualMod | null {
  const weapon = lookup(snapshot.weapons, plan.weapon);
  if (!plan.base.riven || !weapon || !hasRivenSlot(weapon)) return null;
  return { mod: virtualMod('Riven', rivenEffects(snapshot, weapon, plan.base.riven).effects) };
}

/** What the weapon without mods may not have, each with the reason given for it: the ceiling does not follow these. */
const BASE_RULES: [string, (resolved: ResolvedBuild) => unknown][] = [
  ['an Incarnon form', (r) => r.incarnonFormActive],
  ['a shell-by-shell reload', (r) => shellReload(r.weapon.name, r.baseStats.reloadTime, r.baseStats.magazineSize)],
  ['a conditional effect outside the mods', (r) => r.conditionalSources.length || r.usesStatusTypes],
  ['a timed, ammo or reload buff', (r) => r.timedBuff ?? (r.ammo.buffs.length || r.ammo.multipliers.length || r.reloadBuffSeconds.length)],
  ['procs from an arcane', (r) => r.debilitateChance || r.encumberChance || r.scourgeProcs || r.cryogenicStacks || r.archonContinuity || r.archonVitality],
  ['a damage rule that is not followed', (r) => r.procDamage || r.nonCritBonus || r.windUp || Object.keys(r.elementMultipliers).length || Object.keys(r.impactProcs).length],
  ['a shard, sniper combo or set bonus outside the mods', (r) => r.toxinStatusDamageBonus || r.corrosiveCapBonus || r.sniperComboMultiplier !== 1 || r.critTierBonus],
  ['a thrown attack', (r) => r.mode?.trigger === 'Thrown'],
  ['Tau damage', (r) => r.baseStats.tau + (r.baseStats.bind ?? 0) + (r.baseStats.marrow ?? 0) + (r.baseStats.rend ?? 0) > 0],
  ['a reload shorter than its delay', (r) => r.baseStats.reloadTime < (r.baseStats.reloadDelay ?? 0)],
];

/** Why the weapon or the target is not covered, before anything is resolved. */
function uncoveredTarget(snapshot: Snapshot, plan: GroupBoundPlan, scaled: ScaledEnemy): string | null {
  const weapon = lookup(snapshot.weapons, plan.weapon);
  if (!weapon) return 'unknown weapon';
  for (const [field, value] of Object.entries(plan.base)) {
    // A field that is there but off or empty changes nothing.
    const set = Array.isArray(value) ? value.length > 0 : Boolean(value);
    if (set && !BASE_FIELDS.has(field)) return `the base sets ${field}`;
  }
  if (plan.kills < 2) return 'a single kill';
  if (weapon.exalted) return 'an exalted weapon';
  if (weapon.name === 'Coda Motovore' || weapon.name === 'Venato Prime' || lookup(NEXT_SHOT, weapon.name)) return 'a weapon whose trait reads the modded stats';
  if (isBatteryWeapon(weapon.name)) return 'a battery weapon';
  const profile = plan.attenuation === undefined ? automaticAttenuation(scaled.enemy) : plan.attenuation;
  return resolveAttenuation(profile, scaled.health) ? 'damage attenuation' : null;
}

/** Why the ceiling does not cover this plan, or null when it does. Exported for the tests and the write-up. */
export function uncovered(snapshot: Snapshot, plan: GroupBoundPlan, scaled: ScaledEnemy): string | null {
  const early = uncoveredTarget(snapshot, plan, scaled);
  if (early) return early;
  let resolved: ResolvedBuild;
  try {
    resolved = resolveCounted(snapshot, { ...bareBase(plan.base), weapon: plan.weapon, mods: [] });
  } catch {
    return 'the base does not resolve';
  }
  const rule = BASE_RULES.find(([, holds]) => Boolean(holds(resolved)));
  if (rule) return rule[0];
  // An element only the mods' place in the hierarchy can hold (build.ts combineElements), from something that is not a mod.
  if (Object.values(resolved.elementBonuses).some((amount) => amount !== 0)) return 'an element bonus outside the mods';
  const key = Object.keys(resolved.bonusTotals).find((name) => !POOL_INDEX.has(name) && !BASE_CONSTANTS.has(name) && isRead(name) && !READ_BUT_INERT.has(name));
  return key === undefined ? null : `the weapon's own ${key}`;
}

export interface GroupBoundOptions {
  /**
   * Default true: the pulls the trigger really fires in the allowed seconds, reloads included, as #407
   * counts them (damage.ts runTooLong). False: the pulls of a trigger that never reloads, which is
   * looser and needs nothing of the magazine and the reload (docs/group-bound.md, "The pulls a run has").
   */
  exactKills?: boolean;
}

/** The ceiling for one plan against one target, or null when the plan is not covered. */
export function makeGroupBound(snapshot: Snapshot, plan: GroupBoundPlan, scaled: ScaledEnemy, options: GroupBoundOptions = {}): GroupBound | null {
  if (uncovered(snapshot, plan, scaled) !== null) return null;
  const frame = { ...frameOf(snapshot, plan, scaled), exactKills: options.exactKills !== false };
  return {
    // Too slow when every case is: the first that is not ends the search.
    tooSlow: (chosen, start, free, allowed) => eachCase(frame, { chosen, start, free, allowed }, (most, available) => fewestPulls(most, frame.kills, allowed) > available) === true,
    cases: (chosen, start, free, allowed) => {
      const list: GroupCase[] = [];
      const known = eachCase(frame, { chosen, start, free, allowed }, (most, available) => list.push({ most, available }) > 0);
      return known === null ? null : list;
    },
  };
}

function frameOf(snapshot: Snapshot, plan: GroupBoundPlan, scaled: ScaledEnemy): Omit<Frame, 'exactKills'> {
  const resolved = resolveCounted(snapshot, { ...bareBase(plan.base), weapon: plan.weapon, mods: [] });
  const stats = resolved.baseStats;
  const always = [...plan.fixed, ...(plan.exilus ? [plan.exilus] : [])];
  const virtual = plan.virtual ?? {};
  const context: MirrorContext = {
    snapshot, resolved, pieces: setPieces(snapshot, [...always.map((mod) => mod.name), ...plan.candidates.filter((name) => !lookup(virtual, name))]), faction: (scaled.enemy.faction ?? '').toLowerCase(),
    overloadTarget: overloadMultiplies(resolved.weapon.name, resolved.mode?.name ?? null, false) ? 'directDamage' : 'baseDamage',
  };
  const mirrors = plan.candidates.map((name) => {
    const stat = lookup(virtual, name);
    return stat ? virtualMirror(context, stat) : mirrorOf(context, snapshot.mods[name], undefined);
  });
  const alwaysMirrors = always.map((mod) => mirrorOf(context, snapshot.mods[mod.name], mod.rank));
  const riven = rivenOf(snapshot, plan);
  if (riven) alwaysMirrors.push(virtualMirror(context, riven));
  const base = new Float64Array(POOLS.length);
  for (const [key, value] of Object.entries(resolved.bonusTotals)) {
    const pool = POOL_INDEX.get(key);
    if (pool !== undefined) base[pool] += value;
  }
  for (const element of BASE_ELEMENTS) base[P[element]] += resolved.elementBonuses[element] ?? 0;
  base[P.faction] += (lookup(resolved.factionBonus, context.faction) ?? 0) + (lookup(resolved.factionBonus, 'all') ?? 0);
  const given = plan.base.conditions?.statusTypes;
  const flatOf = (key: string, none: number): number => lookup(resolved.bonusTotals, key) ?? none;
  const tableOf = (set: string): number[] => Array.from({ length: mirrors.length + alwaysMirrors.length + 1 }, (_, count) => tableValue(snapshot, set, count));
  const innate = BASE_ELEMENTS.filter((element) => (lookup(stats, element) ?? 0) > 0);
  const baseForced = resolved.forcedProcs.map((proc) => ({ type: typeIndex(proc.type), chance: proc.chance, crit: proc.requiresCrit }));
  return {
    ...targetOf(snapshot, resolved, scaled, plan.kills),
    snapshot, mirrors, base, stats, baseForced, innate,
    always: alwaysMirrors,
    alwaysOpaque: alwaysMirrors.some((mirror) => mirror.opaque !== null),
    physical: PHYSICAL_TYPES.map((type) => lookup(stats, type) ?? 0),
    combined: COMBINED_ADDS.map((type) => lookup(stats, type) ?? 0),
    elemental: BASE_ELEMENTS.map((element) => lookup(stats, element) ?? 0),
    flat: { critChance: flatOf('critChanceFlat', 0), critDamage: flatOf('critDamageFlat', 0), statusChance: flatOf('statusChanceFlat', 0), fireRateMult: flatOf('fireRateMult', 1) },
    // build.ts critMultiplierOf: the base is rounded unless the build turns the rounding off.
    critBase: plan.base.quantize === false ? stats.critMultiplier : quantizeCritBase(stats.critMultiplier),
    comboSteps: Math.max(0, resolved.comboMultiplier - 1),
    multishotFloor: resolved.weapon.trigger === 'Held' ? 0 : Math.min(1, stats.multishot),
    statusTypesGiven: given === undefined ? null : Math.max(1, Number(given)),
    statusTypesSure: PHYSICAL_TYPES.filter((type) => (lookup(stats, type) ?? 0) > 0).length + Math.max(0, plan.base.extraStatusTypes ?? 0),
    innateMask: innate.reduce((mask, element) => mask | elementBit(element), 0),
    gladiator: tableOf('Gladiator Set'),
    vigilante: tableOf('Vigilante Set'),
    ...suffixTables(mirrors),
    pairings: new Map(),
    work: {
      pools: new Float64Array(POOLS.length), lows: new Float64Array(POOLS.length), amounts: new Float64Array(DAMAGE_TYPES.length), least: new Float64Array(DAMAGE_TYPES.length),
      typed: new Float64Array(DAMAGE_TYPES.length), floor: new Float64Array(DAMAGE_TYPES.length), forced: [],
    },
  };
}

/** How many of the named mods belong to each set: the most pieces a build of the walk can have. */
function setPieces(snapshot: Snapshot, names: string[]): Map<string, number> {
  const pieces = new Map<string, number>();
  for (const name of names) {
    const set = snapshot.mods[name].set;
    if (set) pieces.set(set, (pieces.get(set) ?? 0) + 1);
  }
  return pieces;
}

/** The weapon without mods against the target: what the pull ceiling of every case reads (group-bound-case.ts). */
function targetOf(snapshot: Snapshot, resolved: ResolvedBuild, scaled: ScaledEnemy, kills: number): CaseTarget {
  const profile = hitProfile(resolved, scaled.enemy.faction);
  const healthClass = scaled.enemy.healthClass;
  const hasShield = scaled.pools.some((pool) => pool.category === 'shield');
  const bypass = scaled.enemy.toxinBypassesShields;
  // Bypassing Toxin and its ticks never touch the shields.
  const shielded = (type: DamageType): boolean => hasShield && !(type === 'toxin' && bypass);
  return {
    resolved, scaled, hasShield, bypass,
    baseTotal: DAMAGE_TYPES.reduce((sum, type) => sum + (lookup(resolved.baseStats, type) ?? 0), 0),
    // damage.ts killsOf.
    kills: Math.min(100, Math.max(1, Math.floor(kills))),
    onHealth: Float64Array.from(DAMAGE_TYPES, (type) => 1 + healthModifier(snapshot, type, healthClass)),
    onShield: Float64Array.from(DAMAGE_TYPES, (type) => (shielded(type) ? (1 + healthModifier(snapshot, type, healthClass)) * shieldTakes(scaled.enemy, type) : 0)),
    onOverguard: Float64Array.from(DAMAGE_TYPES, (type) => 1 + healthModifier(snapshot, type, 'Overguard')),
    tickOnShield: DOTS.map(({ type, tick }) => (shielded(type) ? shieldTakes(scaled.enemy, tick) : 0)),
    hasArmor: scaled.pools.some((pool) => pool.category === 'armor'),
    armorBase: scaled.pools.find((pool) => pool.category === 'armor')?.amount,
    location: profile.location,
    headWeight: profile.headWeight,
    critHeadshot: profile.critHeadshot,
    weakPointCrit: resolved.weakPointCritChance,
  };
}

const STRIDE = MAX_SLOTS + 1;

/** What the candidates from each index on can add at the most, pool by pool: the best k of them, whatever the others are. */
function suffixTables(mirrors: Mirror[]): Pick<Frame, 'topPlain' | 'topPerType' | 'suffixLow' | 'touched' | 'suffix'> {
  const touched = POOLS.map((_pool, pool) => pool).filter((pool) => mirrors.some((mirror) => mirror.touched.includes(pool)));
  const topPlain: Float64Array[] = [];
  const topPerType: Float64Array[] = [];
  const suffixLow: Float64Array[] = [];
  const suffix: Frame['suffix'] = [];
  for (let s = 0; s <= mirrors.length; s++) {
    const rest = mirrors.slice(s);
    const tops = (of: (mirror: Mirror) => Float64Array): Float64Array => {
      const out = new Float64Array(POOLS.length * STRIDE);
      for (const pool of touched) {
        const best = rest.map((mirror) => Math.max(0, of(mirror)[pool])).sort((a, b) => b - a);
        for (let k = 1; k <= MAX_SLOTS; k++) out[pool * STRIDE + k] = out[pool * STRIDE + k - 1] + (best[k - 1] ?? 0);
      }
      return out;
    };
    topPlain.push(tops((mirror) => mirror.plain));
    topPerType.push(tops((mirror) => mirror.perType));
    suffixLow.push(Float64Array.from(POOLS, (_pool, pool) => rest.reduce((sum, mirror) => sum + Math.min(0, mirror.low[pool]), 0)));
    suffix.push({
      elements: rest.reduce((mask, mirror) => mask | mirror.elementMask, 0),
      perMod: rest.reduce((most, mirror) => Math.max(most, bits(mirror.elementMask)), 1),
      opaque: rest.some((mirror) => mirror.opaque !== null),
      lock: rest.some((mirror) => mirror.lock),
      forced: rest.flatMap((mirror) => mirror.forced),
      marks: rest.reduce((mask, mirror) => mask | mirror.marks, 0),
      gladiator: rest.filter((mirror) => mirror.set === 'Gladiator Set').length,
      vigilante: rest.filter((mirror) => mirror.set === 'Vigilante Set').length,
    });
  }
  return { topPlain, topPerType, suffixLow, touched, suffix };
}

/**
 * The pairings of the base elements in `mask` (the mods'), every slot order of them, the weapon's
 * own elements last (build.ts combineElements, pairElements): each distinct outcome once.
 */
function pairingsOf(frame: Frame, mask: number): Pairing[] {
  let found = frame.pairings.get(mask);
  if (found) return found;
  const list: Pairing[] = [];
  const seen = new Set<string>();
  const elements = BASE_ELEMENTS.filter((element) => mask & elementBit(element));
  const permute = (rest: BaseElement[], order: BaseElement[]): void => {
    if (rest.length) {
      for (let i = 0; i < rest.length; i++) permute([...rest.slice(0, i), ...rest.slice(i + 1)], [...order, rest[i]]);
      return;
    }
    const typeOf = pairedTypes([...order, ...frame.innate.filter((element) => !order.includes(element))]);
    const key = typeOf.join(',');
    if (!seen.has(key)) {
      seen.add(key);
      list.push({ typeOf });
    }
  };
  permute(elements, []);
  found = list;
  frame.pairings.set(mask, found);
  return found;
}

/** The damage type each base element ends up as when consecutive elements of the hierarchy pair (-1: not in it). */
function pairedTypes(hierarchy: BaseElement[]): Int8Array {
  const typeOf = new Int8Array(BASE_ELEMENTS.length).fill(-1);
  for (let index = 0; index < hierarchy.length; index += 2) {
    const first = hierarchy[index];
    const second = lookup(hierarchy, index + 1);
    const combined = second ? Object.entries(ELEMENT_COMBINATIONS).find(([, pair]) => pair.includes(first) && pair.includes(second))?.[0] as DamageType : first;
    typeOf[BASE_ELEMENTS.indexOf(first)] = typeIndex(combined);
    if (second) typeOf[BASE_ELEMENTS.indexOf(second)] = typeIndex(combined);
  }
  return typeOf;
}

interface Node { chosen: readonly number[]; start: number; free: number; allowed: number }

function bits(mask: number): number {
  let count = 0;
  for (let rest = mask; rest; rest &= rest - 1) count++;
  return count;
}

/** What the node's own mods are: their elements, the status types they can add, their set pieces, and whether one locks the fire rate. */
interface Own { elements: number; marks: number; gladiator: number; vigilante: number; lock: boolean }

/** The fixed mods and the node's own, in turn. */
function* mirrorsOf(frame: Frame, chosen: readonly number[]): Generator<Mirror> {
  yield* frame.always;
  for (const index of chosen) yield frame.mirrors[index];
}

/** What the node's mods are, and into `work.forced` every guaranteed proc a build of the node can have; null when a mod is not followed. */
function ownOf(frame: Frame, node: Node, free: number): Own | null {
  const { forced } = frame.work;
  const rest = frame.suffix[node.start];
  if (frame.alwaysOpaque || (free > 0 && rest.opaque)) return null;
  const own: Own = { elements: 0, marks: 0, gladiator: 0, vigilante: 0, lock: false };
  forced.length = 0;
  forced.push(...frame.baseForced);
  for (const mirror of mirrorsOf(frame, node.chosen)) {
    if (mirror.opaque !== null) return null;
    own.elements |= mirror.elementMask;
    own.marks |= mirror.marks;
    if (mirror.set === 'Gladiator Set') own.gladiator++;
    if (mirror.set === 'Vigilante Set') own.vigilante++;
    own.lock ||= mirror.lock;
    forced.push(...mirror.forced);
  }
  if (free > 0) forced.push(...rest.forced);
  return own;
}

/** The pools' sums for the node, at the most (`work.pools`) and at the least (`work.lows`): its own mods, and the best `free` of the candidates left, pool by pool. */
function sumPools(frame: Frame, node: Node, own: Own, free: number): void {
  const { start } = node;
  const { pools, lows } = frame.work;
  // The per-status bonuses need the status types of the whole node.
  const statusTypes = statusTypesAtMost(frame, own, free > 0 ? frame.suffix[start] : null, free);
  pools.set(frame.base);
  lows.set(frame.base);
  for (const mirror of mirrorsOf(frame, node.chosen)) {
    for (const pool of mirror.touched) {
      pools[pool] += mirror.plain[pool] + statusTypes * mirror.perType[pool];
      lows[pool] += mirror.low[pool];
    }
  }
  if (free <= 0) return;
  const plain = frame.topPlain[start];
  const perType = frame.topPerType[start];
  const low = frame.suffixLow[start];
  for (const pool of frame.touched) {
    pools[pool] += plain[pool * STRIDE + free] + statusTypes * perType[pool * STRIDE + free];
    lows[pool] += low[pool];
  }
}

/**
 * The most status types a build of the node can put on the target (build.ts ownStatusTypes), for the
 * per-status bonuses: the weapon's physical types, each combined type the weapon has or a mod adds
 * outright, a type for every two base elements (rounded up), and each type of a guaranteed proc.
 */
function statusTypesAtMost(frame: Frame, own: Own, rest: Frame['suffix'][number] | null, free: number): number {
  if (frame.statusTypesGiven !== null) return frame.statusTypesGiven;
  const addable = rest ? rest.elements & ~own.elements & ~frame.innateMask : 0;
  const elemental = Math.ceil((bits(own.elements | frame.innateMask) + Math.min(free * (rest?.perMod ?? 1), bits(addable))) / 2);
  let marks = own.marks | (rest ? rest.marks : 0);
  frame.combined.forEach((amount, index) => { if (amount > 0 || frame.base[P[`element:${COMBINED_ADDS[index]}`]] > 0) marks |= 1 << index; });
  for (const proc of frame.baseForced) marks |= 1 << (COMBINED_ADDS.length + proc.type);
  return Math.max(1, frame.statusTypesSure + elemental + bits(marks));
}

/** build.ts moddedDamage, chancesOf, critMultiplierOf and firingOf, each at the pools' largest sums; null when the reload has no answer. */
function scalarsOf(frame: Frame, own: Own, node: Node, free: number): Scalars | null {
  const { stats, flat, work } = frame;
  const { pools, lows } = work;
  const rest = frame.suffix[node.start];
  const unlocked = Math.max(0.05, stats.fireRate * (1 + pools[P.fireRate]) * flat.fireRateMult);
  let fireRate = unlocked;
  if (own.lock) fireRate = stats.fireRate;
  else if (free > 0 && rest.lock) fireRate = Math.max(unlocked, stats.fireRate);
  // At -100% reload speed or below the reload time is no longer a time (dot.ts pullsBy takes it as 0): no build of the node may get there.
  if (1 + pools[P.reloadSpeed] <= 0 || 1 + lows[P.reloadSpeed] <= 0) return null;
  // A faction factor below 0 would make the ticks, which take it twice, positive again: no build of the node may get there.
  if (1 + lows[P.faction] < 0) return null;
  const delay = stats.reloadDelay ?? 0;
  const firing = {
    fireRate,
    magazineSize: Math.max(1, Math.round(stats.magazineSize * (1 + pools[P.magazine]))),
    reloadTime: delay + (stats.reloadTime - delay) / (1 + pools[P.reloadSpeed]),
    ammo: frame.resolved.ammo,
    spoolSeconds: 0,
    startPhase: 0,
  };
  const gladiator = frame.gladiator[own.gladiator + (free > 0 ? Math.min(free, rest.gladiator) : 0)];
  const seedBonus = Math.max(0, 1 + pools[P.baseDamage]);
  return {
    firing, seedBonus,
    damageBonus: seedBonus * Math.max(0, 1 + pools[P.directDamage]),
    multishot: Math.max(frame.multishotFloor, stats.multishot * (1 + pools[P.multishot])),
    critChance: Math.max(0, stats.critChance * (1 + pools[P.critChance]) + flat.critChance) + gladiator * frame.comboSteps,
    critMultiplier: Math.max(0, frame.critBase * (1 + pools[P.critDamage]) + flat.critDamage),
    statusChance: Math.max(0, stats.statusChance * (1 + pools[P.statusChance]) + flat.statusChance),
    duration: 1 + Math.max(-0.9, pools[P.statusDuration]),
    allowed: node.allowed,
    statusDamage: Math.max(0, 1 + pools[P.statusDamage]),
    faction: Math.max(0, 1 + pools[P.faction]),
    tierBonus: frame.vigilante[own.vigilante + (free > 0 ? Math.min(free, rest.vigilante) : 0)],
    punctureCap: 5 + Math.ceil(Math.max(0, pools[P.punctureStacks]) - 1e-9),
    forced: work.forced,
    // The pulls the fastest trigger of the node fires in the seconds allowed, reloads counted (pullsBy only grows with the
    // fire rate and the magazine and only falls with the reload); `noReload`: as if it never reloaded.
    available: creditedPulls(frame.exactKills ? pullsBy(firing, node.allowed) : fireRate * node.allowed, { fireRate, kills: frame.kills, seconds: node.allowed }),
    windows: new Map(),
    pools,
  };
}

/**
 * Every case of the node: each set of base elements the free slots can add to the node's own, and
 * each way those elements pair up. `visit` gets a case's pull ceiling and returns whether to go on.
 * True when every case was visited, false when one stopped it, null when the node has no ceiling.
 */
function eachCase(frame: Frame, node: Node, visit: (most: PullCeiling, available: number) => boolean): boolean | null {
  const free = Math.min(node.free, MAX_SLOTS, frame.mirrors.length - node.start);
  if (!Number.isFinite(node.allowed) || node.allowed <= 0) return null;
  const own = ownOf(frame, node, free);
  if (!own) return null;
  sumPools(frame, node, own, free);
  const scalars = scalarsOf(frame, own, node, free);
  if (!scalars) return null;
  const { pools, lows, amounts, least, typed, floor } = frame.work;
  // What is not elemental: the physical types and the combined types the weapon or a mod adds outright,
  // at the most, and at the least (what a type's share of the status rolls is measured against).
  amounts.fill(0);
  least.fill(0);
  PHYSICAL_TYPES.forEach((type, index) => {
    amounts[typeIndex(type)] = Math.max(0, frame.physical[index] * (1 + pools[P[type]]));
    least[typeIndex(type)] = Math.max(0, frame.physical[index] * (1 + lows[P[type]]));
  });
  COMBINED_ADDS.forEach((type, index) => {
    amounts[typeIndex(type)] = frame.combined[index] + frame.baseTotal * Math.max(0, pools[P[`element:${type}`]]);
    least[typeIndex(type)] = frame.combined[index] + frame.baseTotal * Math.max(0, lows[P[`element:${type}`]]);
  });
  const paired = (mask: number): boolean => pairingsOf(frame, mask).every((pairing) => {
    typed.set(amounts);
    floor.set(least);
    pairing.typeOf.forEach((target, element) => {
      if (target < 0) return;
      // An element no mod of this case adds keeps the weapon's own amount; one only a free slot adds may add next to nothing.
      typed[target] += frame.elemental[element] + (mask & (1 << element) ? frame.baseTotal * Math.max(0, pools[P.heat + element]) : 0);
      floor[target] += frame.elemental[element] + (own.elements & (1 << element) ? frame.baseTotal * Math.max(0, lows[P.heat + element]) : 0);
    });
    return visit(caseCeiling(frame, scalars, { typed, least: floor }), scalars.available);
  });
  const addable = free > 0 ? frame.suffix[node.start].elements & ~own.elements : 0;
  for (let extra = addable; ; extra = (extra - 1) & addable) {
    if (bits(extra) <= free * frame.suffix[node.start].perMod && !paired(own.elements | extra)) return false;
    if (extra === 0) return true;
  }
}
