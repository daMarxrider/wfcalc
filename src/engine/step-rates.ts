/**
 * The layer rates of one step of a steady fight, from what the whole fight shares.
 *
 * During a fight only a few numbers move: the status windows, the crit that Puncture and Cold add, the armour, Viral and
 * Magnetic, and the share of the DoT's ticks that has landed. Everything else in hitOnce (damage.ts) is worked out here once.
 *
 * The result has to equal hitOnce's to the last bit, because equal scores decide which of two builds is kept: every
 * product and sum is in hitOnce's order. tests/step-rates.test.ts compares the two.
 */
import { DAMAGE_TYPES, type DamageType, type Snapshot } from '../types.ts';
import type { ResolvedBuild } from './build.ts';
import { automaticAttenuation, resolveAttenuation } from './attenuation.ts';
import {
  COLD_OVERGUARD_CAP, coldCritBonus, dotTimingOf, factionMultiplierOf, firedWithin, HEAT_RAMP_STEPS, pulledWithin, rampAt, seededBeam, steadyProcRate,
  type EnemyHit, type HitOptions,
} from './damage.ts';
import { armorAfterStatus, armorBeforeStatus, dotAttack, dotToHealth, extraHitDamage, fixedDots, healthModifier, shieldTakes, sustainedPulls, TICK_DAMAGE_TYPE, viralMultiplier, vulnerability, type FixedDot } from './dot.ts';
import { armorDamageReduction, type ScaledEnemy } from './enemy.ts';
import { hitProfile, profileOf } from './hit.ts';
import { lookup } from '../lookup.ts';

/** A step: its midpoint and half its length in seconds, the trigger's and the beam's share, and Cold's crit bonus. */
export interface Step { at: number; span: number; firing: number; beam: number; coldBonus?: number }

/** One damage type of a projectile on each layer, before the armour, Viral and Magnetic. */
interface FixedType { health: number; shield: number; overguard: number; bypasses: boolean }

/** A DoT, when its ticks land, and what its shield damage is multiplied by. */
interface TimedDot { dot: FixedDot; delay: number; length: number; ticking: number; shieldTakes: number }

export class StepRates {
  readonly build: ResolvedBuild;
  readonly scaled: ScaledEnemy;
  readonly pulls: number;
  readonly duration: number;
  readonly faction: number;
  readonly types: FixedType[];
  readonly dots: TimedDot[];
  readonly rates: { viral: number; magnetic: number; corrosive: number; heat: number; puncture: number; cold: number };
  readonly armor: number;
  readonly hasArmor: boolean;
  readonly hasShield: boolean;

  /** Null where a step needs more than this: Tau (it raises the status chance), a crit-only proc whose odds Puncture raises, attenuation, Cascadia Empowered, a group or a room. */
  static of(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions): StepRates | null {
    if (!options.steadyStatus || options.mission || (options.targets ?? 1) > 1 || build.procDamage) return null;
    const profile = options.attenuation === undefined ? automaticAttenuation(scaled.enemy) : options.attenuation;
    if (resolveAttenuation(profile, scaled.health)) return null;
    const rate = steadyProcRate(build, sustainedPulls(build));
    if (rate('tau') !== 0) return null;
    if (rate('puncture') !== 0 && build.forcedProcs.some((proc) => proc.requiresCrit)) return null;
    return new StepRates(snapshot, build, scaled, rate);
  }

