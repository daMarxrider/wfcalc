import test from 'node:test';
import assert from 'node:assert/strict';
import { missionOptions, ROOM_PLAYER, runLayout, runRoom, blendRoom } from '../src/engine/room.ts';
import type { FightCurve, KillLog, MissionResult, Movement, RoomSetup, Spot } from '../src/engine/room.ts';
import type { MovementAbility } from '../src/engine/movement.ts';
import { close, defined } from './builders.ts';

// #270 (part I of #261): the room loop with a moving player, fake curves and hand-placed enemies. Every number is worked by hand
// next to it. Each test names the change to room.ts that must turn it red. Sprint: 7.5 m/s at 12 m/s^2 (run-up 2.34375 m in
// 0.625 s), so walking `m` metres from a standstill takes 0.625 + (m - 2.34375) / 7.5 s.

/** A fight that deals one enemy's worth of damage in `seconds` (linear). */
const fake = (seconds: number): FightCurve => ({ phase: 0, timeFor: (x) => x * seconds, dealtBy: (s) => s / seconds, spreadAt: () => [] });

const walkAt = (metres: number, top = 7.5, acceleration = 12): number => {
  const ramp = (top * top) / (2 * acceleration);
  return metres <= ramp ? Math.sqrt((2 * metres) / acceleration) : top / acceleration + (metres - ramp) / top;
};
const walk = (metres: number): number => walkAt(metres);

const sprint = (metersPerSecond = 7.5): Movement['stats'] => ({ metersPerSecond, acceleration: 12, abilityRange: 1 });
const moving = (engage: number, over: Partial<Movement> = {}): Movement => ({ stats: sprint(), abilities: [], engage, ...over });

const setupOf = (over: Partial<RoomSetup> & { count?: number; respawn?: number | null }): RoomSetup => {
  const { count, respawn, ...rest } = over;
  return {
    options: missionOptions({ count: count ?? 10, respawn: respawn === undefined ? null : respawn, layouts: 1, move: 'on' }),
    curves: [fake(1)], cycle: Infinity, reloadTime: 0, minSeconds: 0.01, falloff: () => 1, reach: Infinity, radii: [], health: 100,
    ...rest,
  };
};

/** A spot `distance` metres from the centre, due east. */
const east = (distance: number): Spot => ({ x: ROOM_PLAYER.x + distance, y: ROOM_PLAYER.y });

const run = (setup: RoomSetup): { result: MissionResult; kills: KillLog[] } => {
  const kills: KillLog[] = [];
  return { result: runLayout(setup, 1, kills), kills };
};

/** A hop of up to 10 m with the given cooldown, no energy (energy is unlimited for now). */
const hop = (cooldown: number): MovementAbility => ({ name: 'Test Hop', energyCost: 0, cooldown, teleport: { range: 10 } });

void test('melee: standing reaches nobody at 20 m and 40 m, moving kills both, and the clear time is the two hand-worked trips (reach 2.5 m)', () => {
  // Standing: both enemies are past the 2.5 m reach, nothing dies (outOfReach 2).
  // Moving: the first trip is 20 - 2.5 = 17.5 m = 0.625 + 15.15625 / 7.5 = 2.645833 s, the kill 1 s; the player then stands 17.5 m east of the
  // centre, the second enemy is 22.5 m away: 20 m of walking = 2.979167 s, the kill 1 s. Clear time 2.645833 + 1 + 2.979167 + 1 = 7.625.
  // Mutations: no travel time (clear time 2), walking to the enemy itself instead of its reach (the trips are 2.5 m longer), travel not added to the clock.
  const spots = [east(20), east(40)];
  const standing = run(setupOf({ count: 2, spots, reach: 2.5 })).result;
  assert.deepEqual([standing.kills, standing.outOfReach, standing.moving], [0, 2, false]);
  const { result, kills } = run(setupOf({ count: 2, spots, reach: 2.5, movement: moving(2.5) }));
  assert.deepEqual(kills.map((kill) => kill.index), [0, 1]);
  close(kills[0].at, walk(17.5) + 1);
  close(defined(result.clearTime), 7.625);
  assert.equal(result.cleared, true);
  close(result.moved, 17.5 + 20);
  close(result.travelSeconds, walk(17.5) + walk(20));
  assert.deepEqual([result.moving, result.casts, result.outOfReach], [true, {}, 0]);
});

