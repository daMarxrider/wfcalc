/**
 * Damage over time from weapon status effects.
 *
 * From wiki.warframe.com/w/Damage_over_Time and Damage/Calculation:
 *
 *   tick = (seed + 1) × C × M
 *
 *   seed = the modded damage of that type from the hit (total damage for Bleed)
 *   C    = 0.35 for Slash, 0.5 for Heat / Electricity / Toxin / Gas
 *   M    = status damage bonuses × faction damage, applied a second time
 *          × the critical multiplier of the hit that applied it (wiki: "DoT Damage Scaling")
 *
 * Tick counts over the effect's duration (one per second, so Status Duration adds ticks):
 *
 *   | type        | ticks | notes                                               |
 *   | Slash       | 6     | True damage: ignores armour, still hits shields     |
 *   | Heat        | 6     | all stacks tick together, one +1 per tick           |
 *   | Toxin       | 6     | bypasses shields where applicable                   |
 *   | Electricity | 6     | first tick at once                                  |
 *   | Gas         | 6     | first tick at once; at most 10 stacks, merged tick  |
 *   | Blast       | 1     | detonation at 2s, not a real DoT                    |
 *
 * Procs arrive at `statusChance × multishot × damageShare` per trigger pull, and each
 * proc is an independent instance, so the steady-state DoT is
 * `procsPerSecond × tickDamage × ticks`.
 */
import { type DamageType, type EnemyData, type Snapshot } from '../types.ts';
import type { ForcedProc, ResolvedBuild } from './build.ts';
import { EIDOLON_ATTENUATION } from './attenuation.ts';
import { armorDamageReduction, type ScaledEnemy } from './enemy.ts';
import { hitProfile, type HitProfile } from './hit.ts';
import { lookup } from '../lookup.ts';
import { exceeds, isPositive } from '../numbers.ts';

/** Damage types that produce a damage-over-time effect from weapon hits. */
export const DOT_TYPES = ['slash', 'heat', 'toxin', 'electricity', 'gas', 'blast'] as const;

/** Tick coefficient per type (wiki: C). */
export const TICK_COEFFICIENT: Record<string, number> = {
  slash: 0.35,
  heat: 0.5,
  toxin: 0.5,
  electricity: 0.5,
  gas: 0.5,
  blast: 0.3,
};

/** Number of ticks per proc. */
export const TICK_COUNT: Record<string, number> = {
  slash: 6,
  heat: 6,
  toxin: 6,
  electricity: 6,
  gas: 6,
  blast: 1,
};

/** Ticks per proc at a Status Duration scale: one per second of the stretched duration (wiki: Damage over Time). */
export const dotTicks = (durationScale: number): number => Math.max(1, Math.floor(6 * durationScale + 1e-9));

/** Gas stacks on a target (wiki: Damage over Time); a new one replaces the oldest. */
export const GAS_CAP = 10;

/** Stacks that merge into one tick, so the +1 of the tick formula counts once per tick, not per stack. */
export const MERGED_TICKS = new Set(['heat', 'gas']);

/** Bleed is True damage: it ignores armour and health-type modifiers. */
/** Share of a hit of `type` an enemy's shields take: 0 for types they ignore, less their own damage reduction. */
export function shieldTakes(enemy: Pick<EnemyData, 'shieldDamageReduction' | 'shieldIgnores'>, type: DamageType): number {
  return enemy.shieldIgnores?.includes(type) ? 0 : 1 - (enemy.shieldDamageReduction ?? 0);
}

export const TICK_DAMAGE_TYPE: Record<string, DamageType> = {
  slash: 'true',
  heat: 'heat',
  toxin: 'toxin',
  electricity: 'electricity',
  gas: 'gas',
  blast: 'blast',
};

export interface DotEntry {
  /** Damage type that procced. */
  type: DamageType;
  /** Procs per second at the build's fire rate. */
  procsPerSecond: number;
  /** Damage of one tick after enemy modifiers. */
  tickDamage: number;
  /** Ticks per proc. */
  ticks: number;
  /** Damage per second contributed by this status. */
  dps: number;
  /** The same ticks against shields (no armour or Viral; Magnetic comes on top in damage.ts dotRates). */
  shieldDps: number;
  /** Total damage of one proc. */
  damagePerProc: number;
}

export const healthModifier = (snapshot: Snapshot, type: DamageType, healthType: string): number =>
  (lookup(snapshot.modifiers, type)?.[healthType] ?? 0) / 100;

