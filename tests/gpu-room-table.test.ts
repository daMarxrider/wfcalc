/**
 * The mission room in the GPU pre-filter, part F (#267): the table the server fills with the engine's own room, and the
 * proxy that reads it. The ranks of the CPU winners are in tests/gpu-mission.test.ts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { planBruteForce, twinRequirements } from '../src/engine/bruteforce.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { vectorModel } from '../src/engine/gpu-model.ts';
import { aoeAtBonus, bonusRange, neighbourCounts, roomBonus, roomSeconds, roomShare, roomTable } from '../src/engine/gpu-room.ts';
import { LinearCurve, movementOf, roomSetupOf } from '../src/engine/room-fight.ts';
import { missionOptions, roomSpots, runRoom } from '../src/engine/room.ts';
import { P, ROOM, ROOM_CELLS, ROOM_TABLE, roomScore } from '../src/web/gpu-search.js';

const snapshot = loadSnapshot();

/** The engine's room for a linear fight: `seconds` per kill and a spread of `share` of a neighbour's health per kill (what one cell of the table is). */
function engineScore(weapon: string, options: ReturnType<typeof missionOptions>, cell: { seconds: number; share: number; bonus: number }): number {
  const { seconds, share, bonus } = cell;
  const build = resolveBuild(snapshot, { weapon, mods: [{ name: weapon === 'Hek' ? 'Point Blank' : 'Serration' }] });
  const curve = new LinearCurve(seconds, 1 / seconds, (at) => [(share * at) / seconds]);
  const setup = roomSetupOf({ options, curves: [curve], build, health: 1, gasProcs: 0, cycle: Infinity, radii: [ROOM.reach], noAoe: true }, movementOf({ options, build, snapshot }).movement);
  const aoe = aoeAtBonus(build, bonus);
  return runRoom({ ...setup, minSeconds: 0, reloadTime: 0, shared: [false], ...(aoe ? { aoe } : {}) }).score;
}

/** The model of a mission search with Serration fixed and a small pool, layouts cut to keep the table quick. */
function missionModel(weapon: string, enemy: string, count: number, layouts = 2, pool = 8) {
  const request = { weapon, enemy, level: 100, steelPath: true, objective: 'mission' as const, missionCount: count, pool, fixed: [weapon === 'Hek' ? 'Point Blank' : 'Serration'], simulate: true };
  const plan = planBruteForce(snapshot, { ...request, allCombinations: true });
  const mission = { ...defined(plan.mission), layouts };
  const model = vectorModel(snapshot, { ...plan, mission }, plan.candidates.map((name) => ({ name, mods: [{ name }] })), { keep: 10, requires: twinRequirements(snapshot, plan) });
  return { model, mission, plan };
}

function defined<T>(value: T | null | undefined): T {
  assert.ok(value !== null && value !== undefined);
  return value;
}

const NO_RANGE = { from: 0, step: 0 };
const cell = (params: number[], row: number, step: number, column: number): number => params[ROOM_TABLE + (row * ROOM.steps + step) * ROOM.spread + column];

void test('the room table holds the engine room at grid points: Hek, a standing gun with falloff, three cells', () => {
  const { model, mission } = missionModel('Hek', 'Bombard', 50);
  assert.equal(model.params.length, ROOM_TABLE + ROOM_CELLS);
  assert.equal(model.params[P.room], 1);
  for (const [step, column] of [[8, 0], [20, 8], [32, 16]]) {
    const expected = Math.log(engineScore('Hek', mission, { seconds: roomSeconds(step), share: roomShare(column), bonus: 0 }));
    assert.ok(Math.abs(cell(model.params, 0, step, column) - expected) < 1e-9, `step ${String(step)} column ${String(column)}: ${String(cell(model.params, 0, step, column))} vs ${String(expected)}`);
  }
  // The room is not a flat table: slower kills and more spread move it, and in the right direction.
  assert.ok(cell(model.params, 0, 8, 0) > cell(model.params, 0, 32, 0), 'faster kills score higher');
  assert.ok(cell(model.params, 0, 20, 16) > cell(model.params, 0, 20, 0), 'more spread scores higher');
});

void test('between grid points the proxy reads the engine room within 3%', () => {
  const { model, mission } = missionModel('Hek', 'Bombard', 50);
  // Halfway between steps 20 and 21 (in log seconds), and between columns 8 and 9: the table's worst case.
  const seconds = Math.sqrt(roomSeconds(20) * roomSeconds(21));
  const share = ((roomShare(8) ** 0.5 + roomShare(9) ** 0.5) / 2) ** 2;
  const read = roomScore(model.params, 1 / seconds, share, 0);
  const engine = engineScore('Hek', mission, { seconds, share, bonus: 0 });
  assert.ok(Math.abs(read / engine - 1) < 0.03, `table ${String(read)} vs engine ${String(engine)}`);
});

void test('a weapon with an explosion has a row per blast radius bonus, and the rows differ (Kuva Zarr)', () => {
  const { model, mission } = missionModel('Kuva Zarr', 'Heavy Gunner', 100, 1, 60);
  assert.ok(model.params[P.roomBonusStep] > 0, 'the premise: the pool has a blast radius mod, so the rows differ');
  const [low, high] = [2, 8];
  const step = 12;
  for (const row of [low, high]) {
    const expected = Math.log(engineScore('Kuva Zarr', mission, { seconds: roomSeconds(step), share: roomShare(4), bonus: roomBonus(row, { from: model.params[P.roomBonusFrom], step: model.params[P.roomBonusStep] }) }));
    assert.ok(Math.abs(cell(model.params, row, step, 4) - expected) < 1e-9, `row ${String(row)}`);
  }
  assert.ok(cell(model.params, high, step, 4) > cell(model.params, low, step, 4) + 1e-6, 'a bigger blast kills more of the room');
});

