/**
 * Movement abilities and the travel plan (#269, part H of #261): how fast a Warframe covers a
 * distance on foot, with Slash Dash, or with Wrathful Advance.
 *
 * Pure functions, no fight and no room in here: the room wiring is part I (#270). Energy is
 * unlimited for now (owner decision 2026-12-13): an ability is usable whenever it is off cooldown.
 * Energy upkeep is #272, the abilities' own damage #273, more abilities #275 (add a table entry).
 */
import type { FrameStats } from './frame-stats.ts';

/**
 * One movement ability. Each of `lock`, `dash` and `teleport` is optional so a new ability (#275)
 * is one more table entry. Ability Range scales every distance and speed listed here; Ability
 * Strength and Duration scale none of them.
 */
export interface MovementAbility {
  /** Exactly as `WarframeData.abilities` spells it. */
  name: string;
  /** Energy per cast at Efficiency 1. Not spent in this part (energy is unlimited); #272 prices it. */
  energyCost: number;
  /** Seconds after a cast until the next one; 0 for none. */
  cooldown: number;
  /** Dash onto a target that is within `range` m x Ability Range, at `speed` m/s. Ends the trip. */
  lock?: { range: number; speed: number };
  /** An untargeted dash: `seconds` at `speed` m/s x Ability Range. It cannot stop short of its length. */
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
 *  - No cooldown is listed.
 * Wrathful Advance, https://wiki.warframe.com/w/Wrathful_Advance (Kullervo):
 *  - "Range: 20 / 22 / 23 / 25 m teleport distance" (mod rank 0 to 3; rank 3 is 25), "1 s Cooldown",
 *    "Kullervo expends 25 Energy"
 *  - "Hold down the ability button ... then release the button to cast Wrathful Advance and
 *    teleport Kullervo for the modded distance"; "The tap-teleport is very fast with no casting
 *    animation"
 *  - Subsumed on another frame the targeting range is halved (10 / 11 / 11.5 / 12.5 m) but "the hold
 *    to teleport range is unchanged"; only Kullervo's own cast is modelled (Helminth is not).
 *
 * Shortcuts: straight lines, no 10 degree aiming limit, no obstacles; Casting Speed (shortens the
 * Slash Dash) is ignored; the wiki does not say how much speed a teleport keeps, so every cast is
 * taken to leave the Warframe standing (it states that on the ground Slash Dash's "momentum is
 * stopped at the end of the cast"), the slower reading; the Wrathful Advance wind-up of a tap on an
 * enemy is not modelled (hold-cast only); Slash Dash's chain range is for damage, not travel.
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

export interface TravelPlan {
  /** Seconds from the start until the Warframe is at the target. */
  seconds: number;
  /** Casts per ability name (only abilities that were cast). */
  casts: Record<string, number>;
  /** Seconds of cooldown left per ability name at arrival (only those above 0). */
  cooldowns: Record<string, number>;
}

/** Seconds to cover `distance` m sprinting, starting at `speed` m/s, up to `top` m/s. */
export function sprintSeconds(distance: number, top: number, acceleration: number, speed = 0): number {
  if (distance <= 0) return 0;
  const rampTime = (top - speed) / acceleration;
  const rampDistance = (top * top - speed * speed) / (2 * acceleration);
  if (distance <= rampDistance) return (Math.sqrt(speed * speed + 2 * acceleration * distance) - speed) / acceleration;
  return rampTime + (distance - rampDistance) / top;
}

/** Metres covered sprinting for `seconds`, starting at `speed` m/s. */
function sprintMetres(seconds: number, top: number, acceleration: number, speed: number): number {
  const rampTime = (top - speed) / acceleration;
  if (seconds <= rampTime) return speed * seconds + 0.5 * acceleration * seconds * seconds;
  return (top * top - speed * speed) / (2 * acceleration) + top * (seconds - rampTime);
}

const EPS = 1e-9;

/** Where the walk stands: metres to go, clock, current speed, when each ability is ready again, casts so far. */
interface Walk {
  left: number;
  time: number;
  speed: number;
  readyAt: Map<string, number>;
  casts: Record<string, number>;
}

interface Move { ability: MovementAbility; seconds: number; metres: number }

const isReady = (state: Walk, ability: MovementAbility): boolean => (state.readyAt.get(ability.name) ?? 0) <= state.time + EPS;
const waitFor = (state: Walk, ability: MovementAbility): number => (state.readyAt.get(ability.name) ?? 0) - state.time;

function recordCast(state: Walk, ability: MovementAbility): void {
  state.casts[ability.name] = (state.casts[ability.name] ?? 0) + 1;
  state.readyAt.set(ability.name, state.time + ability.cooldown);
  state.speed = 0;
}

/** The fastest locked dash that is ready, in range and quicker than walking; it ends the trip. */
function lockedDash(state: Walk, abilities: readonly MovementAbility[], range: number, walkSeconds: number): Move | null {
  let best: Move | null = null;
  for (const ability of abilities) {
    if (!ability.lock || !isReady(state, ability) || state.left > ability.lock.range * range + EPS) continue;
    const seconds = state.left / ability.lock.speed;
    if (seconds < walkSeconds && (!best || seconds < best.seconds)) best = { ability, seconds, metres: state.left };
  }
  return best;
}

/** What a ready ability can do now: a teleport, and a dash that does not overshoot. */
function hopOptions(ability: MovementAbility, left: number, range: number): { seconds: number; metres: number }[] {
  const options: { seconds: number; metres: number }[] = [];
  if (ability.teleport) options.push({ seconds: 0, metres: Math.min(left, ability.teleport.range * range) });
  if (ability.dash) {
    const metres = ability.dash.speed * range * ability.dash.seconds;
    if (metres <= left + EPS) options.push({ seconds: ability.dash.seconds, metres });
  }
  return options;
}

/** The ready teleport or untargeted dash that is quicker than walking its metres and leaves the least time to go. */
function bestHop(state: Walk, abilities: readonly MovementAbility[], stats: TravelStats): Move | null {
  let best: (Move & { after: number }) | null = null;
  for (const ability of abilities) {
    if (!isReady(state, ability)) continue;
    for (const option of hopOptions(ability, state.left, stats.abilityRange)) {
      if (option.seconds >= sprintSeconds(option.metres, stats.metersPerSecond, stats.acceleration, state.speed) - EPS) continue;
      const after = option.seconds + sprintSeconds(state.left - option.metres, stats.metersPerSecond, stats.acceleration, 0);
      if (!best || after < best.after) best = { ability, ...option, after };
    }
  }
  return best;
}

/** Seconds of sprinting until something changes: a cooldown ends, the lock range is reached, or the target is. */
function nextEvent(state: Walk, abilities: readonly MovementAbility[], stats: TravelStats, arrival: number): number {
  let step = arrival;
  for (const ability of abilities) {
    const wait = waitFor(state, ability);
    if ((ability.teleport || ability.dash) && wait > EPS) step = Math.min(step, wait);
    if (!ability.lock || state.left <= ability.lock.range * stats.abilityRange) continue;
    const toLock = sprintSeconds(state.left - ability.lock.range * stats.abilityRange, stats.metersPerSecond, stats.acceleration, state.speed);
    step = Math.min(step, Math.max(toLock, wait));
  }
  return step;
}

/**
 * The fastest way to cover `distance` metres from a standstill to the target: sprint with
 * acceleration, or cast the frame's movement `abilities` when that is faster.
 *
 * `cooldowns` is the seconds each ability (by name) still has to wait at the start (default: all
 * ready). A greedy walk in time order: a locked dash when the target is inside its range (ends the
 * trip); else the ready teleport or untargeted dash that leaves the least time to go, as long as the
 * dash does not overshoot the target (it cannot stop short); else sprint until the next moment
 * something changes (a cooldown ends, or the target comes into lock range). Sprinting goes on during
 * cooldowns. No ability is cast that does not save time. Energy is not limited.
 */
export function travelPlan(distance: number, stats: TravelStats, abilities: readonly MovementAbility[] = [], cooldowns: Readonly<Record<string, number>> = {}): TravelPlan {
  const { metersPerSecond: top, acceleration } = stats;
  const state: Walk = { left: Math.max(0, distance), time: 0, speed: 0, readyAt: new Map(abilities.map((ability) => [ability.name, Math.max(0, cooldowns[ability.name] ?? 0)])), casts: {} };
  // Each pass ends the trip, casts (the distance shrinks) or sprints to the next event.
  for (let guard = 0; guard < 10_000 && state.left > EPS; guard++) {
    const arrival = sprintSeconds(state.left, top, acceleration, state.speed);
    const locked = lockedDash(state, abilities, stats.abilityRange, arrival);
    if (locked) {
      recordCast(state, locked.ability);
      state.time += locked.seconds;
      state.left = 0;
      continue;
    }
    const hop = bestHop(state, abilities, stats);
    if (hop) {
      recordCast(state, hop.ability);
      state.time += hop.seconds;
      state.left -= hop.metres;
      continue;
    }
    const step = nextEvent(state, abilities, stats, arrival);
    if (step >= arrival - EPS) {
      state.time += arrival;
      state.left = 0;
    } else {
      state.left -= sprintMetres(step, top, acceleration, state.speed);
      state.speed = Math.min(top, state.speed + acceleration * step);
      state.time += step;
    }
  }
  if (state.left > EPS) throw new Error('travelPlan did not finish: the walk loop never reached the target');
  const waiting: Record<string, number> = {};
  for (const ability of abilities) if (waitFor(state, ability) > EPS) waiting[ability.name] = waitFor(state, ability);
  return { seconds: state.time, casts: state.casts, cooldowns: waiting };
}

/** The sprint-only time (a frame without a movement ability). */
export const sprintOnly = (distance: number, stats: Pick<FrameStats, 'metersPerSecond' | 'acceleration'>): number => sprintSeconds(distance, stats.metersPerSecond, stats.acceleration);
