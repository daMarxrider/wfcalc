/**
 * The mods of a build as the leaf ceiling sees them (leaf-ceiling.ts): for each mod the most and the least it can add to
 * each bonus pool of build.ts, whatever its conditions and stacks are. A mod with an effect that is not followed here is
 * opaque, and a build that holds one gets no answer.
 *
 * This mirrors build.ts collectEffect, scaledEffectValue and routeEffect and has to follow them.
 */
import { firstShotShare, isSlam, NIRA_SET, type ResolvedBuild } from './build.ts';
import { modAmmoEffects } from './ammo.ts';
import { isMovementEffect } from './frame-stats.ts';
import { BASE_ELEMENTS, DAMAGE_TYPES, PHYSICAL_TYPES, type BaseElement, type DamageType, type Effect, type ModData, type Snapshot } from '../types.ts';
import { lookup } from '../lookup.ts';
import { modFitter } from '../data.ts';

/** Bonus pools of build.ts the ceiling follows, each summed over the mods. */
export const POOLS = [
  'baseDamage', 'directDamage', 'multishot', 'critChance', 'critDamage', 'statusChance', 'fireRate', 'magazine', 'reloadSpeed',
  'statusDuration', 'statusDamage', 'faction', 'attackDamage', 'magazineFlat', 'punctureStacks', 'impact', 'puncture', 'slash', 'heat', 'cold', 'electricity', 'toxin',
  'element:blast', 'element:corrosive', 'element:gas', 'element:magnetic', 'element:radiation', 'element:viral', 'element:true', 'element:void',
  'element:tau', 'physicalMod:impact', 'physicalMod:puncture', 'physicalMod:slash',
] as const;
export type Pool = (typeof POOLS)[number];
export const POOL_INDEX = new Map<string, number>(POOLS.map((pool, index) => [pool, index]));
export const P = Object.fromEntries(POOLS.map((pool, index) => [pool, index])) as Record<Pool, number>;

/**
 * Every pool key build.ts reads (bonus(...) and byTarget.get(...)). A mod effect on a key that is
 * read but not followed here makes the mod opaque; a key that is never read changes no number.
 * tests/leaf-ceiling-mirror.test.ts checks this list against the source of build.ts.
 */
export const KEYS_READ = [
  'ammoEfficiency', 'attackDamage', 'baseDamage', 'baseDamageFlat', 'blastRadius', 'blastRadiusFlat', 'bodyshotMultiplier', 'critChance', 'critChanceFlat', 'critDamage',
  'critDamageFlat', 'cryogenic', 'damageMultiplier', 'debilitate', 'directDamage', 'doughty', 'duplicateChance', 'element:', 'encumber', 'enervateResets',
  'exodiaForce', 'fireRate', 'fireRateLock', 'fireRateMult', 'headshotMultiplier', 'headshotMultiplierMult', 'heavyAttackSpeed', 'impactProc:', 'influence',
  'influenceSeconds', 'irradiate', 'maduraiPhysical', 'magazine', 'magazineFlat', 'multishot', 'multishotLock', 'nonCritDamage', 'overguardDamage', 'overguardDamageMult', 'overloadAdd',
  'overloadDirect', 'physicalMod:', 'platedRound', 'procDamage', 'punchThrough', 'punctureStacks', 'reloadSpeed', 'residualZone', 'residualZoneSeconds',
  'scourge', 'statusChance', 'statusChanceFlat', 'statusDamage', 'statusDuration', 'vulnerability:', 'weakPointCritChance', 'weakPointDamage', 'weakPointOverride',
] as const;
/** Keys that are read but change nothing a run's time depends on (the mission room, display). */
export const READ_BUT_INERT = new Set(['blastRadius', 'blastRadiusFlat', 'punchThrough', 'exodiaForce', 'influence', 'influenceSeconds', 'irradiate', 'residualZone', 'residualZoneSeconds']);
/** Conditional effects are followed on these pools only: at their cap they raise damage and nothing else. */
export const CONDITIONAL_POOLS = new Set<string>(['baseDamage', 'directDamage', 'multishot', 'critChance', 'critDamage', 'statusChance', 'statusDamage', 'faction', 'attackDamage']);
/** Pools only a hit on the head reads (hit.ts profileOf gives the head a share of 0 on a body hit). */
const HEAD_ONLY = new Set(['weakPointDamage', 'weakPointCritChance', 'headshotMultiplier']);
export const COMBINED_ADDS = ['blast', 'corrosive', 'gas', 'magnetic', 'radiation', 'viral', 'true', 'void'] as const;
const TYPE_INDEX = new Map<DamageType, number>(DAMAGE_TYPES.map((type, index) => [type, index]));
export const typeIndex = (type: DamageType): number => TYPE_INDEX.get(type) ?? 0;
/** The pool and the damage type of each physical type and each combined type (COMBINED_ADDS), looked up once. */
export const PHYSICAL_AT = PHYSICAL_TYPES.map((type) => ({ pool: P[type], at: typeIndex(type) }));
export const COMBINED_AT = COMBINED_ADDS.map((type) => ({ pool: P[`element:${type}`], at: typeIndex(type) }));

