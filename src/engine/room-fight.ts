/**
 * The fights the room (room.ts) asks about (#261, part A): a FightCurve per fight of a run of
 * kills, from the steady estimate or the simulation (a trace of the fight) or from the plain hit
 * (linear). Statuses start fresh on each target, so a target that needs `x` enemies' worth of
 * damage dies when a fresh fight has dealt `x`: the curve answers every pre-damaged or
 * falloff-weakened target, where "kill time x health left" is up to 2x off (docs/formulas.md, Room).
 */
import { falloffFactor } from './build.ts';
import { activeChain, attackTrigger } from './attacks.ts';
import type { ResolvedBuild } from './build.ts';
import { curveAt, ROOM_SIDE, runRoom } from './room.ts';
import type { FightAt, FightCurve, MissionOptions, MissionResult, Movement, PullDamage, RoomChain, RoomSetup, RoomSwing } from './room.ts';
import { pullsBy, dotTicks, sustainedPulls } from './dot.ts';
import { influenceMiss } from './influence.ts';
import { cloudRadius } from './room-burn.ts';
import type { GasCloud } from './room-burn.ts';
import { movementAbilitiesOf } from './movement.ts';
import { aoeOf } from './room-aoe.ts';
import type { Explosion } from './room-aoe.ts';
import { findWarframe } from '../data.ts';
import type { Snapshot } from '../types.ts';

/** One source whose damage a kill spreads to the enemies around the dying target. */
export interface SpreadSource { source: string; radius: number; shared?: boolean; fromPlayer?: boolean; /** A status of the enemy hit: every enemy a swing hits spreads it (#396). */ status?: boolean }

/**
 * Where a kill's damage goes, in the order of FightCurve.spreadAt. Radii from the wiki: Electricity 3 m (Damage/Electricity
 * Damage), Blast 5 m with no falloff (Damage/Blast Damage), Gas 3 m growing 0.3 m per stack (gasRadius); Exodia Force 6 m
 * around the player, fading to nothing at its edge (wiki, Exodia Force), the residual zone 9 m (docs/formulas.md, Residual zones), Corecracker's overspheres 30 m with 3 beams
 * shared by the enemies in reach (exalted.ts); Secondary Irradiate 4.5 m + 0.5 m per rank (irradiateRadius).
 */
export const SPREADS: SpreadSource[] = [
  { source: 'electricity', radius: 3, status: true },
  { source: 'gas', radius: 3, status: true },
  { source: 'blast', radius: 5, status: true },
  { source: 'exodia', radius: 6, fromPlayer: true },
  { source: 'zone', radius: 9 },
  { source: 'overspheres', radius: 30, shared: true },
  { source: 'irradiate', radius: 7 },
];

/** How long a Gas proc stays on the target: the stacks that are up at once. */
const GAS_SECONDS = 6;

/**
 * Gas cloud radius: 3 m, 0.3 m more per stack after the first, 10 stacks (wiki, Damage/Gas Damage says "up to 6 meters in
 * total after 10 stacks"; the steps give 5.7 m, and the steps are followed).
 */
export function gasRadius(procsPerSecond: number, seconds = GAS_SECONDS): number {
  return cloudRadius(procsPerSecond * seconds);
}

/** Secondary Irradiate's radius (wiki): 80% of the hit within 4.5 m at rank 0, 20% and 0.5 m more a rank. */
export const irradiateRadius = (share: number): number => (share > 0 ? 4.5 + 2.5 * (share - 0.8) : 0);

/** A source's radius for this build. */
function radiusOf(spread: SpreadSource, build: ResolvedBuild, gasProcs: number): number {
  if (spread.source === 'gas') return gasRadius(gasProcs, statusSeconds(build));
  return spread.source === 'irradiate' ? irradiateRadius(build.irradiateShare) : spread.radius;
}