void test('a weapon with no explosion has one row, repeated', () => {
  const { model } = missionModel('Hek', 'Bombard', 50);
  for (const row of [1, 6, ROOM.rows - 1]) assert.equal(cell(model.params, row, 12, 5), cell(model.params, 0, 12, 5), `row ${String(row)}`);
});

void test('the neighbours within a radius are counted over the room the layouts spawn', () => {
  const options = missionOptions({ count: 40, layouts: 2 });
  const [near] = neighbourCounts(options, [10]);
  let pairs = 0;
  for (let layout = 0; layout < 2; layout++) {
    const spots = roomSpots(options.seed + layout, 40);
    for (let a = 0; a < 40; a++) for (let b = a + 1; b < 40; b++) if (Math.hypot(spots[a].x - spots[b].x, spots[a].y - spots[b].y) <= 10) pairs++;
  }
  assert.ok(Math.abs(near - (2 * pairs) / 80) < 1e-12);
  assert.ok(near > 0, 'the room is not empty');
});

void test('the table follows the room options: a bigger room and no respawns give another table', () => {
  const build = resolveBuild(snapshot, { weapon: 'Hek', mods: [{ name: 'Point Blank' }] });
  const small = roomTable(snapshot, missionOptions({ count: 10, layouts: 1 }), build, NO_RANGE);
  const crowd = roomTable(snapshot, missionOptions({ count: 80, layouts: 1 }), build, NO_RANGE);
  const clear = roomTable(snapshot, missionOptions({ count: 10, layouts: 1, respawn: null }), build, NO_RANGE);
  assert.equal(small.length, ROOM_CELLS);
  assert.notDeepEqual(small, crowd);
  assert.notDeepEqual(small, clear);
});

void test('the blast radius rows span what the pool can reach: the fixed bonus plus the best and worst `slots` mods', () => {
  // Base +20%; mods -10%, 0, +24%, +44%; two slots: from 0.2 - 0.1 + 0 = 0.1 to 0.2 + 0.24 + 0.44 = 0.88.
  const range = bonusRange(0.2, [0.24, -0.1, 0, 0.44], 2);
  assert.ok(Math.abs(range.from - 0.1) < 1e-12);
  assert.ok(Math.abs(range.from + range.step * (ROOM.rows - 1) - 0.88) < 1e-12);
  // No mod moves the radius: one row at the fixed bonus.
  assert.deepEqual(bonusRange(0.2, [0, 0, 0], 2), { from: 0.2, step: 0 });
  // Only gains: the range starts at the fixed bonus; only losses: it ends there.
  assert.equal(bonusRange(0, [0.5], 1).from, 0);
  assert.ok(Math.abs(bonusRange(0.3, [-0.2], 1).from - 0.1) < 1e-12);
  assert.ok(Math.abs(bonusRange(0.3, [-0.2], 1).from + bonusRange(0.3, [-0.2], 1).step * (ROOM.rows - 1) - 0.3) < 1e-12);
});

void test('a pool with a blast radius mod gets rows to read it by (Kuva Zarr with Primed Firestorm)', () => {
  const request = { weapon: 'Kuva Zarr', enemy: 'Heavy Gunner', level: 100, objective: 'mission' as const, missionCount: 100, pool: 60, fixed: ['Serration'], simulate: true };
  const plan = planBruteForce(snapshot, { ...request, allCombinations: true });
  assert.ok(plan.candidates.includes('Primed Firestorm'), 'the premise: Primed Firestorm is a candidate');
  const model = vectorModel(snapshot, { ...plan, mission: { ...defined(plan.mission), layouts: 1 } }, plan.candidates.map((name) => ({ name, mods: [{ name }] })), { keep: 1, requires: twinRequirements(snapshot, plan) });
  assert.ok(model.params[P.roomBonusStep] > 0, 'rows span the Primed Firestorm bonus');
  const last = ROOM.rows - 1;
  assert.ok(cell(model.params, last, 12, 4) > cell(model.params, 0, 12, 4), 'the widest blast reaches more of the room');
});

void test('the mission leaves the second-pass prune off: its score is the room\'s, which a slot that only adds does not only raise', () => {
  const base = { weapon: 'Hek', enemy: 'Bombard', level: 100, pool: 8, fixed: ['Point Blank'], simulate: true, base: { stackMode: 'max' as const, arcanes: ['Primary Blight'] } };
  const upPrune = (objective: 'mission' | 'ttk'): number => {
    const plan = planBruteForce(snapshot, { ...base, objective, allCombinations: true });
    const room = plan.mission ? { mission: { ...plan.mission, layouts: 1 } } : {};
    return vectorModel(snapshot, { ...plan, ...room }, plan.candidates.map((name) => ({ name, mods: [{ name }] })), { keep: 1, requires: twinRequirements(snapshot, plan) }).params[P.upPrune];
  };
  assert.equal(upPrune('ttk'), 1, 'the premise: the build-up arcane prunes for another objective');
  assert.equal(upPrune('mission'), 0);
});