void test('the player walks to min(reach, falloff start), not onto the enemy: the stopWithin geometry', () => {
  // Engage 10 m (full damage up to 10 m), enemy 40 m away: the trip is 30 m = 0.625 + 27.65625 / 7.5 = 4.3125 s and `moved` says 30 m.
  // Mutation: engage taken as 0 (moved 40 m) or as the reach instead of the engage distance.
  const near = run(setupOf({ count: 1, spots: [east(40)], falloff: (d) => (d <= 10 ? 1 : 0.2), movement: moving(10), curves: [fake(10)] })).result;
  close(near.moved, 30);
  close(near.travelSeconds, 4.3125);
  close(defined(near.clearTime), 4.3125 + 10);
});

void test('stand or move: a fast kill shoots from afar at the falloff, a slow one walks up', () => {
  // Falloff 1 up to 10 m and 0.2 beyond, one enemy at 40 m.
  // T = 0.2: standing needs 1 / 0.2 = 5 enemies' worth = 1 s; walking 30 m is 4.3125 s + 0.2 s. Stand: moved 0, clear 1 s.
  // T = 10: standing 50 s; walking 4.3125 + 10 = 14.3125 s. Move.
  // Mutation: always move (the first case moves), never move (the second stands for 50 s).
  const falloff = (d: number): number => (d <= 10 ? 1 : 0.2);
  const base = { count: 1, spots: [east(40)], falloff, movement: moving(10) };
  const quick = run(setupOf({ ...base, curves: [fake(0.2)] })).result;
  assert.deepEqual([quick.moved, quick.travelSeconds], [0, 0]);
  close(defined(quick.clearTime), 1);
  const slow = run(setupOf({ ...base, curves: [fake(10)] })).result;
  close(slow.moved, 30);
  close(defined(slow.clearTime), 14.3125);
  // A tie stands: T = 4.3125 / (5 - 1) ... standing 5 T equals walking 4.3125 + T when T = 1.078125.
  const tie = run(setupOf({ ...base, curves: [fake(4.3125 / 4)] })).result;
  assert.equal(tie.moved, 0);
});

void test('an enemy past the reach can only be walked to; one inside it is shot where it stands when that is sooner', () => {
  // Reach 20 m, engage 10 m (falloff after 10 m), enemy at 30 m (out of reach): must walk (20 m), even though T is tiny.
  // Mutation: the stand option ignores the reach (moved stays 0 and the kill takes 1 s at 0.2 damage).
  const result = run(setupOf({ count: 1, spots: [east(30)], reach: 20, falloff: (d) => (d <= 10 ? 1 : 0.2), movement: moving(10), curves: [fake(0.2)] })).result;
  close(result.moved, 20);
  close(defined(result.clearTime), walk(20) + 0.2);
});

void test('the player stays where the kill was: the next target is the nearest to there, not to the centre', () => {
  // Engage 2.5 m. A 40 m east, B 45 m east, C 44 m west. From the centre the order is A, C, B; from where the player stands after A (37.5 m east) B is 7.5 m
  // away and C 81.5 m, so the order is A, B, C. Trips: 37.5 m, then 5 m (7.5 - 2.5), then C from 42.5 m east: 92.5 - 6 = 86.5 m away, 84 m of walking.
  // Mutation: distances still measured from the centre (order A, C, B).
  const spots = [east(40), east(45), { x: ROOM_PLAYER.x - 44, y: ROOM_PLAYER.y }];
  const { result, kills } = run(setupOf({ count: 3, spots, reach: 2.5, movement: moving(2.5) }));
  assert.deepEqual(kills.map((kill) => kill.index), [0, 1, 2]);
  close(defined(result.clearTime), walk(37.5) + 1 + walk(5) + 1 + walk(84) + 1);
});

void test('ties between equally near targets go to the lower spawn number, from the player\'s position', () => {
  // Two enemies 30 m north and 30 m south of the centre; the lower number first. Mutation: the higher number first.
  const spots = [{ x: 50, y: 20 }, { x: 50, y: 80 }];
  assert.deepEqual(run(setupOf({ count: 2, spots, reach: 2.5, movement: moving(2.5) })).kills.map((kill) => kill.index), [0, 1]);
  assert.deepEqual(run(setupOf({ count: 2, spots: [spots[1], spots[0]], reach: 2.5, movement: moving(2.5) })).kills.map((kill) => kill.index), [0, 1]);
});