/** How much more damage of a type the target takes for the debuffs on it; Eidolons take no notice (wiki: Magus Accelerant). */
export function vulnerability({ vulnerable }: Pick<ResolvedBuild, 'vulnerable'>, enemy: Pick<EnemyData, 'name'>, type: DamageType): number {
  const more = lookup(vulnerable, type) ?? 0;
  return more > 0 && !EIDOLON_ATTENUATION.test(enemy.name) ? 1 + more : 1;
}

export interface DotContext {
  /** Viral stacks on the target: +100% damage to health at 1 stack, +25% each more. */
  viralStacks?: number;
  /** Magnetic stacks: the same amplification on damage to shields and Overguard (simulate.ts). */
  magneticStacks?: number;
  /** Corrosive stacks: 26% armour reduction, then 6% more each, capped at 80%. */
  corrosiveStacks?: number;
  /** Heat's armour strip, 0..0.5; multiplicative with Corrosive and the other strips (wiki: Heat). */
  heatStrip?: number;
  /**
   * Fraction of armour removed by percentage strips, 0..1. Ability strips and Corrosive
   * Projection auras are **additive**: the wiki's own example is Terrify (60%) plus one
   * Corrosive Projection (18%) leaving 22% of the armour, not 33%.
   */
  armorStrip?: number;
  /** Armour points drained from the current value (Polarize). */
  armorStripFlat?: number;
  /**
   * Armour points removed from the enemy's *base* armour (Shattering Impact, 6 per hit at max
   * rank). Base armour scales with level, so it is multiplied by the same factor the enemy's
   * armour was scaled by.
   */
  armorStripBaseFlat?: number;
  /** The enemy's level-1 armour, needed to scale a base-armour reduction. */
  armorBase?: number;
}

/** Damage-to-health multiplier from Viral stacks (wiki: 100%, then +25% up to 325%). */
export function viralMultiplier(stacks: number): number {
  if (stacks <= 0) return 1;
  const bonus = Math.min(3.25, 1 + 0.25 * (stacks - 1));
  return 1 + bonus;
}

/** Armour multiplier after Corrosive stacks (wiki: 26%, then 6% each, capped at 80%). */
export function corrosiveArmorMultiplier(stacks: number): number {
  if (stacks <= 0) return 1;
  // 80% at the usual 10 stacks; Emerald shards allow more, up to all of it at 14 (wiki).
  const strip = Math.min(1, 0.26 + 0.06 * (stacks - 1));
  return 1 - strip;
}

/**
 * Armour after everything but the statuses. The percentage strips count from the full armour (wiki
 * Armor: "a percentage of the maximum value"), so points drained by Polarize come off on top of them.
 */
export function armorBeforeStatus(armor: number, context: DotContext): number {
  // Shattering Impact works on base armour, which is the level-1 value the enemy scaled from,
  // so its removal grows with the same factor the armour did.
  const scale = context.armorBase && context.armorBase > 0 ? armor / context.armorBase : 1;
  const fromBase = (context.armorStripBaseFlat ?? 0) * scale;
  // Less base armour is less total armour (wiki, Flat Value From Base Armor), so the full armour
  // the percentages count from is the one after Shattering Impact.
  const full = Math.max(0, armor - fromBase);
  const fraction = Math.max(0, Math.min(1, context.armorStrip ?? 0));
  return Math.max(0, full * (1 - fraction) - (context.armorStripFlat ?? 0));
}

/** `before` (armorBeforeStatus) after Corrosive procs and Heat's strip. */
export function armorAfterStatus(before: number, corrosiveStacks: number, heatStrip: number): number {
  const heat = Math.max(0, Math.min(0.5, heatStrip));
  return Math.max(0, before * corrosiveArmorMultiplier(corrosiveStacks) * (1 - heat));
}

/** Effective armour after Corrosive procs. */
export function effectiveArmor(armor: number, context: DotContext): number {
  return armorAfterStatus(armorBeforeStatus(armor, context), context.corrosiveStacks ?? 0, context.heatStrip ?? 0);
}

/** The base statuses each combined status is made of (wiki: Elemental Damage). */
export const COMBINED_PARTS: Partial<Record<DamageType, [DamageType, DamageType]>> = {
  viral: ['cold', 'toxin'],
  corrosive: ['electricity', 'toxin'],
  magnetic: ['cold', 'electricity'],
  gas: ['heat', 'toxin'],
  blast: ['heat', 'cold'],
  radiation: ['heat', 'electricity'],
};
/** Seconds one stack of a combined status lasts, before Status Duration (wiki: Status Effect). */
export const COMBINED_DURATION: Partial<Record<DamageType, number>> = { viral: 6, corrosive: 8, magnetic: 6, gas: 6, blast: 1.5, radiation: 12 };

