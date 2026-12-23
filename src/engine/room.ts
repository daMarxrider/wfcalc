/**
 * The room clear (#261, part A): enemies on seeded spots in a 100 m x 100 m room, the player in the
 * centre shooting the nearest one first, for 60 s. Pure bookkeeping: the loop knows nothing about
 * damage. It asks a FightCurve how long a target needs and what the fight spreads to its neighbours;
 * room-fight.ts builds the curves from the steady estimate, the simulation or the plain hit.
 */
import { InputError } from '../errors.ts';
import { cooldownsAfter, travelPlan } from './movement.ts';
import type { MovementAbility, TravelStats } from './movement.ts';
import { hitShare, STATUS_BEFORE_FALLOFF } from './room-aoe.ts';
import type { Explosion, StatusPull } from './room-aoe.ts';
import { BuffClock, Burns, cloudLeft, cloudRadius, cloudReaches, landedShare } from './room-burn.ts';
import type { GasCloud } from './room-burn.ts';
import type { RateScale } from './rerank.ts';

export const ROOM_SIDE = 100;
export const ROOM_SECONDS = 60;
/**
 * Default enemies and respawn delay (owner decision, #271). The community puts the spawn cap at about 30 to 50 live enemies;
 * the only developer source (Brewer, "Managing Pacing in Procedural Levels in Warframe", Game AI Pro 2021) confirms a cap
 * but gives no number, and the respawn delay is unpublished: 3 s is the middle of a 2 to 5 s estimate until it is timed in the game.
 */
export const ROOM_COUNT = 50;
export const ROOM_RESPAWN = 3;
export const ROOM_SEED = 1;
export const ROOM_LAYOUTS = 8;
export const ROOM_MAX_COUNT = 500;
/**
 * Enemies stand in packs (owner decision, #378): spawn k belongs to pack floor(k / ROOM_PACK), within ROOM_PACK_RADIUS m of
 * the pack's centre. The only developer source (Brewer 2021, above) spawns one enemy at a time at a hidden point near the
 * players and gives no group size or spacing: 6 within 6 m (about 2 m between neighbours) is an assumption. 1: spread evenly.
 */
export const ROOM_PACK = 6;
export const ROOM_PACK_RADIUS = 6;
export const ROOM_MAX_PACK_RADIUS = ROOM_SIDE / 2;
export const ROOM_MAX_LAYOUTS = 32;
/** A run stops here whatever the clock says (instant respawns of a very fast build). */
export const ROOM_MAX_KILLS = 20000;
/** The player starts in the centre (and stays there unless the room moves, #270). */
export const ROOM_PLAYER = { x: ROOM_SIDE / 2, y: ROOM_SIDE / 2 };
/** Weight of the idle seconds in the score: orders builds that tie on kills, never reorders builds whose kills differ. */
const IDLE_NUDGE = 1e-4;

export interface Spot { x: number; y: number }

export interface MissionOptions {
  count: number;
  /** Seconds until a killed enemy is replaced (0: at once); null: no respawns. */
  respawn: number | null;
  seed: number;
  /** Layouts the result is the mean of: seeds `seed` ... `seed + layouts - 1`. */
  layouts: number;
  /** Enemies per pack (1: every enemy on a spot of its own, spread evenly over the room). */
  pack: number;
  /** Metres from a pack's centre its members stand within. */
  packRadius: number;
  /** Whether the player walks, dashes or teleports to the targets: `auto` moves with melee and short-reach weapons (room-fight.ts decides). */
  move: MissionMove;
}

export type MissionMove = 'auto' | 'on' | 'off';
export const MISSION_MOVES: readonly MissionMove[] = ['auto', 'on', 'off'];

/** The room's options with their defaults; a value the room cannot use is an InputError. */
export function missionOptions(input: { count?: number; respawn?: number | null; seed?: number; layouts?: number; move?: MissionMove; pack?: number; packRadius?: number } = {}): MissionOptions {
  const { count = ROOM_COUNT, respawn = ROOM_RESPAWN, seed = ROOM_SEED, layouts = ROOM_LAYOUTS, move = 'auto', pack = ROOM_PACK, packRadius = ROOM_PACK_RADIUS } = input;
  const whole = (value: number, low: number, high: number, name: string): number => {
    if (!Number.isInteger(value) || value < low || value > high) throw new InputError(`${name} must be a whole number from ${String(low)} to ${String(high)}`, 'invalid_mission');
    return value;
  };
  if (respawn !== null && !(Number.isFinite(respawn) && respawn >= 0)) throw new InputError('missionRespawn must be 0 or more seconds, or null for no respawns', 'invalid_mission');
  if (!(Number.isFinite(packRadius) && packRadius >= 0 && packRadius <= ROOM_MAX_PACK_RADIUS)) throw new InputError(`missionPackRadius must be 0 to ${String(ROOM_MAX_PACK_RADIUS)} metres`, 'invalid_mission');
  if (!MISSION_MOVES.includes(move)) throw new InputError(`missionMove must be auto, on or off, got ${String(move)}`, 'invalid_mission');
  return {
    count: whole(count, 1, ROOM_MAX_COUNT, 'missionCount'),
    respawn,
    seed: whole(seed, 0, 2 ** 31, 'missionSeed'),
    layouts: whole(layouts, 1, ROOM_MAX_LAYOUTS, 'missionLayouts'),
    move,
    pack: whole(pack, 1, ROOM_MAX_COUNT, 'missionPack'),
    packRadius,
  };
}

/** A small seeded generator (mulberry32): the same seed gives the same numbers on every machine. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seeds kept: a search uses a few layouts, a long-lived server must not grow with every seed asked for. */
const SPOT_CACHE_SEEDS = 64;
/** The spots drawn so far for one seed and packing, and the generator that draws the next. */
interface SpotSource { packs: RoomPacks; next: () => number; spots: Spot[]; centres: Spot[] }
const spotCache = new Map<string, SpotSource>();

/** Seeds in the spot cache (tests). */
export const spotCacheSize = (): number => spotCache.size;

/**
 * The first `count` spawn spots of a seed. Spawn number k is always at the same spot, so the first
 * n spots of a bigger room are those of a smaller one, and every build sees the same room.
 */
export function roomSpots(seed: number, count: number, packs: RoomPacks = EVEN): Spot[] {
  const source = spotSource(seed, packs);
  return Array.from({ length: count }, (_, index) => spotAt(source, index));
}

/** How the spots group (#378): `pack` enemies within `radius` m of a centre. */
export interface RoomPacks { pack: number; radius: number }
const EVEN: RoomPacks = { pack: 1, radius: 0 };
/** The packs a room's options ask for. */
export const packsOf = (options: Pick<MissionOptions, 'pack' | 'packRadius'>): RoomPacks => ({ pack: options.pack, radius: options.packRadius });

