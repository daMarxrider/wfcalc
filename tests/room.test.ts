import test from 'node:test';
import assert from 'node:assert/strict';
import { InputError } from '../src/errors.ts';
import { blendRoom, ROOM_MAX_KILLS, ROOM_PLAYER, missionOptions, roomSpots, runLayout, runRoom, spotCacheSize } from '../src/engine/room.ts';
import { KnotCurve, knotScales } from '../src/engine/room-fight.ts';
import type { FightCurve, KillLog, MissionResult, RoomSetup, Spot } from '../src/engine/room.ts';
import { close } from './builders.ts';

// #262 (part A of #261): the room loop with fake curves and hand-placed enemies. Every number is worked by hand in the
// comment above it; each test names the change to room.ts that must turn it red.

/** A fight that deals one enemy's worth of damage in `seconds`, and spreads `spread` (the same for every kill unless `once`). */
function fake(seconds: number, spread: number[] = [], options: { phase?: number; once?: boolean } = {}): FightCurve {
  let calls = 0;
  return {
    phase: options.phase ?? 0,
    timeFor: (x) => x * seconds,
    dealtBy: (s) => s / seconds,
    spreadAt: () => (options.once && calls++ > 0 ? spread.map(() => 0) : spread),
  };
}

const setupOf = (over: Partial<RoomSetup> & { count?: number; respawn?: number | null }): RoomSetup => {
  const { count, respawn, ...rest } = over;
  return {
    // The even spread (pack 1): the tests below are written around seed 1's spots. Packs (#378) have tests of their own.
    options: missionOptions({ count: count ?? 10, respawn: respawn === undefined ? null : respawn, layouts: 1, pack: 1 }),
    curves: [fake(1)], cycle: Infinity, reloadTime: 0, minSeconds: 0.01, falloff: () => 1, reach: Infinity, radii: [], health: 100,
    ...rest,
  };
};

/** A spot `distance` metres from the player, due east. */
const east = (distance: number): Spot => ({ x: ROOM_PLAYER.x + distance, y: ROOM_PLAYER.y });
/** A spot `dx`, `dy` metres from `from`. */
const beside = (from: Spot, dx: number, dy: number): Spot => ({ x: from.x + dx, y: from.y + dy });

const log = (setup: RoomSetup): { result: MissionResult; kills: KillLog[] } => {
  const kills: KillLog[] = [];
  return { result: runLayout(setup, 1, kills), kills };
};

void test('seeded spots are pinned, deterministic, a prefix of a bigger room, and inside the room', () => {
  // mulberry32(1) starts 0.62707394, 0.00273572 (x then y of spawn 0, in a 100 m room).
  const first = roomSpots(1, 3);
  assert.deepEqual(first, [
    { x: 62.707394058816135, y: 0.2735721180215478 },
    { x: 52.74470399599522, y: 98.10509674716741 },
    { x: 96.83778982143849, y: 28.1103502959013 },
  ]);
  assert.deepEqual(roomSpots(1, 3), first);
  assert.notDeepEqual(roomSpots(2, 3), first);
  assert.deepEqual(roomSpots(1, 50).slice(0, 10), roomSpots(1, 10));
  for (const { x, y } of roomSpots(7, 200)) assert.ok(x >= 0 && x < 100 && y >= 0 && y < 100, `(${String(x)}, ${String(y)}) is outside the room`);
});

