/**
 * The most a mission room can score, known before any of its fights is priced (docs/formulas.md section 14, "A room that
 * cannot be good enough"). Nothing is said of single kills or their order. The room's damage is added up instead: every kill
 * takes a whole enemy, whoever dealt it, and a trigger pull can take only so much, off the target and off those around it.
 */
import { packsOf, ROOM_PLAYER, ROOM_SECONDS, roomSpots } from './room.ts';
import type { MissionOptions, RoomChain, Spot } from './room.ts';
import { cloudRadius } from './room-burn.ts';
import { GAS_CAP } from './dot.ts';

/** Damage every live enemy within `radius` m of the target takes, and the most one pull adds to it, as a share of an enemy's health. */
export interface SpreadCeiling {
  radius: number;
  perPull: number;
  /** What every fight may add once, whatever its pulls: a fight that a burn ends before its first pull is over still bursts one whole pull's Blast (docs/performance_research.md appendix D, step 5). */
  perFight?: number;
  /** Which status it is (tests). */
  source?: 'electricity' | 'gas' | 'blast';
}

export interface RoomCeiling {
  options: MissionOptions;
  /** The trigger: pulls per second while it fires, over a whole magazine cycle, and the seconds of the cycle it does not fire. */
  trigger: { fireRate: number; sustained: number; idle: number };
  /** The most of one enemy at full damage that a pull takes off the target, in a fight of at most `seconds`. Never falls with the seconds. */
  perPull: (seconds: number) => number;
  spreads: SpreadCeiling[];
  /** A chaining beam: it takes a share of what the target loses off others too. */
  chain: RoomChain | null;
  /** Damage share at a distance from the player; absent for a player who moves (anywhere, at full damage). */
  falloff?: (distance: number) => number;
  /** Farthest target the weapon can pick, for a player who stands. */
  reach: number;
}

/** Idle seconds raise a score by at most 1e-4 (room.ts IDLE_NUDGE); the rest is headroom for rounding. */
const HEADROOM = (1 + 1e-4) * (1 + 1e-6);
/** Pulls a fight may be credited with beyond the trigger's, per pull a second (run-bound.ts KILL_STEP x the longest step in 60 s). */
const KILL_STEPS = 4e-6 * (ROOM_SECONDS / 8);
/** Rounds of "no more kills than this, so no more fights, so no more pulls". Each round's answer holds by itself. */
const ROUNDS = 6;
/** Kills assumed at first, and the number past which nothing is said: such a room is no candidate for giving up. */
const FIRST_KILLS = 32;
const MOST_KILLS = 512;
/** A layout is worked out while it may score at most this many times the floor. */
const FLOOR_ROOM = 1.5;

/** No Gas cloud is bigger than ten stacks'. */
export const CLOUD_RADIUS = cloudRadius(GAS_CAP);

const distanceBetween = (a: Spot, b: Spot): number => Math.hypot(a.x - b.x, a.y - b.y);

/** The spawn spots of a layout and what lies around each, kept between builds: every build of a search asks for the same few. */
class Layout {
  readonly #spots: Spot[];
  readonly #distances: number[];
  /** By radius: for each spot the others within it, in the order they spawn. */
  readonly #near = new Map<number, number[][]>();

  constructor(options: MissionOptions, seed: number, size: number) {
    this.#spots = roomSpots(seed, size, packsOf(options));
    this.#distances = this.#spots.map((spot) => distanceBetween(spot, ROOM_PLAYER));
  }