/** Below this mean the chance is added up from 10 on: 1 - (nearly 1) would leave rounding noise, 0 or not by luck. */
const RARE_TEN = 0.5;

/** Chance that a Poisson count with this mean is 10 or more: a proc landing on 10+ stacks. */
export function atLeastTen(mean: number): number {
  if (mean <= 0) return 0;
  let term = Math.exp(-mean);
  let below = term;
  for (let i = 1; i < 10; i++) {
    term *= mean / i;
    below += term;
  }
  if (mean >= RARE_TEN) return Math.max(0, 1 - below);
  let reached = 0;
  for (let i = 10; i < 24; i++) {
    term *= mean / i;
    reached += term;
  }
  return reached;
}

/**
 * Primary Debilitate (wiki): a proc of a combined status on a target that already has 10 of its
 * stacks has `chance` to also inflict one of the two base statuses it is made of (which one is not
 * stated; split evenly). Procs arrive at random, so the share landing on 10+ stacks is P(N >= 10)
 * for N ~ Poisson(rate x duration). Returns the extra base procs per unit of `rateOf`.
 */
export function debilitateRates(chance: number, durationScale: number, rateOf: (type: DamageType) => number): Partial<Record<DamageType, number>> {
  const extra: Partial<Record<DamageType, number>> = {};
  if (chance <= 0) return extra;
  for (const [combined, parts] of Object.entries(COMBINED_PARTS) as [DamageType, [DamageType, DamageType]][]) {
    const rate = rateOf(combined);
    if (rate <= 0) continue;
    const added = (rate * Math.min(1, chance) * atLeastTen(rate * (COMBINED_DURATION[combined] ?? 6) * durationScale)) / 2;
    for (const part of parts) extra[part] = (extra[part] ?? 0) + added;
  }
  return extra;
}

/**
 * Trigger pulls per second over a long fight: a magazine, then a reload. Procs only happen while
 * firing; each proc still counts all its ticks, so DoT already on the target keeps dealing its
 * damage through the reload. Ammo Efficiency stretches a magazine to magazine / cost shots;
 * at cost 0 (Infinite Ammo) the weapon never reloads.
 */
export function sustainedPulls(build: Pick<ResolvedBuild, 'magazineSize' | 'fireRate' | 'reloadTime' | 'ammo'> & { spoolSeconds?: number }): number {
  const fireRate = Math.max(0.01, build.fireRate);
  const cost = build.ammo.cost;
  if (!exceeds(cost, 1e-9)) return fireRate;
  const shots = Math.max(1, build.magazineSize) / cost;
  // Spool-up (traits.ts) restarts with every magazine.
  return shots / (shots / fireRate + Math.max(0, build.reloadTime) + Math.max(0, build.spoolSeconds ?? 0));
}

/** What pullsBy and pullsIntegral read: the magazine, the fire rate, the reload, the spool-up and where the trigger starts. */
type FiringBuild = Pick<ResolvedBuild, 'magazineSize' | 'fireRate' | 'reloadTime' | 'ammo'> & { spoolSeconds?: number; startPhase?: number };

/**
 * Trigger pulls fired in the first `seconds` of a fight, as the simulation fires them: a
 * magazine at the fire rate, then the spool-up and the reload (simulate.ts).
 */
export function pullsBy(build: FiringBuild, seconds: number): number {
  if (!isPositive(seconds)) return 0;
  const cost = build.ammo.cost;
  if (!exceeds(cost, 1e-9) || seconds === Infinity) return seconds * build.fireRate;
  const fireTime = Math.max(1, build.magazineSize) / cost / Math.max(0.01, build.fireRate);
  const cycle = fireTime + Math.max(0, build.spoolSeconds ?? 0) + Math.max(0, build.reloadTime);
  const since = (t: number): number => {
    const cycles = Math.floor(t / cycle);
    return (cycles * fireTime + Math.min(fireTime, t - cycles * cycle)) * build.fireRate;
  };
  // A later kill of a run starts wherever the trigger was: the pulls between that point and now.
  const phase = build.startPhase ?? 0;
  return phase > 0 ? since(phase + seconds) - since(phase) : since(seconds);
}