void test('packs (#378): each pack of 6 stands within 6 m of its centre, so within 12 m of each other; deterministic, a prefix, in the room', () => {
  // Mutation: every member drawing its own centre (an even spread again), or a pack's members spread over the whole room.
  const packs = { pack: 6, radius: 6 };
  const spots = roomSpots(3, 120, packs);
  assert.deepEqual(roomSpots(3, 120, packs), spots);
  assert.deepEqual(roomSpots(3, 200, packs).slice(0, 120), spots);
  assert.deepEqual(roomSpots(3, 10, { pack: 1, radius: 6 }), roomSpots(3, 10), 'a pack of one is the even spread');
  const apart = (a: Spot, b: Spot): number => Math.hypot(a.x - b.x, a.y - b.y);
  for (let start = 0; start < spots.length; start += 6) {
    const pack = spots.slice(start, start + 6);
    for (const a of pack) for (const b of pack) assert.ok(apart(a, b) <= 12 + 1e-9, `spawns ${String(start)}..${String(start + 5)}: ${apart(a, b).toFixed(2)} m apart`);
  }
  for (const { x, y } of spots) assert.ok(x >= 0 && x <= 100 && y >= 0 && y <= 100);
});

void test('packs put neighbours close: the mean distance to the nearest other enemy among 50 is about 2 m, against about 7 m spread evenly', () => {
  // The reason for packs (#378): a 7 m chain or a 3 m explosion reaches a second enemy. Mutation: radius ignored (members on the centre: 0 m).
  const nearest = (spots: Spot[]): number => spots.reduce((sum, a, i) => sum + Math.min(...spots.filter((_, j) => j !== i).map((b) => Math.hypot(a.x - b.x, a.y - b.y))), 0) / spots.length;
  const packed = nearest(roomSpots(1, 50, { pack: 6, radius: 6 }));
  const even = nearest(roomSpots(1, 50));
  assert.ok(packed > 1 && packed < 3.5, `packed ${packed.toFixed(2)} m`);
  assert.ok(even > 5, `even ${even.toFixed(2)} m`);
});

void test('room defaults are 50 enemies, respawn after 3 s (#271), seed 1, 8 layouts, packs of 6 within 6 m (#378); values the room cannot use are refused', () => {
  assert.deepEqual(missionOptions({}), { count: 50, respawn: 3, seed: 1, layouts: 8, move: 'auto', pack: 6, packRadius: 6 });
  assert.equal(missionOptions({ respawn: null }).respawn, null);
  assert.equal(missionOptions({ count: 500, layouts: 32 }).count, 500);
  for (const bad of [{ count: 0 }, { count: 501 }, { count: 2.5 }, { count: NaN }, { respawn: -1 }, { respawn: NaN }, { layouts: 0 }, { layouts: 33 }, { seed: -1 }, { pack: 0 }, { pack: 1.5 }, { packRadius: -1 }, { packRadius: 51 }, { packRadius: NaN }]) {
    assert.throws(() => missionOptions(bad), InputError, JSON.stringify(bad));
  }
});

void test('the room is the mean of its layouts, field by field, and clears only when every layout does', () => {
  // Kills spread to neighbours, so the layouts differ.
  const spreading = setupOf({ count: 100, respawn: 0, curves: [fake(1, [40, 0, 40])], radii: [6, 3, 6] });
  const room = runRoom({ ...spreading, options: missionOptions({ count: 100, respawn: 0, layouts: 8, pack: 1 }) });
  const runs = Array.from({ length: 8 }, (_, i) => runLayout(spreading, 1 + i));
  const mean = (pick: (run: MissionResult) => number): number => runs.reduce((sum, run) => sum + pick(run), 0) / 8;
  close(room.kills, mean((run) => run.kills));
  close(room.score, mean((run) => run.score));
  close(room.spreadKills, mean((run) => run.spreadKills));
  close(room.progress, mean((run) => run.progress));
  assert.notEqual(runs[0].kills, runs[1].kills, 'seeds 1 and 2 are different rooms');
  assert.ok(new Set(runs.map((run) => run.kills)).size > 2, 'a spread of layouts');

  // 4.3 s per enemy-equivalent with a falloff: only seed 6 needs more than 60 s to empty ten enemies.
  const far = setupOf({ count: 10, respawn: null, curves: [fake(4.3)], falloff: (d) => 1 / (1 + d / 100) });
  const clears = Array.from({ length: 8 }, (_, i) => runLayout(far, 1 + i).cleared);
  assert.deepEqual(clears, [true, true, true, true, true, false, true, true]);
  const all = runRoom({ ...far, options: missionOptions({ count: 10, respawn: null, layouts: 8, pack: 1 }) });
  assert.equal(all.cleared, false);
  assert.equal(all.clearTime, null);
  const five = runRoom({ ...far, options: missionOptions({ count: 10, respawn: null, layouts: 5, pack: 1 }) });
  assert.equal(five.cleared, true);
  close(defined(five.clearTime), Array.from({ length: 5 }, (_, i) => defined(runLayout(far, 1 + i).clearTime)).reduce((a, b) => a + b, 0) / 5);
});