/** The spots of a seed, from the cache when they are there. A room asks once and keeps it for all its spawns. */
function spotSource(seed: number, packs: RoomPacks): SpotSource {
  const key = packs.pack === 1 ? String(seed) : `${String(seed)}|${String(packs.pack)}|${String(packs.radius)}`;
  const known = spotCache.get(key);
  if (known) return known;
  const source: SpotSource = { packs, next: mulberry32(seed), spots: [], centres: [] };
  spotCache.set(key, source);
  // The oldest seed goes first (Map keeps insertion order); its spots are regenerated identically if asked for again.
  const oldest = spotCache.size > SPOT_CACHE_SEEDS ? [...spotCache.keys()].at(0) : undefined;
  if (oldest !== undefined) spotCache.delete(oldest);
  return source;
}

/**
 * Spawn number `index` of a seed. Packs of one are the even spread (two numbers per spot, as before #378). In a bigger
 * pack its first member draws the centre, then each member a spot uniform over the disc around it (kept in the room).
 */
function spotAt({ packs, next, spots, centres }: SpotSource, index: number): Spot {
  while (spots.length <= index) {
    if (packs.pack === 1) {
      spots.push({ x: ROOM_SIDE * next(), y: ROOM_SIDE * next() });
      continue;
    }
    if (spots.length % packs.pack === 0) centres.push({ x: ROOM_SIDE * next(), y: ROOM_SIDE * next() });
    const centre = centres[centres.length - 1];
    const reach = packs.radius * Math.sqrt(next());
    const angle = 2 * Math.PI * next();
    const inRoom = (value: number): number => Math.min(ROOM_SIDE, Math.max(0, value));
    spots.push({ x: inRoom(centre.x + reach * Math.cos(angle)), y: inRoom(centre.y + reach * Math.sin(angle)) });
  }
  return spots[index];
}

/** Where in the magazine cycle a fight starts and how big the pools of the target are (1 / falloff) when a curve is asked: curves of one fight scale ignore it. */
export interface FightAt { scale: number; phase: number }

/** What the room asks of a fight; `x` counts in whole enemies' worth of damage at full damage (left / falloff). */
export interface FightCurve {
  /** Seconds into the magazine cycle at which this fight began. */
  phase: number;
  /** Seconds a fresh fight needs to deal `x` enemies' worth of damage; null when it never gets there. */
  timeFor: (x: number, at?: FightAt) => number | null;
  /** Enemies' worth of damage dealt after `seconds`. */
  dealtBy: (seconds: number, at?: FightAt) => number;
  /** Health damage a neighbour in reach has taken from each spread source when the target dies at `seconds`, at full damage. */
  spreadAt: (seconds: number, at?: FightAt) => number[];
  /** What single procs deal a neighbour at the state of a fight of `seconds`; absent: nothing outlives the target. */
  pullAt?: (seconds: number, at?: FightAt) => PullDamage;
}

/** Health damage to one neighbour, by source. */
export interface PullDamage {
  /** One tick of one Gas stack. */
  gasTick: number;
  /** Melee Influence, per trigger pull while its buff is up: the elements' damage at once, each enemy's own Heat and Toxin, one enemy's Electricity to all within 3 m, and one enemy's Gas cloud. */
  strike: number;
  dot: number;
  arcs: number;
  clouds: number;
  /** One trigger pull's own statuses, their whole damage over time (#396): Slash, Heat and Toxin on the enemy hit, and Electricity on all within 3 m of it. */
  bleed: number;
  shock: number;
  /** One trigger pull's direct damage in whole enemies (every pool), statuses left out. */
  hit: number;
}

/** Melee Influence as the room plays it (#389). */
export interface RoomInfluence {
  radius: number;
  /** Seconds the buff lasts, and those a status it spreads lasts. */
  seconds: number;
  lasts: number;
  /** Chance that a trigger pull does not start the buff. */
  miss: number;
  pulls: (seconds: number) => number;
}

/**
 * How the player gets to the targets (#270). Present in a RoomSetup only when the room moves: without it the player
 * stands in the centre and the loop is the standing one, to the bit.
 */
export interface Movement {
  stats: TravelStats;
  abilities: readonly MovementAbility[];
  /** Metres from a target at which the weapon deals full damage and the player stops: min(reach, falloff start). */
  engage: number;
}

export interface RoomSetup {
  options: MissionOptions;
  curves: FightCurve[];
  /** Seconds of one magazine cycle (Infinity: it never reloads) and of its reload. */
  cycle: number;
  reloadTime: number;
  /** One trigger pull: no target dies faster. */
  minSeconds: number;
  /** Damage share at a distance from the player (range falloff). */
  falloff: (distance: number) => number;
  /** Farthest target the weapon can pick. */
  reach: number;
  /** Radius of each spread source, in the order of the curves' `spreadAt`. */
  radii: number[];
  /** Sources whose damage is shared by the neighbours in reach instead of dealt to each (overspheres). */
  shared?: boolean[];
  /** Sources that go out from the player, not the target, and fade to nothing at their radius (Exodia Force, #389). */
  fromPlayer?: boolean[];
  /** The target's health, the unit the spread is paid in. */
  health: number;
  /** Hand-placed spawn spots by spawn number (tests); later spawns come from the seed. */
  spots?: Spot[];
  /** The player walks, dashes or teleports to the targets (`options.move` resolved); absent: stands in the centre. */
  movement?: Movement;
  /** The explosions of the attack fired (#264, #411): every trigger pull at the target also hits the live enemies within their radius of it. Absent: no radial hit. */
  explosions?: Explosion[];
  /**
   * A chaining beam (#334, Torid's Incarnon form): each kill also hurts the live enemies within `sphere` m of the target
   * (at `edge`, the share without multishot) and each enemy so hit, the target included, starts a chain of up to `links`
   * hops to the nearest unchained live enemy within `range` m, hop k at `falloff^k` of its origin. Absent: no chain.
   */
  chain?: RoomChain;
  /** The Gas on the target (#389): its cloud grows through the fight and keeps ticking after the target's death. Absent: `radii` holds from the start and nothing lingers. */
  gas?: GasCloud;
  /** Melee Influence (#389). Absent: statuses stay on the target. */
  influence?: RoomInfluence;
  /** A melee swing (#396): every strike on the target also hits the live enemies within `reach` of the player, in the half circle towards the target. Absent: it hits the target alone. */
  swing?: RoomSwing;
}

/** One swing of a melee weapon (#396). */
export interface RoomSwing {
  /** Share of the damage each further enemy takes: enemy k after the first takes `followThrough^k` of `direct`. */
  followThrough: number;
  /** The blade's share of the whole hit (the rest is an explosion, `aoe`). */
  direct: number;
  /** Trigger pulls of a fight by its seconds, and the seconds a status lasts. */
  pulls: (seconds: number) => number;
  lasts: number;
  /** Which of the spread sources are statuses that every enemy hit carries, in the order of `radii`. */
  statuses: boolean[];
}

export interface RoomChain { links: number; falloff: number; range: number; sphere: number; edge: number; star?: boolean }

