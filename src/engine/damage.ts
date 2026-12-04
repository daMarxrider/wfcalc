/**
 * Damage dealt by a resolved build to a scaled enemy.
 *
 * Model:
 *   health hit:  damage × (1 + healthTypeModifier) × (1 − armorDR(type))
 *   shield hit:  damage × (1 + shieldTypeModifier)      (armor does not apply)
 *   Toxin bypasses shields for every enemy except the documented exceptions.
 *
 * Armor type modifiers act on the armor value itself (a resistance makes armor
 * protect more, a vulnerability makes it protect less) — see docs/formulas.md.
 */
import { DAMAGE_TYPES, type DamageType, type Snapshot } from '../types.ts';
import { resolveBuild, type Build, type ResolvedBuild } from './build.ts';
import { arcaneBuildUp } from './arcanes.ts';
import { armorDamageReduction, type ScaledEnemy } from './enemy.ts';
import { arcaneProcRates, atLeastTen, computeDot, procRates, pullsBy, shieldTakes, sustainedPulls, effectiveArmor, TICK_DAMAGE_TYPE, viralMultiplier, type DotContext, type DotEntry } from './dot.ts';
import { automaticAttenuation, resolveAttenuation, type AttenuationProfile, type ResolvedAttenuation } from './attenuation.ts';
import { hitProfile, type HitProfile } from './hit.ts';
import { AMMO_EFFICIENCY_CAP, ammoBuffUptime, expectedAmmoCost } from './ammo.ts';
import { BEAM_DECAY_DELAY, BEAM_DECAY_TIME, BEAM_RAMP_TIME, beamStart, simulateKill, type SimulationResult } from './simulate.ts';
import { lookup } from '../lookup.ts';

/** Targets in the run the entry points (search, brute force, calc) score a kill time over unless asked otherwise. */
/** Enemies in range of each other for the `group` objective. */
export const GROUP_SIZE = 5;
export const DEFAULT_KILLS = 10;
/** The longest run: each kill costs a fight's worth of work. */
export const MAX_KILLS = 100;

export interface TypeBreakdown {
  type: DamageType;
  /** Damage of this type per projectile, before enemy modifiers. */
  raw: number;
  /** Combined multiplier applied to health damage (health modifier × armor DR). */
  healthMultiplier: number;
  /** Damage of this type per projectile that lands on health. */
  toHealth: number;
  /** Damage of this type per projectile that lands on shields. */
  toShield: number;
  /** Share of this build's status procs that will be of this type. */
  procShare: number;
}

export interface HitOptions {
  /**
   * Boss damage attenuation: a profile id ("archon", "eidolon") or an explicit profile.
   * Eidolons get theirs automatically from the enemy name.
   */
  attenuation?: string | AttenuationProfile | null;
  /** Total enemies hit by one shot when the weapon has a chain (Torid). */
  targets?: number;
  /**
   * Time to kill from a step simulation in which status effects (Viral, Corrosive, Heat,
   * Magnetic, Cold, Puncture, Tau and the DoTs) build up during the fight, instead of the steady
   * state. Not used under boss attenuation, whose caps the simulation does not model.
   */
  simulate?: boolean;
  /**
   * The build as entered: with `simulate`, arcanes whose stacks move in a fight (arcanes.ts
   * arcaneBuildUp) build up from 0 or decay instead of holding the counted stacks. Costs a
   * resolve per stack step, so searches leave it out.
   */
  input?: Build;
  /**
   * Cheap stand-in for the simulation, used to rank many builds before the best few are
   * simulated: the statuses the build's own procs put up (Viral, Corrosive, Heat, Puncture,
   * Cold, Tau) and its DoT ticks, only as far as they get before the kill (fightLengthHit).
   */
  steadyStatus?: boolean;
  /**
   * With `steadyStatus`: the target's state this many seconds into the fight (stacks, Heat
   * strip and DoT ticks only as far as they got by then). Omitted, the kill time integrates it.
   */
  at?: number;
  /** With `at`: the share of the sustained pull rate the trigger delivers then (a magazine fires faster, a reload not at all). */
  firing?: number;
  /** With `at`: the beam ramp's share of full damage over that step (beamShare). */
  beam?: number;
  /**
   * Time to kill over a run of this many identical targets shot one after the other (default 1):
   * the magazine and the reload carry over from one kill to the next, the statuses start fresh on
   * each, and the time reported is the run's mean. One kill alone jumps by a whole reload
   * whenever it lands at a magazine's end (the reload cliff, #74); over 10 that is a tenth.
   * Only the step simulation and `steadyStatus` use it.
   */
  kills?: number;
  /** With `at`: the Cold crit multiplier bonus the settled magazine cycle averages (settledColdBonus), instead of the one the window's stacks give. */
  coldBonus?: number;
}

export interface EnemyHit {
  level: number;
  health: number;
  shield: number;
  armor: number;
  breakdown: TypeBreakdown[];
  /** Damage per trigger pull against shields. */
  damagePerShotShield: number;
  /** Damage per trigger pull against health (armour, class modifier, crit avg, multishot). */
  damagePerShotHealth: number;
  /** Damage per trigger pull against Overguard: 0 unless the target has any. */
  damagePerShotOverguard: number;
  /** Overguard the target had, and our direct damage rate against it. */
  overguard: number;
  overguardDps: number;
  /** Damage per second on each layer in this state (spendLayers). */
  layerDps: LayerDps;
  /** The attenuation actually applied, if any. */
  attenuation: ResolvedAttenuation | null;
  /** Multi-target result when the shot chains (Torid); null for a single target. */
  multiTargetDps: number | null;
  multiTargetFactor: number;
  /** Targets requested for the multi-target report (1 when single). */
  multiTargetTargets: number;
  /** Seconds to clear `multiTargetTargets` enemies in range of each other, with Electricity/Gas/Blast spreading; null for one target. */
  groupTimeToKill: number | null;
  /** Trigger pulls needed to remove shields, then health. */
  shotsToKill: number;
  /** Seconds to kill, accounting for reloads. */
  timeToKill: number | null;
  /** Kills per minute against a stream of these targets, the reloads between kills included (0: cannot kill). */
  killsPerMinute: number;
  /** Faction damage multiplier that was applied to this target (1 when none). */
  factionMultiplier: number;
  /** Hit location against this target: its multiplier and the crit numbers it implies. */
  hit: HitProfile;
  /** The fight, step by step, when `simulate` was asked for (null otherwise). */
  simulation: SimulationResult | null;
  /** Damage over time by status type. */
  dot: DotEntry[];
  /** Sustained DPS including status damage. */
  totalDps: number;
  /** Highest single-type damage multiplier found (useful to sanity check element choice). */
  bestType: { type: DamageType; multiplier: number } | null;
  warnings: string[];
}

/** Damage per second on each layer: Overguard, shields, health, and the Toxin that reaches health while shields are up. */
export interface LayerDps { overguard: number; shield: number; health: number; bypass: number }
interface Layers { overguard: number; shield: number; health: number }

/**
 * Spends `seconds` of damage at these rates on the layers in order (Overguard, shields, health;
 * bypassing Toxin hits health during the shield phase), carrying the excess into the next one.
 * Returns the seconds into the step at which health hits 0, or null with `pools` reduced in place.
 * Overguard is direct damage only; status DoT is not credited while it is up.
 */
