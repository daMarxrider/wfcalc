import test from 'node:test';
import assert from 'node:assert/strict';
import { BuffClock, Burns, cloudLeft, cloudRadius, landedShare } from '../src/engine/room-burn.ts';
import type { GasCloud } from '../src/engine/room-burn.ts';
import { missionOptions, ROOM_PLAYER, runLayout } from '../src/engine/room.ts';
import type { KillLog, PullDamage, RoomSetup, Spot } from '../src/engine/room.ts';
import { close } from './builders.ts';

// #389: damage over time in the room. Hand-placed enemies of 1 health, a weapon that takes 2 s per enemy, no respawns.

const at = (x: number, y = 0): Spot => ({ x: ROOM_PLAYER.x + x, y: ROOM_PLAYER.y + y });
const FIGHT = 2;
/** Two pulls a second, one Gas proc each, stacks of 6 s and 6 ticks. */
const cloud: GasCloud = { procs: 2, perPull: 1, pulls: (seconds) => 2 * seconds, seconds: 6, ticks: 6 };
const none: PullDamage = { gasTick: 0 };

function run(spots: Spot[], over: Partial<RoomSetup>, { pull = none, gas = 0 }: { pull?: PullDamage; gas?: number } = {}): KillLog[] {
  const kills: KillLog[] = [];
  runLayout({
    options: missionOptions({ count: spots.length, respawn: null, pack: 1 }), spots,
    curves: [{ phase: 0, timeFor: (x) => x * FIGHT, dealtBy: (s) => s / FIGHT, spreadAt: (s) => [0, gas * s], pullAt: () => pull }],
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