export interface MissionResult {
  count: number;
  respawn: number | null;
  seed: number;
  layouts: number;
  seconds: number;
  /** Whole kills, the spread ones included. */
  kills: number;
  /** Share of the target in work at the end that was already dealt (0 to under 1). */
  progress: number;
  /** Seconds the run lasted. */
  elapsed: number;
  cleared: boolean;
  clearTime: number | null;
  killsPerMinute: number;
  score: number;
  /** Seconds with no live enemy in reach. */
  idle: number;
  spreadKills: number;
  /** Live enemies the weapon cannot reach at the end. */
  outOfReach: number;
  /** The run hit ROOM_MAX_KILLS and stopped. */
  capped: boolean;
  /** The player moved (the setup had a movement); false for a standing room, whose three fields below are then 0. */
  moving: boolean;
  /** Metres walked, dashed or teleported to the stop points of the trips that arrived. */
  moved: number;
  /** Seconds spent travelling (nothing is fired meanwhile). */
  travelSeconds: number;
  /** Casts per movement ability (mean over the layouts in a room). */
  casts: Record<string, number>;
  /** Reports only (mission.ts noKillLabel): what to say of a room without a kill. */
  noKill?: string;
}

/** One kill of a run. */
export interface KillLog { index: number; at: number; bySpread: boolean }

/** One target as the player shoots it: the enemies' worth of damage it needs, the curve that answers for it, and the seconds alone (null: never). */
interface Shot { x: number; curve: FightCurve; at: FightAt; need: number | null }

/** A fight that killed its target in `seconds`; `scale`: the range falloff it was fought at. */
interface Fought { curve: FightCurve; at: FightAt; seconds: number; scale: number }

/** Enemies with a status put on them by the strikes each took (a share of its health). */
interface Hosted { host: Enemy; strikes: number }

/** The statuses Melee Influence or an explosion put on the neighbours of a dead target: who has them, and what one strike burns per second from now on, by kind. */
interface Afflicted { hosts: Hosted[]; rest: number; cloud: number; dot: number; arcs: number; clouds: number }

/** An enemy the swings at the target also hit, and its share of their damage. */
interface Struck { enemy: Enemy; share: number }

/** Where a melee player may stop on the way to the target, in shares of the distance at which its swing first reaches it (#396). */
const SWING_STOPS = [1, 0.75, 0.5, 0.25];

/** Metres an Electricity proc arcs (wiki, Damage/Electricity Damage). */
const ARC_RADIUS = 3;

/** Metres ten Blast stacks reach when they detonate (wiki, Damage/Blast Damage). */
const DETONATION_RADIUS = 5;

/** The Gas entry of the curves' `spreadAt` (room-fight.ts SPREADS). */
const GAS = 1;

interface Enemy { index: number; spot: Spot; distance: number; left: number; alive: boolean }

const distanceBetween = (a: Spot, b: Spot): number => Math.hypot(a.x - b.x, a.y - b.y);

/** Side of a neighbour-grid cell: the spread radii are 3 to 30 m, the room 100 m. */
const CELL = 10;
const CELLS = Math.ceil(ROOM_SIDE / CELL);

/** The curve fought from the phase nearest to `phase` (circular over the cycle; ties: the lower index). */
export function curveAt(curves: FightCurve[], phase: number, cycle: number): FightCurve {
  if (curves.length === 1 || !Number.isFinite(cycle)) return curves[0];
  let best = curves[0];
  let bestGap = Infinity;
  for (const curve of curves) {
    const apart = Math.abs(curve.phase - phase) % cycle;
    const gap = Math.min(apart, cycle - apart);
    if (gap < bestGap - 1e-12) {
      best = curve;
      bestGap = gap;
    }
  }
  return best;
}

/**
 * One layout's run: the clock, the live enemies, the respawn queue and the tallies. A standing player never moves, so the live
 * enemies are kept in target order (distance, then spawn number) and on a grid of cells for the spread's neighbours:
 * both answer exactly what a scan of every enemy would. A moving player (#270) has no fixed order: the live enemies are
 * scanned for the nearest each time (at most ROOM_MAX_COUNT of them), and the cells still serve the spread.
 */
class Layout {
  readonly setup: RoomSetup;
  readonly seed: number;
  readonly spots: SpotSource;
  /** Every enemy spawned and not yet passed over as dead, by (distance to the player, spawn number); `head` skips the dead in front. */
  order: Enemy[] = [];
  head = 0;
  /** Live enemies per grid cell. */
  cells: Enemy[][] = Array.from({ length: CELLS * CELLS }, () => []);
  alive = 0;
  /** Respawn times in order: a constant timer keeps the queue sorted. */
  due: number[] = [];
  dueHead = 0;
  nextSpawn: number;
  t = 0;
  phase = 0;
  kills = 0;
  spreadKills = 0;
  idle = 0;
  progress = 0;
  capped = false;
  ended = false;
  /** Every kill in order (tests). */
  log: KillLog[] | undefined;
  /** Moving player (setup.movement): where they stand, the live enemies (unordered), cooldowns, and what travel cost. */
  readonly movement: Movement | undefined;
  player: Spot = ROOM_PLAYER;
  live: Enemy[] = [];
  cooldowns: Record<string, number> = {};
  moved = 0;
  travelSeconds = 0;
  casts: Record<string, number> = {};
  /** Damage over time on the live enemies (#389). */
  readonly burns = new Burns<Enemy>();
  readonly buff: BuffClock;

  constructor(setup: RoomSetup, seed: number, log?: KillLog[]) {
    this.setup = setup;
    this.seed = seed;
    this.spots = spotSource(seed, packsOf(setup.options));
    this.log = log;
    this.movement = setup.movement;
    this.buff = new BuffClock(setup.influence?.seconds ?? 0);
    this.nextSpawn = setup.options.count;
    for (let index = 0; index < setup.options.count; index++) this.spawn(index);
  }

  cellOf(spot: Spot): number {
    const clamp = (value: number): number => Math.min(CELLS - 1, Math.max(0, Math.floor(value / CELL)));
    return clamp(spot.x) * CELLS + clamp(spot.y);
  }

