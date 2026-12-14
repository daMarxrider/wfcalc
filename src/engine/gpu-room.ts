/**
 * The mission room in the GPU pre-filter (#267, part F of #261). The room's geometry, count, respawns, movement and explosion
 * do not depend on the mods being searched, only the fight does: so the engine's own runRoom is run once per search, over a grid
 * of linear fights, and the shader reads the room's score off that table (src/web/gpu-search.js ROOM, roomScore). What the grid
 * runs is the plain room of room-fight.ts: a target that needs `x` enemies' worth of damage takes `x` kill times, and a kill
 * takes `reach` share of every neighbour's health off, as each combination's own spread says.
 */
import type { MissionOptions } from './room.ts';
import { roomSpots, runRoom } from './room.ts';
import type { ResolvedBuild } from './build.ts';
import { LinearCurve, movementOf, roomSetupOf } from './room-fight.ts';
import { aoeOf, radialCentre } from './room-aoe.ts';
import type { Aoe } from './room-aoe.ts';
import type { Snapshot } from '../types.ts';
import { lookup } from '../lookup.ts';
import { ROOM, ROOM_SPREAD } from '../web/gpu-search.js';

/** Mean number of other enemies within each radius of an enemy, over the first spawns of every layout of the room. */
export function neighbourCounts(options: MissionOptions, radii: number[]): number[] {
  const within = new Array<number>(radii.length).fill(0);
  let enemies = 0;
  for (let layout = 0; layout < options.layouts; layout++) {
    const spots = roomSpots(options.seed + layout, options.count);
    enemies += spots.length;
    for (let a = 0; a < spots.length; a++) {
      for (let b = a + 1; b < spots.length; b++) {
        const distance = Math.hypot(spots[a].x - spots[b].x, spots[a].y - spots[b].y);
        // Each pair counts for both of its enemies.
        radii.forEach((radius, i) => { if (distance <= radius) within[i] += 2; });
      }
    }
  }
  return within.map((count) => (enemies > 0 ? count / enemies : 0));
}

/** Neighbours per ROOM_SPREAD entry and stack count (ROOM.stacks of each), then those within ROOM.reach: gpu-search.js P.roomNear. */
export function roomNear(options: MissionOptions): number[] {
  const radii = ROOM_SPREAD.flatMap((entry) => Array.from({ length: ROOM.stacks }, (_, k) => entry.radius + entry.growth * k));
  return neighbourCounts(options, [...radii, ROOM.reach]);
}

/** The seconds per kill of table step `i`. */
export const roomSeconds = (i: number): number => ROOM.from * (ROOM.to / ROOM.from) ** (i / (ROOM.steps - 1));
/** The spread share of table column `c`. */
export const roomShare = (c: number): number => (c / (ROOM.spread - 1)) ** 2;
/** The blast radius bonuses the table's rows span: row `r` is at `from + r x step`; a `step` of 0 is a single row. */
export interface BonusRange { from: number; step: number }

/** The blast radius bonus of table row `r`. */
export const roomBonus = (r: number, range: BonusRange): number => range.from + r * range.step;

/**
 * The bonuses a combination of `slots` of the items can reach, from the base's `base` bonus and each item's own: the sum of the
 * `slots` lowest to that of the highest (the pool's range, which the table's rows then span; clashes between mods only narrow it).
 */
export function bonusRange(base: number, deltas: number[], slots: number): BonusRange {
  const sorted = deltas.toSorted((a, b) => a - b);
  const sum = (picked: number[]): number => picked.reduce((total, delta) => total + delta, base);
  const low = Math.min(base, sum(sorted.slice(0, slots)));
  const high = Math.max(base, sum(sorted.slice(Math.max(0, sorted.length - slots))));
  return high - low > 1e-9 ? { from: low, step: (high - low) / (ROOM.rows - 1) } : { from: low, step: 0 };
}

/** The explosion of the fixed build at a blast radius bonus (the bonus replaces the build's own); null for a weapon with no radial hit. */
export function aoeAtBonus(build: ResolvedBuild, bonus: number): Aoe | null {
  const area = radialCentre(build);
  if (!area) return null;
  // The build's multiplier is (1 + bonus) x compression's: keep the second factor, take the first from the row.
  const own = 1 + (lookup(build.bonusTotals, 'blastRadius') ?? 0);
  const compression = own > 0 ? build.blastRadiusMultiplier / own : 1;
  const scale = Math.max(0, 1 + bonus) * compression;
  const { start, end, reduction } = area.falloff;
  return { centre: area.centre, radius: end * scale, falloff: { start: start * scale, end: end * scale, reduction } };
}

/** ln of the room's score at one cell, floored: a room with no kills scores -Infinity. */
const lnScore = (score: number): number => Math.log(Math.max(score, 1e-6));

/**
 * The room table of a search (gpu-search.js ROOM): ln(score) of the engine's room for every row of blast radius bonus, step of
 * seconds per kill and column of spread share, `ROOM.rows * ROOM.steps * ROOM.spread` values, rows outermost. The room is the
 * fixed build's: its falloff, reach, movement and (but for the radius) explosion; a weapon with no explosion, or a pool whose mods
 * do not move the blast radius (a `range` of one row), fills one row and repeats it.
 */
export function roomTable(snapshot: Snapshot, options: MissionOptions, build: ResolvedBuild, range: BonusRange): number[] {
  const { movement } = movementOf({ options, build, snapshot });
  const exploding = aoeOf(build) !== null;
  const table: number[] = [];
  let firstRow: number[] = [];
  for (let row = 0; row < ROOM.rows; row++) {
    if (row > 0 && (!exploding || range.step === 0)) {
      table.push(...firstRow);
      continue;
    }
    const aoe = aoeAtBonus(build, roomBonus(row, range));
    const cells: number[] = [];
    for (let step = 0; step < ROOM.steps; step++) {
      const seconds = roomSeconds(step);
      for (let column = 0; column < ROOM.spread; column++) {
        const share = roomShare(column);
        // One health unit per enemy: a kill of `at` seconds takes `share x at / seconds` of each neighbour's health.
        const curve = new LinearCurve(seconds, 1 / seconds, (at) => [(share * at) / seconds]);
        const setup = roomSetupOf({ options, curves: [curve], build, health: 1, gasProcs: 0, cycle: Infinity, radii: [ROOM.reach], noAoe: true }, movement);
        // The kill times are the combinations' own: no floor of a trigger pull, and no reloads in a plain fight.
        const run = runRoom({ ...setup, minSeconds: 0, reloadTime: 0, shared: [false], ...(aoe ? { aoe } : {}) });
        cells.push(lnScore(run.score));
      }
    }
    if (row === 0) firstRow = cells;
    table.push(...cells);
  }
  return table;
}