function spendLayers(pools: Layers, seconds: number, rates: LayerDps): number | null {
  let used = 0;
  if (pools.overguard > 0) {
    const need = rates.overguard > 0 ? pools.overguard / rates.overguard : Infinity;
    if (!(rates.overguard > 0 && need <= seconds)) {
      if (rates.overguard > 0) pools.overguard -= seconds * rates.overguard;
      return null;
    }
    pools.overguard = 0;
    used = need;
  }
  if (pools.shield > 0) {
    const need = rates.shield > 0 ? pools.shield / rates.shield : Infinity;
    const left = Math.min(need, seconds - used);
    if (rates.bypass > 0 && pools.health / rates.bypass <= left) return used + pools.health / rates.bypass;
    if (rates.bypass > 0) pools.health -= left * rates.bypass;
    if (!(rates.shield > 0 && need <= seconds - used)) {
      if (rates.shield > 0) pools.shield -= left * rates.shield;
      return null;
    }
    pools.shield = 0;
    used += need;
  }
  const need = rates.health > 0 ? pools.health / rates.health : Infinity;
  if (!(rates.health > 0 && need <= seconds - used)) {
    if (rates.health > 0) pools.health -= (seconds - used) * rates.health;
    return null;
  }
  pools.health = 0;
  return used + need;
}

const healthModifier = (snapshot: Snapshot, type: DamageType, healthType: string): number =>
  (lookup(snapshot.modifiers, type)?.[healthType] ?? 0) / 100;

/**
 * Timed ammo buffs (engine/ammo.ts): Infinite Ammo or extra Ammo Efficiency for a while after an
 * event. Their uptime needs the event spacing: one weak-point kill per time-to-kill (the same
 * target over and over), one hit per pellet otherwise, at the pulls per second the ammo allows.
 * Both grow as the buffs cut reloads, so uptime, ammo per shot and kill time are iterated until
 * they agree.
 * shortcut: every kill and every pellet counts as an event, though some buffs ignore DoT kills
 * (Arcane Pistoleer) or also count status ticks (Magnus Prime); split events by source if needed.
 *
 * A timed trait buff (Athodai's Overdrive) is counted the same way: the fight runs at the buffed
 * rate for its uptime and at the plain rate (build.timedBuff.off) otherwise, so kill speeds and
 * DPS blend by time. It is down while it waits for its trigger, so that wait runs at the off rate.
 * shortcut: Overdrive's precedence over Arcane Pistoleer is not modelled; both count when equipped.
 */
export function hitEnemy(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions = {}): EnemyHit {
  const on = ammoHit(snapshot, build, scaled, options);
  const timed = build.timedBuff;
  if (!timed?.off || on.timeToKill === null) return on;
  // shortcut: arcane build-up runs in the buffed state only; the off state keeps its counted stacks.
  const off = ammoHit(snapshot, timed.off, scaled, { ...options, input: undefined });
  const interval = timed.trigger === 'weakPointKill'
    ? 60 / off.killsPerMinute
    : 1 / (sustainedPulls(timed.off) * Math.max(1, timed.off.multishot));
  const uptime = ammoBuffUptime({ chance: 1, seconds: timed.seconds, refresh: timed.refresh }, interval);
  const blend = (a: number, b: number): number => uptime * a + (1 - uptime) * b;
  // Share of a target removed per second; the off state may not kill at all (0).
  const speed = blend(1 / on.timeToKill, off.timeToKill ? 1 / off.timeToKill : 0);
  const timeToKill = speed > 0 ? 1 / speed : null;
  return {
    ...on,
    timeToKill,
    shotsToKill: timeToKill === null ? Infinity : timeToKill * blend(on.shotsToKill / on.timeToKill, off.timeToKill ? off.shotsToKill / off.timeToKill : 0),
    totalDps: blend(on.totalDps, off.totalDps),
    killsPerMinute: blend(on.killsPerMinute, off.killsPerMinute),
    warnings: [...on.warnings, `${timed.name}: ${String(timed.seconds)}s buff up ${(uptime * 100).toFixed(0)}% of the fight${timed.refresh ? '' : ' (no refresh)'}`],
  };
}

function ammoHit(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions): EnemyHit {
  const ammo = build.ammo ?? { efficiency: 0, multipliers: [], buffs: [], cost: 1 };
  let hit = hitOnce(snapshot, build, scaled, options);
  let uptimes = ammo.buffs.map(() => 0);
  let cost = ammo.cost;
  if (ammo.buffs.length && build.reloadTime > 0) {
    for (let round = 0; round < 20; round++) {
      const pellets = sustainedPulls({ ...build, ammo: { ...ammo, cost } }) * Math.max(1, build.multishot);
      const next = ammo.buffs.map((buff) => ammoBuffUptime(buff, buff.trigger === 'weakPointKill' ? 60 / hit.killsPerMinute : (buff.every ?? 1) / pellets));
      if (next.every((uptime, i) => Math.abs(uptime - uptimes[i]) < 1e-6)) break;
      uptimes = next;
      cost = expectedAmmoCost(ammo.efficiency, ammo.multipliers, ammo.buffs, uptimes);
      hit = hitOnce(snapshot, { ...build, ammo: { ...ammo, cost } }, scaled, options);
    }
  }
  if (cost < 1) {
    const buffs = ammo.buffs.map((buff, i) => `${buff.name} ${buff.efficiency >= 1 ? 'Infinite Ammo' : `+${(buff.efficiency * 100).toFixed(0)}%`} up ${(uptimes[i] * 100).toFixed(0)}%`);
    hit.warnings.push(`Ammo: ${((1 - cost) * 100).toFixed(1)}% of shots cost no ammo${cost > 0 ? ` (${(1 / cost).toFixed(2)} shots per round)` : ', no reloads'}`
      + (ammo.efficiency > 0 ? `; Ammo Efficiency ${(Math.min(AMMO_EFFICIENCY_CAP, ammo.efficiency) * 100).toFixed(1)}%${ammo.efficiency > AMMO_EFFICIENCY_CAP ? ` (capped from ${(ammo.efficiency * 100).toFixed(1)}%)` : ''}` : '')
      + (buffs.length ? `; ${buffs.join(', ')}` : ''));
  }
  return hit;
}

/**
 * Fast estimate of the simulated fight, for `steadyStatus`. Statuses build up over the fight:
 * a short one sees few stacks and few DoT ticks (Heat starts at 1 s), and the first magazine
 * fires before any reload. Each time step spends its damage on the layers in order at the state
 * reached by then (spendLayers), so a status that helps one layer only counts while that layer is
 * up. Past the longest status timer the state no longer changes, so the rest of the fight runs at
 * the sustained rate.
 */