  spawn(index: number): void {
    const spot = this.setup.spots?.[index] ?? spotAt(this.spots, index);
    const enemy: Enemy = { index, spot, distance: distanceBetween(spot, ROOM_PLAYER), left: 1, alive: true };
    if (this.movement) {
      this.live.push(enemy);
      this.cells[this.cellOf(spot)].push(enemy);
      this.alive++;
      return;
    }
    // A new spawn has the highest number: it goes after every enemy at the same distance.
    let low = this.head;
    let high = this.order.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.order[mid].distance <= enemy.distance) low = mid + 1;
      else high = mid;
    }
    this.order.splice(low, 0, enemy);
    this.cells[this.cellOf(spot)].push(enemy);
    this.alive++;
  }

  kill(enemy: Enemy, bySpread = false): void {
    enemy.alive = false;
    this.alive--;
    const cell = this.cells[this.cellOf(enemy.spot)];
    cell.splice(cell.indexOf(enemy), 1);
    if (this.movement) this.live.splice(this.live.indexOf(enemy), 1);
    this.burns.drop(enemy);
    this.kills++;
    this.log?.push({ index: enemy.index, at: this.t, bySpread });
    if (this.setup.options.respawn !== null) this.due.push(this.t + this.setup.options.respawn);
  }

  /** The nearest live enemy in reach (ties: the lower spawn number). */
  nearest(): Enemy | null {
    if (this.movement) return this.nearestToPlayer();
    while (this.head < this.order.length && !this.order[this.head].alive) this.head++;
    // The dead in front are dropped now and then, so the list does not grow with the respawns.
    if (this.head > 256) {
      this.order = this.order.slice(this.head);
      this.head = 0;
    }
    const first = this.order[this.head];
    return first !== undefined && first.distance <= this.setup.reach ? first : null;
  }

  /** The nearest live enemy to where the player stands, in reach or not (ties: the lower spawn number). */
  nearestToPlayer(): Enemy | null {
    let best: Enemy | null = null;
    let bestDistance = Infinity;
    // The squared distance only discards the clearly farther ones; the rest are decided by the same hypot as ever.
    let loose = Infinity;
    for (const enemy of this.live) {
      const dx = enemy.spot.x - this.player.x;
      const dy = enemy.spot.y - this.player.y;
      if (dx * dx + dy * dy > loose) continue;
      const distance = distanceBetween(enemy.spot, this.player);
      if (distance < bestDistance || (distance === bestDistance && best !== null && enemy.index < best.index)) {
        best = enemy;
        bestDistance = distance;
        loose = distance * distance * (1 + 1e-9) + 1e-12;
      }
    }
    return best;
  }

  /** The live enemies other than `target` within `radius` of it (or of a bare spot). */
  around(target: Pick<Enemy, 'spot'>, radius: number): Enemy[] {
    const { x, y } = target.spot;
    const span = (value: number, low: boolean): number => Math.min(CELLS - 1, Math.max(0, Math.floor((low ? value - radius : value + radius) / CELL)));
    const found: Enemy[] = [];
    // Squared distance only discards the clearly far ones; the kept are decided by the same hypot as ever.
    const loose = radius * radius * (1 + 1e-9) + 1e-12;
    for (let cx = span(x, true); cx <= span(x, false); cx++) {
      for (let cy = span(y, true); cy <= span(y, false); cy++) {
        for (const enemy of this.cells[cx * CELLS + cy]) {
          if (enemy === target) continue;
          const dx = enemy.spot.x - x;
          const dy = enemy.spot.y - y;
          if (dx * dx + dy * dy <= loose && distanceBetween(enemy.spot, target.spot) <= radius) found.push(enemy);
        }
      }
    }
    return found;
  }

  /** No target: wait for the next respawn, or end the run when none is coming before the cap. */
  wait(): void {
    const from = this.t;
    const nextDue = (): number => (this.dueHead < this.due.length ? this.due[this.dueHead] : Infinity);
    // Enemies out of reach may still burn to death, and their respawn may be the next one due.
    for (let burnt = this.burns.next(this.t); burnt && burnt.at < Math.min(nextDue(), ROOM_SECONDS); burnt = this.burns.next(this.t)) this.passTo(burnt.at);
    const next = nextDue();
    const standing = this.alive > 0;
    if (next < ROOM_SECONDS) {
      this.idle += next - from;
      if (next - from >= this.setup.reloadTime) this.phase = 0;
      this.cooldowns = cooldownsAfter(this.cooldowns, next - from);
      this.passTo(next);
      return;
    }
    this.ended = true;
    // Cleared: nothing left and nothing coming. Otherwise the rest of the 60 s is spent waiting.
    if (standing || next < Infinity) {
      this.idle += ROOM_SECONDS - from;
      this.t = ROOM_SECONDS;
    }
  }

  /** The clock moves on to `to` and the burns with it: who burns out dies at that moment, `target` excepted (its fight decides). */
  passTo(to: number, target?: Enemy): void {
    while (this.burns.any) {
      const burnt = this.burns.next(this.t, target);
      const stop = burnt && burnt.at <= to ? burnt.at : to;
      this.burns.pass(this.t, stop);
      this.t = stop;
      if (!burnt || burnt.at > to) return;
      this.kill(burnt.enemy, true);
      this.spreadKills++;
    }
    this.t = to;
  }

  /** Shoots the target to its death, or to the end of the run. */
  fight(target: Enemy): void {
    const { setup } = this;
    const scale = setup.falloff(target.distance);
    const x = target.left / Math.max(1e-9, scale);
    const curve = curveAt(setup.curves, this.phase, setup.cycle);
    const at = { scale: 1 / Math.max(1e-9, scale), phase: this.phase };
    const seconds = curve.timeFor(x, at);
    this.shoot(target, { x, curve, at, need: seconds === null ? null : Math.max(seconds, setup.minSeconds) }, scale);
  }

  /** Fires at the target from where the player stands, to its death or the end of the run. `scale`: the range falloff there. */
  shoot(target: Enemy, shot: Shot, scale: number): void {
    if (this.burns.any) {
      this.shootBurning(target, shot, scale);
      return;
    }
    const { x, curve, at, need } = shot;
    if (need === null || this.t + need > ROOM_SECONDS + 1e-9) {
      this.progress = Math.min(1 - 1e-9, Math.max(0, curve.dealtBy(ROOM_SECONDS - this.t, at) / x));
      this.t = ROOM_SECONDS;
      this.ended = true;
      return;
    }
    this.t += need;
    this.killed(target, { curve, at, seconds: need, scale });
  }

  /** The target is dead: the clocks that ran with the fight, and what the fight spread. */
  killed(target: Enemy, fight: Fought): void {
    const { seconds } = fight;
    const { cycle } = this.setup;
    this.phase = Number.isFinite(cycle) ? (this.phase + seconds) % cycle : 0;
    this.cooldowns = cooldownsAfter(this.cooldowns, seconds);
    this.kill(target);
    const struck = this.swing(target, fight);
    const influenced = this.influence(target, fight, struck);
    const exploded = this.spread(target, fight, struck, influenced?.hurt);
    this.linger(target, fight);
    this.lastSwing(struck, fight);
    if (influenced) this.burnOn(influenced);
    for (const afflicted of exploded) this.burnOn(afflicted);
    if (this.kills >= ROOM_MAX_KILLS) {
      this.capped = true;
      this.ended = true;
    }
  }

  /** `shoot` while enemies burn: the target's burns help the weapon, and others may burn out (and end arcs they host) before it dies. */
  shootBurning(target: Enemy, shot: Shot, scale: number): void {
    const start = this.t;
    const whole = target.left;
    for (;;) {
      const dies = this.diesAt(target, shot, scale, start);
      const other = this.burns.next(this.t, target);
      if (other && other.at < Math.min(dies, ROOM_SECONDS)) {
        this.passTo(other.at, target);
        continue;
      }
      if (dies > ROOM_SECONDS + 1e-9) break;
      this.passTo(dies, target);
      this.killed(target, { curve: shot.curve, at: shot.at, seconds: dies - start, scale });
      return;
    }
    this.passTo(ROOM_SECONDS, target);
    const left = target.left - shot.curve.dealtBy(ROOM_SECONDS - start, shot.at) * scale;
    this.progress = Math.min(1 - 1e-9, Math.max(0, 1 - left / whole));
    this.ended = true;
  }

  /** When a target shot at since `start` dies, its burns from now on included; Infinity past the end of the run. */
  diesAt(target: Enemy, { curve, at }: Shot, scale: number, start: number): number {
    const now = this.t;
    const alone = curve.timeFor(target.left / Math.max(1e-9, scale), at);
    const burning = this.burns.burning(target);
    const dead = (t: number): boolean => {
      // Not burning itself: the curve's answer is the same at every try.
      if (!burning && target.left > 1e-12) return alone !== null && start + Math.max(alone, this.setup.minSeconds) <= t;
      const left = target.left - this.burns.burned(target, now, t);
      // Burnt to death: no fight time to ask for, even of a curve that never kills.
      const seconds = left <= 1e-12 ? 0 : curve.timeFor(left / Math.max(1e-9, scale), at);
      return seconds !== null && start + Math.max(seconds, this.setup.minSeconds) <= t;
    };
    let high = Math.min(alone === null ? Infinity : start + Math.max(alone, this.setup.minSeconds), this.burns.runsOut(target, now));
    if (high > ROOM_SECONDS && !dead(ROOM_SECONDS)) return high > ROOM_SECONDS + 1e-9 ? Infinity : high;
    high = Math.min(high, ROOM_SECONDS);
    let low = now;
    for (let i = 0; i < 40 && high - low > 1e-9; i++) {
      const mid = (low + high) / 2;
      if (dead(mid)) high = mid;
      else low = mid;
    }
    return high;
  }

  /**
   * Moving (#270): shoots the target from where the player stands, or walks to its engage distance first, whichever kills
   * sooner (a fast-killing shotgun keeps shooting from afar, a slow one walks up; a melee player steps in further when its swing
   * then hits more, closeIn). Travel reads no fight, so the steady
   * estimate and the simulation travel alike; only this choice compares two fight times. The player stays where the kill was.
   */
  fightMoving(target: Enemy, movement: Movement): void {
    const { setup } = this;
    const distance = distanceBetween(this.player, target.spot);
    const asked = (left: number, scale: number, phase: number): Shot => {
      const x = left / Math.max(1e-9, scale);
      const curve = curveAt(setup.curves, phase, setup.cycle);
      const at = { scale: 1 / Math.max(1e-9, scale), phase };
      const seconds = curve.timeFor(x, at);
      return { x, curve, at, need: seconds === null ? null : Math.max(seconds, setup.minSeconds) };
    };
    const farthest = Math.min(movement.engage, setup.reach);
    const engage = setup.swing ? this.closeIn(target, farthest, movement, asked(target.left, setup.falloff(farthest), this.phase)) : farthest;
    const stand = distance <= setup.reach ? asked(target.left, setup.falloff(distance), this.phase) : null;
    let plan: ReturnType<typeof travelPlan> | null = null;
    let walk: ReturnType<typeof asked> | null = null;
    if (distance > engage) {
      plan = travelPlan(distance, movement.stats, movement.abilities, { cooldowns: this.cooldowns, stopWithin: engage });
      walk = asked(target.left, setup.falloff(engage), plan.seconds >= setup.reloadTime ? 0 : this.phase);
    }
    // The shorter of the two; a tie stands. Out of reach, the walk is the only one.
    const total = (option: { need: number | null } | null, trip: number): number => (option?.need == null ? Infinity : trip + option.need);
    const standTotal = total(stand, 0);
    const walkTotal = total(walk, plan?.seconds ?? 0);
    const walking = plan !== null && (stand === null || engage < farthest || walkTotal < standTotal);
    const chosen = walking ? walk : stand;
    // Unreachable: a target in reach can be shot, one out of reach has a walk. Returning here would loop for ever.
    if (chosen === null) throw new Error('room: a target that can neither be shot nor walked to');
    const falloff = setup.falloff(walking ? engage : distance);
    if (walking && plan) {
      if (this.t + plan.seconds >= ROOM_SECONDS) {
        this.travelSeconds += ROOM_SECONDS - this.t;
        this.t = ROOM_SECONDS;
        this.ended = true;
        return;
      }
      const { left } = target;
      this.passTo(this.t + plan.seconds);
      this.travelSeconds += plan.seconds;
      this.moved += distance - engage;
      for (const [name, count] of Object.entries(plan.casts)) this.casts[name] = (this.casts[name] ?? 0) + count;
      this.cooldowns = plan.cooldowns;
      this.phase = plan.seconds >= setup.reloadTime ? 0 : this.phase;
      this.player = this.pointBefore(target, engage);
      // It may have burnt on the way.
      if (!target.alive) return;
      if (target.left !== left) {
        this.shoot(target, asked(target.left, falloff, this.phase), falloff);
        return;
      }
    }
    this.shoot(target, chosen, falloff);
  }

  /** What the dead target's fight dealt the neighbours in each source's radius; whoever runs out of health dies, spreading nothing. Returns the statuses its explosions left. */
  spread(target: Enemy, fight: Fought, struck: Struck[], already: Enemy[] = []): Afflicted[] {
    const { scale } = fight;
    const spread = fight.curve.spreadAt(fight.seconds, fight.at);
    const { radii, shared, fromPlayer, health, gas, swing } = this.setup;
    const hurt = new Set<Enemy>([...struck.map(({ enemy }) => enemy), ...already]);
    radii.forEach((radius, source) => {
      const amount = spread[source] ?? 0;
      if (amount <= 0 || radius <= 0) return;
      if (fromPlayer?.[source]) {
        for (const enemy of this.around({ spot: this.player }, radius)) {
          enemy.left -= (amount * (1 - distanceBetween(enemy.spot, this.player) / radius) * scale) / health;
          hurt.add(enemy);
        }
        return;
      }
      const from = (origin: Enemy, share: number): void => {
        const near = this.around(origin, radius);
        const each = shared?.[source] ? amount / Math.max(1, near.length) : amount;
        for (const enemy of near) {
          const dealt = gas && source === GAS ? this.gasIn(fight, each, distanceBetween(enemy.spot, origin.spot)) : each;
          enemy.left -= (dealt * share * scale) / health;
          hurt.add(enemy);
        }
      };
      from(target, 1);
      if (swing?.statuses[source]) for (const { enemy, share } of struck) from(enemy, share);
    });
    const exploded = this.explode(target, fight, hurt);
    this.chain(target, hurt);
    // Only the hurt can have run out of health; they die in spawn order.
    const dying = [...hurt].filter((enemy) => enemy.left <= 1e-12).sort((a, b) => a.index - b.index);
    for (const enemy of dying) {
      this.kill(enemy, true);
      this.spreadKills++;
    }
    return exploded;
  }

  /** What a neighbour at `distance` took of the `whole` Gas of a fight: from the moment the growing cloud reached it. */
  gasIn({ curve, at, seconds }: Fought, whole: number, distance: number): number {
    const since = this.setup.gas ? cloudReaches(this.setup.gas, distance) : 0;
    if (since <= 0) return whole;
    return since >= seconds ? 0 : whole - curve.spreadAt(since, at)[GAS];
  }

  /** What outlives the target: its Gas cloud keeps ticking where it died. */
  linger(target: Enemy, { curve, at, seconds, scale }: Fought): void {
    const { gas, health } = this.setup;
    const pull = gas ? curve.pullAt?.(seconds, at) : undefined;
    if (!pull || !gas) return;
    const cloud = cloudLeft(gas, seconds);
    if (cloud.stacks <= 0) return;
    const burn = { rate: (cloud.stacks * pull.gasTick * scale) / health, until: this.t + cloud.seconds };
    for (const enemy of this.around(target, cloudRadius(cloud.stacks))) this.burns.add(enemy, burn);
  }

  /**
   * Who a swing at the target from `player` also hits (#396): the live enemies in reach, in the half circle towards the
   * target. The target is hit first, then the nearest to the player (ties: the lower spawn number). `near`: the enemies to
   * look at, all those within twice the reach of the target (the player stands within one of it).
   */
  inSwing(target: Enemy, player: Spot, near: Enemy[]): Struck[] {
    const { swing, reach } = this.setup;
    if (!swing) return [];
    const hit: { enemy: Enemy; distance: number }[] = [];
    const aimX = target.spot.x - player.x;
    const aimY = target.spot.y - player.y;
    const loose = reach * reach * (1 + 1e-9) + 1e-12;
    for (const enemy of near) {
      const dx = enemy.spot.x - player.x;
      const dy = enemy.spot.y - player.y;
      if (dx * dx + dy * dy > loose || dx * aimX + dy * aimY < 0) continue;
      const distance = distanceBetween(enemy.spot, player);
      if (distance <= reach) hit.push({ enemy, distance });
    }
    if (!hit.length) return [];
    hit.sort((a, b) => a.distance - b.distance || a.enemy.index - b.enemy.index);
    return hit.map(({ enemy }, k) => ({ enemy, share: swing.direct * swing.followThrough ** (k + 1) }));
  }

  /**
   * What the swings of a fight dealt their first enemy, in enemies' worth. A kill takes whole swings: when less than the swings
   * made would have killed the target, all their damage counts, not only what the target had left to lose.
   */
  swingDealt(left: number, { curve, at, seconds, scale }: Fought): number {
    const { swing } = this.setup;
    const spent = curve.dealtBy(seconds, at) * scale;
    const needed = curve.timeFor(left / Math.max(1e-9, scale), at);
    if (!swing || needed === null || needed >= seconds) return spent;
    return Math.max(spent, swing.pulls(seconds) * (curve.pullAt?.(seconds, at).hit ?? 0) * scale);
  }

  /** A melee swing (#396): the enemies the fight's swings also hit, each with its share of their damage taken. */
  swing(target: Enemy, fight: Fought): Struck[] {
    const { swing, reach } = this.setup;
    const struck = swing ? this.inSwing(target, this.player, this.around(target, 2 * reach)) : [];
    if (!struck.length) return struck;
    const dealt = this.swingDealt(target.left, fight);
    for (const { enemy, share } of struck) enemy.left -= dealt * share;
    return struck;
  }

  /** The point `stop` m from the target on the straight line to it. */
  pointBefore(target: Enemy, stop: number): Spot {
    const keep = stop / distanceBetween(this.player, target.spot);
    return { x: target.spot.x + (this.player.x - target.spot.x) * keep, y: target.spot.y + (this.player.y - target.spot.y) * keep };
  }

  /**
   * How close a melee player goes to the target (#396). At full reach a swing never touches anyone but the nearest enemy, so
   * with others near it the player steps in as far as takes the most health per second, the longer walk included.
   * `engage` (as far as the swing reaches) when nobody else would be hit.
   */
  closeIn(target: Enemy, engage: number, movement: Movement, shot: Shot): number {
    const { reach, swing, radii, health } = this.setup;
    const distance = distanceBetween(this.player, target.spot);
    if (!swing || shot.need === null || distance <= 0) return engage;
    const near = this.around(target, 2 * reach);
    if (!near.length) return engage;
    const far = Math.min(engage, distance);
    const stops = SWING_STOPS.map((step) => ({ step, stop: far * step, struck: this.inSwing(target, this.pointBefore(target, far * step), near) }))
      .filter(({ step, struck }) => step === 1 || struck.length);
    if (stops.length === 1) return engage;
    const dealt = this.swingDealt(target.left, { curve: shot.curve, at: shot.at, seconds: shot.need, scale: 1 / shot.at.scale });
    // What the target's own statuses take from its neighbours wherever the player stands is no reason to step in.
    const spread = shot.curve.spreadAt(shot.need, shot.at);
    const left = (enemy: Enemy): number => {
      const distance = distanceBetween(enemy.spot, target.spot);
      const lost = swing.statuses.reduce((sum, status, source) => (status && distance <= radii[source] ? sum + spread[source] : sum), 0);
      return Math.max(0, enemy.left - lost / health);
    };
    let best = { stop: engage, rate: 0 };
    for (const { step, stop, struck } of stops) {
      const trip = distance > stop ? travelPlan(distance, movement.stats, movement.abilities, { cooldowns: this.cooldowns, stopWithin: stop }).seconds : 0;
      const taken = struck.reduce((sum, { enemy, share }) => sum + Math.min(left(enemy), dealt * share), target.left);
      const rate = taken / (trip + shot.need);
      if (rate > best.rate * (1 + 1e-9)) best = { stop: step === 1 ? engage : stop, rate };
    }
    return best.stop;
  }

  /** The statuses the swings left on the enemies they hit (#396): on a survivor its own burn and its Electricity on all around it, and the Gas cloud of each. */
  lastSwing(struck: Struck[], { curve, at, seconds, scale }: Fought): void {
    const { swing, gas, health } = this.setup;
    const pull = swing && struck.length ? curve.pullAt?.(seconds, at) : undefined;
    if (!swing || !pull) return;
    const { landed, rest } = landedShare(seconds, swing.lasts);
    const perSecond = (swing.pulls(seconds) * (1 - landed) * scale) / (rest * health);
    const until = this.t + rest;
    for (const { enemy, share } of struck) {
      if (enemy.alive) {
        this.burns.add(enemy, { rate: perSecond * share * pull.bleed, until });
        for (const near of this.inReach(enemy, ARC_RADIUS, pull.shock)) this.burns.add(near, { rate: perSecond * share * pull.shock, until, host: enemy });
      }
      if (!gas) continue;
      const cloud = cloudLeft(gas, seconds, enemy.alive);
      if (cloud.stacks <= 0) continue;
      const burn = { rate: (cloud.stacks * pull.gasTick * share * scale) / health, until: this.t + cloud.seconds };
      for (const near of this.around(enemy, cloudRadius(cloud.stacks))) this.burns.add(near, burn);
      if (enemy.alive) this.burns.add(enemy, burn);
    }
  }

  /**
   * Melee Influence (#389): while the buff is up, the elemental statuses of every strike on the target also land on the live
   * enemies within its radius, with the element's damage. Pays what has landed by the target's death; the rest burns on
   * (burnOn). The killing strike spreads nothing (wiki: "statuses proc'd from such kills while the buff is active do not spread").
   * Every enemy a swing hits (#396) can start the buff and spreads its own statuses, at its share of the damage.
   */
  influence(target: Enemy, { curve, at, seconds, scale }: Fought, struck: Struck[]): (Afflicted & { hurt: Enemy[] }) | null {
    const { influence, health, gas } = this.setup;
    const pull = influence ? curve.pullAt?.(seconds, at) : undefined;
    if (!influence || !pull) return null;
    const pulls = influence.pulls(seconds);
    const up = this.buff.fight(this.t - seconds, this.t, pulls * (1 + struck.length), influence.miss);
    const taken = new Map<Enemy, number>();
    const from = (origin: Enemy, share: number, count: number): void => {
      const strikes = (up * Math.max(0, count) * scale * share) / health;
      if (strikes > 0) for (const host of this.around(origin, influence.radius)) taken.set(host, (taken.get(host) ?? 0) + strikes);
    };
    from(target, 1, pulls - 1);
    for (const { enemy, share } of struck) from(enemy, share, enemy.left <= 1e-12 ? pulls - 1 : pulls);
    if (!taken.size) return null;
    const hosts = [...taken].map(([host, strikes]) => ({ host, strikes }));
    const hurt = new Set(taken.keys());
    const cloud = cloudRadius(gas ? cloudLeft(gas, seconds).stacks : 1);
    return { ...this.afflict(hosts, pull, { seconds, lasts: influence.lasts, cloud }, hurt), hurt: [...hurt] };
  }

  /** Statuses on the `hosts`, put there evenly over a fight of `seconds`: takes what has landed by its end off everyone they reach, and returns what is left to burn. */
  afflict(hosts: Hosted[], pull: StatusPull, { seconds, lasts, cloud }: { seconds: number; lasts: number; cloud: number }, hurt: Set<Enemy>): Afflicted {
    const { landed, rest } = landedShare(seconds, lasts);
    const hit = (enemy: Enemy, amount: number): void => {
      enemy.left -= amount;
      hurt.add(enemy);
    };
    for (const { host, strikes } of hosts) {
      hit(host, strikes * (pull.strike + landed * pull.dot));
      this.inReach(host, ARC_RADIUS, pull.arcs).forEach((enemy) => { hit(enemy, strikes * landed * pull.arcs); });
      this.inReach(host, cloud, pull.clouds).forEach((enemy) => { hit(enemy, strikes * landed * pull.clouds); });
    }
    const perSecond = (1 - landed) / rest;
    return { hosts, rest, cloud, dot: perSecond * pull.dot, arcs: perSecond * pull.arcs, clouds: perSecond * pull.clouds };
  }

  /** A host and the live enemies within `radius` of it; none when there is nothing to deal them. */
  inReach(host: Enemy, radius: number, amount: number): Enemy[] {
    return amount > 0 ? [host, ...this.around(host, radius)] : [];
  }

  /** The statuses on the hosts that survived run on. */
  burnOn({ hosts, rest, cloud, dot, arcs, clouds }: Afflicted): void {
    const until = this.t + rest;
    for (const { host, strikes } of hosts.filter((entry) => entry.host.alive)) {
      this.burns.add(host, { rate: strikes * dot, until });
      for (const enemy of this.inReach(host, ARC_RADIUS, arcs)) this.burns.add(enemy, { rate: strikes * arcs, until, host });
      for (const enemy of this.inReach(host, cloud, clouds)) this.burns.add(enemy, { rate: strikes * clouds, until });
    }
  }

  /**
   * The radial hits (#264, #411): the target was the blast centre of every trigger pull of its fight, so each other live enemy within
   * an explosion's radius took that many of its blows: the hit times the falloff at its distance, and the statuses it rolled itself.
   * Neither the target's own health nor the range falloff matter here: they only decided how long the fight took.
   */
  explode(target: Enemy, { at, seconds }: Fought, hurt: Set<Enemy>): Afflicted[] {
    const { explosions, health } = this.setup;
    if (!explosions || seconds <= 0) return [];
    const left: Afflicted[] = [];
    for (const explosion of explosions) {
      const near = explosion.radius > 0 ? this.around(target, explosion.radius) : [];
      if (!near.length) continue;
      const blow = explosion.blowAt(seconds);
      const pulls = explosion.pulls(seconds, at.phase);
      const hosts = near.map((host) => {
        const share = hitShare(explosion, distanceBetween(host.spot, target.spot));
        host.left -= pulls * blow.hit * share;
        hurt.add(host);
        return { host, strikes: (pulls * (STATUS_BEFORE_FALLOFF ? 1 : share)) / health };
      });
      if (blow.burst > 0) {
        for (const { host, strikes } of hosts) for (const enemy of this.around(host, DETONATION_RADIUS)) {
          enemy.left -= strikes * blow.burst;
          hurt.add(enemy);
        }
      }
      if (blow.strike + blow.dot + blow.arcs + blow.clouds <= 0) continue;
      const cloud = cloudRadius(explosion.gas ? cloudLeft(explosion.gas, seconds, true).stacks : 1);
      left.push(this.afflict(hosts, blow, { seconds, lasts: explosion.lasts, cloud }, hurt));
    }
    return left;
  }

  /**
   * The chain (#334): paid in the share of its health the fight took off the target. Each chain
   * walks from its origin to the nearest live enemy it has not hit yet (ties: the lower spawn number); chains are
   * independent, so one enemy can be hit by several. The target's own share from the others' chains is not counted.
   */
  /** The live enemy nearest `from` within `range`, not in `hit`; a tie goes to the lower spawn number. */
  closest(from: Enemy, range: number, hit: Set<Enemy>): Enemy | null {
    return this.around(from, range).filter((enemy) => !hit.has(enemy))
      .reduce<Enemy | null>((best, enemy) => {
        if (!best) return enemy;
        const gap = distanceBetween(enemy.spot, from.spot) - distanceBetween(best.spot, from.spot);
        return gap < 0 || (gap === 0 && enemy.index < best.index) ? enemy : best;
      }, null);
  }

  chain(target: Enemy, hurt: Set<Enemy>): void {
    const { chain } = this.setup;
    if (!chain || target.left <= 0) return;
    const spent = target.left;
    const origins: [Enemy, number][] = [[target, 1]];
    if (chain.sphere > 0) {
      for (const enemy of this.around(target, chain.sphere)) {
        enemy.left -= spent * chain.edge;
        hurt.add(enemy);
        origins.push([enemy, chain.edge]);
      }
    }
    for (const [origin, base] of origins) this.links(chain, { origin, base, target, spent }, hurt);
  }

  /** One chain's links from `origin`, started at `base` of the hit: hop to hop, or a star (Kuva Nukor, #380) reaching out from the origin every time at `falloff` of it. */
  links(chain: RoomChain, start: { origin: Enemy; base: number; target: Enemy; spent: number }, hurt: Set<Enemy>): void {
    const { origin, base, target, spent } = start;
    const hit = new Set<Enemy>([origin, target]);
    let from = origin;
    let share = base;
    for (let link = 0; link < chain.links; link++) {
      const next = this.closest(chain.star ? origin : from, chain.range, hit);
      if (!next) return;
      share = chain.star ? base * chain.falloff : share * chain.falloff;
      next.left -= spent * share;
      hurt.add(next);
      hit.add(next);
      from = next;
    }
  }

  run(): MissionResult {
    while (!this.ended) {
      while (this.dueHead < this.due.length && this.due[this.dueHead] <= this.t) {
        this.dueHead++;
        this.spawn(this.nextSpawn++);
      }
      const target = this.nearest();
      if (target === null) this.wait();
      else if (this.movement) this.fightMoving(target, this.movement);
      else this.fight(target);
    }
    return this.result();
  }

  result(): MissionResult {
    const { options, reach } = this.setup;
    const { t, kills, progress, idle } = this;
    const cleared = this.alive === 0 && options.respawn === null && !this.capped;
    // A run that hit the kill cap stopped early: its rate is over the seconds it took, so faster builds do not tie at the cap.
    const killsPerMinute = cleared || this.capped ? (kills * 60) / t : kills + progress;
    const outOfReach = this.movement
      ? this.live.filter((enemy) => distanceBetween(enemy.spot, this.player) > reach).length
      : this.order.filter((enemy) => enemy.alive && enemy.distance > reach).length;
    return {
      count: options.count, respawn: options.respawn, seed: this.seed, layouts: 1, seconds: ROOM_SECONDS, kills, progress,
      elapsed: cleared || this.capped ? t : ROOM_SECONDS, cleared, clearTime: cleared ? t : null, killsPerMinute,
      score: killsPerMinute > 0 ? killsPerMinute * (1 + (IDLE_NUDGE * idle) / ROOM_SECONDS) : -Infinity,
      idle, spreadKills: this.spreadKills, outOfReach, capped: this.capped,
      moving: this.movement !== undefined, moved: this.moved, travelSeconds: this.travelSeconds, casts: { ...this.casts },
    };
  }
}