void test('a faster sprint kills strictly more in the same room, and the counts are the hand-worked ones', () => {
  // Three enemies 15, 30 and 45 m east, reach 2.5 m, T = 18.2 s per kill. Each trip is 12.5 m.
  // 7.5 m/s: 1.979167 s a trip, 20.179167 s per kill, so two kills by 40.36 s and the third would end at 60.54 s: 2 kills.
  // 13.65 m/s: run-up 7.763 m, 13.65 / 12 + (12.5 - 7.763) / 13.65 = 1.4845 s a trip, 19.6845 s per kill, the third ends at 59.05 s: 3 kills.
  // Mutation: the sprint stat ignored.
  const spots = [east(15), east(30), east(45)];
  const kills = (top: number): number => run(setupOf({ count: 3, spots, reach: 2.5, curves: [fake(18.2)], movement: moving(2.5, { stats: sprint(top) }) })).result.kills;
  assert.equal(kills(7.5), 2);
  assert.equal(kills(13.65), 3);
  close(walkAt(12.5, 13.65), 13.65 / 12 + (12.5 - 13.65 ** 2 / 24) / 13.65);
});

void test('a trip that ends after 60 s gives no progress on that target, and the seconds spent walking are counted up to the end', () => {
  // One enemy 90 m away east of... a 40 m one, engage 2.5 m, but the player starts at the centre with 37.5 m = 5.3125 s of walking; a clock of 60 s needs T > 54.69.
  // T = 100: the walk ends at 5.3125 s, the fight does not finish: progress = 54.6875 / 100 (dealtBy), no kill.
  // Mutation: progress credited for the walk, or the trip not counted.
  const result = run(setupOf({ count: 1, spots: [east(40)], reach: 2.5, curves: [fake(100)], movement: moving(2.5) })).result;
  assert.equal(result.kills, 0);
  close(result.progress, (60 - walk(37.5)) / 100);
  // A walk longer than the whole run: 45 m at a sprint of 0.5 m/s takes over 60 s.
  const crawl = run(setupOf({ count: 1, spots: [east(45)], reach: 2.5, movement: moving(2.5, { stats: { metersPerSecond: 0.5, acceleration: 12, abilityRange: 1 } }) })).result;
  assert.deepEqual([crawl.kills, crawl.progress, crawl.elapsed], [0, 0, 60]);
  close(crawl.travelSeconds, 60);
  assert.equal(crawl.moved, 0);
});

void test('cooldowns carry between trips: a long cooldown is still running on the second trip', () => {
  // Hop of 10 m, cooldown 100 s. Enemy 1 is 30 m east (engage 2: 28 m; the hop at the start or the end saves nothing over walking the other 18 m: 2.7125 s),
  // enemy 2 is 48 m east, 20 m from the player: 18 m to walk, the hop is on cooldown so 2.7125 s and no second cast. 2.7125 + 1 + 2.7125 + 1 = 7.425, one cast.
  // Mutation: cooldowns forgotten between trips (the second trip hops: casts 2 and a shorter clear time).
  const { result } = run(setupOf({ count: 2, spots: [east(30), east(48)], reach: 2, movement: moving(2, { abilities: [hop(100)] }) }));
  assert.deepEqual(result.casts, { 'Test Hop': 1 });
  close(defined(result.clearTime), walk(18) + 1 + walk(18) + 1);
});

void test('cooldowns run down during the fight: a 20 s cooldown is over after a 25 s fight, so the second trip hops too', () => {
  // As above but T = 25 s: the first hop's cooldown has 20 s, the fight takes 25 s, so the second trip may hop (18 m with a 10 m hop: 8 m walked = 1.379167 s).
  // Mutation: the fight time not subtracted from the cooldowns (the second trip walks the whole 18 m: casts 1).
  const { result } = run(setupOf({ count: 2, spots: [east(30), east(48)], reach: 2, curves: [fake(25)], movement: moving(2, { abilities: [hop(20)] }) }));
  assert.deepEqual(result.casts, { 'Test Hop': 2 });
  close(result.travelSeconds, walk(18) + walk(8));
  close(result.moved, 28 + 18);
});

void test('cooldowns also run down while the player waits for a respawn', () => {
  // Hop cooldown 8 s, one enemy at a time, respawn 30 s. Enemy 1 is 30 m east: hop, 2.7125 s trip, 1 s fight (kill at 3.7125 s, the player stands 28 m east).
  // Enemy 2 appears at 33.7125 s at 48 m east, 20 m from the player: the wait ran the cooldown down, so the hop is ready and the 18 m shrink to 8 m.
  // Mutation: the wait does not run the cooldown down (about 4 s are left, the hop saves nothing, casts stay at 1).
  const { result, kills } = run(setupOf({ count: 1, respawn: 30, spots: [east(30), east(48)], reach: 2, movement: moving(2, { abilities: [hop(8)] }) }));
  assert.equal(kills[0].at, walk(18) + 1);
  assert.equal(result.casts['Test Hop'], 2);
  close(result.travelSeconds, walk(18) + walk(8));
});

