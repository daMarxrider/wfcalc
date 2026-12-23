import test from 'node:test';
import assert from 'node:assert/strict';
import { missionOptions, ROOM_PLAYER, runLayout } from '../src/engine/room.ts';
import type { FightCurve, KillLog, MissionResult, RoomSetup, Spot } from '../src/engine/room.ts';
import type { Aoe } from '../src/engine/room-aoe.ts';
import { hitShare } from '../src/engine/room-aoe.ts';
import { blastOf, close, defined } from './builders.ts';

// #264 (part C of #261): the radial hit in the room loop. Fake linear curves (one enemy's worth of damage in 1 s) and hand-placed
// enemies, so every kill time is the hand-worked health left of the enemy: with a linear curve a target with `left` health
// dies `left` seconds after the fight began. The player stands at (50, 50); the nearest live enemy is shot first.
// Each test names the change to room.ts or room-aoe.ts that must turn it red.

const fake = (seconds: number): FightCurve => ({ phase: 0, timeFor: (x) => x * seconds, dealtBy: (s) => s / seconds, spreadAt: () => [] });
const east = (distance: number): Spot => ({ x: ROOM_PLAYER.x + distance, y: ROOM_PLAYER.y });

/** Kuva Zarr's cannon shot: 90% of the hit at the centre, falling to 30% over 7 m (wiki: Damage Falloff, 70% reduction). */
const zarr: Aoe = { centre: 0.9, radius: 7, falloff: { start: 0, end: 7, reduction: 0.7 } };

const setupOf = (spots: Spot[], aoe: Aoe | undefined, over: Partial<RoomSetup> = {}): RoomSetup => ({
  options: missionOptions({ count: spots.length, respawn: null, layouts: 1, move: 'off' }),
  curves: [fake(1)], cycle: Infinity, reloadTime: 0, minSeconds: 0.01, falloff: () => 1, reach: Infinity, radii: [], health: 100, spots,
  ...(aoe ? { explosions: [blastOf(aoe)] } : {}),
  ...over,
});

const run = (setup: RoomSetup): { result: MissionResult; kills: KillLog[] } => {
  const kills: KillLog[] = [];
  return { result: runLayout(setup, 1, kills), kills };
};

/** The target at 5 m east, a neighbour 3 m past it, one 7.1 m from it (north-east, so the order is target, near, far). */
const row = [east(5), { x: 58, y: 50 }, { x: 55, y: 57.1 }];

void test('Zarr: an enemy 3 m from the target loses spent x centre x (1 - 0.7 x 3/7); one at 7.1 m loses nothing (#264)', () => {
  // Target dies at 1 s with 1 health spent. The 3 m neighbour loses 1 x 0.9 x (1 - 0.7 x 3/7) = 0.63: 0.37 left, dead at 1.37 s.
  // The 7.1 m one is past the 7 m radius, and 7.707 m from the 3 m one (past it too): 1 health, dead at 2.37 s.
  // Mutations: radius not checked (7.1 m loses 0.9 x 0.3), falloff not applied (3 m loses 0.9), no radial hit at all (kills at 1, 2, 3).
  const { result, kills } = run(setupOf(row, zarr));
  assert.deepEqual(kills.map((kill) => kill.index), [0, 1, 2]);
  close(kills[0].at, 1);
  close(kills[1].at, 1 + 0.37);
  close(kills[2].at, 1 + 0.37 + 1);
  close(defined(result.clearTime), 2.37);
  assert.equal(result.spreadKills, 0);
});

void test('Firestorm widens the radius and stretches the falloff with it: the 7.1 m enemy is hit (#264)', () => {
  // Radius 7 x 1.24 = 8.68, falloff 0 to 8.68. Target at 1 s. The 3 m one: f = 1 - 0.7 x 3/8.68 = 0.758, left 1 - 0.9 x 0.758 = 0.3178.
  // The 7.1 m one: f = 1 - 0.7 x 7.1/8.68 = 0.4274, left 1 - 0.9 x 0.4274 = 0.6153. Then the 3 m one dies (0.3178 s) with 0.3178 spent
  // and its explosion reaches the 7.707 m one: f = 1 - 0.7 x 7.707/8.68 = 0.3784, it loses 0.3178 x 0.9 x 0.3784 = 0.1082.
  // The last has 1 - 0.3846 - 0.1082 = 0.5071 left. Clear time 1 + 0.3178 + 0.5071.
  // Mutation: the falloff not scaled with the radius (the 3 m one would lose 0.9 x (1 - 0.7 x 3/7) = 0.63).
  const wide: Aoe = { centre: 0.9, radius: 8.68, falloff: { start: 0, end: 8.68, reduction: 0.7 } };
  const { kills } = run(setupOf(row, wide));
  close(kills[1].at, 1 + 0.3178, 1e-4);
  close(kills[2].at, 1 + 0.3178 + 0.5071, 1e-4);
});

void test('a radius of 0 hits only the target, even an enemy standing on the same spot (#264)', () => {
  // Primary Compression's radius can shrink to nothing: the neighbour 3 m away keeps its health, and so does the one on the target's own spot
  // (index 1, 0 m away: its share at distance 0 would be 0.9). The kills are at 1, 2, 3, 4.
  // Mutations: the radius 0 not treated as "nothing" (the same-spot enemy dies 0.1 s after the target), no radius check at all (the 3 m one loses 0.63).
  const none: Aoe = { centre: 0.9, radius: 0, falloff: { start: 0, end: 0, reduction: 0.7 } };
  const { kills } = run(setupOf([east(5), east(5), { x: 58, y: 50 }, { x: 55, y: 57.1 }], none));
  assert.deepEqual(kills.map((kill) => kill.at), [1, 2, 3, 4]);
});

