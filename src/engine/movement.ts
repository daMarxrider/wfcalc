/**
 * Movement abilities and the travel plan (#269, part H of #261): how fast a Warframe covers a
 * distance on foot, with Slash Dash, or with Wrathful Advance.
 *
 * Pure functions, no fight and no room in here: the room loop (room.ts, #270) calls them. Energy is
 * unlimited for now (owner decision 2026-12-13): an ability is usable whenever it is off cooldown.
 * Energy upkeep is #272, the abilities' own damage #273, more abilities #275 (add a table entry).
 */
import type { FrameStats } from './frame-stats.ts';

/**
 * One movement ability. Each of `lock`, `dash` and `teleport` is optional so a new ability (#275)
 * is one more table entry. Ability Range scales every distance and speed listed here except the
 * locked dash speed; Ability Strength and Duration scale none of them.
 */
export interface MovementAbility {
  /** Exactly as `WarframeData.abilities` spells it. */
  name: string;
  /** Energy per cast at Efficiency 1. Not spent in this part (energy is unlimited); #272 prices it. */
  energyCost: number;
  /** Seconds after a cast starts until the next one can; 0 for none. */
  cooldown: number;
  /** Dash onto a target that is within `range` m x Ability Range, at `speed` m/s. Ends the trip. */
  lock?: { range: number; speed: number };
  /** An untargeted dash: up to `seconds` at `speed` m/s x Ability Range. A roll cuts it short. */
  dash?: { speed: number; seconds: number };
  /** A teleport of up to `range` m x Ability Range, no travel time. */
  teleport?: { range: number };
}

/**
 * The curated table. Numbers are from the wiki as read on 2026-12-13; anything the wiki does not
 * state is listed as a shortcut below.
 *
 * Slash Dash, https://wiki.warframe.com/w/Slash_Dash (Excalibur, Excalibur Prime and Umbra):
 *  - "Excalibur expends 25 Energy to dash forward, gaining an boost of 36 m/s to his current velocity"
 *  - "If an enemy is within 20 meters of Excalibur and 10 degrees of the reticle, then Excalibur
 *    instead will lock on to them, dash at 75 m/s"
 *  - infobox: "Range: 20 m (initial target range) 7 m (chain range) 36 m/s (initial dash velocity)",
 *    "Misc: 0.87 s (non-locked on dash time) 75 m/s (locked on dash speed)"; Duration N/A
 *  - "With high Ability Range and not aiming at enemies, players can launch themselves ... very
 *    high velocity and long distance"; the page's calculator has "Targeting range" and
 *    "Untargeted dash velocity" inputs that depend on Range. The locked 75 m/s is not listed as
 *    scaling, so it does not.
 *  - "Slash Dash can be interrupted with a roll" and "Pressing the melee button or jump button at
 *    any time during the targeted Slash Dash cast will cancel the rest of ability's targets": the
 *    free dash can be cut short, so it takes metres / speed for the part used.
 *  - No cooldown is listed.
 * Wrathful Advance, https://wiki.warframe.com/w/Wrathful_Advance (Kullervo):
 *  - "Range: 20 / 22 / 23 / 25 m teleport distance" (mod rank 0 to 3; rank 3 is 25), "1 s Cooldown",
 *    "Kullervo expends 25 Energy"
 *  - "Hold down the ability button ... then release the button to cast Wrathful Advance and
 *    teleport Kullervo for the modded distance"; "Teleport marker reaches up to the ability's
 *    modded distance" (so a shorter hop is allowed); "The tap-teleport is very fast with no casting
 *    animation"
 *  - Subsumed on another frame the targeting range is halved (10 / 11 / 11.5 / 12.5 m) but "the hold
 *    to teleport range is unchanged"; only Kullervo's own cast is modelled (Helminth is not).
 *
 * Shortcuts: straight lines, no 10 degree aiming limit, no obstacles; Casting Speed (shortens the
 * Slash Dash) is ignored; Slash Dash's end-of-cast recovery ("recovery time at the end of the cast
 * affected by Casting Speed") is not modelled, the wiki gives no number for it; the wiki does not say
 * how much speed a teleport keeps, so every cast is taken to leave the Warframe standing (it states
 * that on the ground Slash Dash's "momentum is stopped at the end of the cast"), the slower reading;
 * a roll that cuts the dash short is taken to cost 0 s (the wiki gives no recovery time);
 * the Wrathful Advance wind-up of a tap on an enemy is not modelled (hold-cast only); Slash Dash's
 * chain range is for damage, not travel.
 */
