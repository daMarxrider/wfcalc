import test from 'node:test';
import assert from 'node:assert/strict';
import { BuffClock, Burns, cloudLeft, cloudRadius, landedShare } from '../src/engine/room-burn.ts';
import type { GasCloud } from '../src/engine/room-burn.ts';
import { missionOptions, noKillBelow, ROOM_PLAYER, runLayout, runRoom } from '../src/engine/room.ts';
import type { KillLog, PullDamage, RoomInfluence, RoomSetup, Spot } from '../src/engine/room.ts';
import { close } from './builders.ts';

// #389: damage over time in the room. Hand-placed enemies of 1 health, a weapon that takes 2 s per enemy, no respawns.

const at = (x: number, y = 0): Spot => ({ x: ROOM_PLAYER.x + x, y: ROOM_PLAYER.y + y });
const FIGHT = 2;
/** Two pulls a second, one Gas proc each, stacks of 6 s and 6 ticks. */
const cloud: GasCloud = { procs: 2, perPull: 1, pulls: (seconds) => 2 * seconds, seconds: 6, ticks: 6 };
const none: PullDamage = { gasTick: 0, strike: 0, dot: 0, arcs: 0, clouds: 0, bleed: 0, shock: 0, hit: 0 };

function run(spots: Spot[], over: Partial<RoomSetup>, { pull = {}, gas = 0 }: { pull?: Partial<PullDamage>; gas?: number } = {}): KillLog[] {
  const kills: KillLog[] = [];
  runLayout({
    options: missionOptions({ count: spots.length, respawn: null, pack: 1 }), spots,
    curves: [{ phase: 0, timeFor: (x) => x * FIGHT, dealtBy: (s) => s / FIGHT, spreadAt: (s) => [0, gas * s], pullAt: () => ({ ...none, ...pull }) }],
    cycle: Infinity, reloadTime: 0, minSeconds: 0, falloff: () => 1, reach: Infinity, radii: [3, 5.7], health: 1, ...over,
  }, 1, kills);
  return kills;
}

void test('a dead host\'s Gas cloud keeps ticking on who stands in it (#389)', () => {
  // The target dies at 2 s: 4 pulls, the killing one not counted, so 3 stacks (3.6 m) aged 0 to 2 s. A stack has ticked once
  // plus once per full second of age (0.5 on average), so 4.5 of 6 ticks are left: 3 x 0.05 = 0.15 a second for 4.5 s.
  // Index 1 (3.3 m) dies to weapon and cloud together: 1 / (0.5 + 0.15) s later. Index 2 (3.7 m away) takes nothing.
  // Mutations: no lingering cloud (index 1 at 4 s); the 5.7 m of a settled fight (index 2 burns as well).
  const kills = run([at(5), at(8.3), at(5, 3.7 + 1e-9)], { gas: cloud }, { pull: { gasTick: 0.05 } });
  const byIndex = (index: number): number => kills.find((kill) => kill.index === index)?.at ?? NaN;
  assert.deepEqual(kills.map((kill) => kill.index), [0, 2, 1]);
  close(byIndex(0), 2);
  close(byIndex(2), 4);
  // Shot at from 4 s on, after 2 s of the cloud (0.3) with 2.5 s of it left: 0.7 / 0.65 s.
  close(byIndex(1), 4 + 0.7 / 0.65, 1e-6);
});

void test('who burns out meanwhile dies at that second, while another target is shot (#389)', () => {
  // 3 stacks of 0.1 a tick: 0.3 a second for 4.5 s kills index 1 at 2 + 1 / 0.3 = 5.333 s, during the third fight (4 to 6 s).
  const kills = run([at(5), at(6, 3.4), at(0, 5.5), at(-6.5)], { gas: cloud }, { pull: { gasTick: 0.1 } });
  assert.deepEqual(kills.map((kill) => [kill.index, kill.bySpread]), [[0, false], [2, false], [1, true], [3, false]]);
  close(kills[2].at, 2 + 1 / 0.3, 1e-6);
  close(kills[3].at, 6, 1e-6);
});

void test('the cloud hurts a neighbour from the moment it has grown to it (#389)', () => {
  // 3.3 m takes two stacks, expected at 1.5 stacks / 2 a second = 0.75 s: 1.25 s of the 2 s fight at 0.2 a second.
  const kills = run([at(5), at(8.3)], { gas: cloud }, { gas: 0.2 });
  close(kills[1].at, 2 + (1 - 0.2 * 1.25) * FIGHT, 1e-6);
});