  constructor(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, rate: (type: DamageType) => number) {
    this.build = build;
    this.scaled = scaled;
    this.pulls = sustainedPulls(build);
    this.duration = 1 + Math.max(-0.9, build.statusDurationBonus);
    this.faction = factionMultiplierOf(build, scaled.enemy.faction);
    this.rates = { viral: rate('viral'), magnetic: rate('magnetic'), corrosive: rate('corrosive'), heat: rate('heat'), puncture: rate('puncture'), cold: rate('cold') };
    const armor = scaled.pools.find((pool) => pool.category === 'armor');
    this.hasArmor = armor !== undefined;
    this.hasShield = scaled.pools.some((pool) => pool.category === 'shield');
    const debuffs = { ...build.debuffs, armorBase: armor?.amount };
    this.armor = armorBeforeStatus(scaled.armor, debuffs);
    const { enemy } = scaled;
    const hit = hitProfile(build, enemy.faction);
    this.types = DAMAGE_TYPES.flatMap((type) => {
      const raw = (build.damage.perProjectile[type] ?? 0) + extraHitDamage(build, type, this.faction, hit);
      if (raw <= 0) return [];
      const landed = raw * hit.location;
      const taken = landed * (1 + healthModifier(snapshot, type, enemy.healthClass)) * vulnerability(build, enemy, type);
      const bypasses = type === 'toxin' && enemy.toxinBypassesShields;
      return [{
        health: taken, bypasses,
        shield: this.hasShield && !bypasses ? taken * shieldTakes(enemy, type) : 0,
        overguard: landed * (1 + healthModifier(snapshot, type, 'Overguard')) * vulnerability(build, enemy, type) * build.overguardDamageMultiplier,
      }];
    });
    this.dots = fixedDots(snapshot, build, { scaled, context: debuffs, factionMultiplier: this.faction }).map((dot) => {
      const timing = dotTimingOf(dot.type);
      const length = dot.type === 'blast' ? timing.length : timing.length * this.duration;
      const bypasses = dot.type === 'toxin' && enemy.toxinBypassesShields;
      return { dot, delay: timing.delay, length, ticking: dot.type === 'blast' ? length : dot.ticks, shieldTakes: bypasses ? 0 : shieldTakes(enemy, lookup(TICK_DAMAGE_TYPE, dot.type) ?? dot.type) };
    });
  }

  /** The step's rates. `build` is this one at the fight's own place in the magazine cycle (startPhase). */
  at(build: ResolvedBuild, step: Step): Pick<EnemyHit, 'layerDps' | 'dot'> {
    const { rates, duration, scaled } = this;
    const { at, span } = step;
    // Viral, Magnetic, Heat and Cold share one window.
    let six = Number.NaN;
    const stacks = (procs: number, cap: number, life = 6 * duration): number => {
      if (procs === 0) return 0;
      if (life !== 6 * duration) return Math.min(cap, procs * pulledWithin(build, at, life, span));
      if (Number.isNaN(six)) six = pulledWithin(build, at, life, span);
      return Math.min(cap, procs * six);
    };
    const crit = this.critAt(stacks, step.coldBonus);

    const viral = viralMultiplier(Math.max(stacks(rates.viral, 10), build.debuffs.viralStacks ?? 0));
    const magnetic = viralMultiplier(stacks(rates.magnetic, 10));
    const corrosive = Math.max(stacks(rates.corrosive, 10 + build.corrosiveCapBonus, 8 * duration), build.debuffs.corrosiveStacks ?? 0);
    const reduction = armorDamageReduction(armorAfterStatus(this.armor, corrosive, rates.heat === 0 ? 0 : this.heatStrip(at, stacks(rates.heat, Infinity))));
    const dr = this.hasArmor ? reduction : 0;
    const floor = this.hasArmor ? 1 : 0;

    let health = 0;
    let shield = 0;
    let overguard = 0;
    let bypass = 0;
    for (const type of this.types) {
      const toHealth = Math.max(type.health * (1 - dr) * viral, floor);
      health += toHealth;
      shield += type.shield * magnetic;
      overguard += type.overguard * magnetic;
      if (type.bypasses) bypass += toHealth;
    }
    const shots = build.multishot;
    const firePulls = this.pulls * step.firing * step.beam;
    const dot = this.dotAt(build, step, { averageCrit: crit.averageCrit, critOnCrit: crit.critOnCrit, reduction, viral, magnetic });
    return {
      dot: [],
      layerDps: {
        overguard: scaled.overguard > 0 ? overguard * crit.overguard * shots * this.faction * firePulls : overguard * crit.averageCrit * shots * this.faction * firePulls,
        shield: shield * crit.averageCrit * shots * this.faction * firePulls + dot.shield,
        health: health * crit.averageCrit * shots * this.faction * firePulls + dot.health,
        bypass: bypass * this.faction * crit.averageCrit * shots * firePulls,
      },
    };
  }