export const MOVEMENT_ABILITIES: readonly MovementAbility[] = [
  { name: 'Slash Dash', energyCost: 25, cooldown: 0, lock: { range: 20, speed: 75 }, dash: { speed: 36, seconds: 0.87 } },
  { name: 'Wrathful Advance', energyCost: 25, cooldown: 1, teleport: { range: 25 } },
];

/** The table's entries for the abilities a frame has (`WarframeData.abilities`); none for most frames. */
export const movementAbilitiesOf = (frameAbilities: readonly string[], table: readonly MovementAbility[] = MOVEMENT_ABILITIES): MovementAbility[] =>
  table.filter((ability) => frameAbilities.includes(ability.name));

/** What a plan reads from the frame stats. */
export type TravelStats = Pick<FrameStats, 'metersPerSecond' | 'acceleration' | 'abilityRange'>;

/** What a trip starts with besides the distance. */
export interface TripState {
  cooldowns?: Readonly<Record<string, number>>;
  stopWithin?: number;
}

export interface TravelPlan {
  /** Seconds from the start until the Warframe is at the stop point. */
  seconds: number;
  /** Casts per ability name (only abilities that were cast). */
  casts: Record<string, number>;
  /** Seconds of cooldown left per ability name at arrival (only those above 0). */
  cooldowns: Record<string, number>;
}

/** Seconds to cover `distance` m sprinting from a standstill, up to `top` m/s. */
export function sprintSeconds(distance: number, top: number, acceleration: number): number {
  if (distance <= 0) return 0;
  const rampTime = top / acceleration;
  const rampDistance = (top * top) / (2 * acceleration);
  if (distance <= rampDistance) return Math.sqrt((2 * distance) / acceleration);
  return rampTime + (distance - rampDistance) / top;
}

const EPS = 1e-9;
/** Depth cap of the search: casts in one plan. Far past any room distance; the rest is walked. */
const MAX_CASTS = 60;
/** Search nodes per plan. Past it the best plan found so far is returned: an upper bound, never slower than sprinting. */
const MAX_NODES = 20_000;

/** Where the walk stands (always from a standstill, every cast leaves it): metres to the stop point, clock, and when each ability is ready again (table order). */
interface Node {
  left: number;
  time: number;
  ready: readonly number[];
}

/** A finished plan from a node on: arrival time, casts per ability (table order), ready times at arrival. */
interface Outcome {
  seconds: number;
  counts: readonly number[];
  ready: readonly number[];
}

interface Context {
  stats: TravelStats;
  abilities: readonly MovementAbility[];
  /** Metres from the target at which the trip ends. */
  stop: number;
  /** Search nodes left: a deterministic cap on the work of one plan (no wall clock). */
  budget: { nodes: number };
}

/** A finite number, above 0 or (with `allowZero`) from 0, or a thrown error naming it. */
function need(value: number, what: string, allowZero = false): void {
  if (!Number.isFinite(value) || value < 0 || (!allowZero && value === 0)) throw new Error(`travelPlan: ${what} must be a finite number ${allowZero ? 'from' : 'above'} 0, got ${String(value)}`);
}

const total = (counts: readonly number[]): number => counts.reduce((sum, count) => sum + count, 0);
/** Strictly faster, or equal within rounding and with fewer casts. */
const better = (a: Outcome, b: Outcome): boolean => a.seconds < b.seconds - EPS || (a.seconds <= b.seconds + EPS && total(a.counts) < total(b.counts));

/** The node after sprinting for `seconds` more. */
function advance(ctx: Context, node: Node, seconds: number): Node {
  const { metersPerSecond: top, acceleration } = ctx.stats;
  const rampTime = top / acceleration;
  const metres = seconds <= rampTime ? 0.5 * acceleration * seconds * seconds : (top * top) / (2 * acceleration) + top * (seconds - rampTime);
  return { left: node.left - metres, time: node.time + seconds, ready: node.ready };
}

