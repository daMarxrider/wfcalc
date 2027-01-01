/**
 * The pull ceiling of one slot order (leaf-ceiling.ts): the most one trigger pull of it can deal, in the shape run-bound.ts
 * takes (#407). The order fixes which damage types the build deals; every other number is the largest it can be, whatever
 * its conditions and stacks are.
 *
 * This mirrors damage.ts withStatusCaps, typeDamage and shotDamage, hit.ts profileOf and dot.ts computeDot and has to
 * follow them. The proof that each number is a ceiling: docs/performance_research.md, appendix C.
 */
import type { ResolvedBuild } from './build.ts';
import type { ScaledEnemy } from './enemy.ts';
import { armorDamageReduction } from './enemy.ts';
import { armorAfterStatus, dotTicks, pullsBy, TICK_COEFFICIENT, viralMultiplier } from './dot.ts';
import { critTierAverage } from './hit.ts';
import type { PullCeiling, TickingStatus } from './run-bound.ts';
import { WHOLE_WINDOWS } from './damage.ts';
import { P, typeIndex, type Forced } from './leaf-ceiling-mirror.ts';
import { BASE_ELEMENTS, DAMAGE_TYPES, type DamageType } from '../types.ts';

/** Status procs that deal damage over time, with the damage type of their ticks (dot.ts). `timing`: statuses of one class tick over the same seconds (damage.ts DOT_TIMING). */
export const DOTS: { type: DamageType; tick: DamageType; merged: boolean; blast: boolean; timing: number }[] = [
  { type: 'slash', tick: 'true', merged: false, blast: false, timing: 1 }, { type: 'heat', tick: 'heat', merged: true, blast: false, timing: 1 },
  { type: 'toxin', tick: 'toxin', merged: false, blast: false, timing: 1 }, { type: 'electricity', tick: 'electricity', merged: false, blast: false, timing: 0 },
  { type: 'gas', tick: 'gas', merged: true, blast: false, timing: 0 }, { type: 'blast', tick: 'blast', merged: false, blast: true, timing: 2 },
];

/** What every build of a search shares: the weapon without mods and the target. */
export interface CaseTarget {
  resolved: ResolvedBuild;
  scaled: ScaledEnemy;
  /** The weapon's own damage of all types: what an element mod's share is taken of (build.ts moddedDamage). */
  baseTotal: number;
  /** Flat base damage (Incarnon perks), which build.ts spreadFlatBase spreads over the types of the finished build. */
  flatBase: number;
  kills: number;
  /** Per damage type: what a point of it deals on health, shields and Overguard, before armour and statuses. */
  onHealth: Float64Array;
  onShield: Float64Array;
  onOverguard: Float64Array;
  /** Per DOTS entry: the share of a tick the shields take. */
  tickOnShield: number[];
  hasArmor: boolean;
  /** The armour left before Corrosive and Heat (dot.ts armorBeforeStatus). Once per search: effectiveArmor given a new object per order made whole searches 5% slower. */
  armor: number;
  hasShield: boolean;
  bypass: boolean;
  /** hit.ts profileOf: the location multiplier, the head's share of it, and what a head shot does to crits. */
  location: number;
  headWeight: number;
  critHeadshot: boolean;
  weakPointCrit: number;
  /** The extra hits (dot.ts extraHitDamage): their type and their share of each hit, Void's with the body part's second time. No mod changes them. */
  extraHits: { type: number; share: number }[];
}

/** The numbers of a set of mods that do not depend on the slot order: each the largest the build can have. */
export interface Scalars {
  /** The damage bonus a status tick starts from. */
  seedBonus: number;
  /** The same for the damage of evolutions, which an adding per-status bonus leaves out. */
  flatSeedBonus: number;
  /** What only the hit takes on top: a multiplying per-status bonus. */
  directBonus: number;
  multishot: number;
  critChance: number;
  critMultiplier: number;
  statusChance: number;
  statusDamage: number;
  faction: number;
  tierBonus: number;
  punctureCap: number;
  duration: number;
  allowed: number;
  forced: Forced[];
  firing: Parameters<typeof pullsBy>[0];
  /** The most pulls of the one fight asked about (leaf-ceiling-fights.ts): no status window holds more. Absent: a whole run. */
  mostPulls?: number;
  /** The pulls `firing` fits into each status window asked for so far. */
  windows: Map<number, number>;
  /** The pools' largest sums (leaf-ceiling-mirror.ts POOLS). */
  pools: Float64Array;
}