function defined(value: number | null): number {
  assert.ok(value !== null, 'a value');
  return value;
}

void test('no respawns, nothing spreads: kills per minute is count x 60 / clear time, or the kills in 60 s', () => {
  // 10 enemies at 2 s each: all dead at 20 s, 10 x 60 / 20 = 30 a minute.
  const cleared = runLayout(setupOf({ count: 10, curves: [fake(2)] }), 1);
  assert.deepEqual([cleared.kills, cleared.clearTime, cleared.cleared, cleared.killsPerMinute, cleared.progress], [10, 20, true, 30, 0]);
  // 40 enemies need 80 s: 30 kills at 60 s, none in work.
  const notCleared = runLayout(setupOf({ count: 40, curves: [fake(2)] }), 1);
  assert.deepEqual([notCleared.kills, notCleared.progress, notCleared.killsPerMinute, notCleared.clearTime, notCleared.cleared], [30, 0, 30, null, false]);
  // 7 s each: 8 whole kills at 56 s, 4 s into the ninth.
  const slow = runLayout(setupOf({ count: 10, curves: [fake(7)] }), 1);
  assert.equal(slow.kills, 8);
  close(slow.progress, 4 / 7);
  close(slow.killsPerMinute, 8 + 4 / 7);
  assert.equal(slow.elapsed, 60);
});

void test('the run ends at 60 s: no kill after it, the fight in work counts as progress, not as a kill', () => {
  // 0.7 s each with instant respawns: 85 kills at 59.5 s, 0.5 s into the 86th.
  const run = runLayout(setupOf({ count: 10, respawn: 0, curves: [fake(0.7)] }), 1);
  assert.equal(run.kills, 85);
  close(run.progress, 0.5 / 0.7);
  assert.equal(run.elapsed, 60);
  // A fight that never kills still deals damage: progress is what it dealt over the 60 s.
  const never: FightCurve = { phase: 0, timeFor: () => null, dealtBy: (s) => s / 200, spreadAt: () => [] };
  const stuck = runLayout(setupOf({ count: 10, curves: [never] }), 1);
  assert.equal(stuck.kills, 0);
  close(stuck.progress, 0.3);
  close(stuck.killsPerMinute, 0.3);
  // Nothing dealt, nothing killed: the build scores -Infinity, as every objective does for "never kills".
  const none: FightCurve = { phase: 0, timeFor: () => null, dealtBy: () => 0, spreadAt: () => [] };
  assert.equal(runLayout(setupOf({ count: 10, curves: [none] }), 1).score, -Infinity);
  assert.equal(runRoom({ ...setupOf({ count: 10, curves: [none] }), options: missionOptions({ count: 10, layouts: 3, pack: 1 }) }).score, -Infinity);
});

void test('respawn timers: 0 s, 5 s, 30 s and none give 120, 110, 20 and 10 kills of a 0.5 s fight in a room of 10', () => {
  const kills = (respawn: number | null): number => runLayout(setupOf({ count: 10, respawn, curves: [fake(0.5)] }), 1).kills;
  // 0: one kill every 0.5 s, the 120th at exactly 60.0 s. 5: 10 kills by 5.0 s, then ten every 5.5 s, the last batch ending at 60.0 s (11 batches).
  // 30: 10 kills by 5.0 s, their respawns at 30.5-35.0 are killed by 35.5 s, the next ones would come at 61 s. None: the 10 only.
  assert.deepEqual([kills(0), kills(5), kills(30), kills(null)], [120, 110, 20, 10]);
  assert.ok(kills(0) > kills(5) && kills(5) > kills(30) && kills(30) > kills(null));
  assert.equal(kills(30), 2 * 10);
  const none = runLayout(setupOf({ count: 10, respawn: null, curves: [fake(0.5)] }), 1);
  assert.equal(none.clearTime, 5);
  assert.equal(none.killsPerMinute, 120);
});