/** One layout: the run of a seed. `log` collects every kill: the spawn number, the second, and whether the spread did it (tests). */
export function runLayout(setup: RoomSetup, seed: number, log?: KillLog[]): MissionResult {
  return new Layout(setup, seed, log).run();
}

/**
 * What a room is ranked by. `rate` is the mean over the layouts, a layout without a kill counting as its progress on the
 * first one. One kill in one layout is a rate of 1 / layouts, the least a room with a kill scores (only a buff blend can
 * fall below it). A room without any kill has a rate under 1 and scores it over twice the layouts: under half that least,
 * so neither the idle nudge (1e-4) nor the mod tie-break (about 1e-5) can reorder the two. Nothing dealt: -Infinity.
 */
function roomScore(rate: number, kills: number, layouts: number): number {
  if (kills > 0) return Math.max(rate, 1 / layouts);
  return rate > 0 ? rate * noKillBelow(layouts) : -Infinity;
}

/** Every room with a kill scores above this, every room without one below it. */
export const noKillBelow = (layouts: number): number => 1 / (2 * layouts);

/** The rate behind a room's score: the score itself, or the progress of a room without a kill. */
const rateOf = (room: MissionResult): number => (room.kills > 0 ? room.score : room.killsPerMinute);

/**
 * Scores as rates for the re-rank's margin (rerank.ts RateScale). An estimate just short of a kill and a simulation that
 * makes it are close as rates and far apart as scores.
 */