function fightLengthHit(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions): EnemyHit {
  const kills = Math.min(MAX_KILLS, Math.max(1, Math.floor(options.kills ?? 1)));
  const first = singleFight(snapshot, build, scaled, options);
  const cycle = magazineCycle(build);
  if (kills === 1 || first.timeToKill === null || first.timeToKill <= 0 || !Number.isFinite(cycle)) return first;
  // The next target is shot the moment this one dies: wherever the magazine cycle is then.
  let seconds = first.timeToKill;
  let pulls = first.shotsToKill;
  let phase = seconds % cycle;
  for (let kill = 1; kill < kills; kill++) {
    const next = singleFight(snapshot, { ...build, startPhase: phase }, scaled, options);
    if (next.timeToKill === null) return next;
    seconds += next.timeToKill;
    pulls += next.shotsToKill;
    phase = (phase + next.timeToKill) % cycle;
  }
  return { ...first, timeToKill: seconds / kills, shotsToKill: pulls / kills, killsPerMinute: (60 * kills) / seconds, totalDps: (first.totalDps * first.timeToKill * kills) / seconds };
}

/** Seconds of one magazine cycle: firing, spool-up and reload (Infinity: it never reloads). */
function magazineCycle(build: ResolvedBuild): number {
  const cost = build.ammo?.cost ?? 1;
  return cost > 1e-9 ? Math.max(1, build.magazineSize) / cost / Math.max(0.01, build.fireRate) + Math.max(0, build.spoolSeconds ?? 0) + Math.max(0, build.reloadTime) : Infinity;
}

/** One target's fight (fightLengthHit), from the trigger state `build.startPhase` says. */
function singleFight(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions): EnemyHit {
  const full = hitOnce(snapshot, build, scaled, { ...options, at: Infinity });
  if (full.timeToKill === null || full.timeToKill <= 0) return full;
  const sustained = sustainedPulls(build);
  // totalDps is the pools over the kill time, as everywhere else.
  const finish = (seconds: number): EnemyHit => ({
    ...full, timeToKill: seconds, shotsToKill: pullsBy(build, seconds), killsPerMinute: killRate(build, pullsBy(build, seconds)), totalDps: (full.totalDps * full.timeToKill!) / seconds,
  });
  let pools: Layers = { overguard: scaled.overguard, shield: scaled.shield, health: scaled.health };
  const total = pools.overguard + pools.shield + pools.health;
  // Midpoint rule: the state halfway through a step, with the pulls the trigger fired in it.
  // Spends the step on a copy of the pools; the kill's seconds into the step, or null.
  let after = pools;
  const progress = (a: number, b: number): number | null => {
    const firing = (pullsBy(build, b) - pullsBy(build, a)) / ((b - a) * sustained);
    const hit = hitOnce(snapshot, build, scaled, { ...options, at: (a + b) / 2, firing, beam: beamShare(build, a, b) });
    after = { ...pools };
    return spendLayers(after, b - a, hit.layerDps);
  };
  // Corrosive's 8 s is the longest timer; Heat ticks 1 s late and Blast lands 1.5 s late.
  const duration = 1 + Math.max(-0.9, build.statusDurationBonus ?? 0);
  // A refreshing Heat chain keeps growing, so with Heat the fight never settles: step to the kill.
  const settled = full.dot.some((entry) => entry.type === 'heat' && entry.procsPerSecond > 0) ? Infinity : 8 * duration + 1.5;
  // Steps end where the state jumps (Heat's strip steps, the DoT delays, Blast's window), so no
  // midpoint lands on the wrong side of one: a slightly different kill time no longer shifts it.
  const breaks = [0.5 * duration, duration, 1.5 * duration, 2 * duration, 1, 1.5, 1.75].sort((x, y) => x - y);
  let t = 0;
  const first = Math.min(full.timeToKill / 4, settled / 8);
  // A midpoint samples one phase of the magazine cycle: steps near a whole cycle see the state
  // just after a reload (or mid-magazine) every time, up to 17% off (Acceltra vs Kela, #62).
  // A fifth of a cycle follows the simulation within 0.3%.
  // shortcut: at least a 32nd of the kill time, so long fights fit in the 48 steps; aliasing comes back there if the stacks swing with the cycle.
  const cycle = magazineCycle(build);
  const longest = Math.max(cycle / 5, full.timeToKill / 32);
  // Settled, Cold's freeze and cap act on the stacks inside each magazine, not on their mean over the
  // cycle: price the cycle with the Cold bonus its shots average (settledColdBonus, #68).
  const cycleRates = (): LayerDps => {
    const coldBonus = settledColdBonus(build, cycle);
    return coldBonus === null ? full.layerDps : hitOnce(snapshot, build, scaled, { ...options, at: Infinity, coldBonus }).layerDps;
  };
  // While the statuses still build up, stacks rise to their caps within a few seconds: a longer step prices that kink at its midpoint (Viral, #73).
  const buildUp = settled / 16;
  let settledRates: LayerDps | null = null;
  let step = first;
  let skipped = false;
  for (let i = 0; i < 48; i++) {
    if (t >= settled && !skipped) {
      // Settled: whole magazine cycles at the settled rate, then step the last one or two, so DoTs
      // ticking through the final reload can still land the kill (Soma Prime: 3 s early, #61).
      skipped = true;
      settledRates = cycleRates();
      const left = spendLayers({ ...pools }, Infinity, settledRates);
      if (left === null) break;
      const skip = Math.max(0, Math.floor(left / cycle) - 1) * cycle;
      if (skip > 0) {
        spendLayers(pools, skip, settledRates);
        t += skip;
      }
    }
    // No step longer than the fight so far: a midpoint far ahead would see a Heat chain that big.
    let next = Math.min(t < settled ? settled : Infinity, t + Math.min(step, Math.max(first, t), t < settled ? Math.min(longest, buildUp) : longest), breaks.find((x) => x > t + 1e-9) ?? Infinity);
    let kill = progress(t, next);
    // The kill falls inside this step: shrink it onto the kill (the pulls depend on where it ends).
    for (let k = 0; k < 4 && kill !== null && kill < (next - t) * (1 - 1e-3); k++) {
      next = t + kill;
      kill = progress(t, next);
    }
    if (kill !== null) return finish(t + kill);
    pools = after;
    if (pools.overguard + pools.shield + pools.health <= 1e-3 * total) return finish(next);
    t = next;
    step *= 1.6;
  }
  // The rest at the settled rate: the pulls it needs, then the time to fire them with whole reloads.
  const rest = spendLayers(pools, Infinity, settledRates ?? full.layerDps) ?? Infinity;
  return finish(secondsToFire(build, pullsBy(build, t) + rest * sustained));
}

/** Seconds to fire `pulls` trigger pulls from the start of a fight (the inverse of dot.ts pullsBy). */
function secondsToFire(build: ResolvedBuild, pulls: number): number {
  const cost = build.ammo?.cost ?? 1;
  if (!(cost > 1e-9)) return pulls / build.fireRate;
  const perMagazine = Math.max(1, build.magazineSize) / cost;
  const cycle = magazineCycle(build);
  // From a later kill's start: the pulls fired since the cycle began, then back to its seconds.
  const phase = build.startPhase ?? 0;
  const total = pulls + (phase > 0 ? pullsBy({ ...build, startPhase: 0 }, phase) : 0);
  const cycles = Math.max(0, Math.ceil(total / perMagazine - 1e-9) - 1);
  return cycles * cycle + (total - cycles * perMagazine) / build.fireRate - phase;
}

/**
 * Kills per minute when the targets keep coming: the next one is shot as soon as the last dies
 * (no switch time) and starts with no statuses. Shots per kill at the sustained pull rate, so a
 * kill that starts mid-magazine pays its share of the reloads.
 */