void test('when respawns limit the kills, the faster build still scores higher, by a nudge too small to reorder different kill counts', () => {
  const slow = runLayout(setupOf({ count: 10, respawn: 30, curves: [fake(1)] }), 1);
  const fast = runLayout(setupOf({ count: 10, respawn: 30, curves: [fake(0.5)] }), 1);
  assert.equal(slow.kills, 20);
  assert.equal(fast.kills, 20);
  assert.ok(fast.idle > slow.idle);
  assert.ok(fast.score > slow.score);
  assert.ok((fast.score - slow.score) / slow.score < 1e-3);
  // One more kill beats any idle time: the score of 21 kills is above 21 whatever the idle, the one of 20 kills below 21.
  assert.ok(fast.score < 21);
});

void test('the nearest enemy is shot first, and a respawn nearer than the target does not interrupt the fight in work', () => {
  const spots = [east(10), east(30), east(20)];
  const { kills } = log(setupOf({ count: 3, spots, curves: [fake(1)] }));
  assert.deepEqual(kills.map((kill) => kill.index), [0, 2, 1]);
  // Spawn 0 at 10 m, spawn 1 at 40 m; the respawn of spawn 0 (spawn 2) stands at 5 m and appears while spawn 1 is in work.
  const respawning = log(setupOf({ count: 2, respawn: 0.5, spots: [east(10), east(40), east(5)], curves: [fake(1)] }));
  assert.deepEqual(respawning.kills.slice(0, 3).map((kill) => [kill.index, kill.at]), [[0, 1], [1, 2], [2, 3]]);
});

void test('spread reaches the neighbours inside each source\'s radius, at its own source, and no farther', () => {
  const a = east(20);
  // Radii 3 m (Electricity) and 5 m (Blast); the first kill spreads 40% and 25% of a health, later kills nothing.
  const spots = [a, beside(a, 2.9, 0), beside(a, 0, 3.1), beside(a, 0, 4.9), beside(a, 0, 5.1), beside(a, 0, -3)];
  const setup = setupOf({ count: 6, spots, curves: [fake(1, [40, 25], { once: true })], radii: [3, 5] });
  const { kills } = log(setup);
  // After A: B (2.9 m) both = 0.35 left, C (3.1) and D (4.9) blast only = 0.75, E (5.1) none = 1, F (exactly 3.0) both = 0.35.
  // Nearest first from the player: F, C, D, E, B. Their fights take their share left, one second for a whole enemy.
  const seconds = kills.slice(1).map((kill, i) => kill.at - kills[i].at);
  assert.deepEqual(kills.map((kill) => kill.index), [0, 5, 2, 3, 4, 1]);
  [0.35, 0.75, 0.75, 1, 0.35].forEach((left, i) => { close(seconds[i], left); });
});

void test('a kill by spread counts, respawns like any kill, and spreads nothing', () => {
  const a = east(20);
  const b = beside(a, 0, 2);
  const c = beside(b, 0, 2);
  // A's kill spreads 120% of a health to the 3 m around it: B dies. C is 4 m from A and 2 m from B.
  const { result, kills } = log(setupOf({ count: 3, spots: [a, b, c], curves: [fake(1, [120])], radii: [3] }));
  assert.equal(kills[1].bySpread, true);
  assert.equal(result.spreadKills, 1);
  // C is untouched by B's death, so it is shot in full: A at 1 s, C at 2 s. A chain reaction would have cleared at 1 s.
  assert.deepEqual(kills.map((kill) => [kill.index, kill.at, kill.bySpread]), [[0, 1, false], [1, 1, true], [2, 2, false]]);
  assert.equal(result.kills, 3);
  assert.equal(result.clearTime, 2);
  // With a respawn the spread kill is replaced like the aimed one.
  const respawning = runLayout(setupOf({ count: 3, respawn: 30, spots: [a, b, c], curves: [fake(1, [120])], radii: [3] }), 1);
  assert.equal(respawning.kills, 6);
});