/** A slot order's damage per type before the damage bonus: at the most, and at the least (for the shares of the status rolls). */
export interface CaseDamage { typed: Float64Array; least: Float64Array }
export const noDamage = (): CaseDamage => ({ typed: new Float64Array(DAMAGE_TYPES.length), least: new Float64Array(DAMAGE_TYPES.length) });
/** `ticking`: the list to add each status to by itself, for a question about one fight. */
type Asked = CaseDamage & { ticking?: TickingStatus[] };

const T = {
  puncture: typeIndex('puncture'), cold: typeIndex('cold'), viral: typeIndex('viral'), magnetic: typeIndex('magnetic'),
  corrosive: typeIndex('corrosive'), heat: typeIndex('heat'), toxin: typeIndex('toxin'), tau: typeIndex('tau'),
};

/** Procs per pull at the most, by type. */
interface Procs {
  /** A type's largest share of the status rolls. */
  share(type: number): number;
  /** Its procs per pull: its share of the rolls at `statusChance`, and its guaranteed procs when `crits` of the hits crit. */
  of(type: number, crits: number): number;
}

/** The least damage of all types together, before the damage bonus: each at most half a rounding step below its amount. */
function leastOf(target: CaseTarget, least: Float64Array): number {
  let total = 0;
  for (const amount of least) total += Math.max(0, amount - target.baseTotal / 64);
  return total;
}

/**
 * A type's share of the status rolls is its share of the damage (dot.ts procRates): at most its
 * largest amount over that and the least of every other type, each half a rounding step off
 * (build.ts quantizeDamage rounds each type to the nearest 1/32 of the base damage).
 */
function procsOf(target: CaseTarget, s: Scalars, { typed, least }: CaseDamage): Procs {
  const half = target.baseTotal / 64;
  const leastTotal = leastOf(target, least);
  const share = (type: number): number => {
    if (typed[type] <= 0) return 0;
    const most = typed[type] + half;
    return most / (most + leastTotal - Math.max(0, least[type] - half));
  };
  const forced = (type: number, crits: number): number => {
    let sum = 0;
    for (const proc of s.forced) if (proc.type === type) sum += proc.chance * (proc.crit ? crits : 1);
    return sum;
  };
  return { share, of: (type, crits) => s.multishot * (s.statusChance * share(type) + forced(type, crits)) };
}

/** The most stacks of a status that lasts `life` seconds: the procs of the pulls that fit in it, a full magazine first. */
function stacksOf(s: Scalars, perPull: number, life: number, cap: number): number {
  if (perPull <= 0) return 0;
  let pulls = s.windows.get(life);
  if (pulls === undefined) {
    pulls = Math.min(s.mostPulls ?? Infinity, pullsBy(s.firing, s.allowed < WHOLE_WINDOWS ? Math.min(s.allowed, life) : life));
    s.windows.set(life, pulls);
  }
  return Math.min(cap, perPull * pulls);
}

/** damage.ts withStatusCaps: each Tau stack on the target adds 10% to the status chance of everything else, the procs of Tau itself counted without it. */
function withTau(target: CaseTarget, s: Scalars, damage: CaseDamage): Scalars {
  if (damage.typed[T.tau] <= 0 && !s.forced.some((proc) => proc.type === T.tau)) return s;
  const stacks = stacksOf(s, procsOf(target, s, damage).of(T.tau, 1), 8 * s.duration, 10);
  return { ...s, statusChance: s.statusChance * (1 + 0.1 * stacks) };
}

/** What the statuses at their caps make of the build's numbers (damage.ts withStatusCaps). */
interface Raised { critChance: number; critMultiplier: number; crits: number; viral: number; magnetic: number; taken: number }
/** And the crit factor of a hit on average, and of a hit that did crit (hit.ts profileOf). */
interface Crit { average: number; onCrit: number }

/**
 * damage.ts withStatusCaps: every status the build's procs can cause at the most stacks a run of
 * `allowed` seconds reaches. Puncture and Cold raise crit chance and crit damage (Cold at its most,
 * +1.0), Viral and Magnetic amplify, Corrosive and Heat strip armour.
 */