function killRate(build: ResolvedBuild, shots: number): number {
  return Number.isFinite(shots) && shots > 0 ? (60 * sustainedPulls(build)) / shots : 0;
}

/** Share of a ramp reached `seconds` in: 0 before `delay`, then rising to 1 over `length` (0: a step). */
function rampAt(seconds: number, delay: number, length: number): number {
  if (seconds === Infinity) return 1;
  const after = seconds - delay;
  if (after < 0) return 0;
  return length <= 0 ? 1 : Math.min(1, after / length);
}

/**
 * Seconds' worth of sustained fire in the `life` seconds up to `seconds` into the fight: what a
 * status with that duration has collected. Early on less than `life`, inside a magazine more.
 */
function firedWithin(build: ResolvedBuild, seconds: number, life: number): number {
  if (seconds === Infinity) return life;
  return (pullsBy(build, seconds) - pullsBy(build, seconds - life)) / sustainedPulls(build);
}

/**
 * Beam ramp (simulate.ts): a held beam starts at a share of full damage and climbs to full over
 * 0.6 s of firing; a reload longer than 0.8 s lets it decay (over 2 s), so each magazine climbs
 * again from there. The share averaged over the fire between `from` and `to` seconds into the
 * fight, weighted by the pulls; `from` = Infinity: averaged over a later magazine.
 */
export function beamShare(build: ResolvedBuild, from: number, to = Infinity): number {
  const start = beamStart(build);
  if (start === null) return 1;
  const cost = build.ammo?.cost ?? 1;
  const fireTime = cost > 1e-9 ? Math.max(1, build.magazineSize) / cost / Math.max(0.01, build.fireRate) : Infinity;
  const reload = Math.max(0, build.reloadTime) + Math.max(0, build.spoolSeconds ?? 0);
  const restart = Math.max(start, 1 - ((1 - start) * Math.max(0, reload - BEAM_DECAY_DELAY)) / BEAM_DECAY_TIME);
  // The share summed over the first `x` seconds of a magazine that starts at `level`.
  const area = (level: number, x: number): number => {
    const rising = Math.min(x, ((1 - level) * BEAM_RAMP_TIME) / (1 - start));
    return rising * level + ((1 - start) * rising * rising) / (2 * BEAM_RAMP_TIME) + (x - rising);
  };
  if (from === Infinity) return Number.isFinite(fireTime) ? area(restart, fireTime) / fireTime : 1;
  const cycle = fireTime + reload;
  if (!Number.isFinite(cycle)) return (area(start, to) - area(start, from)) / (to - from);
  let summed = 0;
  let fired = 0;
  for (let c = Math.floor(from / cycle); c * cycle < to; c++) {
    const lo = Math.max(from, c * cycle) - c * cycle;
    const hi = Math.min(to, c * cycle + fireTime) - c * cycle;
    if (hi <= lo) continue;
    summed += area(c === 0 ? start : restart, hi) - area(c === 0 ? start : restart, lo);
    fired += hi - lo;
  }
  return fired > 0 ? summed / fired : 1;
}

/** DoT seconds after the proc before ticking, and how long it ticks (simulate.ts). */
const DOT_TIMING: Record<string, { delay: number; length: number }> = {
  // Electricity and Gas tick at once, the others from 1 s (wiki: Damage over Time).
  slash: { delay: 1, length: 6 },
  toxin: { delay: 1, length: 6 },
  heat: { delay: 1, length: 6 },
  // A single hit: the procs of a short window 1.5 s back.
  blast: { delay: 1.5, length: 0.25 },
};

