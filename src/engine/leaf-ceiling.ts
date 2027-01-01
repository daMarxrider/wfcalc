/**
 * A cheap ceiling for one slot order of a finished set of mods, asked before the build is resolved: the fewest seconds its
 * run of kills can take. It costs a tenth of the exact minimum (damage.ts fewestRunSeconds) and says at least 0.85 of it
 * for most sets, so best first (bruteforce.ts priceBlock) works the exact one out only for orders this one does not
 * refuse. Claim, assumptions and proof: docs/performance_research.md, appendix C, for a node without free slots.
 *
 * The ceiling is the pull ceiling of run-bound.ts (#407) with every number replaced by the most it can be, read from the
 * sums of the bonus pools. It is written against build.ts and damage.ts and has to follow them: `uncovered` refuses every
 * search and every mod whose effects it does not mirror, and those get no answer.
 */
import type { Build, BuildMod, ResolvedBuild } from './build.ts';
import { extraStatusTypesOf, framePiecesOf, quantizeCritBase } from './build.ts';
import { attackTrigger } from './attacks.ts';
import { baseEnds, type BaseEnds } from './leaf-ceiling-base.ts';
import { shardEffects } from './shards.ts';
import type { ScaledEnemy } from './enemy.ts';
import { armorBeforeStatus, healthModifier, shieldTakes, vulnerability } from './dot.ts';
import { hitProfile } from './hit.ts';
import { bareBaseKills, killsAtLeast, type LeastOfOrder } from './leaf-ceiling-kills.ts';
import { overloadMultiplies } from './overload.ts';
import { fewestPullsTooLong, fightTooLong, type OrderFights } from './leaf-ceiling-fights.ts';
import { fewestGroupSeconds, fewestSeconds } from './leaf-ceiling-seconds.ts';
import { SPREAD_TYPES, spreadsByItself } from './group-share.ts';
import { isBatteryWeapon, NEXT_SHOT, shellReload, spoolSeconds } from './traits.ts';
import type { FightCeiling, PullCeiling, TickingStatus } from './run-bound.ts';
import { automaticAttenuation, resolveAttenuation, type AttenuationProfile } from './attenuation.ts';
import { caseCeiling, DOTS, noDamage, type CaseDamage, type CaseTarget, type Scalars } from './leaf-ceiling-case.ts';
import { COMBINED_ADDS, COMBINED_AT, isRead, mirrorOf, P, PHYSICAL_AT, POOL_INDEX, POOLS, READ_BUT_INERT, rivenMod, tableValue, typeIndex, type Forced, type Mirror, type MirrorContext } from './leaf-ceiling-mirror.ts';
import { hasRivenSlot, rivenEffects } from './riven.ts';
import { BASE_ELEMENTS, DAMAGE_TYPES, ELEMENT_COMBINATIONS, PHYSICAL_TYPES, TAU_COMBINATIONS, type BaseElement, type DamageType, type Snapshot } from '../types.ts';
import { lookup } from '../lookup.ts';

/** Base pools a covered search may carry as constants (from the weapon's own traits). */
const BASE_CONSTANTS = new Set(['critChanceFlat', 'critDamageFlat', 'statusChanceFlat', 'fireRateMult', 'overguardDamage', 'overguardDamageMult', 'weakPointCritChance', 'weakPointCritChanceFlat', 'weakPointDamage',
  'weakPointOverride', 'headshotMultiplier', 'headshotMultiplierMult', 'bodyshotMultiplier', 'ammoEfficiency', 'baseDamageFlat', 'damageMultiplier', 'vulnerability:heat', 'vulnerability:puncture']);
/** What `Build` fields a covered search's base may set. The riven is followed as a mod of every build (frameOf), the last line by baseEnds. */
const BASE_FIELDS = new Set(['riven', 'rivenSlot', 'weapon', 'mods', 'comboHits', 'conditions', 'stackMode', 'hit', 'headshot', 'quantize', 'extraStatusTypes', 'sourceStacks', 'debuffs', 'elementBonus', 'mode', 'aoeDistance', 'frame', 'abilityStrength',
  'arcanes', 'buffs', 'shards', 'incarnon', 'frameMods', 'warframeArcanes', 'resupplyElement']);

/** What a search gives: everything of its builds but the mods. */
export interface CeilingPlan {
  weapon: string;
  base: Partial<Build>;
  kills: number;
  attenuation?: string | AttenuationProfile | null;
  /** The enemies of the group objective: the seconds are then `kills` times the group's clear. */
  targets?: number;
  /** Only orders that are proven to kill get an answer (dps: leaf-ceiling-kills.ts). */
  mustKill?: boolean;
}