/** One mod as the pools see it: the most each pool can get from it, whatever else is in the build. */
export interface Mirror {
  /** Why the ceiling cannot follow this mod; null when it can. */
  opaque: string | null;
  /** Per pool: what the mod adds for sure (may be negative) plus its conditional effects at their caps. */
  plain: Float64Array;
  /** Per pool: what it adds per status type on the target (never negative). */
  perType: Float64Array;
  /** What of its base damage is a per-status bonus: the damage of evolutions does not take it (build.ts moddedDamage). */
  overload: { plain: number; perType: number };
  /** Per pool: the least it adds (a bonus without its set, a malus with it; conditional bonuses off). */
  low: Float64Array;
  /** Base elements it adds, in effect order: the elemental hierarchy's input. */
  elements: BaseElement[];
  /** Physical types it adds to (PHYSICAL_TYPES indices), in effect order: the first of a build that the weapon has is what Tau pairs with. */
  leads: number[];
  forced: Forced[];
  /** The fire rate, or the multishot, stays the weapon's own. */
  lock: boolean;
  multishotLock: boolean;
  set: string | null;
  /** The pools it touches, and the status types it can add as bits (combined types it adds outright, guaranteed procs, TAU_MARK). */
  touched: number[];
  marks: number;
}

/** Mirror.marks: Tau, or what it pairs into. Above the bits of the combined types and the guaranteed procs. */
const TAU_MARK = 1 << 30;

export interface Forced { type: number; chance: number; crit: boolean }

/** The set bonus tables build.ts reads by name (setValue), and their largest value at up to `pieces` pieces. */
export function tableValue(snapshot: Snapshot, set: string, pieces: number): number {
  const bonus = lookup(snapshot.setBonuses, set);
  if (bonus?.kind !== 'table' || !bonus.table || pieces < 1) return 0;
  let best = 0;
  for (const [threshold, value] of Object.entries(bonus.table)) if (Number(threshold) <= pieces) best = Math.max(best, value);
  return best;
}

/** The largest factor an amplify set can put on one of the mod's effects with up to `pieces` pieces (build.ts amplifyFor). */
function amplifyMost(snapshot: Snapshot, mod: ModData, target: string, pieces: number): number {
  const bonus = mod.set ? lookup(snapshot.setBonuses, mod.set) : undefined;
  if (bonus?.kind !== 'amplify') return 0;
  let best = 0;
  for (const [threshold, targets] of Object.entries(bonus.amplify ?? {})) {
    if (Number(threshold) > pieces) continue;
    best = Math.max(best, lookup(targets, mod.name) ?? lookup(targets, `target:${target}`) ?? lookup(targets, '*') ?? 0);
  }
  return best;
}

export const isRead = (key: string): boolean => (KEYS_READ as readonly string[]).some((read) => (read.endsWith(':') ? key.startsWith(read) : key === read));

export interface MirrorContext { snapshot: Snapshot; resolved: ResolvedBuild; overloadTarget: 'directDamage' | 'baseDamage'; /** How many of the mod's set the build holds. */ pieces: number; faction: string }

/**
 * A trigger without reload or spool-up (melee) fires its fire rate times the seconds from any point of the magazine, so stacks
 * may move the fire rate during a run: docs/performance_research.md, appendix C 7.15.
 */
const neverIdle = ({ baseStats, reloadTime, spoolSeconds }: ResolvedBuild): boolean => baseStats.reloadTime === 0 && !baseStats.reloadDelay && reloadTime === 0 && spoolSeconds === 0;