void test('a neighbour exactly at the radius is hit, one a hair past it is not (#264)', () => {
  // Radius 3 with no falloff reduction: the neighbour 3 m away loses 0.9 (0.1 left), one at 3.001 m loses nothing.
  // Mutation: the radius check `<` instead of `<=` (the 3 m one would keep its health), or a radius looser than the stated one.
  const flat: Aoe = { centre: 0.9, radius: 3, falloff: { start: 0, end: 3, reduction: 0 } };
  const edge = run(setupOf([east(5), { x: 58, y: 50 }], flat)).kills;
  close(edge[1].at, 1 + 0.1);
  const past = run(setupOf([east(5), { x: 58.001, y: 50 }], flat)).kills;
  close(past[1].at, 2);
});

void test('the explosion takes the target\'s health left, not a whole kill: a worn-down target blasts with what it had left (#264)', () => {
  // All three within 10 m of each other, a flat 0.5 share. Kill 1 at 1 s takes 0.5 off the other two (0.5 left each).
  // The second target (nearest) dies after 0.5 s with 0.5 spent: it takes 0.5 x 0.5 = 0.25 off the last (0.25 left), dead 0.25 s later.
  // Mutation: spent read as 1 (the last would be dead at 1 + 0.5 + 0 = 1.5), or as the unscaled health (clear time 2.0).
  const flat: Aoe = { centre: 0.5, radius: 10, falloff: { start: 0, end: 10, reduction: 0 } };
  const { kills } = run(setupOf([east(5), east(6), east(7)], flat));
  close(kills[0].at, 1);
  close(kills[1].at, 1.5);
  close(kills[2].at, 1.75);
});

void test('the range falloff of the target does not scale the explosion: the fight lasts longer, so it explodes more often (#264, #411)', () => {
  // The target stands where the weapon deals half damage (falloff 0.5): its fight needs x = 1 / 0.5 = 2 s, so 2 s of explosions.
  // 0.45 of an enemy a second at the centre: the neighbour 3 m from it loses 2 x 0.45 x 0.7 = 0.63, left 0.37, which at half damage takes 0.74 s.
  // Mutations: the explosion multiplied by the target's range falloff (0.685 left, 1.37 s), or paid by the target's health instead of the fight's length (the same).
  const { kills } = run(setupOf([east(5), { x: 58, y: 50 }], { ...zarr, centre: 0.45 }, { falloff: () => 0.5 }));
  close(kills[0].at, 2);
  close(kills[1].at, 2 + 0.74);
});

void test('an enemy the explosion kills counts as a spread kill and explodes nothing itself (#264)', () => {
  // A full-strength explosion (centre 1, no falloff reduction, radius 4) at the target kills the neighbour 3 m away at once:
  // it dies at 1 s with the target (spreadKills 1). The third enemy is 3 m from the dead neighbour but 6 m from the target:
  // it keeps its health, so the explosion of the neighbour did not happen (dead at 2 s, not at 1 s).
  // Mutations: spread kills exploding (the third one dies at 1 s), spread kills not counted as kills.
  const full: Aoe = { centre: 1, radius: 4, falloff: { start: 0, end: 4, reduction: 0 } };
  const { result, kills } = run(setupOf([east(5), { x: 58, y: 50 }, { x: 61, y: 50 }], full));
  assert.deepEqual(kills.map((kill) => [kill.index, kill.at, kill.bySpread]), [[0, 1, false], [1, 1, true], [2, 2, false]]);
  assert.equal(result.spreadKills, 1);
  assert.equal(result.kills, 3);
});

void test('a neighbour hurt by the explosion and a spread source dies once, and both are taken off its health (#264)', () => {
  // The spread source (radius 5, 0.4 of an enemy's health) and the explosion (0.3 at 3 m, flat) take 0.7 of the neighbour's health:
  // 0.3 left, dead 0.3 s after the target.
  // Mutations: the explosion replacing the spread (0.6 left), the spread replacing the explosion (0.7 left), or the neighbour killed twice (kills 3).
  const flat: Aoe = { centre: 0.3, radius: 5, falloff: { start: 0, end: 5, reduction: 0 } };
  const spreading: FightCurve = { phase: 0, timeFor: (x) => x, dealtBy: (s) => s, spreadAt: () => [40] };
  const { result, kills } = run(setupOf([east(5), { x: 58, y: 50 }], flat, { curves: [spreading], radii: [5] }));
  close(kills[1].at, 1.3);
  assert.equal(result.kills, 2);
});

void test('no explosion in the setup: the run is the one it always was (#264)', () => {
  // The same room with aoe absent, and with an explosion whose centre is 0: both leave every neighbour at full health.
  // Mutation: a default explosion when `aoe` is absent.
  const without = run(setupOf(row, undefined));
  const empty = run(setupOf(row, { ...zarr, centre: 0 }));
  assert.deepEqual(without.kills.map((kill) => kill.at), [1, 2, 3]);
  assert.deepEqual(empty.kills, without.kills);
});

void test('hitShare: full at the centre, linear to the falloff end, 0 past the radius; the flat share ignores the falloff (#264, #411)', () => {
  // 1 - 0.7 x d/7 for d in 0..7. With a flat share of 0.4: 0.4 + 0.6 x 0.3 at the edge. Mutations: a share past the radius, the flat share left out.
  const share = (distance: number, flatShare = 0): number => hitShare({ ...zarr, flatShare }, distance);
  close(share(0), 1);
  close(share(3), 1 - 0.7 * (3 / 7));
  close(share(7), 0.3);
  close(share(7, 0.4), 0.4 + 0.6 * 0.3);
  assert.equal(share(7.0001, 0.4), 0);
});