function hitOnce(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions): EnemyHit {
  if (options.steadyStatus && options.at === undefined) return fightLengthHit(snapshot, build, scaled, options);
  // Overguard takes only Cold (at most 4 stacks), so its layer gets a crit of its own.
  const overguardBuild = options.steadyStatus && scaled.overguard > 0 ? withSteadyCrit(build, options.at ?? Infinity, true) : null;
  if (options.steadyStatus) build = withSteadyCrit(build, options.at ?? Infinity, false, scaled.enemy.boss === true, options.coldBonus);
  const warnings: string[] = [];
  const armor = scaled.pools.find((pool) => pool.category === 'armor');
  const shields = scaled.pools.filter((pool) => pool.category === 'shield');
  const health = scaled.pools.filter((pool) => pool.category === 'health' || pool.category === 'object');

  // Damage 3.0: the faction health class decides the modifier, once, for every pool. The
  // pools still say what exists (armour, shields, health) and how much of it, nothing else.
  const healthClass = scaled.enemy.healthClass;
  if (!health.length) warnings.push('enemy has no health pool in the dataset; health damage is still reported');
  const shieldType = shields[0]?.type ?? null;

  // Head or body: the location multiplier scales every damage type, and head crits double the
  // critical multiplier (hit.ts).
  const hit = hitProfile(build, scaled.enemy.faction);
  const critMultiplier = hit.averageCrit;
  const totalRaw = build.damage.projectileTotal || 1;

  // Faction damage bonus (Bane mods, Roar): multiplicative with everything else and
  // only against the matching faction. `all` is Roar, which applies to every faction.
  const factionKey = (scaled.enemy.faction ?? '').toLowerCase();
  const factionMultiplier = 1 + (build.factionBonus[factionKey] ?? 0) + (build.factionBonus.all ?? 0);

  // Status debuffs the player keeps up on the target.
  // The pool's amount is the level-1 armour, which a base-armour reduction has to be scaled by.
  const debuffs: DotContext = { ...build.debuffs, armorBase: armor?.amount };
  if (options.steadyStatus) Object.assign(debuffs, steadyStatusDebuffs(build, options.at));
  const viral = viralMultiplier(debuffs.viralStacks ?? 0);
  // Magnetic amplifies damage to shields and Overguard the way Viral does health (simulate.ts).
  const magnetic = viralMultiplier(debuffs.magneticStacks ?? 0);
  const armorAfterStatus = effectiveArmor(scaled.armor, debuffs);

  const breakdown: TypeBreakdown[] = [];
  let perProjectileShield = 0;
  let perProjectileHealth = 0;
  let perProjectileOverguard = 0;

  for (const type of DAMAGE_TYPES) {
    const raw = build.damage.perProjectile[type] ?? 0;
    if (raw <= 0) continue;
    const landed = raw * hit.location;

    const healthMod = healthModifier(snapshot, type, healthClass);
    const dr = armor ? armorDamageReduction(armorAfterStatus) : 0;
    // Wiki (Armor): "When damage is reduced from armor, each damage type has a minimum damage
    // of 1" — a Braton always does at least 3 against an armoured target. Verified in game:
    // an unmodded Soma Prime (3 damage types) deals exactly 3 to a level 101 Elite Frontier
    // Lancer, where every type would otherwise round to under 1.
    const armorFloor = armor ? 1 : 0;
    // Viral amplifies all damage dealt to health, direct hits included.
    const toHealth = Math.max(landed * (1 + healthMod) * (1 - dr) * viral, armorFloor);

    // Overguard is a health class of its own: Void +50%, neutral to everything else, no
    // armour, and not bypassed by Toxin; Magnetic stacks amplify it.
    perProjectileOverguard += landed * (1 + healthModifier(snapshot, type, 'Overguard')) * (build.overguardDamageMultiplier ?? 1) * magnetic;

    const shieldMod = healthModifier(snapshot, type, healthClass);
    const bypassesShield = type === 'toxin' && scaled.enemy.toxinBypassesShields;
    const toShield = shieldType && !bypassesShield ? landed * (1 + shieldMod) * shieldTakes(scaled.enemy, type) * magnetic : 0;

    breakdown.push({
      type,
      raw,
      healthMultiplier: (1 + healthMod) * (1 - dr),
      toHealth,
      toShield,
      procShare: raw / totalRaw,
    });
    perProjectileHealth += toHealth;
    perProjectileShield += toShield;
  }

  // Toxin that bypasses shields still eats health while shields are up.
  const bypassProjectile =
    breakdown
      .filter((entry) => entry.type === 'toxin' && scaled.enemy.toxinBypassesShields)
      .reduce((sum, entry) => sum + entry.toHealth, 0) * factionMultiplier;

  const shots = build.multishot;
  // Cascadia Empowered (wiki): every proc adds flat damage of its own type; no crit, weak point
  // or mod scaling, only faction and the target's resistances. Statuses do not land on Overguard.
  let procHealth = 0;
  let procShield = 0;
  if (build.procDamage) {
    const dr = armor ? armorDamageReduction(armorAfterStatus) : 0;
    const procs: [DamageType, number][] = DAMAGE_TYPES
      .map((type): [DamageType, number] => [type, build.statusChance * ((build.damage.perProjectile[type] ?? 0) / totalRaw)]);
    for (const proc of build.forcedProcs ?? []) procs.push([proc.type, proc.chance * (proc.requiresCrit ? Math.min(1, build.critChance) : 1)]);
    for (const [type, chance] of procs) {
      if (chance <= 0) continue;
      const amount = build.procDamage * chance * shots * factionMultiplier;
      const modifier = 1 + healthModifier(snapshot, type, healthClass);
      procHealth += amount * modifier * (1 - dr) * viral;
      if (shieldType && !(type === 'toxin' && scaled.enemy.toxinBypassesShields)) procShield += amount * modifier * shieldTakes(scaled.enemy, type) * magnetic;
    }
  }
  const damagePerShotShield = perProjectileShield * critMultiplier * shots * factionMultiplier + procShield;
  const damagePerShotHealth = perProjectileHealth * critMultiplier * shots * factionMultiplier + procHealth;
  const overguardCrit = overguardBuild ? hitProfile(overguardBuild, scaled.enemy.faction).averageCrit : critMultiplier;
  const damagePerShotOverguard = perProjectileOverguard * overguardCrit * shots * factionMultiplier;

  // Sequential kill, as rates rather than shots so status damage counts:
  // shields first (shield-capable direct damage + DoT), then health (direct + DoT).
  const dot = computeDot(snapshot, build, { scaled, context: debuffs, factionMultiplier });
  // A short fight only sees the ticks that land before the kill.
  if (options.steadyStatus && options.at !== undefined && options.at !== Infinity) {
    const durationScale = 1 + Math.max(-0.9, build.statusDurationBonus ?? 0);
    for (const entry of dot) {
      const timing = DOT_TIMING[entry.type] ?? { delay: 0, length: 6 };
      const length = entry.type === 'blast' ? timing.length : timing.length * durationScale;
      let share = firedWithin(build, options.at - timing.delay, length) / length;
      if (entry.type === 'heat') {
        // Heat (simulate.ts): once the chain is 1 s old every stack on it ticks, and dense procs
        // keep refreshing them all: the stacks blend from the window's procs to all since it began.
        const window = entry.procsPerSecond * firedWithin(build, options.at, length);
        const all = entry.procsPerSecond * firedWithin(build, options.at, options.at);
        const stacks = options.at >= timing.delay ? window + (1 - Math.exp(-window)) * (all - window) : 0;
        share = entry.procsPerSecond > 0 ? stacks / (entry.procsPerSecond * entry.ticks) : 0;
      }
      entry.dps *= share;
      entry.shieldDps *= share;
    }
  }
  // A ramping beam's hits and the procs they seed are weaker early on (steady estimate only).
  const beam = options.steadyStatus ? options.beam ?? beamShare(build, Infinity) : 1;
  const dotDps = beam * dot.reduce((sum, entry) => sum + entry.dps, 0);
  // Ticks hit shields too, Slash included (U27.2); bypassing Toxin goes to health instead (not counted there).
  const dotShieldDps = shieldType
    ? beam * magnetic * dot.reduce((sum, entry) => sum + (entry.type === 'toxin' && scaled.enemy.toxinBypassesShields ? 0
      : entry.shieldDps * shieldTakes(scaled.enemy, TICK_DAMAGE_TYPE[entry.type] ?? entry.type)), 0)
    : 0;
  const pullsPerSecond = sustainedPulls(build);

  // `undefined` means "automatic" (Eidolons); `null`/"none" means the caller explicitly
  // turned attenuation off.
  const attenuation = options.attenuation !== undefined
    ? resolveAttenuation(options.attenuation, scaled.health)
    : resolveAttenuation(automaticAttenuation(scaled.enemy), scaled.health);
  /**
   * Caps a direct-damage rate before flat DR.
   *
   * Per instance, the wiki gives the hyperbolic formula used by the Hemocyte/Archon family:
   *   attenuated = damage x MDPI / (damage x multishot + MDPI)
   * which approaches MDPI/multishot per pellet as the hit grows. The per-second cap is applied
   * on top; its exponential smoothing is not modelled.
   */
  const cappedDirect = (dps: number, perShot: number): number => {
    if (!attenuation) return dps;
    const pellets = Math.max(1, build.multishot);
    if (attenuation.mdpi > 0 && perShot > 0) {
      const perPellet = perShot / pellets;
      const attenuatedPerPellet = (perPellet * attenuation.mdpi) / (perPellet * pellets + attenuation.mdpi);
      const byInstance = attenuatedPerPellet * pellets * pullsPerSecond;
      return Math.min(dps, byInstance, attenuation.mdps > 0 ? attenuation.mdps : Infinity);
    }
    return Math.min(dps, attenuation.mdps > 0 ? attenuation.mdps : Infinity);
  };
  const flatFactor = attenuation ? 1 - attenuation.flatDr : 1;
  const statusFactor = attenuation ? flatFactor * (1 - attenuation.statusDr) : 1;
  // Mid-fight (steady estimate): the trigger fires faster inside a magazine, not at all reloading.
  const firePulls = pullsPerSecond * (options.firing ?? 1) * beam;
  const directHealthDps = damagePerShotHealth * firePulls;
  const directShieldDps = damagePerShotShield * firePulls;
  const directOverguardDps = damagePerShotOverguard * firePulls;
  const effectiveHealthDps = attenuation
    ? Math.min(
        cappedDirect(directHealthDps, damagePerShotHealth) * flatFactor
          + Math.min(dotDps * statusFactor, attenuation.mdps > 0 ? attenuation.mdps : Infinity),
        attenuation.mdps > 0 ? attenuation.mdps : Infinity,
      )
    : directHealthDps + dotDps;
  const effectiveShieldDps = attenuation
    ? Math.min(
        cappedDirect(directShieldDps, damagePerShotShield) * flatFactor
          + Math.min(dotShieldDps * statusFactor, attenuation.mdps > 0 ? attenuation.mdps : Infinity),
        attenuation.mdps > 0 ? attenuation.mdps : Infinity,
      )
    : directShieldDps + dotShieldDps;
  const effectiveOverguardDps = attenuation
    ? cappedDirect(directOverguardDps, damagePerShotOverguard) * flatFactor
    : directOverguardDps;

  const shieldDps = effectiveShieldDps;
  const healthDps = effectiveHealthDps;
  const overguardDps = effectiveOverguardDps;
  const totalPool = scaled.overguard + scaled.shield + scaled.health;

  // Shield-bypassing damage (Toxin) chews health while the shields are up.
  const layerDps: LayerDps = { overguard: overguardDps, shield: shieldDps, health: healthDps, bypass: bypassProjectile * critMultiplier * build.multishot * firePulls };
  const seconds = spendLayers({ overguard: scaled.overguard, shield: scaled.shield, health: scaled.health }, Infinity, layerDps);
  let shotsToKill = seconds === null ? Infinity : seconds * pullsPerSecond;

  let timeToKill = Number.isFinite(shotsToKill) && pullsPerSecond > 0 ? shotsToKill / pullsPerSecond : null;
  let simulation: SimulationResult | null = null;
  let runKills = 1;
  if (options.simulate && !attenuation) {
    const input = options.input;
    const sources = input ? arcaneBuildUp(snapshot, input, build) : [];
    // Ammo buffs (ammoHit) priced the ammo cost for this build: the re-resolved ones keep it.
    const resolveAt = (stacks: Record<string, number>): ResolvedBuild => {
      const next = resolveBuild(snapshot, { ...input!, sourceStacks: { ...(input!.sourceStacks ?? {}), ...stacks } });
      return build.ammo?.buffs.length ? { ...next, ammo: build.ammo } : next;
    };
    const run = { factionMultiplier, debuffs, estimate: timeToKill, buildUp: sources.length ? { sources, resolveAt } : undefined };
    simulation = simulateKill(snapshot, build, scaled, run);
    // A run of kills: each next target is shot from the trigger state the last one left.
    const kills = Math.min(MAX_KILLS, Math.max(1, Math.floor(options.kills ?? 1)));
    let runSeconds = simulation.timeToKill ?? 0;
    let runPulls = simulation.shots;
    let done = simulation.timeToKill === null ? 0 : 1;
    for (let trigger = simulation.trigger; done > 0 && done < kills; done++) {
      const next = simulateKill(snapshot, build, scaled, { ...run, trigger });
      if (next.timeToKill === null) break;
      runSeconds += next.timeToKill;
      runPulls += next.shots;
      trigger = next.trigger;
    }
    const stacks = Object.entries(simulation.arcaneStacks ?? {});
    if (stacks.length) warnings.push(`arcane stacks build up in the fight: ${stacks.map(([name, value]) => `${name} ${String(value)} at the kill`).join(', ')}`);
    if (simulation.timeToKill !== null) {
      timeToKill = runSeconds / done;
      shotsToKill = runPulls / done;
      if (done > 1) runKills = done;
    } else if (timeToKill !== null) {
      // Killable, but slower than the simulation's horizon: keep the steady-state estimate.
      warnings.push(`fight longer than the simulation horizon; time to kill is the steady-state estimate`);
    }
  }

  // Against this target: the rate that actually removes its pools, Overguard and shields
  // included. With no Overguard or shields this is the old health rate, so the documented
  // health/totalDps == timeToKill relation still holds for a plain Bombard.
  const totalDps = timeToKill !== null && timeToKill > 0 ? totalPool / timeToKill : healthDps + overguardDps;
  // A chained Incarnon (Torid) hits nearby enemies at a fraction of the previous link. The
  // primary target is unchanged; the extra targets share the same profile here, which is an
  // approximation (health types, armour and distance differ in a real group).
  const requestedTargets = Math.max(1, Math.floor(options.targets ?? 1));
  const chain = build.incarnonFormActive ? build.weapon.incarnonFormChain : undefined;
  let multiTargetFactor = 1;
  let multiTargetDps: number | null = null;
  if (requestedTargets > 1 && chain) {
    const links = Math.min(requestedTargets - 1, chain.maxTargets);
    let share = 1;
    for (let link = 0; link < links; link++) {
      share *= chain.falloff;
      multiTargetFactor += share;
    }
    multiTargetDps = totalDps * multiTargetFactor;
    warnings.push(`Chain: ${String(links)} extra target(s) at 75% per link, same profile assumed`);
  } else if (requestedTargets > 1) {
    // One AoE shot: the primary target takes the whole profile, the others only the radial
    // share (the direct hit is a single point). Same target profile and distance assumed.
    let secondaryShare = 0;
    if (build.incarnonFormActive && build.weapon.incarnonFormExtra?.length) {
      const extra = build.weapon.incarnonFormExtra[0];
      const distance = build.aoeDistance ?? 0;
      const falloff = extra.falloff ? Math.max(0, 1 - extra.falloff.reduction * (
        distance <= extra.falloff.start ? 0
        : distance >= extra.falloff.end ? 1
        : (distance - extra.falloff.start) / (extra.falloff.end - extra.falloff.start)
      )) : 1;
      secondaryShare = (1 - (build.weapon.incarnonFormDirectShare ?? 1)) * falloff;
    } else {
      const radial = build.weapon.modes.find((mode) => mode.falloff);
      if (radial?.falloff) {
        const damageKeys = ['impact','puncture','slash','heat','cold','electricity','toxin','blast','corrosive','gas','magnetic','radiation','viral','true','void','tau'] as const;
        const sum = (stats: Record<string, number>) => damageKeys.reduce((total, key) => total + (stats[key] ?? 0), 0);
        const radialTotal = sum(radial.stats as unknown as Record<string, number>);
        const baseTotal = sum(build.weapon.stats as unknown as Record<string, number>);
        const distance = build.aoeDistance ?? 0;
        const { start, end, reduction } = radial.falloff;
        const falloff = distance <= start ? 1
          : distance >= end ? Math.max(0, 1 - reduction)
          : 1 - reduction * ((distance - start) / (end - start));
        secondaryShare = baseTotal > 0 ? (radialTotal / baseTotal) * falloff : 0;
      }
    }
    if (secondaryShare > 0) {
      multiTargetFactor = 1 + (requestedTargets - 1) * secondaryShare;
      multiTargetDps = totalDps * multiTargetFactor;
      warnings.push(`AoE group: ${String(requestedTargets - 1)} extra target(s) at the same distance, radial share ${(secondaryShare * 100).toFixed(0)}%`);
    } else if (!build.irradiateShare) {
      warnings.push(`multi-target is not modelled for this weapon; ${String(requestedTargets)} targets ignored`);
    }
  }
  // Secondary Irradiate (wiki): a direct hit on a target with 10 Radiation stacks deals the
  // arcane's share of that hit to every enemy nearby. The share of hits that qualify is
  // P(N >= 10) for the steady Radiation stack count (12 s each, like Debilitate's).
  // shortcut: the spread hit is valued like the original body hit (the wiki: elemental mods 33%
  // less effective, no weak-point bonus, own crit roll); split the hit by type if it matters.
  if (requestedTargets > 1 && build.irradiateShare > 0 && totalDps > 0) {
    const own = procRates(build, pullsPerSecond, hit.critChance)('radiation');
    const rate = own.natural + own.forced + (arcaneProcRates(build, pullsPerSecond, () => 0).radiation ?? 0);
    const up = atLeastTen(rate * 12 * (1 + Math.max(-0.9, build.statusDurationBonus ?? 0)));
    if (up > 0) {
      multiTargetDps = totalDps * multiTargetFactor + (requestedTargets - 1) * build.irradiateShare * up * directHealthDps;
      multiTargetFactor = multiTargetDps / totalDps;
      warnings.push(`Secondary Irradiate: ${String(requestedTargets - 1)} nearby target(s) take ${(build.irradiateShare * 100).toFixed(0)}% of the direct hit, ${(up * 100).toFixed(0)}% of hits on 10 Radiation stacks`);
    }
  }
  // Electricity chain, Gas cloud and Blast burst: each kill leaves the others with a share c of
  // their health gone, so enemy j needs only (1 - j c) of a full kill. The simulation counts the
  // spread it saw; the steady estimate takes the Electricity and Gas dps over the kill plus the
  // Blast stacks pending at death (1.5 s of procs, 300% instead of 30%).
  // shortcut: kill time scales with the health left (status ramp-up ignored); a kill inside a
  // reload or a spread past one pool's health is not refined.
  let groupTimeToKill: number | null = null;
  if (requestedTargets > 1 && timeToKill !== null && scaled.health > 0) {
    const blastEntry = dot.find((entry) => entry.type === 'blast');
    // Fewer than 10 stacks in the delay: those pending at death (300% each). Otherwise every
    // 10 procs burst at 300% each.
    const blastStacks = blastEntry ? blastEntry.procsPerSecond * 1.5 * (1 + Math.max(-0.9, build.statusDurationBonus ?? 0)) : 0;
    const blastPending = !blastEntry ? 0
      : blastStacks < 10 ? 10 * blastEntry.damagePerProc * blastStacks
      : 10 * blastEntry.damagePerProc * blastEntry.procsPerSecond * timeToKill;
    // Exodia Force (zaw arcane): half of the status events hit every enemy within 6m for its share of the weapon's damage.
    const exodiaDps = 0.5 * build.exodiaForceShare * Math.min(1, build.statusChance) * directHealthDps;
    const steadySpread = exodiaDps * timeToKill + beam * dot.filter((entry) => entry.type === 'electricity' || entry.type === 'gas').reduce((sum, entry) => sum + entry.dps, 0) * timeToKill + blastPending;
    const spreadSeconds = simulation?.timeToKill ?? timeToKill;
    const spread = simulation?.timeToKill ? simulation.spreadDamage + exodiaDps * spreadSeconds : steadySpread;
    const carried = Math.min(1, spread / scaled.health);
    let work = 0;
    for (let enemy = 0; enemy < requestedTargets; enemy++) work += Math.max(0, 1 - enemy * carried);
    groupTimeToKill = timeToKill * work;
    if (spread > 0) {
      multiTargetDps = (multiTargetDps ?? totalDps) + (requestedTargets - 1) * spread / spreadSeconds;
      multiTargetFactor = multiTargetDps / totalDps;
      warnings.push(`Spread: Electricity/Gas/Blast take ${(carried * 100).toFixed(0)}% of each neighbour's health per kill; ${String(requestedTargets)} enemies cleared in ${groupTimeToKill.toFixed(1)} s`);
    }
  }
  const num = (value: number): string => value.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (scaled.overguard > 0) {
    warnings.push('Overguard: direct damage only, status DoT not applied; Magnetic amplification not modelled');
  }
  if (attenuation) {
    warnings.push(
      `Damage attenuation ${attenuation.id}: caps ${num(attenuation.mdpi)} per hit and `
      + `${num(attenuation.mdps)} per second applied; exponential smoothing not modelled (TTK is conservative)`,
    );
    if (automaticAttenuation(scaled.enemy) && !options.attenuation) {
      warnings.push('Eidolon joints and invulnerability phases are not modelled; the caps apply to the whole health pool');
    }
  }
  const bestType = breakdown.reduce<{ type: DamageType; multiplier: number } | null>(
    (best, entry) => (!best || entry.healthMultiplier > best.multiplier ? { type: entry.type, multiplier: entry.healthMultiplier } : best),
    null,
  );

  return {
    level: scaled.level,
    health: scaled.health,
    shield: scaled.shield,
    // The armour actually applied, after strips: reporting the enemy's own value would make a
    // stripped target look untouched.
    armor: armorAfterStatus,
    breakdown,
    damagePerShotShield,
    damagePerShotHealth,
    damagePerShotOverguard,
    overguard: scaled.overguard,
    overguardDps: effectiveOverguardDps,
    layerDps,
    attenuation,
    multiTargetDps,
    multiTargetFactor,
    multiTargetTargets: requestedTargets,
    groupTimeToKill,
    shotsToKill,
    timeToKill,
    killsPerMinute: runKills > 1 && timeToKill ? 60 / timeToKill : killRate(build, shotsToKill),
    factionMultiplier,
    hit,
    simulation,
    dot,
    totalDps,
    bestType,
    warnings,
  };
}