/** The distances to the stop point within which a lock or a teleport can end the trip (a dash has none: with no cooldown it is never better held back). */
function reaches(ctx: Context, ability: MovementAbility): number[] {
  const range = ctx.stats.abilityRange;
  const out: number[] = [];
  // The lock is measured to the enemy, which is `stop` metres past the stop point.
  if (ability.lock) out.push(ability.lock.range * range - ctx.stop);
  if (ability.teleport) out.push(ability.teleport.range * range);
  return out.filter((metres) => metres > EPS);
}

/** When to try casting an ability: as soon as it is ready, and when the target comes within each of its reaches. */
function castTimes(ctx: Context, node: Node, index: number, walkSeconds: number): number[] {
  const readyAt = Math.max(node.time, node.ready[index] ?? 0);
  const times = [readyAt];
  for (const reach of reaches(ctx, ctx.abilities[index])) {
    if (node.left > reach) times.push(Math.max(readyAt, node.time + sprintSeconds(node.left - reach, ctx.stats.metersPerSecond, ctx.stats.acceleration)));
  }
  return [...new Set(times)].filter((time) => time < node.time + walkSeconds - EPS);
}

/** One way a cast can go: the clock when it ends, and the node after it (null when it ends the trip). */
interface Cast { seconds: number; next: Node | null }

/** Everything one cast of the ability can do at this node: lock on, teleport, or dash (full, or cut short by a roll). */
function castsOf(ctx: Context, node: Node, index: number): Cast[] {
  const ability = ctx.abilities[index];
  const range = ctx.stats.abilityRange;
  const ready = node.ready.map((at, other) => (other === index ? node.time + ability.cooldown : at));
  const after = (metres: number, seconds: number): Cast => ({ seconds: node.time + seconds, next: { left: node.left - metres, time: node.time + seconds, ready } });
  const out: Cast[] = [];
  if (ability.lock && node.left + ctx.stop <= ability.lock.range * range + EPS) out.push({ seconds: node.time + node.left / ability.lock.speed, next: null });
  const hop = ability.teleport ? Math.min(node.left, ability.teleport.range * range) : 0;
  // A search-size guard: a hop of a rounding sliver would add a node at every step and gain nothing.
  if (hop > EPS) out.push(after(hop, 0));
  if (ability.dash) {
    const speed = ability.dash.speed * range;
    const full = speed * ability.dash.seconds;
    const metres = new Set([Math.min(node.left, full)]);
    // Cut short by a roll just where the target comes into lock range.
    const lockGap = ability.lock ? node.left - (ability.lock.range * range - ctx.stop) : 0;
    if (lockGap > EPS && lockGap < full) metres.add(lockGap);
    for (const m of metres) if (m > EPS) out.push(after(m, m / speed));
  }
  return out;
}

/** The outcome when a cast ends the trip, or the best continuation after it, with the cast counted. */
function afterCast(ctx: Context, option: Cast, castAt: Node, limits: { index: number; depth: number; bound: number }): Outcome {
  const { index } = limits;
  const cooldown = ctx.abilities[index].cooldown;
  const rest: Outcome = option.next
    ? solve(ctx, option.next, limits.depth + 1, limits.bound)
    : { seconds: option.seconds, counts: ctx.abilities.map(() => 0), ready: castAt.ready.map((at, other) => (other === index ? castAt.time + cooldown : at)) };
  return { ...rest, counts: rest.counts.map((count, other) => (other === index ? count + 1 : count)) };
}

/** The fastest plan from this node on; `upper` is the best known arrival time, to prune the search. */
function solve(ctx: Context, node: Node, depth: number, upper: number): Outcome {
  const walkSeconds = sprintSeconds(node.left, ctx.stats.metersPerSecond, ctx.stats.acceleration);
  let best: Outcome = { seconds: node.time + walkSeconds, counts: ctx.abilities.map(() => 0), ready: node.ready };
  if (depth >= MAX_CASTS || ctx.budget.nodes-- <= 0) return best;
  let bound = Math.min(upper, best.seconds);
  for (let index = 0; index < ctx.abilities.length; index++) {
    for (const time of castTimes(ctx, node, index, walkSeconds)) {
      const castAt = advance(ctx, node, time - node.time);
      for (const option of castsOf(ctx, castAt, index)) {
        if (option.seconds > bound + EPS) continue;
        const candidate = afterCast(ctx, option, castAt, { index, depth, bound });
        if (better(candidate, best)) {
          best = candidate;
          bound = Math.min(bound, best.seconds);
        }
      }
    }
  }
  return best;
}