/**
 * The integral of pullsBy from the fight's start to `seconds` (pull-seconds). pullsBy rises at the
 * fire rate through a magazine and stays flat through the spool-up and the reload, so each cycle
 * integrates in closed form: the steady estimate averages its windows over a step with it, exactly.
 */
export function pullsIntegral(build: FiringBuild, seconds: number): number {
  if (!isPositive(seconds)) return 0;
  const cost = build.ammo.cost;
  if (!exceeds(cost, 1e-9)) return (build.fireRate * seconds * seconds) / 2;
  const fireTime = Math.max(1, build.magazineSize) / cost / Math.max(0.01, build.fireRate);
  const cycle = fireTime + Math.max(0, build.spoolSeconds ?? 0) + Math.max(0, build.reloadTime);
  const since = (t: number): number => {
    const cycles = Math.floor(t / cycle);
    return (cycles * fireTime + Math.min(fireTime, t - cycles * cycle)) * build.fireRate;
  };
  // Pull-seconds from 0 to t: the whole cycles (each starts at k magazines fired), then the part one.
  const area = (t: number): number => {
    const n = Math.floor(t / cycle);
    const left = t - n * cycle;
    const whole = fireTime * cycle * ((n * (n - 1)) / 2) + n * ((fireTime * fireTime) / 2 + fireTime * (cycle - fireTime));
    const part = n * fireTime * left + (left <= fireTime ? (left * left) / 2 : (fireTime * fireTime) / 2 + fireTime * (left - fireTime));
    return (whole + part) * build.fireRate;
  };
  const phase = build.startPhase ?? 0;
  return phase > 0 ? area(phase + seconds) - area(phase) - seconds * since(phase) : area(seconds);
}

/**
 * The firing stretches inside [from, to] (fight seconds): where the trigger delivers pulls, at the
 * fire rate. Pulls only land there, so a mean over the pulls weighs only these (pulledWithin).
 */
export function firingStretches(build: FiringBuild, from: number, to: number): [number, number][] {
  const start = Math.max(0, from);
  if (!(to > start)) return [];
  const cost = build.ammo.cost;
  if (!exceeds(cost, 1e-9)) return [[start, to]];
  const fireTime = Math.max(1, build.magazineSize) / cost / Math.max(0.01, build.fireRate);
  const cycle = fireTime + Math.max(0, build.spoolSeconds ?? 0) + Math.max(0, build.reloadTime);
  const phase = build.startPhase ?? 0;
  const stretches: [number, number][] = [];
  for (let k = Math.floor((start + phase) / cycle); k * cycle - phase < to; k++) {
    const a = Math.max(start, k * cycle - phase);
    const b = Math.min(to, k * cycle - phase + fireTime);
    if (b > a) stretches.push([a, b]);
  }
  return stretches;
}
/**
 * Status procs per second of a damage type, at `pullsPerSecond` trigger pulls: natural ones
 * (status chance x the type's share of the damage, per pellet) and forced ones (Hunter
 * Munitions), whose crit-only kind lands at `critChance`.
 */
/** The chance a forced proc lands: always, or only on a crit. */
const forcedOdds = (proc: { requiresCrit: boolean }, critChance: number): number => (proc.requiresCrit ? critChance : 1);

export function procRates(
  build: Pick<ResolvedBuild, 'damage' | 'statusChance' | 'multishot' | 'forcedProcs'>,
  pullsPerSecond: number,
  critChance: number,
): (type: DamageType) => { natural: number; forced: number } {
  const total = build.damage.projectileTotal || 1;
  const pellets = pullsPerSecond * build.multishot;
  const crit = Math.min(1, Math.max(0, critChance));
  return (type) => {
    // A loop, not reduce: no closure per call on the hot path (#374). Adding 0 for the other types changed nothing.
    let forced = 0;
    for (const proc of build.forcedProcs) if (proc.type === type) forced += pellets * proc.chance * forcedOdds(proc, crit);
    return { natural: pellets * build.statusChance * ((build.damage.perProjectile[type] ?? 0) / total), forced };
  };
}

/**
 * Hits that landed at least one Impact proc, per Impact proc landed (1 at 100% status or less with
 * no forced Impact proc). Wiki (Internal Bleeding): "Proccing impact more than once in a single
 * instance of damage will not allow this mod to proc more than once, nor will it increase the
 * chance of the mod proccing". Above 100% a hit rolls floor(chance) procs and one more at the
 * remainder, each drawing its type by damage share (wiki: Status Effect). `forced` are the chances
 * of the weapon's guaranteed Impact procs: the first shares the hit with the status roll, and what
 * exceeds one a hit is a second damage instance with a roll of its own (Kuva Chakkhurr's explosion).
 * shortcut: the forced chances are summed, as the GPU pre-filter's channels are; exact for one source.
 */