/** The trigger pulls of a fight by its seconds: a kill is at least one whole pull. */
const pullsOfKill = (build: ResolvedBuild) => (seconds: number): number => (seconds > 0 ? Math.max(1, pullsBy(build, seconds)) : 0);

/** The Gas this build puts on a target (#389), for the cloud's growth and what it leaves behind; undefined without Gas procs. */
export function gasCloudOf(build: ResolvedBuild, procs: number): GasCloud | undefined {
  if (procs <= 0) return undefined;
  const duration = 1 + Math.max(-0.9, build.statusDurationBonus);
  return { procs, perPull: procs / sustainedPulls(build), pulls: pullsOfKill(build), seconds: GAS_SECONDS * duration, ticks: dotTicks(duration) };
}

/** The target's state at a moment of a fight: pools left (all three summed) and the spread dealt so far. */
export interface TracePoint { t: number; left: number; electricity: number; gas: number; blast?: number }

/** What one fight of a run gives a curve. */
export interface CurveFight {
  points: TracePoint[];
  /** Seconds the fight took; null when it never killed (the points then end where it gave up). */
  seconds: number | null;
  /** The Blast burst (health damage) of a fight that ends at `seconds`; absent: read off the points (the simulation's). */
  blastAt?: (seconds: number) => number;
  /** Exodia Force, residual zone and overspheres damage of a fight that ends at `seconds`; absent: none. */
  extrasAt?: (seconds: number) => number[];
  /** What single procs deal at the state of a fight that ends at `seconds`; absent: nothing outlives the target. */
  pullAt?: (seconds: number) => PullDamage;
}

/** `a` and `b` blended, `share` of the way to `b`. */
function blendPull(a: PullDamage, b: PullDamage, share: number): PullDamage {
  const blend = (from: number, to: number): number => from + (to - from) * share;
  return {
    gasTick: blend(a.gasTick, b.gasTick),
    strike: blend(a.strike, b.strike),
    dot: blend(a.dot, b.dot),
    arcs: blend(a.arcs, b.arcs),
    clouds: blend(a.clouds, b.clouds),
    bleed: blend(a.bleed, b.bleed),
    shock: blend(a.shock, b.shock),
    hit: blend(a.hit, b.hit),
  };
}

/** The value of `field` between the trace's points at `seconds` (clamped to the trace). */
function along(points: TracePoint[], seconds: number, field: 'left' | 'electricity' | 'gas' | 'blast'): number {
  const read = (point: TracePoint): number => point[field] ?? 0;
  const last = points.length - 1;
  if (seconds >= points[last].t) return read(points[last]);
  if (seconds <= points[0].t) return read(points[0]);
  let low = 0;
  let high = last;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (points[mid].t <= seconds) low = mid;
    else high = mid;
  }
  const a = points[low];
  const b = points[high];
  return b.t > a.t ? read(a) + ((read(b) - read(a)) * (seconds - a.t)) / (b.t - a.t) : read(b);
}

export const NO_PULL: PullDamage = { gasTick: 0, strike: 0, dot: 0, arcs: 0, clouds: 0, bleed: 0, shock: 0, hit: 0 };

/** Extras (Exodia Force, zone, overspheres) at a few knots of the fight, then interpolated: one hit evaluation each, not one per kill. */
const EXTRA_KNOTS = 4;

/** A fight's trace as a FightCurve. `unscaled` is the pools of one enemy: the unit of `x`. */
export class TraceCurve implements FightCurve {
  readonly phase: number;
  readonly fight: CurveFight;
  readonly unscaled: number;
  private extras: number[][] | null = null;
  private pulls: (PullDamage | undefined)[] = [];

  constructor(fight: CurveFight, phase: number, unscaled: number) {
    this.fight = fight;
    this.phase = phase;
    this.unscaled = unscaled;
  }

  private dealtAt(index: number): number {
    const { points } = this.fight;
    return (points[0].left - points[index].left) / this.unscaled;
  }