export function roomRateScale(layouts: number): RateScale {
  const limit = noKillBelow(layouts);
  const rate = (score: number): number => (score < limit ? score / limit : score);
  return {
    rate,
    // Behind a build with a kill in few layouts may stand one that nearly kills in all of them.
    most: (score) => (score < limit ? rate(score) : Math.max(score, 1)),
    // One kill in one layout beats any progress.
    least: (score) => (score < limit ? Math.min(rate(score), 1 / layouts) : score),
  };
}

/** The mean over `options.layouts` layouts (seeds seed, seed + 1, ...). */
export function runRoom(setup: RoomSetup): MissionResult {
  const { layouts, seed } = setup.options;
  const runs = Array.from({ length: layouts }, (_, i) => runLayout(setup, seed + i));
  const mean = (pick: (run: MissionResult) => number): number => runs.reduce((sum, run) => sum + pick(run), 0) / runs.length;
  const cleared = runs.every((run) => run.cleared);
  const kills = mean((run) => run.kills);
  return {
    count: setup.options.count, respawn: setup.options.respawn, seed, layouts, seconds: ROOM_SECONDS,
    kills, progress: mean((run) => run.progress), elapsed: mean((run) => run.elapsed),
    cleared, clearTime: cleared ? mean((run) => run.clearTime ?? 0) : null,
    killsPerMinute: mean((run) => run.killsPerMinute),
    // A layout where nothing was dealt scores -Infinity alone and adds 0 here.
    score: roomScore(mean((run) => Math.max(0, run.score)), kills, layouts),
    idle: mean((run) => run.idle), spreadKills: mean((run) => run.spreadKills), outOfReach: mean((run) => run.outOfReach),
    capped: runs.some((run) => run.capped),
    moving: setup.movement !== undefined, moved: mean((run) => run.moved), travelSeconds: mean((run) => run.travelSeconds),
    casts: meanCasts(runs.map((run) => run.casts)),
  };
}