export function impactHitRatio(statusChance: number, share: number, forced: number[] = []): number {
  const chance = Math.max(0, statusChance);
  const whole = Math.floor(chance);
  const forcedProcs = forced.reduce((sum, each) => sum + Math.max(0, each), 0);
  const sameHit = Math.min(1, forcedProcs);
  const none = (1 - sameHit) * Math.pow(1 - share, whole) * (1 - (chance - whole) * share);
  const procs = chance * share + forcedProcs;
  return procs > 0 ? Math.min(1, (1 - none + forcedProcs - sameHit) / procs) : 1;
}

/** Statuses Secondary Encumber picks from, uniformly and independent of the weapon (wiki). */
export const ENCUMBER_TYPES: DamageType[] = ['impact', 'puncture', 'slash', 'heat', 'cold', 'electricity', 'toxin', 'blast', 'corrosive', 'magnetic', 'viral', 'gas', 'radiation'];

/**
 * Procs per second arcanes add on top of `rateOf` (the build's own procs per second):
 *   - Secondary Encumber (wiki): at most one extra random status per trigger pull, with chance
 *     1 - (1 - chance x min(status chance, 1)) ^ pellets.
 *   - Primary Debilitate: see `debilitateRates`, fed by the build's and Encumber's procs.
 *   - Secondary Cryogenic: every Puncture proc puts `cryogenicStacks` Cold stacks on the target.
 *   - Archon Continuity / Vitality (exalted weapons): a Corrosive proc per Toxin proc, a second
 *     Heat proc per Heat proc, arcane ones included (wiki: Secondary Encumber's Toxin counts).
 *   - Internal Bleeding / Hemorrhage / Magnetic Welt: a Slash (Magnetic) proc at `impactProcs` per hit
 *     that landed an Impact proc, one roll however many Impact procs the hit landed (`impactHitRatio`).
 */
type ArcaneProcBuild = Pick<ResolvedBuild, 'statusChance' | 'multishot' | 'statusDurationBonus' | 'debilitateChance' | 'encumberChance' | 'scourgeProcs' | 'cryogenicStacks' | 'archonContinuity' | 'archonVitality'> & Partial<Pick<ResolvedBuild, 'impactProcs' | 'damage' | 'forcedProcs' | 'critChance'>>;
type Rates = Partial<Record<DamageType, number>>;

/**
 * Secondary Encumber: at most one extra random status per trigger pull. Melee Scourge: `scourgeProcs`
 * random statuses per melee hit (one hit a swing), whatever the status chance.
 * shortcut: Scourge's statuses are spread evenly over Encumber's list, as if drawn with repeats.
 */
function addEncumber(extra: Rates, build: ArcaneProcBuild, pullsPerSecond: number): void {
  const encumber = build.encumberChance;
  const perPull = encumber > 0 && build.statusChance > 0
    ? 1 - Math.pow(1 - Math.min(1, encumber) * Math.min(1, build.statusChance), Math.max(1, build.multishot))
    : 0;
  const random = perPull + build.scourgeProcs;
  if (random > 0) for (const type of ENCUMBER_TYPES) extra[type] = (pullsPerSecond * random) / ENCUMBER_TYPES.length;
}

/** Cryogenic's Cold per Puncture proc, and Archon Continuity's Corrosive and Vitality's second Heat. */
function addFollowUps(extra: Rates, build: ArcaneProcBuild, rateOf: (type: DamageType) => number): void {
  if (build.cryogenicStacks > 0) extra.cold = (extra.cold ?? 0) + build.cryogenicStacks * (rateOf('puncture') + (extra.puncture ?? 0));
  // shortcut: Continuity's Corrosive does not feed Debilitate back; second-order, add it if asked.
  if (build.archonContinuity) extra.corrosive = (extra.corrosive ?? 0) + rateOf('toxin') + (extra.toxin ?? 0);
  if (build.archonVitality) extra.heat = (extra.heat ?? 0) + rateOf('heat') + (extra.heat ?? 0);
}

/**
 * Internal Bleeding / Hemorrhage / Magnetic Welt: one roll per hit with an Impact proc, at its chance.
 * build.ts already leaves out the hits where Hunter Munitions-style forced procs land the same type.
 * shortcut: Encumber's and Debilitate's Impact procs each count as a hit of their own; a crit-only
 * forced Impact proc lands at the body-shot crit chance.
 */