/** Why a mod is not followed, whatever its effects are. */
function unfollowedMod(mod: ModData, rank: number | undefined, resolved: ResolvedBuild): string | null {
  if (mod.name === 'Necrophagic Vigor') return 'its bonus depends on the frame';
  // build.ts ignores it (checkModFits), and what it would do is no limit then. A riven has no class to fit by.
  if (!mod.isRiven && !modFitter(resolved.weapon, resolved.from.incarnon)(mod)) return 'it does not fit the weapon';
  if (mod.set === NIRA_SET && isSlam(resolved.mode)) return 'its set raises the slam damage';
  return modAmmoEffects(mod.name, rank ?? mod.maxRank, mod.maxRank).length ? 'it changes the ammo' : null;
}

/** build.ts collectEffect and routeEffect for one mod, as bounds. */
export function mirrorOf(context: MirrorContext, mod: ModData, rank: number | undefined): Mirror {
  const { snapshot, resolved } = context;
  const mirror: Mirror = { opaque: null, plain: new Float64Array(POOLS.length), perType: new Float64Array(POOLS.length), overload: { plain: 0, perType: 0 }, low: new Float64Array(POOLS.length), elements: [], leads: [], forced: [], lock: false, multishotLock: false, set: mod.set ?? null, touched: [], marks: 0 };
  const refuse = (why: string): void => { mirror.opaque ??= `${mod.name}: ${why}`; };
  const unfollowed = unfollowedMod(mod, rank, resolved);
  if (unfollowed) refuse(unfollowed);
  // build.ts rankScale.
  const rankFraction = rank === undefined || mod.maxRank <= 0 ? 1 : Math.max(0, Math.min(1, (rank + 1) / (mod.maxRank + 1)));
  const noIdle = neverIdle(resolved);
  for (const effect of mod.effects) {
    if (isMovementEffect(effect)) continue;
    const amplified = 1 + amplifyMost(snapshot, mod, effect.target, context.pieces);
    const before = { plain: mirror.plain[P.baseDamage], perType: mirror.perType[P.baseDamage] };
    const why = addEffect(mirror, effect, routeOf(context, effect), { value: effect.value * rankFraction * scaleOf(resolved, effect), amplified, noIdle });
    if (why) refuse(why);
    if (!isOverload(effect)) continue;
    mirror.overload.plain += mirror.plain[P.baseDamage] - before.plain;
    mirror.overload.perType += mirror.perType[P.baseDamage] - before.perType;
  }
  for (let pool = 0; pool < POOLS.length; pool++) if (mirror.plain[pool] !== 0 || mirror.perType[pool] !== 0 || mirror.low[pool] !== 0) mirror.touched.push(pool);
  COMBINED_ADDS.forEach((type, index) => { if (mirror.plain[P[`element:${type}`]] > 0) mirror.marks |= 1 << index; });
  for (const proc of mirror.forced) mirror.marks |= 1 << (COMBINED_ADDS.length + proc.type);
  if (mirror.plain[P['element:tau']] > 0) mirror.marks |= TAU_MARK;
  return mirror;
}

/** The riven of the build as a mod: no rank, no set, no drain; nothing but its name and effects is read here. */
export function rivenMod(effects: Effect[]): ModData {
  return {
    id: 'Riven', name: 'Riven', category: 'Riven Mod', classes: [], polarity: null, rarity: 'Riven', baseDrain: 0, maxRank: 0, description: '', effects, cardImage: null, partial: false,
    outOfScopeLines: [], incompatible: [], set: null, upgradeTypes: [], isAugment: false, isRiven: true, conclave: false,
  };
}

const isOverload = (effect: Effect): boolean => Boolean(effect.perStatusType) || Boolean(effect.overloadBucket);

/** build.ts scaledEffectValue without the rank and the stacks: the combo steps, a bow's double, what an overload bonus, an explosion's bonus or a first shot's counts for. */
function scaleOf(resolved: ResolvedBuild, effect: Effect): number {
  const combo = effect.scalesWithCombo ? Math.max(0, resolved.comboMultiplier - 1) : 1;
  const bow = effect.doublesForBows && /bow/i.test(resolved.weapon.type) ? 2 : 1;
  const explosion = effect.explosionOnly ? 1 - resolved.directShare : 1;
  const first = effect.condition === 'firstShot' ? firstShotShare(resolved.baseStats) : 1;
  return combo * bow * explosion * first * (isOverload(effect) ? resolved.overloadScale : 1);
}

