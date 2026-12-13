import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import type { Build } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { missionRow, missionSettings } from '../src/engine/mission.ts';
import { blendRoom, missionOptions, ROOM_MAX_KILLS, ROOM_PLAYER, runLayout } from '../src/engine/room.ts';
import type { FightCurve, KillLog, MissionResult, Movement, RoomSetup, Spot } from '../src/engine/room.ts';
import { close, defined } from './builders.ts';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// #270 review: behaviours of the moving loop and its plumbing that the first tests left open. Sprint 7.5 m/s at 12 m/s^2: walking `m` metres from a
// standstill takes sqrt(m / 6) s up to 2.34375 m and 0.625 + (m - 2.34375) / 7.5 s beyond. Each test names the mutation that turns it red.

const fake = (seconds: number): FightCurve => ({ phase: 0, timeFor: (x) => x * seconds, dealtBy: (s) => s / seconds, spreadAt: () => [] });
const walk = (metres: number): number => (metres <= 2.34375 ? Math.sqrt(metres / 6) : 0.625 + (metres - 2.34375) / 7.5);
const moving = (engage: number): Movement => ({ stats: { metersPerSecond: 7.5, acceleration: 12, abilityRange: 1 }, abilities: [], engage });
const east = (distance: number): Spot => ({ x: ROOM_PLAYER.x + distance, y: ROOM_PLAYER.y });
const setupOf = (over: Partial<RoomSetup> & { count?: number; respawn?: number | null }): RoomSetup => {
  const { count, respawn, ...rest } = over;
  return {
    options: missionOptions({ count: count ?? 10, respawn: respawn === undefined ? null : respawn, layouts: 1, move: 'on' }),
    curves: [fake(1)], cycle: Infinity, reloadTime: 0, minSeconds: 0.01, falloff: () => 1, reach: Infinity, radii: [], health: 100,
    ...rest,
  };
};
const run = (setup: RoomSetup): { result: MissionResult; kills: KillLog[] } => {
  const kills: KillLog[] = [];
  return { result: runLayout(setup, 1, kills), kills };
};
const step = (d: number): number => (d <= 10 ? 1 : 0.2);

void test('the one-pull floor holds in moving fights: a target that dies at once still takes minSeconds, shot and walked to', () => {
  // The curve kills in 0.001 s, one pull takes 0.5 s. Shot where it stands (3 m, inside the 5 m reach): 0.5 s. Walked to (20 m, reach 5): walk(15) + 0.5 s.
  // Mutation: the floor dropped in the moving fight (the kills land at 0.001 s after the walk).
  const shot = run(setupOf({ count: 1, spots: [east(3)], reach: 5, curves: [fake(0.001)], minSeconds: 0.5, movement: moving(5) }));
  close(shot.kills[0].at, 0.5);
  const walked = run(setupOf({ count: 1, spots: [east(20)], reach: 5, curves: [fake(0.001)], minSeconds: 0.5, movement: moving(5) }));
  close(walked.kills[0].at, walk(15) + 0.5);
});

void test('a kill after a walk spreads at the falloff of where the player stood, and the neighbour it hurt is hand-worked', () => {
  // Falloff 1 up to 10 m, 0.2 beyond; engage 10 m; T = 10 s. A is 40 m east: walk 30 m (4.3125 s) + 10 s. The kill spreads 40 health to the 3 m radius,
  // times the falloff at the walker's 10 m = 1: B (2 m past A, health 100) loses 40% and keeps 0.6. The player stands 10 m from A, B is 12 m away: shooting
  // from there needs 0.6 / 0.2 = 3 enemies' worth = 30 s, walking the 2 m needs walk(2) + 0.6 x 10 s = 6.577 s: it walks. Clear time walk(30) + 10 + walk(2) + 6.
  // Mutation: the spread scaled by the falloff of the distance the target was first seen at (0.2): B keeps 0.92 and the clear time grows by 3.2 s;
  // or no spread while moving (B keeps 1).
  const spreading: FightCurve = { ...fake(10), spreadAt: () => [40] };
  const { result, kills } = run(setupOf({ count: 2, spots: [east(40), east(42)], falloff: step, curves: [spreading], radii: [3], movement: moving(10) }));
  assert.deepEqual(kills.map((kill) => kill.index), [0, 1]);
  close(defined(result.clearTime), walk(30) + 10 + walk(2) + 6);
});

void test('a pre-damaged target is shot for what is left: moving fights read left / falloff', () => {
  // Same room as above with the neighbour at 0.6: the second fight is 6 s, not the 10 s of a fresh enemy.
  // Mutation: the pre-damage ignored in the moving fight (B takes 10 s).
  const spreading: FightCurve = { ...fake(10), spreadAt: () => [40] };
  const { kills } = run(setupOf({ count: 2, spots: [east(40), east(42)], falloff: step, curves: [spreading], radii: [3], movement: moving(10) }));
  close(kills[1].at - kills[0].at, walk(2) + 6);
});

void test('outOfReach counts from where the player stands at the end, not from the centre', () => {
  // Reach and engage 5 m, T = 30 s. A (10 m east) is walked to (5 m: 0.979 s) and killed at 30.979 s. B is 12 m east, 2 m from the player: shot, but 30 s
  // more passes 60 s, so B is alive at the end and inside the player's reach. C (40 m west) is out of reach from anywhere. Expected 1.
  // Mutation: the distance read from the centre (B at 12 m counts too: 2).
  const { result } = run(setupOf({ count: 3, spots: [east(10), east(12), { x: ROOM_PLAYER.x - 40, y: ROOM_PLAYER.y }], reach: 5, curves: [fake(30)], movement: moving(5) }));
  assert.equal(result.kills, 1);
  assert.equal(result.outOfReach, 1);
});