function addImpactProcs(extra: Rates, build: ArcaneProcBuild, rateOf: (type: DamageType) => number): void {
  const bodyCrit = Math.min(1, Math.max(0, build.critChance ?? 0));
  const impactShare = build.damage ? (build.damage.perProjectile.impact ?? 0) / (build.damage.projectileTotal || 1) : 0;
  const forcedImpact = (build.forcedProcs ?? []).filter((proc) => proc.type === 'impact').map((proc) => proc.chance * forcedOdds(proc, bodyCrit));
  const impact = rateOf('impact') * impactHitRatio(build.statusChance, impactShare, forcedImpact) + (extra.impact ?? 0);
  for (const [type, chance] of Object.entries(build.impactProcs ?? {}) as [DamageType, number][]) extra[type] = (extra[type] ?? 0) + chance * impact;
}

export function arcaneProcRates(build: ArcaneProcBuild, pullsPerSecond: number, rateOf: (type: DamageType) => number): Rates {
  const extra: Rates = {};
  addEncumber(extra, build, pullsPerSecond);
  const withEncumber = (type: DamageType): number => rateOf(type) + (extra[type] ?? 0);
  const debilitated = debilitateRates(build.debilitateChance, 1 + Math.max(-0.9, build.statusDurationBonus), withEncumber);
  for (const [type, rate] of Object.entries(debilitated) as [DamageType, number][]) extra[type] = (extra[type] ?? 0) + rate;
  addFollowUps(extra, build, rateOf);
  addImpactProcs(extra, build, rateOf);
  return extra;
}

/** What every damage type's DoT entry shares: the target, the build's rates and its crit numbers. */
interface DotShared {
  snapshot: Snapshot;
  build: ResolvedBuild;
  scaled: ScaledEnemy;
  factionMultiplier: number;
  armor: number;
  viral: number;
  perProjectileTotal: number;
  statusDamageBonus: number;
  durationScale: number;
  hit: ReturnType<typeof hitProfile>;
  rates: ReturnType<typeof procRates>;
  critOnly: ReturnType<typeof procRates>;
  pelletsPerSecond: number;
  debilitated: Partial<Record<DamageType, number>>;
}

/**
 * The extra hits (wiki: Extra Hit), as raw damage of their type per pellet: each a share of the whole hit, elements included,
 * and not of one another. The crit and the body part are in the hit already, as is the faction bonus, which counts a second
 * time here and a third time in the extra hit's ticks. Xata's Whisper, the only one of Void, takes the body part twice too:
 * "the only extra hit that does not have a forced 1x weakpoint multiplier".
 * shortcut: that second time is the body part's own multiplier, without weak point mods (the wiki does not say, #486); on a shot
 * that also explodes it is averaged over the damage, as the crits are.
 * shortcut: a hit that kills has no extra hit; here it does.
 */
export function extraHitDamage({ extraHits, damage }: Pick<ResolvedBuild, 'extraHits' | 'damage'>, type: DamageType, factionMultiplier: number, hit: Pick<HitProfile, 'bodyPart'>): number {
  let share = 0;
  for (const extra of extraHits) if (extra.type === type) share += extra.share;
  return share * damage.projectileTotal * factionMultiplier * (type === 'void' ? hit.bodyPart : 1);
}

/** A tick of a guaranteed status over one of the weapon's own statuses of that type: an extra hit's is seeded by that hit, all else the same. */
export function procWorth(build: ResolvedBuild, { type, extraHit }: ForcedProc, factionMultiplier: number): number {
  if (extraHit === undefined) return 1;
  const one = MERGED_TICKS.has(type) || type === 'blast' ? 0 : 1;
  const own = build.dotSeed * factionMultiplier + one;
  return own > 0 ? (extraHit * build.damage.projectileTotal * factionMultiplier * factionMultiplier + one) / own : 1;
}

/**
 * Every type is seeded by the hit's modded base damage, all types summed, before physical and
 * elemental mods (wiki: Damage/Calculation); that type's elemental mods multiply after:
 * (seed + 1) × C × (1 + element bonus) × … Combined types (Gas, Blast) are explicitly NOT buffed
 * by their component mods, so their bonus stays 0. Faction damage is applied once more on top.
 */