  timeFor(x: number): number | null {
    const { points } = this.fight;
    const last = points.length - 1;
    if (x <= 0) return 0;
    if (this.dealtAt(last) < x - 1e-9) return null;
    if (this.dealtAt(last) <= x) return points[last].t;
    let low = 0;
    let high = last;
    while (high - low > 1) {
      const mid = (low + high) >> 1;
      if (this.dealtAt(mid) < x) low = mid;
      else high = mid;
    }
    const [d0, d1] = [this.dealtAt(low), this.dealtAt(high)];
    return d1 > d0 ? points[low].t + ((x - d0) / (d1 - d0)) * (points[high].t - points[low].t) : points[high].t;
  }

  dealtBy(seconds: number): number {
    const { points } = this.fight;
    return (points[0].left - along(points, seconds, 'left')) / this.unscaled;
  }

  spreadAt(seconds: number): number[] {
    const { points, blastAt } = this.fight;
    const blast = blastAt ? blastAt(seconds) : along(points, seconds, 'blast');
    return [along(points, seconds, 'electricity'), along(points, seconds, 'gas'), blast, ...this.extrasAt(seconds)];
  }

  private extrasAt(seconds: number): number[] {
    const { extrasAt, points } = this.fight;
    if (!extrasAt) return [];
    const end = points[points.length - 1].t;
    const knots = this.extras ?? Array.from({ length: EXTRA_KNOTS + 1 }, (_, k) => (k === 0 ? extrasAt(0).map(() => 0) : extrasAt((end * k) / EXTRA_KNOTS)));
    this.extras = knots;
    const { low, share } = this.knotAt(seconds);
    return knots[low].map((value, i) => value + (knots[low + 1][i] - value) * share);
  }

  /** The knot at or before `seconds`, and how far it is to the next. */
  private knotAt(seconds: number): { low: number; share: number } {
    const { points } = this.fight;
    const end = points[points.length - 1].t;
    const position = end > 0 ? Math.min(EXTRA_KNOTS, Math.max(0, (seconds / end) * EXTRA_KNOTS)) : 0;
    const low = Math.min(EXTRA_KNOTS - 1, Math.floor(position));
    return { low, share: position - low };
  }

  pullAt(seconds: number): PullDamage {
    const { points, pullAt } = this.fight;
    if (!pullAt) return NO_PULL;
    const end = points[points.length - 1].t;
    const knot = (k: number): PullDamage => (this.pulls[k] ??= pullAt((end * k) / EXTRA_KNOTS));
    const { low, share } = this.knotAt(seconds);
    return blendPull(knot(low), knot(low + 1), share);
  }
}

/** The plain hit: `x` enemies' worth of damage takes `x` kill times, the spread grows in proportion. */
export class LinearCurve implements FightCurve {
  readonly phase: number;
  readonly seconds: number | null;
  readonly rate: number;
  readonly spread: (seconds: number) => number[];
  readonly pullAt: (seconds: number) => PullDamage;

  /** `rate`: enemies' worth of damage per second (what a build that never kills still deals). */
  constructor(seconds: number | null, rate: number, spread: (seconds: number) => number[], { phase = 0, pullAt = () => NO_PULL }: { phase?: number; pullAt?: (seconds: number) => PullDamage } = {}) {
    this.phase = phase;
    this.seconds = seconds;
    this.rate = rate;
    this.spread = spread;
    this.pullAt = pullAt;
  }

  timeFor(x: number): number | null {
    return this.seconds === null ? null : x * this.seconds;
  }

  dealtBy(seconds: number): number {
    return this.seconds === null ? seconds * this.rate : seconds / this.seconds;
  }

  spreadAt(seconds: number): number[] {
    return this.spread(seconds);
  }
}

