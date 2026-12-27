/**
 * Exact pruning of the brute force (#351): a combination is abandoned only when its score is proven
 * to be below the `keep`-th best of the search, so the kept builds are the ones the full walk keeps.
 *
 * The proof needs no claim about any stat. In a run of kills the score is
 *   ttk: kills / seconds x (1 + at most 1e-4) x (at most 1)     kpm: 60 x kills / seconds x (at most 1)
 *   dps: pools of the target x kills / seconds x (at most 1)
 * and `seconds` is a sum of kill times, none negative. Once the kills so far (and the time already
 * spent in the current fight) take longer than the floor allows, no later kill can bring the score
 * back. hitEnemy also gives a run up before its first fight when it cannot be fast enough (run-bound.ts).
 * Bounds from "a stat only helps" are NOT used: every bucket tried has a counterexample or no
 * proof (docs/formulas.md section 14, "Which stats only ever help").
 *
 * mission has no such run: its room is bounded as a whole before any fight is priced (roomBelow).
 *
 * dps has one more case: a build that never kills reports the rate it hits at, not the pools over
 * the time. See killsAtAnyStacks.
 *
 * An all-rounder set is one such run per enemy: enemy-set.ts RatioBudget turns the set's floor into one for each.
 */
import { arcaneBuildUp, runKillSources } from './arcanes.ts';
import { resolveBuild, type Build, type ResolvedBuild } from './build.ts';
import { hitEnemy, mostSteadyRoom, type HitOptions } from './damage.ts';
import type { ScaledEnemy } from './enemy.ts';
import type { Objective } from './mission.ts';
import type { MissionOptions } from './room.ts';
import type { Snapshot } from '../types.ts';

/** Headroom on the cut, far above the rounding of a sum of 100 kill times. */
const ROUNDING = 1 + 1e-9;
/** The most objectiveValue adds to a time-to-kill score for a harder hit (its one-shot tie-break). */
const MAX_HIT_NUDGE = 1 + 1e-4;

/**
 * The run seconds past which `kills` kills score below `floor`; Infinity when nothing can be said. dps needs the
 * target's hit points, every layer (`pools`), and killsAtAnyStacks before an estimated run that was given up counts as below.
 */
export function secondsAllowed(objective: Objective, kills: number, floor: number, pools?: number): number {
  if (floor <= 0 || kills < 2) return Infinity;
  if (objective === 'ttk') return ((kills * MAX_HIT_NUDGE) / floor) * ROUNDING;
  if (objective === 'kpm') return ((60 * kills) / floor) * ROUNDING;
  if (objective === 'dps' && pools !== undefined) return ((pools * kills) / floor) * ROUNDING;
  return Infinity;
}

/**
 * Whether every fight of the build's estimated run ends in a kill, whatever on-kill stacks it has by then. A target
 * never dies when a layer takes no damage at all. The stacks only add to bonuses that are above -100% without them
 * (every on-kill value is positive), so a layer that is damaged at none is damaged at any. Asked for a run without
 * stacks too: one given up before its first fight (run-bound.ts) has not shown that it kills.
 */
export function killsAtAnyStacks(snapshot: Snapshot, input: Build, resolved: ResolvedBuild, scaled: ScaledEnemy, attenuation?: HitOptions['attenuation']): boolean {
  const sources = runKillSources(snapshot, input, resolved);
  const bare = sources.length ? resolveBuild(snapshot, { ...input, sourceStacks: { ...(input.sourceStacks ?? {}), ...Object.fromEntries(sources.map((source) => [source.name, 0])) } }) : resolved;
  return hitEnemy(snapshot, bare, scaled, { attenuation, steadyStatus: true, at: Infinity }).timeToKill !== null;
}

/**
 * Whether the first run of kills priced for the build is the one it is scored by. Arcane build-up,
 * on-reload, ammo and timed buffs price a run only to settle their share and then price another,
 * so an abandoned first run would prove nothing about the score.
 */