/**
 * The fastest way to cover `distance` metres to a target, from a standstill: sprint with
 * acceleration, or cast the frame's movement `abilities` when that is faster. A search over when to
 * cast (as soon as ready, or when the target comes within reach), not a greedy rule: a hop that
 * waits to finish the trip beats an early hop. Ties in time go to the plan with the fewer casts
 * (then to the earlier table entry), so no ability is cast that saves no time.
 *
 * Optimality is checked by brute force (tests/movement-brute.test.ts) for Wrathful Advance alone
 * and for Slash Dash alone, i.e. teleports and a lock plus a dash without a cooldown. It is NOT
 * claimed in general: a dash with a cooldown, or a dash combined with a teleport, can beat the
 * result (known cases are pinned in tests/movement-known-gaps.test.ts as upper bounds), because the search
 * only tries a dash at full length, cut to the lock range, or cut to the target. A new ability
 * shape (#275) needs the candidates extended. The search is capped at `MAX_NODES` nodes (no wall
 * clock), after which the best plan found so far is returned; it is never slower than sprinting.
 * Once the cap is hit the fewer-casts tie rule no longer holds (two no-cooldown 10 m and 20 m
 * teleports over 600 m give 51 casts where 30 would do); the real table cannot reach the cap.
 *
 * - `trip.cooldowns`: seconds each ability (by name) still has to wait at the start; negative counts as 0.
 * - `trip.stopWithin`: the trip ends this many metres short of the target (the room's engage distance).
 *   A Slash Dash lock is measured to the enemy, so with `stopWithin` 4 a target 24 m away is outside
 *   a 20 m lock; the dash itself only goes to the stop point.
 * - A negative `distance` is the same as 0. NaN or an infinite value in any argument throws.
 * - Energy is not limited.
 */
export function travelPlan(distance: number, stats: TravelStats, abilities: readonly MovementAbility[] = [], trip: TripState = {}): TravelPlan {
  const { cooldowns = {}, stopWithin = 0 } = trip;
  if (Number.isNaN(distance) || !Number.isFinite(distance)) throw new Error(`travelPlan: distance must be a finite number, got ${String(distance)}`);
  need(stopWithin, 'stopWithin', true);
  need(stats.metersPerSecond, 'metersPerSecond');
  need(stats.acceleration, 'acceleration');
  need(stats.abilityRange, 'abilityRange', true);
  const ctx: Context = { stats, abilities, stop: stopWithin, budget: { nodes: MAX_NODES } };
  const ready = abilities.map((ability) => cooldowns[ability.name] ?? 0);
  const result = solve(ctx, { left: Math.max(0, distance - stopWithin), time: 0, ready }, 0, Infinity);
  const casts: Record<string, number> = {};
  const waiting: Record<string, number> = {};
  abilities.forEach((ability, index) => {
    const count = result.counts[index] ?? 0;
    if (count > 0) casts[ability.name] = count;
    const left = (result.ready[index] ?? 0) - result.seconds;
    if (left > EPS) waiting[ability.name] = left;
  });
  return { seconds: result.seconds, casts, cooldowns: waiting };
}

/**
 * The cooldown state after `seconds` more pass (a fight, or a wait): each ability's remaining
 * seconds less `seconds`, dropping those that are done. Carry a plan's `cooldowns` through the
 * fight that follows the trip with this, then hand them to the next `travelPlan`.
 */
export function cooldownsAfter(cooldowns: Readonly<Record<string, number>>, seconds: number): Record<string, number> {
  need(seconds, 'seconds', true);
  const out: Record<string, number> = {};
  for (const [name, left] of Object.entries(cooldowns)) if (left - seconds > EPS) out[name] = left - seconds;
  return out;
}

/** The sprint-only time (a frame without a movement ability). */
export const sprintOnly = (distance: number, stats: Pick<FrameStats, 'metersPerSecond' | 'acceleration'>): number => sprintSeconds(distance, stats.metersPerSecond, stats.acceleration);