/** The pool scales the room runs a fight against: 1, then geometric steps to `xMax` (each at most 1.7x the last, but at most 6 of them: past an xMax of about 11 the cap wins and the steps are wider, 2.39x for Felarx at 188). */
export function knotScales(xMax: number): number[] {
  if (xMax <= 1 + 1e-9) return [1];
  const steps = Math.min(6, Math.max(1, Math.ceil(Math.log(xMax) / Math.log(1.7))));
  return Array.from({ length: steps + 1 }, (_, k) => xMax ** (k / steps));
}

/**
 * Curves of fights against pools scaled by several factors (range falloff). A target at falloff f is a fight against pools
 * scaled by 1 / f (shields and Overguard are not "left over health": a fight against 5x pools spends its time and its statuses
 * differently from a fresh fight run on to 5 enemies' worth, #262 review), so the answer is read off the knots around that
 * scale and interpolated between them in log scale. Each knot has its own run of kills, so the magazine phase picks among them.
 */
export class KnotCurve implements FightCurve {
  readonly phase = 0;
  readonly knots: { scale: number; curves: FightCurve[] }[];
  readonly cycle: number;

  constructor(knots: { scale: number; curves: FightCurve[] }[], cycle: number) {
    this.knots = knots;
    this.cycle = cycle;
  }

  /** The knot at or above the scale, the one below it, and the weight of the upper one. */
  private around(at: FightAt | undefined, x: number): { lower: FightCurve | null; upper: FightCurve; weight: number } {
    const scale = at?.scale ?? Math.max(1, x);
    const phase = at?.phase ?? 0;
    const found = this.knots.findIndex((knot) => knot.scale >= scale - 1e-9);
    const index = found < 0 ? this.knots.length - 1 : found;
    const upper = curveAt(this.knots[index].curves, phase, this.cycle);
    if (found <= 0 || Math.abs(this.knots[index].scale - scale) < 1e-9) return { lower: null, upper, weight: 1 };
    const below = this.knots[index - 1];
    const lower = curveAt(below.curves, phase, this.cycle);
    return { lower, upper, weight: Math.log(scale / below.scale) / Math.log(this.knots[index].scale / below.scale) };
  }

  timeFor(x: number, at?: FightAt): number | null {
    const { lower, upper, weight } = this.around(at, x);
    const high = upper.timeFor(x, at);
    if (high === null || lower === null) return high;
    // The knot below may be too small to hold `x`: then the upper one alone answers.
    const low = lower.timeFor(x, at);
    return low === null ? high : low + (high - low) * weight;
  }

  dealtBy(seconds: number, at?: FightAt): number {
    const { lower, upper, weight } = this.around(at, 1);
    const high = upper.dealtBy(seconds, at);
    if (lower === null) return high;
    const low = lower.dealtBy(seconds, at);
    return low + (high - low) * weight;
  }

  spreadAt(seconds: number, at?: FightAt): number[] {
    const { lower, upper, weight } = this.around(at, 1);
    const high = upper.spreadAt(seconds, at);
    if (lower === null) return high;
    const low = lower.spreadAt(seconds, at);
    return high.map((value, i) => (low[i] ?? 0) + (value - (low[i] ?? 0)) * weight);
  }

  pullAt(seconds: number, at?: FightAt): PullDamage {
    const { lower, upper, weight } = this.around(at, 1);
    const high = upper.pullAt?.(seconds, at) ?? NO_PULL;
    return lower === null ? high : blendPull(lower.pullAt?.(seconds, at) ?? NO_PULL, high, weight);
  }
}

/** The magazine cycle's phase after a fight of `seconds` that began at `phase`: the next target is shot at once, wherever the cycle stands. */
export function nextPhase(phase: number, seconds: number | null, cycle: number): number {
  return seconds !== null && Number.isFinite(cycle) ? (phase + seconds) % cycle : phase;
}

/** Range falloff of the attack fired and its reach: what the distance to the player does to the damage. */
export interface Range {
  falloff: (distance: number) => number;
  reach: number;
  /** `x` of the farthest target in reach. */
  xMax: number;
  /** Metres from a target within which the weapon deals full damage: min(reach, falloff start); the reach alone without range falloff. */
  engage: number;
}