function tickScale(shared: DotShared, type: DamageType): number {
  const { build } = shared;
  const elementalBonus = (type === 'gas' || type === 'blast')
    ? 0
    : (build.elementBonuses as Record<string, number | undefined>)[type] ?? 0;
  const typeBonus = type === 'toxin' ? 1 + build.toxinStatusDamageBonus : 1;
  return TICK_COEFFICIENT[type] * (1 + elementalBonus) * shared.statusDamageBonus * typeBonus * shared.factionMultiplier;
}

/**
 * What one damage type's DoT is before the target's state and the crits of the hits that seed it. Nothing here moves
 * during a fight whose proc rates stay the same (step-rates.ts).
 */
export interface FixedDot {
  type: DamageType;
  procsPerSecond: number;
  /** Procs per second that carry the average crit, and those only a crit causes. */
  average: number;
  onCrit: number;
  rawTick: number;
  /** One stack ticking alone, +1 included (the wiki's examples), before the target. */
  loneTick: number;
  ticks: number;
  kept: number;
  plusOne: number;
  /** To shields: location and health type. To health the armour and Viral come on top, Slash (true damage) without the armour. */
  toShield: number;
  armored: boolean;
}

/** One damage type's DoT without the target's state, or null when the build never procs it. */
function fixedDot(shared: DotShared, type: DamageType): FixedDot | null {
  const { build, factionMultiplier } = shared;
  // Proc share: the status roll is weighted by each type's damage share.
  const share = (build.damage.perProjectile[type] ?? 0) / shared.perProjectileTotal;
  // A purely forced, Encumber or Debilitate proc (no damage of that type on the weapon) still deals its DoT.
  const extra = shared.debilitated[type] ?? 0;
  const { natural, forced } = shared.rates(type);
  if (share <= 0 && forced <= 0 && extra <= 0) return null;
  const onCrit = shared.critOnly(type).forced;
  const procsPerSecond = natural + forced + extra;

  const seed = build.dotSeed;
  // Faction damage scales the seed itself and is then applied again, exactly as the wiki's
  // worked examples do it: ((seed x faction) + 1) x C x (1 + element bonus) x status x faction.
  const scale = tickScale(shared, type);
  const merged = MERGED_TICKS.has(type);
  let more = 0;
  for (const proc of build.forcedProcs) if (proc.type === type && proc.extraHit !== undefined) more += shared.pelletsPerSecond * (procWorth(build, proc, factionMultiplier) - 1);
  const dotType = TICK_DAMAGE_TYPE[type];
  const taken = dotType === 'true' ? 1 : (1 + healthModifier(shared.snapshot, dotType, shared.scaled.enemy.healthClass)) * vulnerability(build, shared.scaled.enemy, dotType);
  // Stacks on the target at once: procs per second x seconds each lasts.
  const active = procsPerSecond * 6 * shared.durationScale;
  return {
    type, procsPerSecond, onCrit,
    // An extra hit's own proc counts for what its ticks are worth.
    average: natural + extra + forced - onCrit + more,
    // Blast is one hit, not a DoT: no +1 (wiki: Blast).
    rawTick: ((seed * factionMultiplier) + (merged || type === 'blast' ? 0 : 1)) * scale,
    loneTick: ((seed * factionMultiplier) + 1) * scale,
    ticks: type === 'blast' ? TICK_COUNT.blast : dotTicks(shared.durationScale),
    kept: type === 'gas' && active > GAS_CAP ? GAS_CAP / active : 1,
    // Merged stacks add one +1 per tick (no crit) while any stack is up: P(at least one) on random procs.
    plusOne: merged ? (1 - Math.exp(-active)) * scale : 0,
    toShield: shared.hit.location * taken,
    armored: dotType !== 'true',
  };
}

/** A DoT's damage per second before the target's state, its procs carrying the crits of the hits that seed them. */
export const dotAttack = (dot: FixedDot, averageCrit: number, critOnCrit: number): number =>
  (dot.average * averageCrit + dot.onCrit * critOnCrit) * dot.rawTick * dot.ticks * dot.kept + dot.plusOne;

/** What a DoT's damage is multiplied by on health, at `dr` armour damage reduction and Viral's multiplier. */
export const dotToHealth = (dot: FixedDot, dr: number, viral: number): number => dot.toShield * (1 - (dot.armored ? dr : 0)) * viral;