/**
 * The proven fewest seconds (at most `limit`) of the run of kills of each slot order of one set of mods; null when nothing
 * is proven for the set. Every order holds the same mods.
 */
export type LeafCeiling = (orders: readonly BuildMod[][], exilus: BuildMod | null, limit: number) => number[] | null;

/** What a covered search fixes for every build of it. */
interface Frame extends CaseTarget {
  snapshot: Snapshot;
  context: Omit<MirrorContext, 'pieces'>;
  /** The mirrors of the mods met so far (mirrorsOf): by name, and by rank and pieces of their set where they have one. */
  mirrors: Map<string, Mirror>;
  riven: Mirror | null;
  rivenSlot: number;
  /** The pools of the weapon without mods, at the most and at the least its base's stacks allow. */
  base: Float64Array;
  baseLow: Float64Array;
  /** Something of the base besides its damage types hurts the enemies around the target (a kitgun's zone, Exodia Force). */
  baseSpreads: boolean;
  mustKill: boolean;
  stats: ResolvedBuild['baseStats'];
  /** The weapon's own amount of each physical type, each combined type (COMBINED_ADDS order) and each base element. */
  physical: number[];
  combined: number[];
  elemental: number[];
  /** Constants of build.ts chancesOf, critMultiplierOf and firingOf. */
  flat: { critChance: number; critDamage: number; statusChance: number; fireRateMult: number };
  critBase: number;
  /** The flat crit damage at the least the base's stacks count. */
  leastCritFlat: number;
  comboSteps: number;
  multishotFloor: number;
  statusTypesGiven: number | null;
  /** Status types every build has: the weapon's physical types and what the player says others add. */
  statusTypesSure: number;
  /** The combined types and guaranteed procs of the weapon itself, as Mirror.marks. */
  marks: number;
  innate: BaseElement[];
  baseForced: Forced[];
  /** pairedTypes by the hierarchy's elements (typesOf). */
  pairings: Map<number, Int8Array>;
}

/** What stands for an amount that rounding alone can make: far above any rounding error, far below any damage or round that counts. */
const CRUMB = 1e-9;

/** Eclipse and its like (build.ts finalFactorOf), which multiply all of the base damage but what Condition Overload adds. */
const finalMultiplierOf = (resolved: ResolvedBuild): number => lookup(resolved.bonusTotals, 'damageMultiplier') ?? 1;

/** What the weapon without mods may not have, each with the reason given for it: the ceiling does not follow these. */
const BASE_RULES: [string, (resolved: ResolvedBuild) => unknown][] = [
  ['a spectral Incarnon form', (r) => r.incarnonFormActive && r.weapon.incarnonFormSpectral],
  ['a shell-by-shell reload', (r) => shellReload(r.weapon.name, r.baseStats.reloadTime, r.baseStats.magazineSize)],
  ['a per-status effect outside the mods', (r) => r.usesStatusTypes],
  ['a timed, ammo or reload buff', (r) => r.timedBuff ?? (r.ammo.buffs.length || r.ammo.multipliers.length > (r.ammo.perShot < 1 ? 1 : 0) || r.reloadBuffSeconds.length)],
  ['procs from an arcane', (r) => r.debilitateChance || r.encumberChance || r.scourgeProcs || r.cryogenicStacks || r.archonContinuity || r.archonVitality],
  ['a damage rule that is not followed', (r) => r.procDamage || r.nonCritBonus || r.windUp || Object.keys(r.elementMultipliers).length || Object.keys(r.impactProcs).length],
  ['an explosion that ignores multishot', (r) => r.singleExplosion],
  ['a sniper combo', (r) => r.sniperComboMultiplier !== 1],
  ['a thrown attack', (r) => r.mode?.trigger === 'Thrown'],
  ['Tau damage', (r) => r.baseStats.tau + (r.baseStats.bind ?? 0) + (r.baseStats.marrow ?? 0) + (r.baseStats.rend ?? 0) > 0 || r.bonusTotals['element:tau']],
  ['a final multiplier below 1', (r) => finalMultiplierOf(r) < 1],
  ['a reload shorter than its delay', (r) => r.baseStats.reloadTime < (r.baseStats.reloadDelay ?? 0)],
];