  /** The step's crit: Puncture and Cold on top of the build's (withSteadyCrit), and Overguard's own, which only Cold moves. */
  critAt(stacks: (procs: number, cap: number, life?: number) => number, settledCold: number | undefined): { averageCrit: number; critOnCrit: number; overguard: number } {
    const { build, scaled, rates, duration } = this;
    const { faction, boss } = scaled.enemy;
    const canFreeze = boss !== true;
    const puncture = stacks(rates.puncture, 5 + build.punctureCapBonus, 10 * duration);
    const cold = stacks(rates.cold, canFreeze ? Infinity : COLD_OVERGUARD_CAP);
    const coldBonus = settledCold !== undefined && canFreeze ? settledCold : coldCritBonus(cold, rates.cold, duration, canFreeze);
    const own = puncture <= 0 && cold <= 0 ? hitProfile(build, faction) : profileOf(build, faction, build.critChance + 0.05 * puncture, build.critMultiplier + coldBonus);
    let overguard = own.averageCrit;
    if (scaled.overguard > 0) {
      const chilled = stacks(rates.cold, COLD_OVERGUARD_CAP);
      overguard = (chilled <= 0 ? hitProfile(build, faction) : profileOf(build, faction, build.critChance, build.critMultiplier + coldCritBonus(chilled, rates.cold, duration, false))).averageCrit;
    }
    return { averageCrit: own.averageCrit, critOnCrit: own.critOnCrit, overguard };
  }

  /** Heat's armour strip `at` seconds in (steadyStatusDebuffs). */
  heatStrip(at: number, stacks: number): number {
    let ramp = 0;
    for (let i = 0; i < HEAT_RAMP_STEPS.length; i++) ramp += HEAT_RAMP_STEPS[i] * rampAt(at, 0.5 * (i + 1) * this.duration, 0);
    return ramp * (1 - Math.exp(-stacks));
  }

  /** The DoT per second landing in the step, on health and on shields (hitDot, dotRates). */
  dotAt(build: ResolvedBuild, step: Step, state: { averageCrit: number; critOnCrit: number; reduction: number; viral: number; magnetic: number }): { health: number; shield: number } {
    let health = 0;
    let shield = 0;
    // Types that tick alike have landed the same share.
    let last: TimedDot | null = null;
    let share = 0;
    for (const timed of this.dots) {
      const { dot } = timed;
      if (dot.type === 'heat') {
        share = this.heatShare(build, timed, step.at);
        last = null;
      } else if (last?.delay !== timed.delay || last.ticking !== timed.ticking) {
        share = (firedWithin(build, step.at - timed.delay, timed.ticking, step.span) / timed.ticking) * seededBeam(build, step.at - timed.delay, timed.ticking);
        last = timed;
      }
      const attack = dotAttack(dot, state.averageCrit, state.critOnCrit);
      health += attack * dotToHealth(dot, state.reduction, state.viral) * share;
      if (this.hasShield) shield += attack * dot.toShield * share * timed.shieldTakes;
    }
    return { health, shield: state.magnetic * shield };
  }

  /** The share of a Heat chain's sustained ticks (dotShareAt). */
  heatShare(build: ResolvedBuild, { dot, delay, length }: TimedDot, at: number): number {
    const procs = dot.procsPerSecond;
    if (procs <= 0) return 0;
    const window = procs * firedWithin(build, at, length);
    const all = procs * firedWithin(build, at, at);
    const stacks = at >= delay ? window + (1 - Math.exp(-window)) * (all - window) : 0;
    return (stacks / (procs * dot.ticks)) * seededBeam(build, at, length);
  }
}
