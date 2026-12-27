// The allowances of the room bound (docs/performance_research.md, appendix D): each test shows one of them is needed, with
// a room or a fight that beats the bound once it is left out. The rooms are hand-made so that every pull deals exactly what
// its ceiling allows: a real fight is often 2x under its ceiling, and an error in the sum hides in that gap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { hitEnemy, steadyRoomCeiling } from '../src/engine/damage.ts';
import type { ScaledEnemy } from '../src/engine/enemy.ts';
import { missionOptions, ROOM_SECONDS, roomSpots, runRoom, type FightCurve, type RoomChain, type RoomSetup } from '../src/engine/room.ts';
import { LinearCurve, TraceCurve } from '../src/engine/room-fight.ts';
import { mostRoomScore, type RoomCeiling } from '../src/engine/room-bound.ts';
import { mostPerPull, type PullCeiling } from '../src/engine/run-bound.ts';

/** A trigger that never reloads, every pull taking `perPull` of the target and `spread` of each enemy within `radius` m of it. */
interface Plain { fireRate: number; perPull: number; spread?: number; radius?: number; chain?: RoomChain; options: ReturnType<typeof missionOptions> }

/** The room of such a trigger and the ceiling that describes it exactly. */
function exact({ fireRate, perPull, spread = 0, radius = 0, chain, options }: Plain): { setup: RoomSetup; ceiling: RoomCeiling } {
  const secondsPerEnemy = 1 / (fireRate * perPull);
  const curve = new LinearCurve(secondsPerEnemy, 0, (seconds) => [spread * fireRate * seconds, 0, 0]);
  const setup: RoomSetup = {
    options, curves: [curve], cycle: Infinity, reloadTime: 0, minSeconds: 1 / fireRate, falloff: () => 1, reach: Infinity, radii: [radius, 0, 0], health: 1,
    ...(chain ? { chain } : {}),
  };
  const ceiling: RoomCeiling = {
    options, trigger: { fireRate, sustained: fireRate, idle: 0 }, perPull: () => perPull,
    spreads: spread > 0 ? [{ radius, perPull: spread }] : [], chain: chain ?? null, falloff: () => 1, reach: Infinity,
  };
  return { setup, ceiling };
}

void test('a chain: every enemy in the damage sphere starts a chain of its own', () => {
  // Packs of three on one spot. The beam takes 0.9902 of what the target loses off both others (the sphere), and each of the
  // three starts a one-hop chain at 1% of its share: the two others lose 1.0001 and 1.0101, so one fight kills the pack.
  // Half a metre of sphere and of chain range: no two of the 33 packs are that close.
  const chain: RoomChain = { links: 1, falloff: 0.01, range: 0.5, sphere: 0.5, edge: 0.9902 };
  const options = missionOptions({ count: 99, respawn: null, layouts: 1, pack: 3, packRadius: 0, move: 'off' });
  // 19.996 pulls a kill at 10 a second: 30 fights in 59.99 s.
  const { setup, ceiling } = exact({ fireRate: 10, perPull: 0.05001, chain, options });
  const room = runRoom(setup);
  assert.equal(room.kills, 90);
  assert.equal(room.spreadKills, 60);
  const most = mostRoomScore(ceiling);
  assert.ok(room.score <= most, `the room scores ${String(room.score)}, over its bound of ${String(most)}`);
  // Without the chains from the sphere the sum would be 89.7.
  assert.ok(most < 90.5, `the bound is ${String(most)}`);
});

void test('spread: an enemy exactly at the radius is in it', () => {
  // Seed 24: the first two spots are 1.2941 m apart, and no other two of the first 34 are within 1.99 m.
  const options = missionOptions({ count: 2, respawn: 0, seed: 24, layouts: 1, pack: 2, packRadius: 6, move: 'off' });
  const [first, second] = roomSpots(24, 2, { pack: 2, radius: 6 });
  const radius = Math.hypot(first.x - second.x, first.y - second.y);
  // 29 pulls a kill, one a second, and each pull takes as much (and a little more) off whoever stands within the radius:
  // the first kill takes its neighbour along. Nobody else in this room has a neighbour, so three kills and a bit in 60 s.
  const { setup, ceiling } = exact({ fireRate: 1, perPull: 1 / 29, spread: 1.001 / 29, radius, options });
  const room = runRoom(setup);
  assert.equal(room.kills, 3);
  assert.equal(room.spreadKills, 1);
  const most = mostRoomScore(ceiling);
  // With a radius cut short the bound would be 60 pulls at 1 / 29: 2.07.
  assert.ok(room.score <= most, `the room scores ${String(room.score)}, over its bound of ${String(most)}`);
});