/** Why the weapon or the target is not covered, before anything is resolved. */
function uncoveredTarget(snapshot: Snapshot, plan: CeilingPlan, scaled: ScaledEnemy): string | null {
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

/** The weapon without mods; `why` the ceiling does not cover this search, or null when it does. */
function bareWeapon(snapshot: Snapshot, plan: CeilingPlan, scaled: ScaledEnemy): { ends?: BaseEnds; why: string | null } {
  const early = uncoveredTarget(snapshot, plan, scaled);
  if (early) return { why: early };
  let base: ReturnType<typeof baseEnds>;
  try {
    base = baseEnds(snapshot, { ...plan.base, riven: undefined, rivenSlot: undefined, weapon: plan.weapon, mods: [] });
  } catch {
    return { why: 'the base does not resolve' };
  }
  const { ends } = base;
  if (!ends) return base;
  const resolved = ends.most;
  const rule = BASE_RULES.find(([, holds]) => Boolean(holds(resolved)));
  if (rule) return { why: rule[0] };
  // An element only the mods' place in the hierarchy can hold (build.ts combineElements), from something that is not a mod.
  if (Object.values(resolved.elementBonuses).some((amount) => amount !== 0)) return { why: 'an element bonus outside the mods' };
  const key = Object.keys(resolved.bonusTotals).find((name) => !POOL_INDEX.has(name) && !BASE_CONSTANTS.has(name) && isRead(name) && !READ_BUT_INERT.has(name));
  return { ends, why: key === undefined ? null : `the weapon's own ${key}` };
}

/** Why the ceiling does not cover this search, or null when it does. */
export const uncovered = (snapshot: Snapshot, plan: CeilingPlan, scaled: ScaledEnemy): string | null => bareWeapon(snapshot, plan, scaled).why;

/** One slot order's ceiling and its trigger, or null when the ceiling does not follow the set. */
export interface OrderCeiling {
  most: PullCeiling;
  firing: Scalars['firing'];
  /** It may hurt the enemies beside the target. */
  spreads: boolean;
  /** The longest its trigger can stay silent between two magazines; null where more than its damage types spreads (Frame.baseSpreads). */
  idleMost: number | null;
  /** Every build of it kills, or nobody asked (CeilingPlan.mustKill). */
  kills: boolean;
}

/** The ceilings of a set's slot orders for runs of at most `allowed` seconds, for the tests. */
export function orderCeilings(snapshot: Snapshot, plan: CeilingPlan, scaled: ScaledEnemy): ((orders: readonly BuildMod[][], exilus: BuildMod | null, allowed: number) => OrderCeiling[] | null) | null {
  const { ends, why } = bareWeapon(snapshot, plan, scaled);
  if (!ends || why !== null) return null;
  if (plan.mustKill && !bareBaseKills(snapshot, ends.least, scaled, plan.attenuation)) return null;
  const frame = frameOf(snapshot, plan, scaled, ends);
  return (orders, exilus, allowed) => ceilingsOf(frame, orders, exilus, allowed);
}

/** The ceiling for one search against one target, or null when it is not covered. */
export function makeLeafCeiling(snapshot: Snapshot, plan: CeilingPlan, scaled: ScaledEnemy): LeafCeiling | null {
  const ceilings = orderCeilings(snapshot, plan, scaled);
  const kills = killsIn(plan.kills);
  const { targets = 1 } = plan;
  const secondsOf = (one: OrderCeiling, limit: number): number => {
    if (!one.kills) return 0;
    // damage.ts groupClear: with nothing spread every enemy of the group takes a whole kill, else at least the first does.
    const work = one.spreads ? 1 : targets;
    const seconds = work * fewestSeconds(one, kills, limit / work);
    // What it can spread is only worth asking for an order this lets through.
    return targets > 1 && one.spreads && seconds < limit ? Math.max(seconds, fewestGroupSeconds(one, { kills, targets, limit })) : seconds;
  };
  return ceilings && ((orders, exilus, limit) => ceilings(orders, exilus, limit)?.map((one) => secondsOf(one, limit)) ?? null);
}

/** What is asked of one fight of a slot order's run of at most `seconds` (leaf-ceiling-fights.ts); null when nothing is proven for the order. */
type FightsOf = (order: readonly BuildMod[], exilus: BuildMod | null, seconds: number) => OrderFights | null;

/** The fights of slot orders, on their own for the tests; null when the ceiling does not cover the search. */
export function orderFights(snapshot: Snapshot, plan: CeilingPlan, scaled: ScaledEnemy): FightsOf | null {
  const { ends, why } = bareWeapon(snapshot, plan, scaled);
  if (!ends || why !== null) return null;
  const frame = frameOf(snapshot, plan, scaled, ends);
  return (order, exilus, seconds) => {
    const mirrors = mirrorsOf(frame, order, exilus);
    if (!mirrors) return null;
    const sums = sumPools(frame, mirrors);
    const scalars = scalarsOf(frame, mirrors, sums, seconds);
    if (!scalars) return null;
    const damage = damageOf(frame, mirrors, sums, noDamage());
    const ceilingAt = (allowed: number, mostPulls: number): FightCeiling => {
      const ticking: TickingStatus[] = [];
      return { most: caseCeiling(frame, { ...scalars, allowed, mostPulls, windows: new Map() }, { ...damage, ticking }), ticking };
    };
    return { firing: scalars.firing, idleMost: idleMostOf(frame, mirrors, sums.lows, scalars.firing), ceilingAt };
  };
}

/** Whether the run of kills of one slot order is proven to take more than `seconds`, by one of its fights. */
export type FightLimit = (order: readonly BuildMod[], exilus: BuildMod | null, seconds: number) => boolean;

/** The fight limit for one search against one target, in the seconds of its kills (time to kill, kills a minute); null when it is not covered. */
export function makeFightLimit(snapshot: Snapshot, plan: Omit<CeilingPlan, 'targets' | 'mustKill'>, scaled: ScaledEnemy): FightLimit | null {
  const fightsOf = orderFights(snapshot, plan, scaled);
  const kills = killsIn(plan.kills);
  return fightsOf && ((order, exilus, seconds) => {
    if (!Number.isFinite(seconds) || seconds <= 0) return false;
    const fights = fightsOf(order, exilus, seconds);
    return fights !== null && (fewestPullsTooLong(fights, kills, seconds) || fightTooLong(fights, kills, seconds));
  });
}

/** SPREAD_TYPES in the leaf's amounts. */
const SPREADING = SPREAD_TYPES.map(typeIndex);

/** damage.ts killsOf. */
const killsIn = (kills: number): number => Math.min(100, Math.max(1, Math.floor(kills)));

function frameOf(snapshot: Snapshot, plan: CeilingPlan, scaled: ScaledEnemy, { most: resolved, least }: BaseEnds): Frame {
  const stats = resolved.baseStats;
  const context: Frame['context'] = {
    snapshot, resolved, faction: (scaled.enemy.faction ?? '').toLowerCase(),
    overloadTarget: overloadMultiplies(resolved.weapon.name, resolved.mode?.name ?? null, resolved.incarnonFormActive) ? 'directDamage' : 'baseDamage',
  };
  const base = basePools(resolved, context.faction);
  // A Violet shard's Electricity joins the elements as the weapon's own does (build.ts innateElements).
  const violet = shardEffects(plan.base.shards, resolved.weapon.category).electricity * DAMAGE_TYPES.reduce((sum, type) => sum + (lookup(stats, type) ?? 0), 0);
  const elemental = BASE_ELEMENTS.map((element) => (lookup(stats, element) ?? 0) + (element === 'electricity' ? violet : 0));
  const given = plan.base.conditions?.statusTypes;
  const flatOf = (key: string, none: number): number => lookup(resolved.bonusTotals, key) ?? none;
  // The ticks of an extra hit's status are its own (leaf-ceiling-case.ts moreOfExtras).
  const baseForced = resolved.forcedProcs.map((proc) => ({ type: typeIndex(proc.type), chance: proc.chance, crit: proc.requiresCrit, extraHit: proc.extraHit }));
  const combined = COMBINED_ADDS.map((type) => lookup(stats, type) ?? 0);
  let marks = 0;
  combined.forEach((amount, index) => { if (amount > 0 || base[P[`element:${COMBINED_ADDS[index]}`]] > 0) marks |= 1 << index; });
  for (const { type } of [...baseForced, ...resolved.extraHits.map((extra) => ({ type: typeIndex(extra.type) }))]) marks |= 1 << (COMBINED_ADDS.length + type);
  // build.ts addRivenSource gives the riven the mods' place among the sources: it is one more mod of every build.
  const riven = plan.base.riven && hasRivenSlot(resolved.weapon) ? rivenMod(rivenEffects(snapshot, resolved.weapon, plan.base.riven).effects) : null;
  return {
    ...targetOf(snapshot, resolved, scaled, plan.kills),
    snapshot, context, base, stats, baseForced, combined, marks, elemental,
    baseLow: basePools(least, context.faction),
    baseSpreads: spreadsByItself(resolved),
    mustKill: plan.mustKill ?? false,
    leastCritFlat: lookup(least.bonusTotals, 'critDamageFlat') ?? 0,
    mirrors: new Map(),
    riven: riven && mirrorOf({ ...context, pieces: 0 }, riven, undefined),
    rivenSlot: plan.base.rivenSlot ?? Infinity,
    physical: PHYSICAL_TYPES.map((type) => lookup(stats, type) ?? 0),
    flat: { critChance: flatOf('critChanceFlat', 0), critDamage: flatOf('critDamageFlat', 0), statusChance: flatOf('statusChanceFlat', 0), fireRateMult: flatOf('fireRateMult', 1) },
    // build.ts critMultiplierOf: the base is rounded unless the build turns the rounding off.
    critBase: plan.base.quantize === false ? stats.critMultiplier : quantizeCritBase(stats.critMultiplier),
    comboSteps: Math.max(0, resolved.comboMultiplier - 1),
    multishotFloor: attackTrigger(resolved) === 'Held' ? 0 : Math.min(1, stats.multishot),
    statusTypesGiven: given === undefined ? null : Math.max(1, Number(given)),
    statusTypesSure: PHYSICAL_TYPES.filter((type) => (lookup(stats, type) ?? 0) > 0).length + extraStatusTypesOf(resolved.from),
    innate: BASE_ELEMENTS.filter((_, index) => elemental[index] > 0),
    pairings: new Map(),
  };
}

/** The pools of the weapon without mods. */
function basePools(resolved: ResolvedBuild, faction: string): Float64Array {
  const base = new Float64Array(POOLS.length);
  for (const [key, value] of Object.entries(resolved.bonusTotals)) {
    const pool = POOL_INDEX.get(key);
    if (pool !== undefined) base[pool] += value;
  }
  base[P.faction] += (lookup(resolved.factionBonus, faction) ?? 0) + (lookup(resolved.factionBonus, 'all') ?? 0);
  return base;
}

/** The weapon without mods against the target: what the pull ceiling of every order reads (leaf-ceiling-case.ts). */
function targetOf(snapshot: Snapshot, resolved: ResolvedBuild, scaled: ScaledEnemy, kills: number): CaseTarget {
  const profile = hitProfile(resolved, scaled.enemy.faction);
  const hasShield = scaled.pools.some((pool) => pool.category === 'shield');
  const bypass = scaled.enemy.toxinBypassesShields;
  const healthClass = scaled.enemy.healthClass;
  const taken = (type: DamageType, against: string): number => (1 + healthModifier(snapshot, type, against)) * vulnerability(resolved, scaled.enemy, type);
  // Bypassing Toxin and its ticks never touch the shields.
  const shielded = (type: DamageType): boolean => hasShield && !(type === 'toxin' && bypass);
  return {
    resolved, scaled, hasShield, bypass,
    baseTotal: DAMAGE_TYPES.reduce((sum, type) => sum + (lookup(resolved.baseStats, type) ?? 0), 0),
    flatBase: lookup(resolved.bonusTotals, 'baseDamageFlat') ?? 0,
    kills: killsIn(kills),
    onHealth: Float64Array.from(DAMAGE_TYPES, (type) => taken(type, healthClass)),
    onShield: Float64Array.from(DAMAGE_TYPES, (type) => (shielded(type) ? taken(type, healthClass) * shieldTakes(scaled.enemy, type) : 0)),
    onOverguard: Float64Array.from(DAMAGE_TYPES, (type) => taken(type, 'Overguard')),
    tickOnShield: DOTS.map(({ type, tick }) => (shielded(type) ? shieldTakes(scaled.enemy, tick) : 0)),
    hasArmor: scaled.pools.some((pool) => pool.category === 'armor'),
    armor: armorBeforeStatus(scaled.armor, { ...resolved.debuffs, armorBase: scaled.pools.find((pool) => pool.category === 'armor')?.amount }),
    location: profile.location,
    headWeight: profile.headWeight,
    extraHits: resolved.extraHits.map(({ type, share }) => ({ type: typeIndex(type), share: share * (type === 'void' ? profile.bodyPart : 1) })),
    critHeadshot: profile.critHeadshot,
    weakPointCrit: resolved.weakPointCritChance,
  };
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

function bits(mask: number): number {
  let count = 0;
  for (let rest = mask; rest; rest &= rest - 1) count++;
  return count;
}

/** The mods of one slot order as mirrors, in slot order, the riven in its place; null when one is not followed. */
function mirrorsOf(frame: Frame, order: readonly BuildMod[], exilus: BuildMod | null): Mirror[] | null {
  const { snapshot, mirrors } = frame;
  const mods = exilus ? [...order, exilus] : order;
  const setOf = (name: string): string | null | undefined => lookup(snapshot.mods, name)?.set;
  const list: Mirror[] = [];
  for (const { name, rank } of mods) {
    const mod = lookup(snapshot.mods, name);
    if (!mod) return null;
    const pieces = mod.set ? mods.filter((other) => setOf(other.name) === mod.set).length : 0;
    // Nearly every mod of a search has no set and no rank of its own: its name says it all, and no text is built for every slot.
    const key = rank === undefined && !mod.set ? name : `${name}|${String(rank)}|${String(pieces)}`;
    const mirror = mirrors.get(key) ?? mirrorOf({ ...frame.context, pieces }, mod, rank);
    mirrors.set(key, mirror);
    list.push(mirror);
  }
  if (frame.riven) list.splice(Math.max(0, Math.min(frame.rivenSlot, list.length)), 0, frame.riven);
  return list.some((mirror) => mirror.opaque !== null) ? null : list;
}

/** The base elements of a slot order as build.ts pairs them: the mods' in slot order, then the weapon's own. */
function hierarchyOf(frame: Frame, mirrors: Mirror[]): BaseElement[] {
  const hierarchy: BaseElement[] = [];
  for (const { elements } of [...mirrors, { elements: frame.innate }]) for (const element of elements) if (!hierarchy.includes(element)) hierarchy.push(element);
  return hierarchy;
}

function typesOf(frame: Frame, mirrors: Mirror[]): Int8Array {
  const hierarchy = hierarchyOf(frame, mirrors);
  // The elements in their order as one number, a digit of 1 to 4 each.
  const key = hierarchy.reduce((digits, element) => digits * 10 + BASE_ELEMENTS.indexOf(element) + 1, 0);
  const types = frame.pairings.get(key) ?? pairedTypes(hierarchy);
  frame.pairings.set(key, types);
  return types;
}

/**
 * The most status types the build can put on the target (build.ts ownStatusTypes), for the per-status bonuses: the weapon's
 * physical types, each combined type the weapon has or a mod adds outright, a type for every two base elements (rounded
 * up), and each type of a guaranteed proc.
 */
function statusTypesAtMost(frame: Frame, mirrors: Mirror[]): number {
  if (frame.statusTypesGiven !== null) return frame.statusTypesGiven;
  const marks = mirrors.reduce((all, mirror) => all | mirror.marks, frame.marks);
  return Math.max(1, frame.statusTypesSure + Math.ceil(hierarchyOf(frame, mirrors).length / 2) + bits(marks));
}

/** The pools' sums of a set of mods, at the most and at the least. */
interface Sums { pools: Float64Array; lows: Float64Array; /** What of the largest base damage sum is per-status bonuses (Mirror.overload). */ overload: number }

function sumPools(frame: Frame, mirrors: Mirror[]): Sums {
  const statusTypes = statusTypesAtMost(frame, mirrors);
  const pools = frame.base.slice();
  const lows = frame.baseLow.slice();
  let overload = 0;
  for (const mirror of mirrors) {
    overload += mirror.overload.plain + statusTypes * mirror.overload.perType;
    for (const pool of mirror.touched) {
      pools[pool] += mirror.plain[pool] + statusTypes * mirror.perType[pool];
      lows[pool] += mirror.low[pool];
    }
  }
  return { pools, lows, overload };
}

/** build.ts moddedDamage, chancesOf, critMultiplierOf and firingOf, each at the pools' largest sums; null when the reload has no answer. */
function scalarsOf(frame: Frame, mirrors: Mirror[], { pools, lows, overload }: Sums, allowed: number): Scalars | null {
  const { stats, flat, snapshot } = frame;
  // At -100% reload speed or below the reload time is no longer a time (dot.ts pullsBy takes it as 0).
  if (1 + pools[P.reloadSpeed] <= 0 || 1 + lows[P.reloadSpeed] <= 0) return null;
  // A faction factor below 0 would make the ticks, which take it twice, positive again.
  if (1 + lows[P.faction] < 0) return null;
  // Condition Overload over a base damage below 0 can turn the final factor negative, and a second negative would make damage of it.
  const finalMultiplier = finalMultiplierOf(frame.resolved);
  if (finalMultiplier !== 1 && (1 + lows[P.directDamage] < 0 || 1 + lows[P.statusDamage] < 0)) return null;
  // Of a first shot or a slam, above 0 and on all of the damage.
  const allDamage = finalMultiplier * (1 + pools[P.attackDamage]);
  // Tau that some builds of the order have and others do not would pair in some only (addTau).
  if (pools[P['element:tau']] > 0 && lows[P['element:tau']] <= 0) return null;
  const delay = stats.reloadDelay ?? 0;
  const setBonus = (set: string): number => tableValue(snapshot, set, mirrors.filter((mirror) => mirror.set === set).length + framePiecesOf(snapshot, frame.resolved.from, frame.resolved.weapon, set));
  return {
    firing: {
      fireRate: mirrors.some((mirror) => mirror.lock) ? stats.fireRate : Math.max(0.05, stats.fireRate * (1 + pools[P.fireRate]) * flat.fireRateMult),
      // An Incarnon form's charges ignore magazine mods (build.ts firingOf). At exactly half a round the build's own sum, in its slot order, can round up where this one would not.
      magazineSize: Math.max(1, frame.resolved.incarnonFormActive ? stats.magazineSize : Math.round(stats.magazineSize * (1 + pools[P.magazine]) + pools[P.magazineFlat] + CRUMB)),
      reloadTime: delay + (stats.reloadTime - delay) / (1 + pools[P.reloadSpeed]),
      ammo: frame.resolved.ammo,
      spoolSeconds: 0,
      startPhase: 0,
    },
    seedBonus: Math.max(0, 1 + pools[P.baseDamage]) * allDamage,
    flatSeedBonus: Math.max(0, 1 + pools[P.baseDamage] - overload) * allDamage,
    directBonus: Math.max(0, 1 + pools[P.directDamage]),
    multishot: mirrors.some((mirror) => mirror.multishotLock) ? stats.multishot : Math.max(frame.multishotFloor, stats.multishot * (1 + pools[P.multishot])),
    critChance: Math.max(0, stats.critChance * (1 + pools[P.critChance] + setBonus('Gladiator Set') * frame.comboSteps) + flat.critChance),
    critMultiplier: Math.max(0, frame.critBase * (1 + pools[P.critDamage]) + flat.critDamage),
    statusChance: Math.max(0, stats.statusChance * (1 + pools[P.statusChance]) + flat.statusChance),
    duration: 1 + Math.max(-0.9, pools[P.statusDuration]),
    allowed,
    statusDamage: Math.max(0, 1 + pools[P.statusDamage]),
    faction: Math.max(0, 1 + pools[P.faction]),
    tierBonus: setBonus('Vigilante Set'),
    punctureCap: 5 + Math.ceil(Math.max(0, pools[P.punctureStacks]) - 1e-9),
    forced: [...frame.baseForced, ...mirrors.flatMap((mirror) => mirror.forced)],
    windows: new Map(),
    pools,
  };
}

/** The damage of a slot order by type, before the damage bonus, at the pools' `sums`, into `amounts` (all 0 before): `types` says what each base element ends up as. */
function amountsInto(amounts: Float64Array, frame: Frame, sums: Float64Array, types: Int8Array): void {
  PHYSICAL_AT.forEach(({ pool, at }, index) => {
    // At exactly -100% the build's own sum, in its slot order, can be a rounding crumb above 0 where this one is not, and any amount counts as a type (1 a pellet against armour).
    const factor = 1 + sums[pool];
    amounts[at] = factor > -CRUMB ? frame.physical[index] * Math.max(CRUMB, factor) : 0;
  });
  COMBINED_AT.forEach(({ pool, at }, index) => { amounts[at] = frame.combined[index] + frame.baseTotal * Math.max(0, sums[pool]); });
  // An element no mod adds has a sum of 0 and keeps the weapon's own amount.
  types.forEach((type, element) => { if (type >= 0) amounts[type] += frame.elemental[element] + frame.baseTotal * Math.max(0, sums[P.heat + element]); });
}

/**
 * build.ts addInnateCombined and pairTau: the Tau of the mods, into the damage of a slot order (amountsInto). Without a physical
 * mod it stays Tau. With one it joins the type of the first as Bind, Marrow or Rend, and takes along what the mods added to that type.
 */
function addTau(frame: Frame, mirrors: Mirror[], { pools, lows }: Pick<Sums, 'pools' | 'lows'>, { typed, least }: CaseDamage): void {
  if (pools[P['element:tau']] <= 0) return;
  const most = frame.baseTotal * pools[P['element:tau']];
  const low = frame.baseTotal * lows[P['element:tau']];
  const lead = mirrors.flatMap(({ leads }) => leads).find((type) => frame.physical[type] > 0);
  if (lead === undefined) {
    typed[typeIndex('tau')] = most;
    least[typeIndex('tau')] = low;
    return;
  }
  const type = PHYSICAL_TYPES[lead];
  const from = typeIndex(type);
  const into = typeIndex(TAU_COMBINATIONS[type]);
  const movedMost = frame.physical[lead] * pools[P[`physicalMod:${type}`]];
  const movedLeast = frame.physical[lead] * lows[P[`physicalMod:${type}`]];
  typed[into] = most + Math.min(typed[from], movedMost);
  least[into] = low + Math.min(least[from], movedLeast);
  // Never quite 0: where all of it moves, the build's own subtraction can leave a rounding crumb, which counts as a type.
  typed[from] = Math.max(CRUMB * typed[from], typed[from] - movedLeast);
  least[from] = Math.max(0, least[from] - movedMost);
}

/** The damage of a slot order by type, its Tau paired, at the most and at the least, written over what `damage` held. */
function damageOf(frame: Frame, mirrors: Mirror[], { pools, lows }: Pick<Sums, 'pools' | 'lows'>, damage: CaseDamage): CaseDamage {
  const types = typesOf(frame, mirrors);
  amountsInto(damage.typed.fill(0), frame, pools, types);
  amountsInto(damage.least.fill(0), frame, lows, types);
  addTau(frame, mirrors, { pools, lows }, damage);
  return damage;
}

/** What killsAtLeast reads of an order. */
function leastOf(frame: Frame, mirrors: Mirror[], most: Scalars, { lows, amounts }: Pick<LeastOfOrder, 'lows' | 'amounts'>): LeastOfOrder {
  const { stats } = frame;
  return {
    lows, amounts,
    multishot: mirrors.some((mirror) => mirror.multishotLock) ? stats.multishot : Math.max(frame.multishotFloor, stats.multishot * (1 + lows[P.multishot])),
    critMultiplier: frame.critBase * (1 + lows[P.critDamage]) + frame.leastCritFlat,
    // hit.ts: 5% a stack of Puncture, and the head's own.
    mostCritChance: most.critChance + 0.05 * most.punctureCap + Math.max(0, frame.weakPointCrit),
  };
}

/** The slowest reload and the longest spool-up of a set: at the least reload speed, and of the largest magazine at the lowest fire rate. */
function idleMostOf({ stats, flat, resolved }: Frame, mirrors: Mirror[], lows: Float64Array, { magazineSize }: Scalars['firing']): number {
  const delay = stats.reloadDelay ?? 0;
  const slowest = mirrors.some((mirror) => mirror.lock) ? stats.fireRate : Math.max(0.05, stats.fireRate * (1 + lows[P.fireRate]) * flat.fireRateMult);
  return delay + (stats.reloadTime - delay) / (1 + lows[P.reloadSpeed]) + spoolSeconds(resolved.weapon.name, magazineSize, slowest);
}

function ceilingsOf(frame: Frame, orders: readonly BuildMod[][], exilus: BuildMod | null, allowed: number): OrderCeiling[] | null {
  if (!Number.isFinite(allowed) || allowed <= 0) return null;
  const first = mirrorsOf(frame, orders[0], exilus);
  if (!first) return null;
  // The orders of a set hold the same mods: only what their elements and their Tau pair with differs.
  const sums = sumPools(frame, first);
  const { lows } = sums;
  const scalars = scalarsOf(frame, first, sums, allowed);
  if (!scalars) return null;
  const idleMost = frame.baseSpreads ? null : idleMostOf(frame, first, lows, scalars.firing);
  // One pair of lists for all orders: what is made of an order below keeps numbers only.
  const damage = noDamage();
  return orders.map((order, index) => {
    const mirrors = index === 0 ? first : mirrorsOf(frame, order, exilus) ?? first;
    const { typed, least } = damageOf(frame, mirrors, sums, damage);
    const spreads = frame.baseSpreads || SPREADING.some((type) => typed[type] > 0 || scalars.forced.some((proc) => proc.type === type));
    return { most: caseCeiling(frame, scalars, { typed, least }), firing: scalars.firing, spreads, idleMost, kills: !frame.mustKill || killsAtLeast(frame, leastOf(frame, first, scalars, { lows, amounts: least })) };
  });
}