/** Stacks `seconds` into the fight: the procs of the last `life` seconds, up to the cap. */
function stacksAt(build: ResolvedBuild, procs: number, life: number, cap: number, seconds: number): number {
  return Math.min(cap, procs * firedWithin(build, seconds, life));
}

/**
 * Puncture, Cold and Tau from the build's own procs, as the simulation applies them (simulate.ts),
 * all additive after mods: Puncture +5% crit chance per stack (5, 10 s); Cold +0.1, then +0.05 per
 * stack, to the crit multiplier (+0.5 at 9, 6 s; Cryogenic adds stacks per Puncture proc); Tau
 * +10% status chance per stack (10, 8 s). Ten Cold procs in a window freeze the target: +1.0 for
 * 3 s, then 3 stacks back and 7 more procs to the next freeze. On Overguard only Cold lands, at
 * most 4 stacks and no freeze (simulate.ts); a boss takes all statuses but Cold to 4, no freeze.
 */
function withSteadyCrit(build: ResolvedBuild, seconds: number, overguard = false, boss = false, settledCold?: number): ResolvedBuild {
  const pulls = sustainedPulls(build);
  const duration = 1 + Math.max(-0.9, build.statusDurationBonus ?? 0);
  const rates = procRates(build, pulls, hitProfile(build, null).critChance);
  const own = (type: DamageType): number => rates(type).natural + rates(type).forced;
  const extra = arcaneProcRates(build, pulls, own);
  const rate = (type: DamageType): number => own(type) + (extra[type] ?? 0);
  const puncture = overguard ? 0 : stacksAt(build, rate('puncture'), 10 * duration, 5, seconds);
  // Cryogenic's Cold per Puncture proc is in `extra` already (arcaneProcRates).
  const coldRate = rate('cold');
  const cold = stacksAt(build, coldRate, 6 * duration, overguard || boss ? COLD_OVERGUARD_CAP : Infinity, seconds);
  const tau = overguard ? 0 : stacksAt(build, rate('tau'), 8 * duration, 10, seconds);
  if (puncture <= 0 && cold <= 0 && tau <= 0) return build;
  return {
    ...build,
    critChance: build.critChance + 0.05 * puncture,
    critMultiplier: build.critMultiplier + (settledCold !== undefined && !overguard && !boss ? settledCold : coldCritBonus(cold, coldRate, duration, !overguard && !boss)),
    statusChance: build.statusChance * (1 + Math.min(1, 0.1 * tau)),
  };
}