void test('a lone enemy gains nothing from its own cloud, a one-pull kill leaves none (#389)', () => {
  assert.deepEqual(run([at(5)], { gas: cloud }, { pull: { gasTick: 10 }, gas: 10 }), [{ index: 0, at: 2, bySpread: false }]);
  assert.deepEqual(cloudLeft(cloud, 0.5), { stacks: 0, seconds: 0 });
});

void test('a cloud past ten stacks keeps the newest ten (#389)', () => {
  // 6 s window at 2 a second is 12 pulls less the killing one: 11 stacks aged 0 to 6 s, the newest ten up to 60 / 11 s.
  const left = cloudLeft(cloud, 20);
  assert.equal(left.stacks, 10);
  const oldest = 60 / 11;
  close(left.seconds, 5 - (10 + 5 * (oldest - 5)) / oldest);
  close(cloudRadius(10), 5.7);
});

void test('burns: overlap, burning out, hosts (#389)', () => {
  const burns = new Burns();
  const host = { index: 0, left: 1 };
  const neighbour = { index: 1, left: 1 };
  burns.add(neighbour, { rate: 0.2, until: 2 });
  burns.add(neighbour, { rate: 0.1, until: 10, host });
  // 0.6 by 2 s, then 0.1 a second: the last 0.4 take 4 s.
  close(burns.runsOut(neighbour, 0), 6);
  close(burns.burned(neighbour, 1, 3), 0.2 + 0.2);
  // The host dies: only the first burn is left, and 0.4 does not kill.
  burns.drop(host);
  assert.equal(burns.next(0), null);
  burns.pass(0, 5);
  close(neighbour.left, 0.6);
  assert.equal(burns.any, false);
});

void test('the landed share of damage over time (#389)', () => {
  // Procs spread over 3 s, paying over 6 s: on average 1.5 s old, a quarter paid, 4.5 s to go. Over 12 s: half of them done, the live ones 3 s old.
  assert.deepEqual(landedShare(3, 6), { landed: 0.25, rest: 4.5 });
  assert.deepEqual(landedShare(12, 6), { landed: 0.75, rest: 3 });
});

void test('a buff that cannot be refreshed: up for its seconds, then triggered again (#389)', () => {
  // One pull that always triggers: up from the middle of its second on average, then for 18 s.
  const buff = new BuffClock(18);
  close(buff.fight(0, 1, 1, 0), 0.5);
  close(buff.fight(1, 2, 1, 0), 1);
  // Never triggered: never up. 20% a pull: 1 - 0.8^2 after two.
  const chance = new BuffClock(18);
  assert.equal(chance.fight(0, 1, 5, 1), 0);
  chance.fight(1, 2, 2, 0.8);
  close(chance.fight(2, 3, 0, 0.8), 1 - 0.8 ** 2);
  // It lapses 18 s after it triggered.
  assert.equal(chance.fight(21, 22, 0, 0.8), 0);
});

// Melee Influence: two strikes a second, the buff up from the first one on (miss 0), statuses of 6 s, 20 m.
const influence: RoomInfluence = { radius: 20, seconds: 18, lasts: 6, miss: 0, pulls: (seconds) => 2 * seconds };
/** The buff's share in the first fight of 2 s: half of the first second (it starts on average in its middle), all of the second. */
const UP = 0.75;

void test('Melee Influence: every strike but the killing one lands on the enemies in its radius of the target (#389)', () => {
  // 4 strikes, 3 of them spreading, up 75% of the time: 3 x 0.75 x 0.2 = 0.45 off index 1 (19.9 m from the target) at 2 s, nothing off index 2 (20.1 m).
  // Mutations: the radius from the player; the killing strike counted; the buff always up.
  const kills = run([at(5), at(-14.9), at(5, 20.1)], { influence }, { pull: { strike: 0.2 } });
  assert.deepEqual(kills.map((kill) => kill.index), [0, 1, 2]);
  close(kills[1].at, 2 + (1 - 3 * UP * 0.2) * FIGHT);
  // The second fight (1.1 s, 2.2 strikes) spreads too, but index 2 is 28 m from index 1.
  close(kills[2].at, kills[1].at + FIGHT);
});

void test('Melee Influence: a one-strike kill spreads nothing, a lone enemy gains nothing, a buff never triggered neither (#389)', () => {
  const pull = { strike: 0.2, dot: 1, arcs: 1, clouds: 1 };
  assert.deepEqual(run([at(5)], { influence }, { pull }), [{ index: 0, at: 2, bySpread: false }]);
  const single = { ...influence, pulls: () => 1 };
  close(run([at(5), at(6)], { influence: single }, { pull })[1].at, 4);
  close(run([at(5), at(6)], { influence: { ...influence, miss: 1 } }, { pull })[1].at, 4);
});