function dotEntry(shared: DotShared, dot: FixedDot): DotEntry {
  const { type, procsPerSecond, ticks } = dot;
  const toHealth = dotToHealth(dot, armorDamageReduction(shared.armor), shared.viral);
  const tickDamage = dot.loneTick * toHealth;
  const attacker = dotAttack(dot, shared.hit.averageCrit, shared.hit.critOnCrit);
  const dps = attacker * toHealth;
  return {
    type,
    procsPerSecond,
    tickDamage,
    ticks,
    // Average over this type's procs, crits included.
    damagePerProc: procsPerSecond > 0 ? dps / procsPerSecond : tickDamage * ticks,
    dps,
    shieldDps: attacker * dot.toShield,
  };
}

/**
 * Computes the sustained damage per second from status procs alone.
 * `factionMultiplier` is the faction bonus already resolved by the caller.
 */
export function computeDot(snapshot: Snapshot, build: ResolvedBuild, target: DotTarget): DotEntry[] {
  const shared = dotShared(snapshot, build, target);
  return DOT_TYPES.flatMap((type) => {
    const dot = fixedDot(shared, type);
    return dot ? dotEntry(shared, dot) : [];
  });
}

/** Every DoT of a build without the target's state (FixedDot), in computeDot's order. */
export function fixedDots(snapshot: Snapshot, build: ResolvedBuild, target: DotTarget): FixedDot[] {
  const shared = dotShared(snapshot, build, target);
  return DOT_TYPES.flatMap((type) => fixedDot(shared, type) ?? []);
}

interface DotTarget { scaled: ScaledEnemy; context: DotContext; factionMultiplier: number }

function dotShared(snapshot: Snapshot, build: ResolvedBuild, target: DotTarget): DotShared {
  const { scaled, context } = target;
  const pullsPerSecond = sustainedPulls(build);

  // A tick inherits the crit multiplier of the hit that applied it. A status roll is independent
  // of the crit roll, so ordinary procs carry the average multiplier; a proc that only happens on
  // a crit (Hunter Munitions) carries the multiplier of a critical hit, orange/red tiers included.
  // The hit location (body part multiplier) and its crit numbers carry into the tick as well.
  const hit = hitProfile(build, scaled.enemy.faction);
  const pCrit = Math.min(1, hit.critChance);

  // Forced procs (Hunter Munitions): extra proc rate of a type, sometimes gated on crits. A
  // crit-only one carries a critical hit's multiplier, every other proc the average one.
  const rates = procRates(build, pullsPerSecond, pCrit);
  return {
    snapshot, build, scaled, hit, rates,
    factionMultiplier: target.factionMultiplier,
    armor: effectiveArmor(scaled.armor, context),
    viral: viralMultiplier(context.viralStacks ?? 0),
    perProjectileTotal: build.damage.projectileTotal || 1,
    statusDamageBonus: 1 + build.statusDamageBonus,
    durationScale: 1 + Math.max(-0.9, build.statusDurationBonus),
    pelletsPerSecond: pullsPerSecond * build.multishot,
    critOnly: procRates({ ...build, forcedProcs: build.forcedProcs.filter((proc) => proc.requiresCrit) }, pullsPerSecond, pCrit),
    debilitated: arcaneProcRates(build, pullsPerSecond, (type) => rates(type).natural + rates(type).forced),
  };
}

/**
 * One guaranteed status proc, as an ability applies it.
 *
 * Abilities have no weapon mods, so the seed is just the ability's damage of that type:
 * tick = (seed + 1) x C, then health-type and armour modifiers (Slash is True and skips both)
 * and Viral amplification. This is the same formula computeDot uses for weapon procs.
 */
export function statusProcDamage(
  snapshot: Snapshot,
  { type, seed }: { type: DamageType; seed: number },
  scaled: ScaledEnemy,
  context: DotContext,
): { type: DamageType; damageType: DamageType; tickDamage: number; ticks: number; total: number } | null {
  if (!(DOT_TYPES as readonly string[]).includes(type)) return null;
  const coefficient = TICK_COEFFICIENT[type];
  const ticks = TICK_COUNT[type];
  const dotType = TICK_DAMAGE_TYPE[type];
  const healthClass = scaled.enemy.healthClass;
  const armor = effectiveArmor(scaled.armor, context);
  const dr = dotType === 'true' ? 0 : armorDamageReduction(armor);
  const healthMod = dotType === 'true' ? 0 : healthModifier(snapshot, dotType, healthClass);
  const tickDamage = (seed + (type === 'blast' ? 0 : 1)) * coefficient * (1 + healthMod) * (1 - dr) * viralMultiplier(context.viralStacks ?? 0);
  return { type, damageType: dotType, tickDamage, ticks, total: tickDamage * ticks };
}