void test('a source shared by the neighbours (overspheres) splits its damage among them', () => {
  const a = east(20);
  const spots = [a, beside(a, 1, 0), beside(a, -1, 0), beside(a, 0, 40)];
  const { kills } = log(setupOf({ count: 4, spots, curves: [fake(1, [100], { once: true })], radii: [5], shared: [true] }));
  // 100% shared by two neighbours: each has 0.5 left. The enemy 40 m away is out of reach of the spread.
  const seconds = kills.slice(1).map((kill, i) => kill.at - kills[i].at);
  close(seconds[0], 0.5);
  close(seconds[1], 0.5);
  close(seconds[2], 1);
});

void test('range falloff by the target\'s distance to the player: x = left / falloff, and the spread it emits shrinks with it', () => {
  const falloff = (d: number): number => (d <= 10 ? 1 : 0.2);
  const near = log(setupOf({ count: 2, spots: [east(5), east(40)], falloff, curves: [fake(1)] }));
  assert.deepEqual(near.kills.map((kill) => kill.at), [1, 6]);
  // The target at 40 m deals 20% of its spread (a whole health, 100): the neighbour 2 m away keeps 0.8 and needs 0.8 / 0.2 = 4 s after the target's 5 s.
  const far = east(40);
  const spreading = log(setupOf({ count: 2, spots: [far, beside(far, 0, 2)], falloff, curves: [fake(1, [100])], radii: [3] }));
  assert.deepEqual(spreading.kills.map((kill) => kill.at), [5, 9]);
  // The spread is cut by the target's falloff, not the neighbour's: with 10 / d the target at 40 m deals 25%, the neighbour at 44 m
  // keeps 0.75 and needs 0.75 / (10 / 44) = 3.3 s after the target's 1 / 0.25 = 4 s. (The neighbour's own factor, 0.227, would give 3.4 s.)
  const smooth = (d: number): number => Math.min(1, 10 / d);
  const ring = log(setupOf({ count: 2, spots: [far, east(44)], falloff: smooth, curves: [fake(1, [100])], radii: [5] }));
  assert.deepEqual(ring.kills.map((kill) => kill.index), [0, 1]);
  close(ring.kills[0].at, 4, 1e-9);
  close(ring.kills[1].at, 7.3, 1e-9);
});

void test('reach: an enemy beyond it is never shot, stays alive, and is counted as out of reach', () => {
  const run = runLayout(setupOf({ count: 2, spots: [east(20), east(40)], reach: 27 }), 1);
  assert.equal(run.kills, 1);
  assert.equal(run.cleared, false);
  assert.equal(run.outOfReach, 1);
  assert.equal(run.clearTime, null);
  assert.equal(run.elapsed, 60);
  assert.equal(run.idle, 59);
  // Nothing in reach at all: no kill, score -Infinity.
  assert.equal(runLayout(setupOf({ count: 1, spots: [east(40)], reach: 27 }), 1).score, -Infinity);
});