function statusCaps(target: CaseTarget, s: Scalars, procs: Procs): Raised {
  const { duration } = s;
  const stacks = (perPull: number, life: number, cap: number): number => stacksOf(s, perPull, life, cap);
  const critChance = s.critChance + 0.05 * stacks(procs.of(T.puncture, 1), 10 * duration, s.punctureCap);
  const critMultiplier = s.critMultiplier + (procs.of(T.cold, 1) > 0 ? 1 : 0);
  // The share of hits that crit, for the procs only a crit causes.
  const headChance = Math.max(0, critChance + target.weakPointCrit);
  const crits = Math.min(1, target.headWeight * headChance + (1 - target.headWeight) * Math.max(0, critChance));
  const given = target.resolved.debuffs as Record<string, number | undefined>;
  const most = (type: number, seconds: number, cap: number, already: number | undefined): number => Math.max(stacks(procs.of(type, crits), seconds * duration, cap), already ?? 0);
  const heatStrip = Math.max(0.5 * (1 - Math.exp(-stacks(procs.of(T.heat, crits), 6 * duration, Infinity))), given.heatStrip ?? 0);
  const armor = armorAfterStatus(target.armor, most(T.corrosive, 8, 10 + target.resolved.corrosiveCapBonus, given.corrosiveStacks), heatStrip);
  return {
    critChance, critMultiplier, crits,
    viral: viralMultiplier(most(T.viral, 6, 10, given.viralStacks)),
    magnetic: viralMultiplier(most(T.magnetic, 6, 10, given.magneticStacks)),
    taken: target.hasArmor ? 1 - armorDamageReduction(armor) : 1,
  };
}

/** hit.ts profileOf: the average crit factor of a hit, and that of a hit that did crit, over the head and body shares. */
function critOf(target: CaseTarget, s: Scalars, raised: Raised): Crit {
  const tiers = (chance: number, head: boolean): Crit => {
    // A crit below 1x counts as 1x: never less than the real factor.
    const perTier = Math.max(0, head && target.critHeadshot ? 2 * raised.critMultiplier - 1 : raised.critMultiplier - 1);
    const p = Math.min(1, chance);
    const average = critTierAverage(chance, s.tierBonus, perTier);
    return { average, onCrit: p > 0 ? (average - (1 - p)) / p : 1 + perTier * (1 + s.tierBonus) };
  };
  const head = tiers(Math.max(0, raised.critChance + target.weakPointCrit), true);
  const body = tiers(Math.max(0, raised.critChance), false);
  const average = target.headWeight * head.average + (1 - target.headWeight) * body.average;
  return { average, onCrit: Math.max(average, target.headWeight * head.onCrit + (1 - target.headWeight) * body.onCrit) };
}

/** The most damage of a hit before crits, the location and the faction (build.ts projectileTotal): what an extra hit is a share of. */
function wholeHit(target: CaseTarget, s: Scalars, typed: Float64Array): number {
  const half = target.baseTotal / 64;
  let sum = 0;
  for (const amount of typed) if (amount > 0) sum += amount + half;
  return (sum * s.seedBonus + target.flatBase * s.flatSeedBonus) * s.directBonus;
}

/** damage.ts typeDamage and shotDamage: the most one pull's hits deal on each layer. */
function directCeiling(target: CaseTarget, s: Scalars, { typed, least: lowest }: CaseDamage, raised: Raised & Crit): PullCeiling['direct'] {
  // Each type rounds to the nearest 1/32 of the base (build.ts quantizeDamage): half a step more at most.
  const half = target.baseTotal / 64;
  let health = 0;
  let shield = 0;
  let overguard = 0;
  let types = 0;
  const best = { health: 0, shield: 0, overguard: 0 };
  for (let type = 0; type < typed.length; type++) {
    if (typed[type] <= 0) continue;
    const raw = typed[type] + half;
    types++;
    health += raw * target.onHealth[type];
    shield += raw * target.onShield[type];
    overguard += raw * target.onOverguard[type];
    best.health = Math.max(best.health, target.onHealth[type]);
    best.shield = Math.max(best.shield, target.onShield[type]);
    best.overguard = Math.max(best.overguard, target.onOverguard[type]);
  }
  // Flat base damage is spread in proportion to the types, so a point of it does their mean: at most what the best one does,
  // and at most what all types do at their most over all damage at its least.
  const flat = target.flatBase * s.flatSeedBonus * s.directBonus;
  const damageBonus = s.seedBonus * s.directBonus;
  const total = leastOf(target, lowest);
  const withFlat = (sum: number, one: number): number => sum * damageBonus + (flat > 0 ? flat * Math.min(one, sum / total) : 0);
  const pellets = raised.average * s.multishot * s.faction;
  const perPull = target.location * pellets;
  // With armour each type deals at least 1 a pellet (damage.ts typeDamage).
  const least = target.hasArmor ? pellets : 0;
  // An extra hit adds to the hit's damage of its type, with the faction bonus once more.
  const extra = { health: 0, shield: 0, overguard: 0, toxin: 0 };
  for (const { type, share } of target.extraHits) {
    const raw = share * wholeHit(target, s, typed) * s.faction;
    // Two of one type count two of the least damage: one too many, never too few.
    if (typed[type] <= 0) types++;
    extra.health += raw * target.onHealth[type];
    extra.shield += raw * target.onShield[type];
    extra.overguard += raw * target.onOverguard[type];
    if (type === T.toxin) extra.toxin += raw * target.onHealth[type];
  }
  const toxin = (typed[T.toxin] > 0 ? withFlat((typed[T.toxin] + half) * target.onHealth[T.toxin], target.onHealth[T.toxin]) : 0) + extra.toxin;
  return {
    health: (withFlat(health, best.health) + extra.health) * perPull * raised.taken * raised.viral + types * least,
    shield: target.hasShield ? (withFlat(shield, best.shield) + extra.shield) * perPull * raised.magnetic : 0,
    overguard: (withFlat(overguard, best.overguard) + extra.overguard) * perPull * target.resolved.overguardDamageMultiplier * raised.magnetic,
    bypass: target.bypass && toxin > 0 ? toxin * perPull * raised.taken * raised.viral + least : 0,
  };
}