/**
 * The falloff of the mode fired (`build.mode`, else the weapon's first) when it is not an AoE mode: an AoE mode's falloff is
 * the explosion's, not a range falloff (wiki, Damage Falloff). Reach: the mode's `range` when the data has one, else unlimited.
 */
export function rangeOf(build: ResolvedBuild): Range {
  const mode = build.mode ?? build.weapon.modes.at(0);
  const falloff = mode && mode.trigger !== 'AoE' ? mode.falloff : undefined;
  const reach = mode?.range ?? Infinity;
  const far = Math.min(reach, Math.hypot(ROOM_SIDE / 2, ROOM_SIDE / 2));
  const factor = (distance: number): number => (falloff ? falloffFactor(falloff, distance) : 1);
  return { falloff: factor, reach, xMax: 1 / Math.max(1e-3, factor(far)), engage: Math.min(reach, falloff?.start ?? Infinity) };
}

/** The room of a run of curves: this build's spread radii and range, the enemy's health, the magazine cycle. */
export interface RoomInput {
  options: MissionOptions;
  curves: FightCurve[];
  build: ResolvedBuild;
  /** The enemy's health: the unit the spread is paid in. */
  health: number;
  /** Gas procs per second of the fight (the cloud grows with the stacks). */
  gasProcs: number;
  cycle: number;
  /** Radii instead of SPREADS' (tests). */
  radii?: number[];
  /** The attack's explosions, priced (damage.ts explosionsIn). */
  explosions?: Explosion[];
  /** Leave the radial hit out of the room (tests, #264). */
  noAoe?: boolean;
  /** The snapshot, for the frame's movement abilities (#270); without it a moving room has none. */
  snapshot?: Snapshot;
}

/** An `auto` room moves for a weapon that engages within this many metres (melee, shotguns, flamethrowers, short beams): a 30 m circle covers 28% of the room. */
export const SHORT_REACH = 30;
/** The sprint a build without a frame walks at: 7.5 m/s at the stat 1.0 (docs/formulas.md). */
export const DEFAULT_SPRINT = 7.5;
const DEFAULT_ACCELERATION = 12;

/** Whether `auto` moves: a melee weapon, or one whose full damage ends within SHORT_REACH. */
export const movesInAuto = (build: ResolvedBuild): boolean => build.weapon.category.includes('melee') || rangeOf(build).engage <= SHORT_REACH;

/**
 * The movement of a room, or none when the player stands: `off`, `auto` with a gun, or a weapon that needs no walking
 * (unlimited reach and no falloff). Without a frame in the build: sprint 7.5 m/s, no abilities, and a warning.
 */
export function movementOf(input: Pick<RoomInput, 'options' | 'build' | 'snapshot'>): { movement: Movement | undefined; warnings: string[] } {
  const { options, build, snapshot } = input;
  const on = options.move === 'on' || (options.move === 'auto' && movesInAuto(build));
  const { engage } = rangeOf(build);
  if (!on || !Number.isFinite(engage)) return { movement: undefined, warnings: [] };
  const stats = build.frameStats;
  if (!stats) {
    return {
      movement: { stats: { metersPerSecond: DEFAULT_SPRINT, acceleration: DEFAULT_ACCELERATION, abilityRange: 1 }, abilities: [], engage },
      warnings: [`mission movement: the build has no warframe (or an unknown one); sprint ${String(DEFAULT_SPRINT)} m/s and no movement abilities assumed`],
    };
  }
  const known = snapshot && stats ? findWarframe(snapshot, stats.frame).item : null;
  return { movement: { stats, abilities: movementAbilitiesOf(known?.abilities ?? []), engage }, warnings: [] };
}