void test('the fight just long enough to kill is found with the reload it may skip: a pull is not priced at a longer fight than that', () => {
  // A pull is worth more the longer its fight (Heat): 1% of an enemy, and as much again for each second.
  // 10 pulls a second, sustained 5, 1 s of reload a cycle: a fight fires at most min(10 T, 5 (T + 1)) pulls in T seconds.
  // It can take a whole enemy from T = 3.47 s on: (T + 1) x 5 x 0.01 x (1 + T) >= 1. The grid's next length is 3.894 s.
  const options = missionOptions({ layouts: 1, pack: 1, move: 'off' });
  const ceiling: RoomCeiling = { options, trigger: { fireRate: 10, sustained: 5, idle: 1 }, perPull: (seconds) => 0.01 * (1 + seconds), spreads: [], chain: null, falloff: () => 1, reach: Infinity };
  const perPull = 0.01 * (1 + 60 / 1.2 ** 15);
  const most = mostRoomScore(ceiling);
  // K kills take at most K + 1 fights, each with a reload skipped: 5 x (60 + K + 1) pulls.
  const pulls = 5 * (60 + Math.floor(most) + 1);
  assert.ok(Math.abs(most / (pulls * perPull) - 1) < 1e-3, `${String(most)} is not ${String(pulls * perPull)}`);
});

const target: PullCeiling = {
  pools: { overguard: 0, shield: 0, health: 1000 }, direct: { overguard: 0, shield: 0, health: 10, bypass: 0 }, dot: { shield: 0, health: 0 }, heatPerSecond: { shield: 0, health: 0 }, heatSeconds: 6,
};

void test('Heat counts to the end of the step a fight is read in: half a second on, or an eighth of the fight', () => {
  // The room reads a straight line between two steps of a fight (TraceCurve), and the later one has had more seconds of Heat.
  const hot = { ...target, heatPerSecond: { shield: 0, health: 1 } };
  const worth = (seconds: number): number => (10 + seconds) / 999;
  assert.ok(mostPerPull(hot, 8) >= worth(8.5), `8 s: ${String(mostPerPull(hot, 8))}`);
  assert.ok(mostPerPull(hot, 40) >= worth(45), `40 s: ${String(mostPerPull(hot, 40))}`);
  // No further than that.
  assert.ok(mostPerPull(hot, 40) < worth(45.01));
});

void test('a kill may leave 0.1% of the pools: 99.9 pulls of 10 take the 1000 of an enemy', () => {
  // SteadyFight.advance ends a fight once 0.1% is left, and the trace then says the enemy is gone.
  assert.ok(mostPerPull(target, 1) * 99.9 >= 1, String(mostPerPull(target, 1)));
  assert.ok(mostPerPull(target, 1) * 99.89 < 1);
});

const snapshot = loadSnapshot();

/** The first fight of a Braton that causes no status, as the room reads it: its trace, and a whole enemy over what the bound allows for the kill. */
function plainKill(scaled: ScaledEnemy): { points: { t: number }[]; seconds: number; ratio: number } {
  const input: Build = { weapon: 'Braton', mods: [], stackMode: 'none' };
  const resolved = { ...resolveBuild(snapshot, input), statusChance: 0 };
  let curves: FightCurve[] = [];
  const options = { steadyStatus: true, kills: 1, input, mission: missionOptions({ layouts: 1, move: 'off' }), missionHook: { curves: (found: FightCurve[]) => { curves = found; } } };
  const ceiling = steadyRoomCeiling(snapshot, resolved, scaled, options);
  hitEnemy(snapshot, resolved, scaled, options);
  const [curve] = curves;
  assert.ok(ceiling && curve instanceof TraceCurve);
  const seconds = curve.timeFor(1);
  assert.ok(seconds !== null);
  const { fireRate, sustained, idle } = ceiling.trigger;
  // The trigger's pulls and the kill's credit (room-bound.ts KILL_STEPS).
  const pulls = Math.min(fireRate * seconds, sustained * (seconds + idle)) + 4e-6 * (ROOM_SECONDS / 8) * fireRate;
  return { points: curve.fight.points, seconds, ratio: 1 / (pulls * ceiling.perPull(seconds)) };
}

void test('a real fight that ends with 0.05% of its health left is still under the bound', () => {
  const butcher = { ...scaleTarget(snapshot, {}, snapshot.enemies.Butcher, 30), shield: 0, overguard: 0 };
  // The damage is the same every second, so the health that leaves 0.05% at the end of the step before the kill is known.
  const probe = plainKill(butcher);
  const stepEnd = probe.points[probe.points.length - 2].t;
  const cut = plainKill({ ...butcher, health: (butcher.health * stepEnd) / probe.seconds / 0.9995 });
  assert.equal(cut.seconds, stepEnd);
  assert.ok(cut.ratio <= 1, `the room reads ${String(cut.ratio)} times what the bound allows`);
  // Teeth: the kill found inside a step is 0.1% under the bound, this one half of that.
  assert.ok(probe.ratio < 0.9991 && cut.ratio > 0.9994, `${String(probe.ratio)}, ${String(cut.ratio)}`);
});

void test('ticks of two timings may each land on another layer: ten such pulls take a whole enemy', () => {
  // A pull's Electricity ticks at once, on the shields; its Slash a second later, on the health once the shields are gone
  // (run-bound.ts `parts`, #440). Ten pulls of 100 and 100 empty 1000 shields and 1000 health.
  const layered: PullCeiling = {
    pools: { overguard: 0, shield: 1000, health: 1000 }, direct: { overguard: 0, shield: 1, health: 1, bypass: 0 },
    dot: { shield: 100, health: 100 }, parts: [{ shield: 100, health: 0 }, { shield: 0, health: 100 }], heatPerSecond: { shield: 0, health: 0 }, heatSeconds: 6,
  };
  assert.ok(mostPerPull(layered, 1) >= 0.1, String(mostPerPull(layered, 1)));
});