/** A type's guaranteed procs per pull: those of every hit, and those of the hits that crit. */
function forcedOf(s: Scalars, type: number, crits: number): { always: number; onCrits: number } {
  let always = 0;
  let onCrits = 0;
  for (const proc of s.forced) {
    if (proc.type !== type) continue;
    if (proc.crit) onCrits += s.multishot * proc.chance * crits;
    else always += s.multishot * proc.chance;
  }
  return { always, onCrits };
}

/** dot.ts procWorth: how much more than a tick of the weapon's own the guaranteed procs of the extra hits deal per pull, before the crit and the tick's own factors. */
function moreOfExtras(target: CaseTarget, s: Scalars, type: number, { typed, seed }: { typed: Float64Array; seed: number }): number {
  let more = 0;
  for (const proc of s.forced) if (proc.type === type && proc.extraHit !== undefined) more += s.multishot * proc.chance * (proc.extraHit * wholeHit(target, s, typed) * s.faction * s.faction - seed);
  return more;
}

interface OnLayers { health: number; shield: number }
/** What some statuses' procs of one pull deal by layer: the guaranteed ones, the status rolls with each type at its largest share, and all rolls on the type that does most. */
interface TickSum { sure: OnLayers; rolled: OnLayers; best: OnLayers }
const noTicks = (): TickSum => ({ sure: { health: 0, shield: 0 }, rolled: { health: 0, shield: 0 }, best: { health: 0, shield: 0 } });

/** The status rolls: each type at its largest share, and never more than all of them on the type they do most on. */
function partOf(some: TickSum[]): OnLayers {
  const sure = { health: 0, shield: 0 };
  const rolled = { health: 0, shield: 0 };
  const best = { health: 0, shield: 0 };
  for (const one of some) {
    sure.health += one.sure.health;
    sure.shield += one.sure.shield;
    rolled.health += one.rolled.health;
    rolled.shield += one.rolled.shield;
    best.health = Math.max(best.health, one.best.health);
    best.shield = Math.max(best.shield, one.best.shield);
  }
  return { health: sure.health + Math.min(best.health, rolled.health), shield: sure.shield + Math.min(best.shield, rolled.shield) };
}

/** Of each DOTS entry, looked up once: the damage type of the status and of its tick, and the pool of its element's bonus (null: no base element). */
const DOTS_AT = DOTS.map(({ type, tick }) => {
  const element = (BASE_ELEMENTS as readonly string[]).indexOf(type);
  return { at: typeIndex(type), tickAt: typeIndex(tick), pool: element >= 0 ? P.heat + element : null };
});

/**
 * dot.ts computeDot: the most one pull's procs deal over their ticks, by the layer the ticks land
 * on, and Heat apart as damage per second of the fight (run-bound.ts). `spread`: what of it reaches the enemies around the target.
 */