void test('the magazine phase picks the curve: the nearest phase, ties to the lower index, and a long wait reloads', () => {
  const curves = [fake(1, [], { phase: 0 }), fake(3, [], { phase: 2 })];
  // Phase 0: curve 0 (1 s, now phase 1: 1 away from both, the lower index), curve 0 (phase 2), then curve 1 (3 s).
  const walking = log(setupOf({ count: 3, curves, cycle: 4, reloadTime: 2 }));
  assert.deepEqual(walking.kills.map((kill) => kill.at), [1, 2, 5]);
  // Two kills reach phase 2 at 2 s. The respawns (5 s) are due at 6 s and 7 s: a 4 s wait is a whole reload, so the next fight starts at phase 0 again.
  const resting = log(setupOf({ count: 2, respawn: 5, curves, cycle: 4, reloadTime: 2 }));
  assert.deepEqual(resting.kills.slice(0, 3).map((kill) => kill.at), [1, 2, 7]);
  // A wait shorter than the reload keeps the phase: with a reload of 5 s the same wait leaves the phase at 2 and curve 1 fights (3 s).
  const short = log(setupOf({ count: 2, respawn: 5, curves, cycle: 4, reloadTime: 5 }));
  assert.deepEqual(short.kills.slice(0, 3).map((kill) => kill.at), [1, 2, 9]);
});

void test('a pre-damaged target is read off the curve, not scaled from the full kill time', () => {
  // 50% of a health is a 0.8 x one 2 s kill (1.6 s), not 1 s: statuses take time to build up.
  const times = new Map([[1, 2], [0.5, 1.6]]);
  const curve: FightCurve = { phase: 0, timeFor: (x) => times.get(x) ?? x * 2, dealtBy: (s) => s / 2, spreadAt: () => [50] };
  const a = east(20);
  const { kills } = log(setupOf({ count: 2, spots: [a, beside(a, 0, 2)], curves: [curve], radii: [3] }));
  assert.deepEqual(kills.map((kill) => kill.at), [2, 3.6]);
});

void test('a run stops at 20,000 kills and says so', () => {
  const run = runLayout(setupOf({ count: 100, respawn: 0, curves: [fake(0.002)], minSeconds: 0.001 }), 1);
  assert.equal(run.kills, ROOM_MAX_KILLS);
  assert.equal(run.capped, true);
});

void test('a buff blended by uptime blends the room like the other run numbers', () => {
  const on = runLayout(setupOf({ count: 10, respawn: 0, curves: [fake(0.5)] }), 1);
  const off = runLayout(setupOf({ count: 10, respawn: 0, curves: [fake(1)] }), 1);
  const blended = blendRoom(on, off, 0.25);
  close(blended.kills, 0.25 * on.kills + 0.75 * off.kills);
  close(blended.score, 0.25 * on.score + 0.75 * off.score);
  assert.equal(blendRoom(on, off, 1).score, on.score);
  const dead: MissionResult = { ...off, kills: 0, killsPerMinute: 0, score: -Infinity };
  close(blendRoom(on, dead, 0.5).score, 0.5 * on.score);
});

void test('spread matters only where enemies stand within its radius', () => {
  // Seed 1's first ten spots have no pair closer than 10.26 m, so a 6 m spread reaches nobody: the same score as radius 0. Among 100 it does.
  // Mutation: spread applied to every live enemy whatever the distance.
  const strong = fake(1, [150]);
  const run = (count: number, radius: number): MissionResult => runLayout(setupOf({ count, curves: [strong], radii: [radius] }), 1);
  assert.equal(run(10, 6).score, run(10, 0).score);
  assert.equal(run(10, 6).spreadKills, 0);
  assert.ok(run(100, 6).spreadKills > 0);
  assert.ok(run(100, 6).score > run(100, 0).score);
});

void test('equally near enemies are shot in spawn order', () => {
  // West and east, 10 m each: the lower spawn number first, whichever side it stands. Mutation: the later one wins a tie (< becomes <=).
  const west = { x: ROOM_PLAYER.x - 10, y: ROOM_PLAYER.y };
  assert.deepEqual(log(setupOf({ count: 2, spots: [east(10), west] })).kills.map((kill) => kill.index), [0, 1]);
  assert.deepEqual(log(setupOf({ count: 2, spots: [west, east(10)] })).kills.map((kill) => kill.index), [0, 1]);
});

