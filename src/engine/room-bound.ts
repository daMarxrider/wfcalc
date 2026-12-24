/**
 * The most a mission room can score, known before any of its fights is priced (docs/formulas.md section 14, "A room that
 * cannot be good enough"). Nothing is said of single kills or their order. The room's damage is added up instead: every kill
 * takes a whole enemy, whoever dealt it, and a trigger pull can take only so much, off the target and off those around it.
 */
import { packsOf, ROOM_PLAYER, ROOM_SECONDS, roomSpots } from './room.ts';
import type { MissionOptions, Spot } from './room.ts';

/** Damage a fight deals every live enemy within `radius` m of the target. */
export interface SpreadCeiling {
  radius: number;
  /** The most one pull adds to it, as a share of an enemy's health. */
  perPull: number;
}

export interface RoomCeiling {
  options: MissionOptions;
  /** The trigger: pulls per second while it fires, over a whole magazine cycle, and the seconds of the cycle it does not fire. */
  trigger: { fireRate: number; sustained: number; idle: number };
  /** The most of one enemy at full damage that a pull takes off the target, in a fight of at most `seconds`. Never falls with the seconds. */
  perPull: (seconds: number) => number;
  spreads: SpreadCeiling[];
  /** Damage share at a distance from the player; absent for a player who moves (anywhere, at full damage). */
  falloff?: (distance: number) => number;
  /** Farthest target the weapon can pick, for a player who stands. */
  reach: number;
}

/** Idle seconds raise a score by at most this (room.ts IDLE_NUDGE), and headroom for rounding. */
const HEADROOM = (1 + 1e-4) * (1 + 1e-6);
/** Pulls a fight may be credited with beyond the trigger's, per pull a second (run-bound.ts KILL_STEP x the longest step in 60 s). */
const KILL_STEPS = 4e-6 * (ROOM_SECONDS / 8);
/** Rounds of "no more kills than this, so no more fights, so no more pulls". Each round's answer holds by itself. */
const ROUNDS = 6;
/** Kills assumed at first, and the number past which nothing is said: such a room is no candidate for giving up. */
const FIRST_KILLS = 32;
const MOST_KILLS = 512;

/** Enemies within `radius` m of each of the first `count` spawn spots, by room and radius: every build of a search asks for the same few. */
const neighbourCache = new Map<string, number[]>();
const NEIGHBOUR_CACHE = 512;

function neighbours(options: MissionOptions, seed: number, spots: Spot[], radius: number): number[] {
  const key = [seed, options.pack, options.packRadius, spots.length, radius].join('|');
  const known = neighbourCache.get(key);
  if (known) return known;
  const near = spots.map((a) => spots.reduce((sum, b) => sum + (a !== b && Math.hypot(a.x - b.x, a.y - b.y) <= radius * (1 + 1e-9) ? 1 : 0), 0));
  if (neighbourCache.size >= NEIGHBOUR_CACHE) neighbourCache.clear();
  neighbourCache.set(key, near);
  return near;
}

/** Fight lengths `perPull` is asked at. */
const LENGTHS = Array.from({ length: 40 }, (_, k) => ROOM_SECONDS * 1.2 ** (k - 39));

/** The score no room of this ceiling exceeds: the mean over the layouts, as runRoom's. Infinity: nothing is said. */
export function mostRoomScore(ceiling: RoomCeiling): number {
  const { layouts, seed } = ceiling.options;
  const asked: number[] = [];
  const perPull = (k: number): number => (asked[k] ??= ceiling.perPull(LENGTHS[k]));
  let sum = 0;
  for (let i = 0; i < layouts; i++) sum += mostInLayout(ceiling, seed + i, perPull);
  // A room with a kill in any layout scores at least 1 / layouts (room.ts roomScore).
  return Math.max(sum / layouts, 1 / layouts) * HEADROOM;
}

/** What a target offers: how much a pull at it takes off everyone, and the pulls after which it is dead. */
interface Offer { rate: number; pulls: number }

function mostInLayout(ceiling: RoomCeiling, seed: number, perPull: (length: number) => number): number {
  const { options, trigger, spreads, falloff, reach } = ceiling;
  const envelope = (seconds: number): number => Math.min(trigger.fireRate * seconds, trigger.sustained * (seconds + trigger.idle));
  /** The most a pull takes off a target at falloff `share`: in a fight just long enough to kill it whole, since no more than that is there to take. */
  const direct = (share: number): number => {
    let low = 0;
    let high = LENGTHS.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (envelope(LENGTHS[middle]) * perPull(middle) * share >= 1) high = middle;
      else low = middle + 1;
    }
    return perPull(high) * share;
  };
  /** The most the room loses to `pulls` pulls when at most `kills` enemies are replaced. */
  const taken = (kills: number, pulls: number): number => {
    // In steps of 16, so the neighbour counts are found again.
    const count = options.count + (options.respawn === null ? 0 : Math.ceil(kills / 16) * 16);
    const spots = roomSpots(seed, count, packsOf(options));
    const near = spreads.map((spread) => neighbours(options, seed, spots, spread.radius));
    const byShare = new Map<number, number>();
    let around = 0;
    const offers: Offer[] = [];
    spots.forEach((spot, i) => {
      const distance = falloff ? Math.hypot(spot.x - ROOM_PLAYER.x, spot.y - ROOM_PLAYER.y) : 0;
      if (falloff && distance > reach) return;
      const share = falloff ? falloff(distance) : 1;
      let own = byShare.get(share);
      if (own === undefined) byShare.set(share, own = direct(share));
      const spread = share * spreads.reduce((sum, { perPull: each }, source) => sum + each * near[source][i], 0);
      around = Math.max(around, spread);
      if (own > 0) offers.push({ rate: own + spread, pulls: 1 / own });
    });
    // The best targets first; a target taken whole only spreads from then on, at best as the best spreader.
    offers.sort((a, b) => b.rate - a.rate);
    let left = pulls;
    let total = 0;
    for (const { rate, pulls: most } of offers) {
      if (left <= 0 || rate <= around) break;
      const used = Math.min(left, most);
      total += used * rate;
      left -= used;
    }
    return total + Math.max(0, left) * around;
  };
  const nonStop = trigger.fireRate * ROOM_SECONDS;
  // Assumed to replace at most `kills` enemies, the room kills fewer than that: then it does (the kill that would pass the
  // number is still paid with the enemies spawned by then).
  let kills = FIRST_KILLS;
  let most = taken(kills, nonStop);
  while (most >= kills) {
    if (kills >= MOST_KILLS) return Infinity;
    kills *= 2;
    most = taken(kills, nonStop);
  }
  for (let round = 0; round < ROUNDS ; round++) {
    const fights = Math.floor(most) + 1;
    const pulls = Math.min(nonStop, trigger.sustained * (ROOM_SECONDS + fights * trigger.idle)) + fights * KILL_STEPS * trigger.fireRate;
    const next = Math.min(most, taken(most, pulls));
    if (next > most - 1e-3) break;
    most = next;
  }
  // An emptied room is scored by its own clock, a rate over less than 60 s.
  return options.respawn === null && most >= options.count * (1 - 1e-6) ? Infinity : most;
}