  get size(): number { return this.#spots.length; }

  /** How far the first `count` spots are from the player. */
  distances(count: number): number[] { return this.#distances.slice(0, count); }

  /** For each of the first `count` spots how many others of them are within `radius` m of it. */
  around(radius: number, count: number): number[] {
    let near = this.#near.get(radius);
    if (!near) {
      const spots = this.#spots;
      near = spots.map((a) => spots.flatMap((b, i) => (a !== b && distanceBetween(a, b) <= radius * (1 + 1e-9) ? [i] : [])));
      if (this.#near.size >= 16) this.#near.clear();
      this.#near.set(radius, near);
    }
    return near.slice(0, count).map((others) => {
      const later = others.findIndex((other) => other >= count);
      return later < 0 ? others.length : later;
    });
  }
}

const layoutCache = new Map<string, Layout>();
/** A layout with at least `count` spots. A spot is the same whatever their number, so one layout serves every count; it doubles when it is too small. */
function layoutOf(options: MissionOptions, seed: number, count: number): Layout {
  const key = [seed, options.pack, options.packRadius].join('|');
  let layout = layoutCache.get(key);
  if (!layout || layout.size < count) {
    if (layoutCache.size >= 64) layoutCache.clear();
    layout = new Layout(options, seed, 2 ** Math.ceil(Math.log2(Math.max(64, count))));
    layoutCache.set(key, layout);
  }
  return layout;
}

/** Fight lengths `perPull` is asked at. */
const LENGTHS = Array.from({ length: 40 }, (_, k) => ROOM_SECONDS * 1.2 ** (k - 39));

/**
 * The score no room of this ceiling exceeds: the mean over the layouts, as runRoom's. Infinity: nothing is said.
 *
 * `floor`: only an answer below it is of use. A layout that may well score more is then not worked out any further, and
 * nothing is said: most builds of an easy room are such, and the whole answer costs more than pricing them.
 */
export function mostRoomScore(ceiling: RoomCeiling, floor = Infinity): number {
  const { layouts, seed } = ceiling.options;
  const asked: number[] = [];
  const perPull = (k: number): number => (asked[k] ??= ceiling.perPull(LENGTHS[k]));
  let sum = 0;
  for (let i = 0; i < layouts; i++) {
    sum += mostInLayout(ceiling, seed + i, { perPull, floor });
    if (sum >= layouts * floor || sum === Infinity) return Infinity;
  }
  // A room with a kill in any layout scores at least 1 / layouts (room.ts roomScore).
  return Math.max(sum / layouts, 1 / layouts) * HEADROOM;
}

/** What a pull at a target takes off everyone while the target has health left, and the pulls that lasts. */
interface Offer { rate: number; pulls: number }

/** What a chaining beam takes off the others for each share the target loses (room.ts Layout.chain), with `inSphere` enemies in its damage radius: every hop finds an enemy. */
function chained(chain: RoomChain, inSphere: number): number {
  let hops = 0;
  for (let link = 1; link <= chain.links; link++) hops += chain.star ? chain.falloff : chain.falloff ** link;
  const sphere = chain.sphere > 0 ? inSphere * chain.edge : 0;
  return sphere + (1 + sphere) * hops;
}

function mostInLayout(ceiling: RoomCeiling, seed: number, { perPull, floor }: { perPull: (length: number) => number; floor: number }): number {
  const { options, trigger, falloff, reach, chain, spreads } = ceiling;
  // The spread of a kill is read for a fight of at least one pull's time: the trigger must fire a whole pull in it (docs/performance_research.md appendix D, step 5).
  if (trigger.sustained * (1 / trigger.fireRate + trigger.idle) < 1 - 1e-9) return Infinity;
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
  /** The most the room loses to `pulls` pulls in `fights` fights when at most `kills` enemies are replaced. */
  const taken = (kills: number, pulls: number, fights: number): number => {
    const count = options.count + (options.respawn === null ? 0 : Math.ceil(kills));
    const layout = layoutOf(options, seed, count);
    const near = spreads.map((spread) => layout.around(spread.radius, count));
    const inSphere = chain ? layout.around(chain.sphere, count) : [];
    const byShare = new Map<number, number>();
    let best = 0;
    let once = 0;
    const offers: Offer[] = [];
    layout.distances(count).forEach((distance, i) => {
      if (falloff && distance > reach) return;
      const share = falloff ? falloff(distance) : 1;
      let own = byShare.get(share);
      if (own === undefined) {
        own = direct(share);
        byShare.set(share, own);
      }
      // Nothing is said where a pull's worth is unknown (NaN included).
      if (Number.isNaN(own) || own === Infinity) known.all = false;
      if (Number.isNaN(own) || own <= 0) return;
      const spread = share * spreads.reduce((sum, { perPull: each }, source) => sum + each * near[source][i], 0);
      best = Math.max(best, spread);
      once = Math.max(once, share * spreads.reduce((sum, { perFight = 0 }, source) => sum + perFight * near[source][i], 0));
      offers.push({ rate: own * (1 + (chain ? chained(chain, inSphere[i]) : 0)) + spread, pulls: 1 / own });
    });
    // The best targets first; a target without health left only hurts the others, at best as the one that hurts them most.
    offers.sort((a, b) => b.rate - a.rate);
    let left = pulls;
    let total = 0;
    for (const { rate, pulls: most } of offers) {
      if (left <= 0 || rate <= best) break;
      const used = Math.min(left, most);
      total += used * rate;
      left -= used;
    }
    return total + Math.max(0, left) * best + fights * once;
  };
  const known = { all: true };
  const nonStop = trigger.fireRate * ROOM_SECONDS;
  /** The pulls `fights` fights are charged with: the trigger's, and what each kill's root may book beyond them (KILL_STEPS). */
  const charged = (fights: number): number => Math.min(nonStop, trigger.sustained * (ROOM_SECONDS + fights * trigger.idle)) + fights * KILL_STEPS * trigger.fireRate;
  // Assumed to replace at most `kills` enemies, the room kills fewer than that: then it does (the kill that would pass the
  // number is still paid with the enemies spawned by then).
  // With a floor one number is tried: well above it (a layout may score more than the mean), and no answer if the room may reach it.
  let kills = Number.isFinite(floor) ? Math.max(FIRST_KILLS, Math.ceil(FLOOR_ROOM * floor)) : FIRST_KILLS;
  if (kills > MOST_KILLS) return Infinity;
  let most = taken(kills, charged(kills + 1), kills + 1);
  while (most >= kills) {
    if (!known.all || kills >= MOST_KILLS || kills >= FLOOR_ROOM * floor) return Infinity;
    kills *= 2;
    most = taken(kills, charged(kills + 1), kills + 1);
  }
  if (!known.all || Number.isNaN(most)) return Infinity;
  for (let round = 0; round < ROUNDS; round++) {
    const fights = Math.floor(most) + 1;
    const next = Math.min(most, taken(most, charged(fights), fights));
    if (next > most - 1e-3) break;
    most = next;
  }
  // An emptied room is scored by its own clock, a rate over less than 60 s.
  return options.respawn === null && most >= options.count * (1 - 1e-6) ? Infinity : most;
}