void test('a target the fight cannot kill from where the player stands is walked to, not shot for ever', () => {
  // The curve deals one enemy\'s worth at most (timeFor(x) is null above 1), falloff 0.5 beyond 10 m, enemy 40 m away: standing needs x = 2 and never kills,
  // walking 30 m then x = 1 does (4.3125 s + 1 s).
  // Mutation: a stand option that never kills counted as 0 seconds (the player stands, no kill).
  const capped: FightCurve = { phase: 0, timeFor: (x) => (x <= 1 + 1e-9 ? x : null), dealtBy: (s) => Math.min(s, 1), spreadAt: () => [] };
  const { result } = run(setupOf({ count: 1, spots: [east(40)], falloff: (d) => (d <= 10 ? 1 : 0.5), curves: [capped], movement: moving(10) }));
  assert.equal(result.kills, 1);
  close(result.moved, 30);
  close(defined(result.clearTime), walk(30) + 1);
});

void test('the 20,000-kill cap stops a moving run too, and says so', () => {
  // Instant respawns, a curve that kills at once and a one-pull floor of 1 ms: 20,000 kills take 20 s. Everything is within the engage distance.
  // Mutation: the cap not checked in the moving fight (the run goes on to 60 s: 60,000 kills).
  const { result } = run(setupOf({ count: 5, respawn: 0, curves: [fake(0)], minSeconds: 0.001, movement: moving(200), reach: 200 }));
  assert.equal(result.capped, true);
  assert.equal(result.kills, ROOM_MAX_KILLS);
});

void test('blendRoom: moving is on when either side moved, and the cap flag follows', () => {
  // Mutation: only the first side's flag.
  const base = run(setupOf({ count: 1, spots: [east(20)], reach: 5, movement: moving(5) })).result;
  const still = { ...base, moving: false, moved: 0, travelSeconds: 0, casts: {} };
  assert.equal(blendRoom(base, still, 0.5).moving, true);
  assert.equal(blendRoom(still, base, 0.5).moving, true);
  assert.equal(blendRoom(still, still, 0.5).moving, false);
});

void test('the objective settings name the movement, except for off', () => {
  // Mutation: the movement dropped from the text.
  assert.match(missionSettings(missionOptions({})), /mean of 8 layouts, movement auto$/);
  assert.match(missionSettings(missionOptions({ move: 'on' })), /, movement on$/);
  assert.doesNotMatch(missionSettings(missionOptions({ move: 'off' })), /movement/);
});

// ------------------------------------------------------------------ the plain path and the CLI

const snapshot = loadSnapshot();
const BIN = fileURLToPath(new URL('../bin/wfcalc', import.meta.url));
const skana = (frame?: string): Build => ({ weapon: 'Skana', mods: ['Pressure Point'], ...(frame ? { frame } : {}) });

void test('the plain hit (no steady estimate, no simulation) moves with the frame\'s abilities too', () => {
  // Plain mode prices the room through plainRoom, which must hand the snapshot on to find Excalibur\'s Slash Dash.
  // Mutation: the snapshot dropped there (a moving room without abilities: casts {}).
  const build = skana('Excalibur');
  const target = scaleEnemy(snapshot, defined(findEnemy(snapshot, 'Crewman').item), 10, {});
  const room = defined(hitEnemy(snapshot, resolveBuild(snapshot, build), target, { input: build, kills: 10, mission: missionOptions({ move: 'on' }) }).mission);
  assert.equal(room.moving, true);
  assert.ok((room.casts['Slash Dash'] ?? 0) > 0, JSON.stringify(room.casts));
  assert.ok(room.kills > 10);
  const row = defined(missionRow(room));
  assert.deepEqual(row.casts, room.casts);
});

void test('the CLI says "no casts" for a moving player without a movement ability', () => {
  // Skana with no frame moves at 7.5 m/s with no abilities. Mutation: the branch text changed or the casts printed when there are none.
  const run2 = spawnSync(BIN, ['calc', 'Skana', '--mod', 'Pressure Point', '--enemy', 'Crewman', '--level', '10', '--mission-count', '50', '--mission-move', 'on'], { encoding: 'utf8' });
  assert.equal(run2.status, 0, run2.stderr);
  const line = run2.stdout.split('\n').find((row) => row.startsWith('  mission ')) ?? '';
  assert.match(line, /moved \d+ m in [\d.]+ s, no casts/);
});

void test('the engage distance never exceeds the reach: a target beyond the reach is walked to the reach, not to the engage distance', () => {
  // Reach 5 m but an engage distance of 10 m (a setup that disagrees with itself): the enemy at 8 m is out of reach, so the player walks 3 m to the reach.
  // Mutation: the engage taken as 10 m (the enemy counts as already in range, nothing can be shot, and the loop has no way to kill it).
  const { result } = run(setupOf({ count: 1, spots: [east(8)], reach: 5, movement: moving(10) }));
  assert.equal(result.kills, 1);
  close(result.moved, 3);
});
