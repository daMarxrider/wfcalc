import test from 'node:test';
import assert from 'node:assert/strict';
import { missionOptions, ROOM_PLAYER, runLayout } from '../src/engine/room.ts';
import type { FightCurve, KillLog, MissionResult, Movement, RoomSetup, Spot } from '../src/engine/room.ts';
import type { Aoe } from '../src/engine/room-aoe.ts';
import { blastOf, close, defined } from './builders.ts';

// #264 (part C of #261) with #270's moving player: a walked kill explodes where the target stands, and the neighbours are
// priced by their distance to the target, not to the player. Sprint 7.5 m/s at 12 m/s^2 (run-up 2.34375 m in 0.625 s).
// Each test names the change to room.ts that must turn it red.

const fake = (seconds: number): FightCurve => ({ phase: 0, timeFor: (x) => x * seconds, dealtBy: (s) => s / seconds, spreadAt: () => [] });
const walk = (metres: number): number => {
  const ramp = (7.5 * 7.5) / (2 * 12);
  return metres <= ramp ? Math.sqrt((2 * metres) / 12) : 7.5 / 12 + (metres - ramp) / 7.5;
};
const east = (distance: number): Spot => ({ x: ROOM_PLAYER.x + distance, y: ROOM_PLAYER.y });
const sprint: Movement['stats'] = { metersPerSecond: 7.5, acceleration: 12, abilityRange: 1 };

const zarr: Aoe = { centre: 0.9, radius: 7, falloff: { start: 0, end: 7, reduction: 0.7 } };

const setupOf = (spots: Spot[], aoe: Aoe | undefined, engage = 2.5): RoomSetup => ({
  options: missionOptions({ count: spots.length, respawn: null, layouts: 1, move: 'on' }),
  curves: [fake(1)], cycle: Infinity, reloadTime: 0, minSeconds: 0.01, falloff: () => 1, reach: engage, radii: [], health: 100, spots,
  movement: { stats: sprint, abilities: [], engage },
  ...(aoe ? { explosions: [blastOf(aoe)] } : {}),
});

const run = (setup: RoomSetup): { result: MissionResult; kills: KillLog[] } => {
  const kills: KillLog[] = [];
  return { result: runLayout(setup, 1, kills), kills };
};

void test('moving: a walked kill 30 m away explodes there; the neighbour 3 m from it loses spent x centre x falloff, the one 7.1 m away nothing (#264)', () => {
  // The target stands 30 m east. The player walks 27.5 m (to 2.5 m short of it) and kills it 1 s later. The neighbour 3 m past it loses
  // 0.9 x (1 - 0.7 x 3/7) = 0.63, left 0.37. The one 7.1 m north of the target keeps its health. Second trip: the player stands at x = 77.5,
  // the 3 m neighbour is 5.5 m away: a 3 m walk, then 0.37 s.
  // Mutations: the explosion read from the player's spot (the neighbour 5.5 m from the player would lose less), no explosion while walking
  // (the neighbour has 1 health and the kill is 0.63 s later), the radius not checked.
  const spots = [east(30), { x: 83, y: 50 }, { x: 80, y: 57.1 }];
  const { result, kills } = run(setupOf(spots, zarr));
  assert.deepEqual(kills.map((kill) => kill.index), [0, 1, 2]);
  const first = walk(27.5) + 1;
  close(kills[0].at, first);
  close(kills[1].at, first + walk(3) + 0.37);
  // Third: the player now stands 2.5 m short of the second enemy (83, 50), on the line from where it stood: at x = 80.5.
  // The last enemy is at (80, 57.1): hypot(0.5, 7.1) = 7.1176 m away, a walk of 4.6176 m, then 1 s (it took no damage).
  close(kills[2].at, first + walk(3) + 0.37 + walk(Math.hypot(0.5, 7.1) - 2.5) + 1, 1e-6);
  assert.equal(result.moving, true);
  assert.equal(result.spreadKills, 0);
});

void test('moving: a neighbour next to the player but far from the target is not hit (#264)', () => {
  // Two enemies 60 m apart: the first (nearest, east 10 m) is walked to; the second stands west 50 m, next to nothing.
  // The explosion reaches 7 m around the target, so the second keeps 1 health: kills at walk(7.5) + 1 and then a 50 + 7.5 - ... trip.
  // Mutation: the explosion centred on the player (or hitting every live enemy): the second would die earlier than its full second.
  const spots = [east(10), { x: ROOM_PLAYER.x - 50, y: ROOM_PLAYER.y }];
  const { kills } = run(setupOf(spots, zarr));
  const first = walk(7.5) + 1;
  close(kills[0].at, first);
  // The player stands 2.5 m short of the first, at x = 57.5; the second is at x = 0: 57.5 m away, a 55 m walk, then a full second.
  close(kills[1].at, first + walk(55) + 1);
});

void test('moving: a full-strength explosion kills the neighbour with the target, and the kill is a spread kill at the walked kill\'s time (#264)', () => {
  // Centre 1, no falloff reduction, radius 4: the neighbour 3 m from the target dies at the same instant (bySpread) and costs no trip.
  // Mutation: the explosion only in the standing loop (the neighbour needs its own trip and fight).
  const full: Aoe = { centre: 1, radius: 4, falloff: { start: 0, end: 4, reduction: 0 } };
  const { result, kills } = run(setupOf([east(30), { x: 83, y: 50 }], full));
  const at = walk(27.5) + 1;
  assert.deepEqual(kills.map((kill) => [kill.index, kill.bySpread]), [[0, false], [1, true]]);
  close(kills[0].at, at);
  close(kills[1].at, at);
  close(defined(result.clearTime), at);
  assert.equal(result.spreadKills, 1);
});

void test('moving with no explosion in the setup: the trips and kills are the ones of #270 (#264)', () => {
  // The same room without `aoe`: the neighbour 3 m from the target is shot on its own at a full second.
  // Mutation: an explosion applied by default.
  const { kills } = run(setupOf([east(30), { x: 83, y: 50 }], undefined));
  close(kills[1].at, walk(27.5) + 1 + walk(3) + 1);
});