/**
 * Cold's crit multiplier bonus from `procs` in its window: +0.1, then +0.05 per stack to +0.5 at 9.
 * Once ten land, the frozen share of each freeze cycle gets +1.0 and the rest the average of
 * stacks 3-9 (+0.35). Mirrored in src/web/gpu-search.js.
 */
function coldCritBonus(procs: number, rate: number, duration: number, canFreeze: boolean): number {
  if (!(procs > 0)) return 0;
  if (!canFreeze || procs < 10) return Math.min(0.5, 0.1 + 0.05 * (procs - 1));
  const frozen = 3 * duration / (3 * duration + 7 / rate);
  return frozen + (1 - frozen) * 0.35;
}

/** Cold procs per trigger pull from the build's own procs (Cryogenic's included), as withSteadyCrit counts them. */
function coldProcsPerPull(build: ResolvedBuild): number {
  const pulls = sustainedPulls(build);
  const rates = procRates(build, pulls, hitProfile(build, null).critChance);
  const own = (type: DamageType): number => rates(type).natural + rates(type).forced;
  return (own('cold') + (arcaneProcRates(build, pulls, own).cold ?? 0)) / pulls;
}

/**
 * Cold's crit multiplier bonus averaged over the shots of a settled magazine cycle, by stepping
 * the stacks the way the simulation does: procs while the trigger is held, a 6 s window, the
 * freeze at 10 (+1.0 for 3 s, no new procs, 3 stacks back after). Stacks peak inside a magazine
 * and fall in the reload, so the freeze and the +0.5 cap bite there even where the mean over the
 * cycle stays below them (Soma Prime: mean 8 stacks, froze 36% of the shots, #68). Null: no Cold.
 */