export function roomSetupOf(input: RoomInput, movement?: Movement): RoomSetup {
  const { options, curves, build, health, cycle } = input;
  const range = rangeOf(build);
  const radii = input.radii ?? SPREADS.map((spread) => radiusOf(spread, build, input.gasProcs));
  const explosions = input.noAoe ? undefined : input.explosions;
  const chain = input.noAoe ? null : chainOf(build);
  const gas = input.radii ? undefined : gasCloudOf(build, input.gasProcs);
  const influence = input.radii || !build.influence ? undefined
    : { ...build.influence, lasts: statusSeconds(build), miss: influenceMiss(build), pulls: pullsOfKill(build) };
  const swing = input.radii ? null : swingOf(build);
  return {
    options, curves, cycle, reloadTime: Math.max(0, build.reloadTime), minSeconds: 1 / Math.max(0.01, build.fireRate),
    falloff: range.falloff, reach: range.reach, radii, shared: SPREADS.map((spread) => spread.shared === true), fromPlayer: SPREADS.map((spread) => spread.fromPlayer === true), health,
    ...(movement ? { movement } : {}),
    // Absent without a radial hit: the setup of a weapon with none is the setup it always was.
    ...(explosions?.length ? { explosions } : {}),
    ...(chain ? { chain } : {}),
    ...(gas ? { gas } : {}),
    ...(influence ? { influence } : {}),
    ...(swing ? { swing } : {}),
  };
}

/**
 * The chaining beam of the attack fired (#334), null without one. Wiki Torid Incarnon Genesis: the damage radius grows
 * with Firestorm (blast radius), the chain range does not; enemies in the radius but not struck by the beam take no
 * multishot, so their share is 1 / multishot of the target's.
 */
export function chainOf(build: ResolvedBuild): RoomChain | null {
  const chain = activeChain(build);
  if (!chain?.range) return null;
  return {
    links: chain.maxTargets, falloff: chain.falloff, range: chain.range,
    sphere: (chain.sphere ?? 0) * build.blastRadiusMultiplier, edge: 1 / Math.max(1, build.multishot),
    ...(chain.star ? { star: true } : {}),
  };
}

/** How long a status stays on its target: Slash, Heat, Toxin, Electricity and Gas alike. */
export const statusSeconds = (build: ResolvedBuild): number => GAS_SECONDS * (1 + Math.max(-0.9, build.statusDurationBonus));

/** The swing of the attack fired (#396), null for one that is none or whose reach is unknown. A spectral Incarnon form's explosion is no part of it (aoeOf). */
export function swingOf(build: ResolvedBuild): RoomSwing | null {
  if (build.followThrough === null || !Number.isFinite(rangeOf(build).reach)) return null;
  return {
    followThrough: build.followThrough, direct: 1 - (aoeOf(build)?.centre ?? 0),
    pulls: pullsOfKill(build), lasts: statusSeconds(build), statuses: SPREADS.map((spread) => spread.status === true),
  };
}

/** The room of the curves, and what it leaves out for this build. */
export function roomOf(input: RoomInput, onSetup?: (setup: RoomSetup) => void): { room: MissionResult; warnings: string[] } {
  const moves = movementOf(input);
  const setup = roomSetupOf(input, moves.movement);
  onSetup?.(setup);
  const room = runRoom(setup);
  const warnings: string[] = [...moves.warnings];
  const { weapon } = input.build;
  // A beam: the weapon's trigger is Held, or the mode is named Held (Basmu's), since a mode's `trigger` holds the shot type.
  const beam = attackTrigger(input.build) === 'Held' || (input.build.mode ?? weapon.modes.at(0))?.name === 'Held';
  if (!Number.isFinite(rangeOf(input.build).reach) && (weapon.category.includes('melee') || beam)) {
    warnings.push(`reach is not modelled for ${input.build.weapon.name}: every enemy in the room counts as in range`);
  }
  if (room.capped) warnings.push('room: the run stopped at 20,000 kills');
  return { room, warnings };
}
