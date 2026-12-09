/**
 * Room clear (#119): a 10 m x 10 m room with enemies spread evenly over it, cleared target by target.
 *
 * Each aimed target dies after its share of health left times one kill's time. Meanwhile every
 * other enemy within the blast radius takes the radial hit at its distance (the weapon's falloff),
 * a chain (Torid's Incarnon) hits the nearest ones, and when the target dies its Electricity, Gas,
 * Blast and Exodia Force spread takes a share of the health of the enemies in their own radius.
 * The work is the room clear time in units of one kill; enemies are identical (one profile).
 */
import { InputError } from '../errors.ts';

/** Side of the square room in metres (100 m²). */
export const ROOM_SIDE = 10;
/** Enemies per m² when none is given (50 in the room). */
export const DEFAULT_DENSITY = 0.5;
/** Densest room (200 enemies): the clear walks every pair once per target. */
export const MAX_DENSITY = 2;

/** Enemies in the room at this density; refuses densities outside (0, MAX_DENSITY]. */
export function roomEnemies(density: number): number {
  if (Number.isNaN(density) || density <= 0 || density > MAX_DENSITY) {
    throw new InputError(`density must be above 0 and at most ${String(MAX_DENSITY)} enemies per m² (default ${String(DEFAULT_DENSITY)})`, 'invalid_argument');
  }
  return Math.max(1, Math.round(ROOM_SIDE * ROOM_SIDE * density));
}

const positionCache = new Map<number, [number, number][]>();

/**
 * Evenly spaced positions: round(sqrt(n)) rows, the enemies dealt to them as evenly as they go
 * (the first rows take one more), each row's enemies at the centres of equal cells.
 */
export function roomPositions(count: number): [number, number][] {
  const cached = positionCache.get(count);
  if (cached) return cached;
  const rows = Math.max(1, Math.round(Math.sqrt(count)));
  const positions: [number, number][] = [];
  for (let row = 0; row < rows; row++) {
    const inRow = Math.floor(count / rows) + (row < count % rows ? 1 : 0);
    for (let i = 0; i < inRow; i++) positions.push([((i + 0.5) * ROOM_SIDE) / inRow, ((row + 0.5) * ROOM_SIDE) / rows]);
  }
  positionCache.set(count, positions);
  return positions;
}

export interface Falloff { start: number; end: number; reduction: number }

/** What one aimed target does to the rest of the room. */
export interface RoomHit {
  /** The radial hit: its share of a full kill at the centre, the radius and the falloff (both already scaled by blast radius). */
  aoe: { centre: number; radius: number; falloff: Falloff | null } | null;
  /** A chain from the target to the nearest enemies, each link this share of the one before. */
  chain: { links: number; falloff: number } | null;
  /**
   * Shares of health a kill takes off every enemy within each radius (Electricity, Gas, Blast,
   * Exodia Force). `byTime`: the share is a full kill's, scaled by the health the target had left
   * (DoT ticks for as long as the kill takes); otherwise one burst at death (Blast).
   */
  spread: { radius: number; share: number; byTime: boolean }[];
}

/** The radial share at `distance` (wiki Damage Falloff: linear from start to end). */
function radialAt(aoe: NonNullable<RoomHit['aoe']>, distance: number): number {
  if (distance > aoe.radius) return 0;
  const { falloff } = aoe;
  if (!falloff || distance <= falloff.start) return aoe.centre;
  const progress = distance >= falloff.end ? 1 : (distance - falloff.start) / (falloff.end - falloff.start);
  return aoe.centre * Math.max(0, 1 - falloff.reduction * progress);
}

const distanceCache = new WeakMap<[number, number][], Float64Array>();

/** Every pair's distance, row by row (cached per position list). */
function distancesOf(positions: [number, number][]): Float64Array {
  const cached = distanceCache.get(positions);
  if (cached) return cached;
  const n = positions.length;
  const distances = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) distances[i * n + j] = Math.hypot(positions[i][0] - positions[j][0], positions[i][1] - positions[j][1]);
  distanceCache.set(positions, distances);
  return distances;
}

/** The clear as it goes: each enemy's share of health left. */
class Clear {
  readonly positions: [number, number][];
  readonly hit: RoomHit;
  readonly health: number[];
  readonly distances: Float64Array;

  constructor(positions: [number, number][], hit: RoomHit) {
    this.positions = positions;
    this.hit = hit;
    this.health = new Array<number>(positions.length).fill(1);
    this.distances = distancesOf(positions);
  }

  alive(j: number): boolean { return this.health[j] > 1e-9; }

  distance(i: number, j: number): number { return this.distances[i * this.positions.length + j]; }

  /** The radial share target i's hit deals enemy j. */
  share(i: number, j: number): number { return this.hit.aoe && i !== j ? radialAt(this.hit.aoe, this.distance(i, j)) : 0; }

  /** Everyone else alive for whom `take` is the health they lose. */
  others(i: number, take: (j: number) => number): void {
    for (let j = 0; j < this.health.length; j++) if (j !== i && this.alive(j)) this.health[j] -= take(j);
  }

  /** The chain's links over the nearest enemies still alive. */
  chain(i: number, spent: number, chain: NonNullable<RoomHit['chain']>): void {
    const nearest = this.positions.map((_, j) => j).filter((j) => j !== i && this.alive(j))
      .sort((a, b) => this.distance(i, a) - this.distance(i, b) || a - b);
    let link = 1;
    for (const j of nearest.slice(0, chain.links)) {
      link *= chain.falloff;
      this.health[j] -= spent * link;
    }
  }

  /** Kills target i: the work it took, with the radial hit, chain and spread on the others. */
  kill(i: number): number {
    const spent = this.health[i];
    this.health[i] = 0;
    if (this.hit.aoe) this.others(i, (j) => spent * this.share(i, j));
    if (this.hit.chain) this.chain(i, spent, this.hit.chain);
    for (const { radius, share, byTime } of this.hit.spread) {
      const take = byTime ? share * spent : share;
      if (take > 0) this.others(i, (j) => (this.distance(i, j) <= radius ? take : 0));
    }
    return spent;
  }
}

/**
 * Room clear in units of one kill. Targets go in a fixed order: the most radial damage around
 * them first (ties by position), each skipped once dead.
 * shortcut: only aimed kills spread (a worn-down target's DoT spread shrinks with the health it had
 * left, its Blast burst does not); enemies the radial hit kills spread nothing.
 */
export function clearWork(hit: RoomHit, positions: [number, number][]): number {
  const clear = new Clear(positions, hit);
  const value = positions.map((_, i) => positions.reduce((sum, _p, j) => sum + clear.share(i, j), 0));
  const order = positions.map((_, i) => i).sort((a, b) => value[b] - value[a] || a - b);
  let work = 0;
  for (const i of order) if (clear.alive(i)) work += clear.kill(i);
  return work;
}

/** The `group` objective in words, for the assumptions of the searches. */
export function roomObjective(enemy: string, level: number, density: number): string {
  return `Objective: fastest clear of a 10 m x 10 m room of ${String(roomEnemies(density))} ${enemy} at level ${String(level)} (${String(density)} per m², evenly spaced; radial hits with falloff, chains and Electricity/Gas/Blast spread)`;
}

/** The room an objective clears: its density, checked, for `group`; undefined for the single-target objectives. */
export function objectiveDensity(objective: string | undefined, density: number | undefined): number | undefined {
  if (objective !== 'group') return undefined;
  const value = density ?? DEFAULT_DENSITY;
  roomEnemies(value);
  return value;
}