/** `amplified`: the most a set multiplies the value by. `noIdle`: neverIdle. */
interface Amount { value: number; amplified: number; noIdle: boolean }

/** One effect into the mirror, where routeOf sends it; the reason when it is not followed. */
function addEffect(mirror: Mirror, effect: Effect, routed: Routed, { value, amplified, noIdle }: Amount): string | null {
  const conditional = Boolean(effect.condition);
  switch (routed.kind) {
    case 'inert': return null;
    case 'opaque': return `"${effect.raw}" is not followed`;
    case 'lock':
    case 'multishotLock':
      if (conditional) return 'a conditional lock';
      mirror[routed.kind] = true;
      return null;
    case 'forced':
      if (conditional || value < 0) return 'a conditional guaranteed proc';
      mirror.forced.push({ type: typeIndex(routed.type), chance: value * amplified, crit: /critical|crit/i.test(effect.raw) });
      return null;
    case 'element':
      if (conditional || effect.perStatusType || value <= 0) return 'a conditional or negative element';
      mirror.elements.push(routed.element);
      mirror.plain[P[routed.element]] += value * amplified;
      mirror.low[P[routed.element]] += value;
      return null;
    default: {
      const least = mirror.low[routed.pool];
      const why = addToPool(mirror, effect, routed.pool, { value, amplified, noIdle });
      // Counted towards the most only: the least stays what it was.
      if (routed.mostOnly) mirror.low[routed.pool] = Math.min(least, mirror.low[routed.pool]);
      return why ?? notePhysicalMod(mirror, effect, routed.pool, { value, amplified, noIdle });
    }
  }
}

/** build.ts notePhysicalMod: what a mod adds to a physical type is also the share of it that Tau can take along (leaf-ceiling.ts addTau). */
function notePhysicalMod(mirror: Mirror, effect: Effect, pool: number, amount: Amount): string | null {
  const type = pool - P.impact;
  if (type < 0 || type >= PHYSICAL_TYPES.length || amount.value <= 0) return null;
  if (effect.perStatusType) return 'a physical bonus per status type';
  mirror.leads.push(type);
  return addToPool(mirror, effect, P[`physicalMod:${PHYSICAL_TYPES[type]}`], amount);
}

/** An effect on a bonus pool: the most it adds into `plain` (or `perType`), the least into `low`. */
function addToPool(mirror: Mirror, effect: Effect, pool: number, { value, amplified, noIdle }: Amount): string | null {
  if (!effect.condition) {
    if (effect.perStatusType) return addPerType(mirror, pool, value * amplified);
    // Always on. A set can only make it larger in size: a bonus counts amplified, a malus plain.
    mirror.plain[pool] += value > 0 ? value * amplified : value;
    mirror.low[pool] += value > 0 ? value : value * amplified;
    return null;
  }
  if (/\bonReload(Empty)?\b/.test(effect.condition)) return 'an on-reload effect prices the run twice';
  if (!CONDITIONAL_POOLS.has(POOLS[pool]) && !(noIdle && pool === P.fireRate)) return `"${effect.raw}" is conditional on a pool that is not followed with stacks`;
  // Anywhere from no stacks to the cap: a bonus may be full, a malus may be off.
  const most = value * Math.max(1, effect.maxStacks ?? 1) * amplified;
  if (effect.perStatusType) return addPerType(mirror, pool, most);
  if (most > 0) mirror.plain[pool] += most;
  else mirror.low[pool] += most;
  return null;
}

/** Per status type on the target: the count is the build's own, so a malus cannot be bounded from above here. */
function addPerType(mirror: Mirror, pool: number, most: number): string | null {
  if (most < 0) return 'a negative per-status effect';
  mirror.perType[pool] += most;
  return null;
}

/** Where an effect goes: a followed pool, an element of the hierarchy, a guaranteed proc, a lock on the fire rate or the multishot; nowhere a run's time reads (inert); or somewhere that is not followed (opaque). */
type Routed = { kind: 'pool'; pool: number; mostOnly?: boolean } | { kind: 'element'; element: BaseElement } | { kind: 'forced'; type: DamageType } | { kind: 'lock' | 'multishotLock' | 'inert' | 'opaque' };
const INERT: Routed = { kind: 'inert' };
const OPAQUE: Routed = { kind: 'opaque' };