export function pricedOnce(snapshot: Snapshot, input: Build, resolved: ResolvedBuild): boolean {
  if (resolved.timedBuff || resolved.ammo.buffs.length || resolved.reloadBuffSeconds.length) return false;
  const building = arcaneBuildUp(snapshot, input, resolved);
  if (!building.length) return true;
  // Stacks the run earns kill by kill are priced inside the run (damage.ts builtUpHit).
  const earned = new Set(runKillSources(snapshot, input, resolved).map((source) => source.name));
  return building.every((source) => earned.has(source.name));
}

/**
 * Off until the owner switches it on: searches use roomBelow only when WFCALC_ROOM_BOUND=1 is set. The proof, and what is
 * left to do before that, are in docs/performance_research.md, appendix D. Workers inherit the variable; a browser has none.
 */
const roomBoundOn = (): boolean => typeof process !== 'undefined' && process.env.WFCALC_ROOM_BOUND === '1';

/** The room roomBelow is asked about: the enemy, the room's options, and the score a build has to reach. */
export interface RoomAsked extends Pick<HitOptions, 'attenuation'> { scaled: ScaledEnemy; floor: number; kills: number; mission: MissionOptions }

/**
 * Whether the build's steady mission room is proven to score below `floor` (room-bound.ts), without pricing it. Only for a
 * build that kills at any on-kill stacks: one whose later fights never end reports how far they get at a rate of its own.
 */
export function roomBelow(snapshot: Snapshot, input: Build, resolved: ResolvedBuild, { scaled, floor, attenuation, kills, mission }: RoomAsked): boolean {
  return roomBoundOn() && floor > 0 && pricedOnce(snapshot, input, resolved)
    && mostSteadyRoom(snapshot, resolved, scaled, { attenuation, kills, input, mission }) < floor
    && killsAtAnyStacks(snapshot, input, resolved, scaled, attenuation);
}

/** pricedOnce for the step simulation: it plays arcane build-up and reload buffs inside the fight, so only ammo and timed buffs price more than one run. */
export const simulatedOnce = (resolved: ResolvedBuild): boolean => !resolved.timedBuff && !resolved.ammo.buffs.length;

/**
 * The floor the shards of one walk share: a proven lower bound on the `keep`-th best score of the
 * whole tree. Each of n shards publishes the score of its ceil(keep / n)-th best build. If every
 * shard has published, at least n x ceil(keep / n) >= keep different builds score at least the
 * smallest published value. A published score only rises, so a stale read is only a lower floor:
 * thread timing changes how much is skipped, never what is kept.
 */
export class SharedFloor {
  readonly #published: BigInt64Array;
  readonly #shard: number;
  /** The rank each shard publishes. */
  readonly rank: number;

  constructor(buffer: ArrayBufferLike, shard: number, keep: number) {
    this.#published = new BigInt64Array(buffer);
    this.#shard = shard;
    this.rank = Math.max(1, Math.ceil(keep / this.#published.length));
  }

  /** Room for `shards` published scores, none published yet (0: no floor; only positive scores are published). */
  static buffer(shards: number): ArrayBufferLike {
    return new ArrayBuffer(shards * BigInt64Array.BYTES_PER_ELEMENT);
  }

  /** The same for threads; undefined where memory cannot be shared (GitHub Pages: a page without cross-origin isolation). Each shard then prunes by its own builds. */
  static sharedBuffer(shards: number): SharedArrayBuffer | undefined {
    return typeof SharedArrayBuffer === 'undefined' ? undefined : new SharedArrayBuffer(shards * BigInt64Array.BYTES_PER_ELEMENT);
  }

  publish(score: number): void {
    // The bits of a positive double order like the numbers, and an integer write is atomic.
    if (score > 0) Atomics.store(this.#published, this.#shard, bitsOf(score));
  }

  /** 0 while some shard has not published: nothing can be skipped yet. */
  value(): number {
    let least = bitsOf(Infinity);
    for (let i = 0; i < this.#published.length; i++) {
      const bits = Atomics.load(this.#published, i);
      if (bits < least) least = bits;
    }
    return numberOf(least);
  }
}

const cell = new DataView(new ArrayBuffer(8));
/** A positive score as an integer that orders the same, and back (SharedFloor). */
export function bitsOf(score: number): bigint {
  cell.setFloat64(0, score);
  return cell.getBigInt64(0);
}
export function numberOf(bits: bigint): number {
  cell.setBigInt64(0, bits);
  return cell.getFloat64(0);
}