void test('Melee Influence: Heat and Toxin burn each enemy hit, Electricity arcs to all within 3 m of it (#389)', () => {
  // 2.25 spreading strikes over 2 s, statuses of 6 s: 1/6 has landed by the kill, the rest over 5 s. The dot of 0.1: 0.225 in all, 0.0375 at once.
  const strikes = 3 * UP;
  const [landed, rest] = [1 / 6, 5];
  const alone = run([at(5), at(9)], { influence }, { pull: { dot: 0.1 } });
  const left = 1 - strikes * 0.1 * landed;
  close(alone[1].at, 2 + left / (1 / FIGHT + (strikes * 0.1 * (1 - landed)) / rest), 1e-6);
  // Index 1 and 2 stand 2 m apart, so each takes its own arcs and the other's: twice as much. Index 3 is far from both: its arcs do not reach them.
  const arcs = run([at(5), at(9), at(9, 2), at(-9)], { influence }, { pull: { arcs: 0.1 } });
  close(arcs[1].at, 2 + (1 - 2 * strikes * 0.1 * landed) / (1 / FIGHT + (2 * strikes * 0.1 * (1 - landed)) / rest), 1e-6);
});

void test('a source from the player fades with the distance to them, not to the target (Exodia Force, #389)', () => {
  // Radius 6 m around the player: index 1 stands 3 m from them (and 8 m from the target) and takes half of 0.4, index 2 (7 m from them, 2 m from the target) nothing.
  const kills = run([at(2), at(-3), at(7)], { radii: [0, 6], fromPlayer: [false, true] }, { gas: 0.2 });
  close(kills[1].at, 2 + (1 - 0.4 * 0.5) * FIGHT);
  // The second fight takes 1.6 s; nobody else is near the player.
  close(kills[2].at, kills[1].at + FIGHT);
});

/** The run at 60 s: 0 dies at 2 s and leaves 0.3 (tick 0.1) a second for 4.5 s within 3.6 m; 1 takes 100 s to shoot; 2 is never shot at. */
function unfinished(spots: Spot[], gasTick: number, curve: { timeFor: (x: number) => number | null; dealtBy: (s: number) => number }) {
  return {
    options: missionOptions({ count: spots.length, respawn: null, pack: 1, layouts: 1 }), spots,
    curves: [{ phase: 0, ...curve, spreadAt: () => [0, 0], pullAt: () => ({ ...none, gasTick }) }],
    cycle: Infinity, reloadTime: 0, minSeconds: 0, falloff: (distance: number) => (distance > 5.2 ? 0.02 : 1), reach: Infinity, radii: [3, 5.7], health: 1, gas: cloud,
  };
}
const kill2s = { timeFor: (x: number) => x * FIGHT, dealtBy: (s: number) => s / FIGHT };

void test('a neighbour burns out while the target is still alive at 60 s: one kill more, the target keeps its own progress (#331, #389)', () => {
  // The target (7.4 m from the cloud) is shot from 2 to 60 s, 58 of 100 s. Mutation: progress counted from the burnt neighbour's death.
  const room = runLayout(unfinished([at(5), at(0, 5.5), at(6, 3.4)], 0.1, kill2s), 1);
  assert.deepEqual([room.kills, room.spreadKills, room.cleared], [2, 1, false]);
  close(room.progress, 0.58, 1e-6);
  close(room.killsPerMinute, 2.58, 1e-6);
});

void test('what burnt off the target counts as progress on it (#331, #389)', () => {
  // 0.5 m from the cloud's centre at 0.02 a tick: 3 stacks x 0.02 x 4.5 s = 0.27, and 58 of 100 s shot.
  const room = runLayout(unfinished([at(5), at(5.5)], 0.02, kill2s), 1);
  assert.equal(room.kills, 1);
  close(room.progress, 0.27 + 0.58, 1e-6);
});

void test('nothing burns before the first kill: a room without one has no spread kill and ranks below any with one (#331, #389)', () => {
  const never = unfinished([at(5), at(5.5), at(6)], 10, { timeFor: () => null, dealtBy: (s) => s / 61 });
  const room = runRoom(never);
  assert.deepEqual([room.kills, room.spreadKills], [0, 0]);
  close(room.progress, 60 / 61);
  assert.ok(room.score < noKillBelow(1));
  assert.ok(runRoom(unfinished([at(5), at(0, 5.5), at(6, 3.4)], 0.1, kill2s)).score > noKillBelow(1));
});