/** Targets with one answer whatever the effect: heavy attacks are not covered (uncovered: the base may not set one), so their bonuses never apply. */
const ROUTES: Record<string, Routed> = { heavyAttackDamage: INERT, heavyAttackSpeed: INERT, ammoBuff: OPAQUE, ammoEfficiencyMult: OPAQUE };
/** And for a plain additive effect. */
const ROUTES_ADDED: Record<string, Routed> = { impactProc: OPAQUE, fireRateLock: { kind: 'lock' }, multishotLock: { kind: 'multishotLock' }, blastRadius: INERT };

/** And for one with a flat amount: base damage is added before the pools multiply it, rounds after. */
const ROUTES_FLAT: Record<string, Routed> = { baseDamage: OPAQUE, magazine: { kind: 'pool', pool: P.magazineFlat } };

const fixedRoute = ({ resolved }: MirrorContext, target: string): Routed | undefined => (HEAD_ONLY.has(target) && resolved.hitZone !== 'head' ? INERT : lookup(ROUTES_ADDED, target));

/** build.ts ATTACK_ONLY: the bonuses of a throw, of a magazine's first shot and of a slam. */
function attackDamageRoute({ resolved }: MirrorContext, target: string): Routed | undefined {
  const pool: Routed = { kind: 'pool', pool: P.attackDamage };
  if (target === 'throwDamage') return resolved.mode?.trigger === 'Thrown' ? OPAQUE : INERT;
  if (target === 'firstShotDamage') return resolved.incarnonFormActive ? INERT : pool;
  if (target === 'slamAttackDamage') return isSlam(resolved.mode) ? pool : INERT;
  return undefined;
}

/** build.ts routeEffect for one effect. */
function routeOf(context: MirrorContext, effect: Effect): Routed {
  if (effect.timed || effect.form || effect.base || effect.critChanceBelow !== undefined || effect.ammoBuff) return OPAQUE;
  const fixed = attackDamageRoute(context, effect.target) ?? lookup(ROUTES, effect.target);
  if (fixed) return fixed;
  if (effect.op !== 'add') return effect.op === 'flat' && !isRead(`${effect.target}Flat`) ? INERT : OPAQUE;
  if (isOverload(effect) && (effect.target === 'directDamage' || effect.target === 'baseDamage')) return { kind: 'pool', pool: P[context.overloadTarget] };
  // build.ts keeps a faction effect under the name it has and damage.ts factionMultiplierOf reads the target's own name and "all".
  if (effect.target === 'factionDamage' && effect.faction && !effect.perStatusType) return routeFaction(effect, effect.faction === context.faction || (effect.faction as string) === 'all');
  return routeAdded(context, effect);
}

/**
 * An effect on the damage against one faction. Against any other target it does nothing. A malus
 * (only a riven has one) is followed like a bonus; a conditional one is not.
 */
function routeFaction(effect: Effect, own: boolean): Routed {
  if (!own) return INERT;
  return effect.value < 0 && effect.condition ? OPAQUE : { kind: 'pool', pool: P.faction };
}

/** routeOf for a plain additive effect. */
function routeAdded(context: MirrorContext, effect: Effect): Routed {
  const { element, target } = effect;
  if (target === 'element' && element) return routeElement(element);
  const fixed = fixedRoute(context, target);
  if (fixed) return fixed;
  const flat = effect.flat ? lookup(ROUTES_FLAT, target) : undefined;
  if (flat) return flat;
  if (target === 'forcedProc' && element) return { kind: 'forced', type: element };
  // A faction effect per status type (routeOf sends the others to routeFaction).
  if (target === 'factionDamage' && effect.faction) return effect.value >= 0 ? { kind: 'pool', pool: P.faction, mostOnly: true } : OPAQUE;
  const pool = POOL_INDEX.get(target);
  if (pool !== undefined && pool <= P.punctureStacks && target !== 'faction') return { kind: 'pool', pool };
  return isRead(target) && !READ_BUT_INERT.has(target) ? OPAQUE : INERT;
}

/** A damage type a mod adds: a base element joins the hierarchy, a physical or combined type has a pool of its own. */
function routeElement(element: DamageType): Routed {
  if ((BASE_ELEMENTS as readonly string[]).includes(element)) return { kind: 'element', element: element as BaseElement };
  const pool = POOL_INDEX.get((PHYSICAL_TYPES as readonly string[]).includes(element) ? element : `element:${element}`);
  return pool === undefined ? OPAQUE : { kind: 'pool', pool };
}