void test('with respawns the room is never "cleared": an empty room waiting for a late respawn is still a 60 s run', () => {
  // One enemy, respawn after 100 s: dead at 1 s, nobody for the rest of the run. Mutation: `cleared` without the respawn check.
  const run = runLayout(setupOf({ count: 1, respawn: 100, curves: [fake(1)] }), 1);
  assert.equal(run.cleared, false);
  assert.equal(run.clearTime, null);
  assert.equal(run.kills, 1);
  assert.equal(run.elapsed, 60);
  assert.equal(run.idle, 59);
});

void test('the magazine phase is circular: 3.9 s into a 4 s cycle is 0.1 s from phase 0, not 3.9 s', () => {
  // Fight 1 at phase 0 takes 3.9 s (curve A). Phase 3.9 is 0.1 from A's phase 0 and 0.9 from B's phase 3, so A again (3.9 s), not B (1 s). Mutation: the plain gap |a - b|.
  const curves = [fake(3.9, [], { phase: 0 }), fake(1, [], { phase: 3 })];
  const { kills } = log(setupOf({ count: 2, curves, cycle: 4 }));
  close(kills[0].at, 3.9);
  close(kills[1].at, 7.8);
});

void test('no target dies faster than one trigger pull', () => {
  // A curve that says 0.001 s a kill, a pull every 0.1 s: ten enemies take 1 s. Mutation: the floor dropped.
  const run = runLayout(setupOf({ count: 10, curves: [fake(0.001)], minSeconds: 0.1 }), 1);
  close(defined(run.clearTime), 1);
});

void test('the fight in work at 60 s is progress over what the target needs, not over one enemy', () => {
  // Everything at 0.5 damage (x = 2): 14 s a kill, 4 whole kills by 56 s, then 4 s of 14 on a target needing 2 enemies' worth: (4 / 7) / 2. Mutation: progress = dealtBy.
  const run = runLayout(setupOf({ count: 10, curves: [fake(7)], falloff: () => 0.5 }), 1);
  assert.equal(run.kills, 4);
  close(run.progress, 4 / 7 / 2);
});

void test('a run that stops at the kill cap is paced by the seconds it took, so a faster build scores higher', () => {
  // Mutation: kills + progress, which scores every capped build 20,000.
  const slow = runLayout(setupOf({ count: 100, respawn: 0, curves: [fake(0.002)], minSeconds: 0.001 }), 1);
  const fast = runLayout(setupOf({ count: 100, respawn: 0, curves: [fake(0.001)], minSeconds: 0.0005 }), 1);
  assert.equal(slow.capped && fast.capped, true);
  close(slow.elapsed, ROOM_MAX_KILLS * 0.002);
  close(slow.killsPerMinute, 30000);
  assert.ok(fast.score > slow.score);
});