function settledColdBonus(build: ResolvedBuild, cycle: number): number | null {
  const perPull = coldProcsPerPull(build);
  if (!(perPull > 0) || !Number.isFinite(cycle) || !(cycle > 0)) return null;
  const duration = 1 + Math.max(-0.9, build.statusDurationBonus ?? 0);
  const dt = Math.max(0.05, cycle / 200);
  const window = Math.max(1, Math.round((6 * duration) / dt));
  const steps = Math.ceil((8 * cycle) / dt);
  const recordFrom = Math.floor(steps / 2);
  const procs = new Float64Array(steps);
  let total = 0;
  let frozenUntil = -1;
  let weighted = 0;
  let pulls = 0;
  for (let i = 0; i < steps; i++) {
    const t = i * dt;
    if (i >= window) total -= procs[i - window];
    if (frozenUntil >= 0 && t >= frozenUntil) {
      frozenUntil = -1;
      procs[i] += COLD_AFTER_FREEZE;
      total += COLD_AFTER_FREEZE;
    }
    if (frozenUntil < 0 && total >= COLD_FREEZE_STACKS) {
      frozenUntil = t + COLD_FREEZE_SECONDS * duration;
      procs.fill(0, Math.max(0, i - window), i + 1);
      total = 0;
    }
    const frozen = frozenUntil >= 0;
    const fired = pullsBy(build, t + dt) - pullsBy(build, t);
    if (i >= recordFrom) {
      weighted += fired * (frozen ? COLD_FROZEN_BONUS : Math.max(0, Math.min(0.5, total > 0 ? 0.1 + 0.05 * (total - 1) : 0)));
      pulls += fired;
    }
    if (!frozen) {
      procs[i] += fired * perPull;
      total += fired * perPull;
    }
  }
  return pulls > 0 ? weighted / pulls : null;
}

const COLD_FREEZE_STACKS = 10;
const COLD_FREEZE_SECONDS = 3;
const COLD_FROZEN_BONUS = 1;
const COLD_AFTER_FREEZE = 3;

/** Cold stacks an Overguarded target or a boss takes (simulate.ts COLD_OVERGUARD_CAP). */
const COLD_OVERGUARD_CAP = 4;

/** Heat's armour strip rises by these every 0.5 s of the chain, to 50% (simulate.ts). */
const HEAT_RAMP_STEPS = [0.15, 0.15, 0.1, 0.1];

/** Expected status procs per trigger pull, by damage type. */
export function statusProcs(build: ResolvedBuild): { type: DamageType; procs: number }[] {
  const totalRaw = build.damage.projectileTotal || 1;
  const perShot = build.statusChance * build.multishot;
  return (Object.entries(build.damage.perProjectile) as [DamageType, number][])
    .filter(([, amount]) => amount > 0)
    .map(([type, amount]) => ({ type, procs: perShot * (amount / totalRaw) }));
}

/**
 * Status stacks a build keeps up on its own at a steady rate of fire (procs per second x the
 * status duration, capped), for the `steadyStatus` option. Player-given stacks are a floor.
 * With a time into the fight, the state by then: stacks rise at the proc rate from 0, and Heat's
 * strip climbs 15/30/40/50% every 0.5 s (simulate.ts).
 */
export function steadyStatusDebuffs(build: ResolvedBuild, seconds = Infinity): Pick<DotContext, 'viralStacks' | 'magneticStacks' | 'corrosiveStacks' | 'heatStrip'> {
  const pulls = sustainedPulls(build);
  const duration = 1 + Math.max(-0.9, build.statusDurationBonus ?? 0);
  const rates = procRates(build, pulls, hitProfile(build, null).critChance);
  const rate = (type: DamageType): number => rates(type).natural + rates(type).forced;
  // Arcanes add procs: Encumber's random statuses, Debilitate's base statuses (dot.ts).
  const extra = arcaneProcRates(build, pulls, rate);
  const stacks = (procs: number, life: number, cap: number): number => stacksAt(build, procs, life, cap, seconds);
  const viral = stacks(rate('viral') + (extra.viral ?? 0), 6 * duration, 10);
  const magnetic = stacks(rate('magnetic') + (extra.magnetic ?? 0), 6 * duration, 10);
  const corrosive = stacks(rate('corrosive') + (extra.corrosive ?? 0), 8 * duration, 10 + (build.corrosiveCapBonus ?? 0));
  const ramp = HEAT_RAMP_STEPS.reduce((sum, rise, i) => sum + rise * rampAt(seconds, 0.5 * (i + 1) * duration, 0), 0);
  const heat = ramp * (1 - Math.exp(-stacks(rate('heat') + (extra.heat ?? 0), 6 * duration, Infinity)));
  return {
    viralStacks: Math.max(viral, build.debuffs?.viralStacks ?? 0),
    magneticStacks: magnetic,
    corrosiveStacks: Math.max(corrosive, build.debuffs?.corrosiveStacks ?? 0),
    heatStrip: heat,
  };
}