void test('an enemy already within the engage distance is shot where the player stands, with no trip', () => {
  // Engage 10 m, enemy 6 m away: no travel, the position stays. Mutation: a trip of the full distance, or a negative one.
  const { result } = run(setupOf({ count: 1, spots: [east(6)], movement: moving(10), falloff: (d) => (d <= 10 ? 1 : 0.2) }));
  assert.deepEqual([result.moved, result.travelSeconds], [0, 0]);
  close(defined(result.clearTime), 1);
});

void test('travel of at least the reload time resets the magazine phase, a shorter one does not', () => {
  // Cycle 10 s. Curves: phase 0 kills an enemy in 5 s, phase 5 in 9 s. Enemy 1 is 3 m away (inside the 5 m reach): shot at once from phase 0, 5 s, so the phase is 5.
  // Enemy 2 is 40 m away (out of reach, so the player must walk 35 m = walk(35)). With a 2 s reload the walk resets the phase to 0: the 5 s curve, the kill at
  // 5 + walk(35) + 5. With a 100 s reload the walk is too short to reload: phase 5, the 9 s curve, the kill at 5 + walk(35) + 9.
  // Mutation: no reset on travel (both runs take 9 s), or a reset on any travel (both take 5 s).
  const curves = [{ ...fake(5), phase: 0 }, { ...fake(9), phase: 5 }];
  // Enemy 3 stands on the same spot as enemy 2, so it is within reach from where the player stopped: it is shot at once from the phase the second fight left: after a reset
  // 0 + 5 = 5 (the 9 s curve, kill at +9), without one 5 + 9 = 14 mod 10 = 4, nearest to phase 5, also 9 s... so its time shows the phase handed on only with the reset:
  // reset: 5 + walk(35) + 5 + 9; no reset on a short travel: 5 + walk(35) + 9 + 9.
  const killAt = (reloadTime: number, index: number): number => run(setupOf({ count: 3, spots: [east(3), east(40), east(40)], reach: 5, curves, cycle: 10, reloadTime, movement: moving(5) })).kills[index].at;
  close(killAt(2, 1), 5 + walk(35) + 5);
  close(killAt(100, 1), 5 + walk(35) + 9);
  close(killAt(2, 2), 5 + walk(35) + 5 + 9);
  close(killAt(100, 2), 5 + walk(35) + 9 + 9);
});

void test('the mean over layouts carries the movement fields, and blending keeps them', () => {
  // Mutation: runRoom or blendRoom dropping moved, travelSeconds or casts.
  const setup = setupOf({ count: 5, respawn: 0, reach: 2.5, curves: [fake(1)], movement: moving(2.5, { abilities: [hop(1)] }) });
  const room = runRoom({ ...setup, options: missionOptions({ count: 5, respawn: 0, layouts: 4, move: 'on' }) });
  const runs = Array.from({ length: 4 }, (_, i) => runLayout(setup, 1 + i));
  close(room.moved, runs.reduce((sum, r) => sum + r.moved, 0) / 4);
  close(room.travelSeconds, runs.reduce((sum, r) => sum + r.travelSeconds, 0) / 4);
  close(defined(room.casts['Test Hop']), runs.reduce((sum, r) => sum + (r.casts['Test Hop'] ?? 0), 0) / 4);
  assert.equal(room.moving, true);
  assert.ok(room.moved > 0);
  const half = blendRoom(room, { ...room, moved: 0, travelSeconds: 0, casts: {}, moving: false }, 0.5);
  close(half.moved, room.moved / 2);
  close(half.travelSeconds, room.travelSeconds / 2);
  close(defined(half.casts['Test Hop']), defined(room.casts['Test Hop']) / 2);
});

void test('without a movement the loop stands exactly as before: the result has no travel and the same kills as the standing loop', () => {
  // Mutation: the moving branch taken without a movement, or the moving fields set for a standing room.
  const standing = setupOf({ count: 20, respawn: 0, reach: 40, curves: [fake(0.7)], falloff: (d) => 1 / (1 + d / 50) });
  const result = runLayout(standing, 3);
  assert.deepEqual([result.moving, result.moved, result.travelSeconds, result.casts], [false, 0, 0, {}]);
  const again = runLayout({ ...standing, options: { ...standing.options, move: 'off' } }, 3);
  assert.deepEqual(again, result);
});