void test('fights at several pool scales: the scale of the target picks the knot, in log steps, and a knot too small for the request gives way', () => {
  // Knot 1: 1 s per enemy; knot 4: 5 s per enemy. A target at scale 2 (halfway in log) is halfway between: 3 s. Mutations: the upper knot alone (5 s), the lower alone (1 s), linear weights (2.67 s).
  const knots = [{ scale: 1, curves: [fake(1)] }, { scale: 4, curves: [fake(5)] }];
  const curve = new KnotCurve(knots, Infinity);
  close(defined(curve.timeFor(1, { scale: 2, phase: 0 })), 3);
  close(defined(curve.timeFor(1, { scale: 1, phase: 0 })), 1);
  close(defined(curve.timeFor(1, { scale: 4, phase: 0 })), 5);
  close(defined(curve.timeFor(1, { scale: 9, phase: 0 })), 5);
  close(curve.dealtBy(2, { scale: 2, phase: 0 }), (2 / 1 + 2 / 5) / 2);
  // Knot 1 cannot hold 2 enemies' worth: only knot 4 answers.
  const small: FightCurve = { phase: 0, timeFor: (x) => (x > 1 ? null : x), dealtBy: () => 0, spreadAt: () => [10, 0] };
  const big: FightCurve = { phase: 0, timeFor: (x) => x * 5, dealtBy: () => 0, spreadAt: () => [30, 4] };
  const mixed = new KnotCurve([{ scale: 1, curves: [small] }, { scale: 4, curves: [big] }], Infinity);
  close(defined(mixed.timeFor(2, { scale: 2, phase: 0 })), 10);
  assert.deepEqual(mixed.spreadAt(1, { scale: 2, phase: 0 }), [20, 2]);
  // Each knot has its own run of fights: the phase picks within it.
  const phased = new KnotCurve([{ scale: 1, curves: [fake(1, [], { phase: 0 }), fake(2, [], { phase: 2 })] }], 4);
  close(defined(phased.timeFor(1, { scale: 1, phase: 2 })), 2);
  // The scales: 1 and the biggest, in steps of at most 1.7 and at most 6.
  assert.deepEqual(knotScales(1), [1]);
  close(knotScales(5)[knotScales(5).length - 1], 5);
  assert.ok(knotScales(5).every((scale, i, all) => i === 0 || scale / all[i - 1] <= 1.7 + 1e-9));
  assert.equal(knotScales(188).length, 7);
});

void test('the spot cache keeps a few seeds, and a seed asked for again after eviction has the same spots', () => {
  // Mutation: no eviction (the cache grows with every seed ever asked for).
  const first = roomSpots(1, 5);
  for (let seed = 1000; seed < 1100; seed++) roomSpots(seed, 1);
  assert.ok(spotCacheSize() <= 64, `${String(spotCacheSize())} seeds cached`);
  assert.deepEqual(roomSpots(1, 5), first);
});

void test('refused options name the mission option', () => {
  assert.throws(() => missionOptions({ count: 0 }), /missionCount/);
  assert.throws(() => missionOptions({ respawn: -1 }), /missionRespawn/);
  assert.throws(() => missionOptions({ layouts: 0 }), /missionLayouts/);
  assert.throws(() => missionOptions({ seed: -1 }), /missionSeed/);
  assert.throws(() => missionOptions({ pack: 0 }), /missionPack/);
  assert.throws(() => missionOptions({ packRadius: -1 }), /missionPackRadius/);
});

void test('range falloff: a target is priced from the knots around its falloff at the magazine phase the room stands at', () => {
  // Cycle 4 s, two phases per knot (0 and 2). Knot 1: 1.6 s / 3 s per enemy's worth; knot 4: 2 s / 8 s. The near enemy (falloff 1, scale 1) is
  // fought from phase 0 by knot 1's phase-0 fight: 1.6 s, which leaves the cycle at 1.6, nearer to phase 2 (0.4) than to phase 0 (1.6).
  // The far enemy (falloff 0.5: scale 2, x = 2) is fought from phase 1.6: knot 4's phase-2 fight takes 8 * 2 = 16 s, knot 1's 3 * 2 = 6 s, and
  // scale 2 is half way between the knots in log scale: 11 s. Mutations: the phase passed to the curves fixed at 0 (4 s and 3.2 s: 3.6 s),
  // and the scale passed fixed at 1 (knot 1 alone: 6 s).
  const knot = (scale: number, [fresh, late]: [number, number]) => ({ scale, curves: [fake(fresh, [], { phase: 0 }), fake(late, [], { phase: 2 })] });
  const curve = new KnotCurve([knot(1, [1.6, 3]), knot(4, [2, 8])], 4);
  const setup = setupOf({ count: 2, curves: [curve], cycle: 4, spots: [east(10), east(20)], falloff: (distance) => (distance < 15 ? 1 : 0.5) });
  const { kills } = log(setup);
  assert.deepEqual(kills.map((kill) => kill.index), [0, 1]);
  close(kills[0].at, 1.6);
  close(kills[1].at, 1.6 + 11);
});