function dotCeiling(target: CaseTarget, s: Scalars, { typed, procs, ticking }: Asked & { procs: Procs }, raised: Raised & Crit): Pick<PullCeiling, 'dot' | 'parts' | 'heatPerSecond' | 'heatSeconds' | 'spread'> {
  const { duration, multishot } = s;
  const seed = (target.baseTotal * s.seedBonus + target.flatBase * s.flatSeedBonus) * s.faction;
  const ticks = dotTicks(duration);
  const heat = { health: 0, shield: 0 };
  // By timing class (damage.ts DOT_TIMING): statuses that tick at other times can land on other layers (run-bound.ts `parts`).
  const classes = [noTicks(), noTicks(), noTicks()];
  // Of the first class, Electricity and Gas, also what ticks in one second.
  const second = noTicks();
  let blastProcs = 0;
  DOTS.forEach(({ type, tick, merged, blast, timing }, index) => {
    const { at, tickAt, pool } = DOTS_AT[index];
    const whole = typed[at] > 0 ? multishot * s.statusChance : 0;
    const natural = whole * procs.share(at);
    const { always, onCrits } = forcedOf(s, at, raised.crits);
    if (whole + always + onCrits <= 0) return;
    const scale = TICK_COEFFICIENT[type] * Math.max(0, 1 + (pool === null ? 0 : s.pools[pool])) * s.statusDamage * s.faction
      * (type === 'toxin' ? 1 + target.resolved.toxinStatusDamageBonus : 1);
    const raw = (seed + (merged || blast ? 0 : 1)) * scale;
    const toShield = target.location * (tick === 'true' ? 1 : target.onHealth[tickAt]);
    const toHealth = toShield * (tick === 'true' ? 1 : raised.taken) * raised.viral;
    const onShield = toShield * target.tickOnShield[index] * raised.magnetic;
    // One tick of a proc: its own, and the merged tick's +1 (at most twice a tick's worth).
    const oneTick = (crit: number): number => crit * raw + (merged ? 2 * scale : 0);
    const more = raised.average * scale * moreOfExtras(target, s, at, { typed, seed });
    const each = (natural + always) * oneTick(raised.average) + onCrits * oneTick(raised.onCrit) + more;
    const count = blast ? 1 : ticks;
    ticking?.push({ type, ticks: count, health: each * toHealth, shield: each * onShield });
    if (type === 'heat') {
      // Per second of the fight.
      heat.health = each * toHealth;
      heat.shield = each * onShield;
      return;
    }
    // A merged tick adds one +1 a tick while a stack is up: at most 6 x duration a proc (dot.ts dotEntry `plusOne`).
    const extra = merged ? 6 * duration * scale : 0;
    const add = (into: TickSum, ofProc: (crit: number) => number, perProc: number): void => {
      const each = ofProc(raised.average);
      const sure = always * each + onCrits * ofProc(raised.onCrit) + more * perProc;
      into.sure.health += sure * toHealth;
      into.sure.shield += sure * onShield;
      into.rolled.health += natural * each * toHealth;
      into.rolled.shield += natural * each * onShield;
      into.best.health = Math.max(into.best.health, whole * each * toHealth);
      into.best.shield = Math.max(into.best.shield, whole * each * onShield);
    };
    add(classes[timing], (crit) => crit * raw * count + extra, count);
    if (timing === 0) add(second, oneTick, 1);
    if (blast) blastProcs = natural + always + onCrits;
  });
  // One layer for the ticks (no shields, or Toxin passes them): the classes cannot split.
  const split = target.hasShield && !(target.bypass && (typed[T.toxin] > 0 || target.extraHits.some((extra) => extra.type === T.toxin)));
  const parts = split ? classes.map((one) => partOf([one])) : [partOf(classes)];
  const dot = parts.reduce((sum, part) => ({ health: sum.health + part.health, shield: sum.shield + part.shield }), { health: 0, shield: 0 });
  // The Blast class counts a proc at its 30%.
  const spread = { chain: partOf([classes[0]]).health, tick: partOf([second]).health, burst: 10 * partOf([classes[2]]).health, blastProcs, fuse: 1.5 * duration };
  return { dot, parts, heatPerSecond: heat, heatSeconds: ticks, spread };
}

/** The pull ceiling of one slot order: every status its damage types can cause at its cap, every other number at its most. */
export function caseCeiling(target: CaseTarget, own: Scalars, damage: Asked): PullCeiling {
  const s = withTau(target, own, damage);
  const procs = procsOf(target, s, damage);
  const caps = statusCaps(target, s, procs);
  const raised = { ...caps, ...critOf(target, s, caps) };
  return {
    pools: { overguard: target.scaled.overguard, shield: target.scaled.shield, health: target.scaled.health },
    direct: directCeiling(target, s, damage, raised),
    ...dotCeiling(target, s, { ...damage, procs }, raised),
  };
}
