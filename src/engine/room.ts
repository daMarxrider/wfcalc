/**
 * The room clear (#261, part A): enemies on seeded spots in a 100 m x 100 m room, the player in the
 * centre shooting the nearest one first, for 60 s. Pure bookkeeping: the loop knows nothing about
 * damage. It asks a FightCurve how long a target needs and what the fight spreads to its neighbours;
 * room-fight.ts builds the curves from the steady estimate, the simulation or the plain hit.
 */
import { InputError } from '../errors.ts';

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
export const ROOM_MAX_LAYOUTS = 32;
/** A run stops here whatever the clock says (instant respawns of a very fast build). */
export const ROOM_MAX_KILLS = 20000;
/** The player stands in the centre; movement is a later part. */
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
  /** The player walks to the targets (a later part; the loop stands still). */
  move: boolean;
}

/** The room's options with their defaults; a value the room cannot use is an InputError. */
export function missionOptions(input: { count?: number; respawn?: number | null; seed?: number; layouts?: number; move?: boolean } = {}): MissionOptions {
  const { count = ROOM_COUNT, respawn = ROOM_RESPAWN, seed = ROOM_SEED, layouts = ROOM_LAYOUTS, move = false } = input;
  const whole = (value: number, low: number, high: number, name: string): number => {
    if (!Number.isInteger(value) || value < low || value > high) throw new InputError(`${name} must be a whole number from ${String(low)} to ${String(high)}`, 'invalid_mission');
    return value;
  };
  if (respawn !== null && !(Number.isFinite(respawn) && respawn >= 0)) throw new InputError('missionRespawn must be 0 or more seconds, or null for no respawns', 'invalid_mission');
  return {
    count: whole(count, 1, ROOM_MAX_COUNT, 'missionCount'),
    respawn,
    seed: whole(seed, 0, 2 ** 31, 'missionSeed'),
    layouts: whole(layouts, 1, ROOM_MAX_LAYOUTS, 'missionLayouts'),
    move,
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
const spotCache = new Map<number, { next: () => number; spots: Spot[] }>();

/** Seeds in the spot cache (tests). */
export const spotCacheSize = (): number => spotCache.size;

/**
 * The first `count` spawn spots of a seed. Spawn number k is always at the same spot, so the first
 * n spots of a bigger room are those of a smaller one, and every build sees the same room.
 */
export function roomSpots(seed: number, count: number): Spot[] {
  return Array.from({ length: count }, (_, index) => spotAt(seed, index));
}

/** Spawn number `index` of a seed. */
function spotAt(seed: number, index: number): Spot {
  let entry = spotCache.get(seed);
  if (!entry) {
    entry = { next: mulberry32(seed), spots: [] };
    spotCache.set(seed, entry);
    // The oldest seed goes first (Map keeps insertion order); its spots are regenerated identically if asked for again.
    const oldest = spotCache.size > SPOT_CACHE_SEEDS ? [...spotCache.keys()].at(0) : undefined;
    if (oldest !== undefined) spotCache.delete(oldest);
  }
  while (entry.spots.length <= index) entry.spots.push({ x: ROOM_SIDE * entry.next(), y: ROOM_SIDE * entry.next() });
  return entry.spots[index];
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
  /** The target's health, the unit the spread is paid in. */
  health: number;
  /** Hand-placed spawn spots by spawn number (tests); later spawns come from the seed. */
  spots?: Spot[];
}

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
}

/** One kill of a run. */
export interface KillLog { index: number; at: number; bySpread: boolean }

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
 * One layout's run: the clock, the live enemies, the respawn queue and the tallies. The player never moves, so the live
 * enemies are kept in target order (distance, then spawn number) and on a grid of cells for the spread's neighbours:
 * both answer exactly what a scan of every enemy would.
 */
class Layout {
  readonly setup: RoomSetup;
  readonly seed: number;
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

  constructor(setup: RoomSetup, seed: number, log?: KillLog[]) {
    this.setup = setup;
    this.seed = seed;
    this.log = log;
    this.nextSpawn = setup.options.count;
    for (let index = 0; index < setup.options.count; index++) this.spawn(index);
  }

  cellOf(spot: Spot): number {
    const clamp = (value: number): number => Math.min(CELLS - 1, Math.max(0, Math.floor(value / CELL)));
    return clamp(spot.x) * CELLS + clamp(spot.y);
  }

  spawn(index: number): void {
    const spot = this.setup.spots?.[index] ?? spotAt(this.seed, index);
    const enemy: Enemy = { index, spot, distance: distanceBetween(spot, ROOM_PLAYER), left: 1, alive: true };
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
    this.kills++;
    this.log?.push({ index: enemy.index, at: this.t, bySpread });
    if (this.setup.options.respawn !== null) this.due.push(this.t + this.setup.options.respawn);
  }

  /** The nearest live enemy in reach (ties: the lower spawn number). */
  nearest(): Enemy | null {
    while (this.head < this.order.length && !this.order[this.head].alive) this.head++;
    // The dead in front are dropped now and then, so the list does not grow with the respawns.
    if (this.head > 256) {
      this.order = this.order.slice(this.head);
      this.head = 0;
    }
    const first = this.order[this.head];
    return first !== undefined && first.distance <= this.setup.reach ? first : null;
  }

  /** The live enemies other than `target` within `radius` of it. */
  around(target: Enemy, radius: number): Enemy[] {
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
    const next = this.dueHead < this.due.length ? this.due[this.dueHead] : Infinity;
    const standing = this.alive > 0;
    if (next < ROOM_SECONDS) {
      this.idle += next - this.t;
      if (next - this.t >= this.setup.reloadTime) this.phase = 0;
      this.t = next;
      return;
    }
    this.ended = true;
    // Cleared: nothing left and nothing coming. Otherwise the rest of the 60 s is spent waiting.
    if (standing || next < Infinity) {
      this.idle += ROOM_SECONDS - this.t;
      this.t = ROOM_SECONDS;
    }
  }

  /** Shoots the target to its death, or to the end of the run. */
  fight(target: Enemy): void {
    const { setup } = this;
    const scale = setup.falloff(target.distance);
    const x = target.left / Math.max(1e-9, scale);
    const curve = curveAt(setup.curves, this.phase, setup.cycle);
    const at = { scale: 1 / Math.max(1e-9, scale), phase: this.phase };
    const seconds = curve.timeFor(x, at);
    const need = seconds === null ? null : Math.max(seconds, setup.minSeconds);
    if (need === null || this.t + need > ROOM_SECONDS + 1e-9) {
      this.progress = Math.min(1 - 1e-9, Math.max(0, curve.dealtBy(ROOM_SECONDS - this.t, at) / x));
      this.t = ROOM_SECONDS;
      this.ended = true;
      return;
    }
    this.t += need;
    this.phase = Number.isFinite(setup.cycle) ? (this.phase + need) % setup.cycle : 0;
    this.kill(target);
    this.spread(target, curve.spreadAt(need, at), scale);
    if (this.kills >= ROOM_MAX_KILLS) {
      this.capped = true;
      this.ended = true;
    }
  }

  /** What the dead target's fight dealt the neighbours in each source's radius; whoever runs out of health dies, spreading nothing. */
  spread(target: Enemy, spread: number[], scale: number): void {
    const { radii, shared, health } = this.setup;
    const hurt = new Set<Enemy>();
    radii.forEach((radius, source) => {
      const amount = spread[source] ?? 0;
      if (amount <= 0 || radius <= 0) return;
      const near = this.around(target, radius);
      const each = shared?.[source] ? amount / Math.max(1, near.length) : amount;
      for (const enemy of near) {
        enemy.left -= (each * scale) / health;
        hurt.add(enemy);
      }
    });
    // Only the hurt can have run out of health; they die in spawn order.
    const dying = [...hurt].filter((enemy) => enemy.left <= 1e-12).sort((a, b) => a.index - b.index);
    for (const enemy of dying) {
      this.kill(enemy, true);
      this.spreadKills++;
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
    const outOfReach = this.order.filter((enemy) => enemy.alive && enemy.distance > reach).length;
    return {
      count: options.count, respawn: options.respawn, seed: this.seed, layouts: 1, seconds: ROOM_SECONDS, kills, progress,
      elapsed: cleared || this.capped ? t : ROOM_SECONDS, cleared, clearTime: cleared ? t : null, killsPerMinute,
      score: killsPerMinute > 0 ? killsPerMinute * (1 + (IDLE_NUDGE * idle) / ROOM_SECONDS) : -Infinity,
      idle, spreadKills: this.spreadKills, outOfReach, capped: this.capped,
    };
  }
}

/** One layout: the run of a seed. `log` collects every kill: the spawn number, the second, and whether the spread did it (tests). */
export function runLayout(setup: RoomSetup, seed: number, log?: KillLog[]): MissionResult {
  return new Layout(setup, seed, log).run();
}

/** The mean over `options.layouts` layouts (seeds seed, seed + 1, ...). */
export function runRoom(setup: RoomSetup): MissionResult {
  const { layouts, seed } = setup.options;
  const runs = Array.from({ length: layouts }, (_, i) => runLayout(setup, seed + i));
  const mean = (pick: (run: MissionResult) => number): number => runs.reduce((sum, run) => sum + pick(run), 0) / runs.length;
  const cleared = runs.every((run) => run.cleared);
  return {
    count: setup.options.count, respawn: setup.options.respawn, seed, layouts, seconds: ROOM_SECONDS,
    kills: mean((run) => run.kills), progress: mean((run) => run.progress), elapsed: mean((run) => run.elapsed),
    cleared, clearTime: cleared ? mean((run) => run.clearTime ?? 0) : null,
    killsPerMinute: mean((run) => run.killsPerMinute),
    // A layout that never kills scores -Infinity: so does the mean (Infinity - Infinity would be NaN).
    score: runs.some((run) => run.score === -Infinity) ? -Infinity : mean((run) => run.score),
    idle: mean((run) => run.idle), spreadKills: mean((run) => run.spreadKills), outOfReach: mean((run) => run.outOfReach),
    capped: runs.some((run) => run.capped),
  };
}

/** The room of a buff's uptime: the buffed and the plain fight blended by time, as the other per-run numbers are. */
export function blendRoom(on: MissionResult, off: MissionResult, uptime: number): MissionResult {
  const blend = (a: number, b: number): number => uptime * a + (1 - uptime) * b;
  // A plain fight that never kills scores -Infinity: it adds no kills.
  const finite = (value: number): number => (value === -Infinity ? 0 : value);
  return {
    ...on,
    kills: blend(on.kills, off.kills), progress: blend(on.progress, off.progress), elapsed: blend(on.elapsed, off.elapsed),
    cleared: on.cleared && off.cleared, clearTime: on.clearTime !== null && off.clearTime !== null ? blend(on.clearTime, off.clearTime) : null,
    killsPerMinute: blend(on.killsPerMinute, off.killsPerMinute), score: blend(finite(on.score), finite(off.score)),
    idle: blend(on.idle, off.idle), spreadKills: blend(on.spreadKills, off.spreadKills), outOfReach: blend(on.outOfReach, off.outOfReach),
    capped: on.capped || off.capped,
  };
}