/** The mean casts per ability over the layouts (an ability missing from a layout cast 0 there). */
function meanCasts(layouts: Record<string, number>[]): Record<string, number> {
  const names = [...new Set(layouts.flatMap((casts) => Object.keys(casts)))];
  return Object.fromEntries(names.map((name) => [name, layouts.reduce((sum, casts) => sum + (casts[name] ?? 0), 0) / layouts.length]));
}

/** The room of a buff's uptime: the buffed and the plain fight blended by time, as the other per-run numbers are. */
export function blendRoom(on: MissionResult, off: MissionResult, uptime: number): MissionResult {
  const blend = (a: number, b: number): number => uptime * a + (1 - uptime) * b;
  const kills = blend(on.kills, off.kills);
  return {
    ...on,
    kills, progress: blend(on.progress, off.progress), elapsed: blend(on.elapsed, off.elapsed),
    cleared: on.cleared && off.cleared, clearTime: on.clearTime !== null && off.clearTime !== null ? blend(on.clearTime, off.clearTime) : null,
    killsPerMinute: blend(on.killsPerMinute, off.killsPerMinute), score: roomScore(blend(rateOf(on), rateOf(off)), kills, on.layouts),
    idle: blend(on.idle, off.idle), spreadKills: blend(on.spreadKills, off.spreadKills), outOfReach: blend(on.outOfReach, off.outOfReach),
    capped: on.capped || off.capped,
    moving: on.moving || off.moving, moved: blend(on.moved, off.moved), travelSeconds: blend(on.travelSeconds, off.travelSeconds),
    casts: Object.fromEntries([...new Set([...Object.keys(on.casts), ...Object.keys(off.casts)])].map((name) => [name, blend(on.casts[name] ?? 0, off.casts[name] ?? 0)])),
  };
}
