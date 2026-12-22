/**
 * The room loop keeps its live enemies in target order and on a grid (#263, performance). This test runs a plain scan of every
 * enemy, as the loop was first written (#262), next to it on many setups and demands the same kills in the same order at the
 * same seconds, and the same result.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { curveAt, missionOptions, packsOf, ROOM_MAX_KILLS, ROOM_PLAYER, ROOM_SECONDS, roomSpots, runLayout } from '../src/engine/room.ts';
import type { FightCurve, KillLog, RoomSetup, Spot } from '../src/engine/room.ts';

interface Enemy { index: number; spot: Spot; distance: number; left: number; alive: boolean }

const dist = (a: Spot, b: Spot): number => Math.hypot(a.x - b.x, a.y - b.y);

/** The loop with a scan of every enemy for the target and for the neighbours. */
class Scan {
  readonly setup: RoomSetup;
  readonly spots: Spot[];
  live: Enemy[] = [];
  kills: KillLog[] = [];
  due: number[] = [];
  head = 0;
  next: number;
  t = 0;
  phase = 0;
  idle = 0;
  spreadKills = 0;

  constructor(setup: RoomSetup, seed: number) {
    this.setup = setup;
    this.spots = roomSpots(seed, setup.options.count + ROOM_MAX_KILLS, packsOf(setup.options));
    this.next = setup.options.count;
    for (let i = 0; i < setup.options.count; i++) this.spawn(i);
  }

  spawn(index: number): void {
    this.live.push({ index, spot: this.spots[index], distance: dist(this.spots[index], ROOM_PLAYER), left: 1, alive: true });
  }

  kill(enemy: Enemy, bySpread: boolean): void {
    enemy.alive = false;
    this.kills.push({ index: enemy.index, at: this.t, bySpread });
    if (this.setup.options.respawn !== null) this.due.push(this.t + this.setup.options.respawn);
  }

  target(): Enemy | null {
    let found: Enemy | null = null;
    for (const enemy of this.live) {
      if (!enemy.alive || enemy.distance > this.setup.reach) continue;
      if (found === null || enemy.distance < found.distance) found = enemy;
    }
    return found;
  }

  /** Waits for the next respawn; false when the run is over. */
  wait(): boolean {
    const wake = this.head < this.due.length ? this.due[this.head] : Infinity;
    if (wake < ROOM_SECONDS) {
      this.idle += wake - this.t;
      if (wake - this.t >= this.setup.reloadTime) this.phase = 0;
      this.t = wake;
      return true;
    }
    if (this.live.some((enemy) => enemy.alive) || wake < Infinity) {
      this.idle += ROOM_SECONDS - this.t;
      this.t = ROOM_SECONDS;
    }
    return false;
  }

  spread(target: Enemy, spread: number[], scale: number): void {
    const { radii, shared, health } = this.setup;
    radii.forEach((radius, source) => {
      const amount = spread[source] ?? 0;
      if (amount <= 0 || radius <= 0) return;
      const near = this.live.filter((enemy) => enemy.alive && enemy !== target && dist(enemy.spot, target.spot) <= radius);
      const each = shared?.[source] ? amount / Math.max(1, near.length) : amount;
      for (const enemy of near) enemy.left -= (each * scale) / health;
    });
    for (const enemy of this.live) {
      if (!enemy.alive || enemy.left > 1e-12) continue;
      this.kill(enemy, true);
      this.spreadKills++;
    }
  }

  /** Shoots the target to its death; false when the run ends first. */
  fight(target: Enemy): boolean {
    const { setup } = this;
    const scale = setup.falloff(target.distance);
    const curve = curveAt(setup.curves, this.phase, setup.cycle);
    const at = { scale: 1 / Math.max(1e-9, scale), phase: this.phase };
    const seconds = curve.timeFor(target.left / Math.max(1e-9, scale), at);
    const need = seconds === null ? null : Math.max(seconds, setup.minSeconds);
    if (need === null || this.t + need > ROOM_SECONDS + 1e-9) {
      this.t = ROOM_SECONDS;
      return false;
    }
    this.t += need;
    this.phase = Number.isFinite(setup.cycle) ? (this.phase + need) % setup.cycle : 0;
    this.kill(target, false);
    this.spread(target, curve.spreadAt(need, at), scale);
    return true;
  }

  run(): this {
    for (let going = true; going;) {
      while (this.head < this.due.length && this.due[this.head] <= this.t) {
        this.head++;
        this.spawn(this.next++);
      }
      const target = this.target();
      going = target === null ? this.wait() : this.fight(target);
    }
    return this;
  }
}

/** A fight that deals one enemy's worth of damage in `seconds` and spreads `spread` when it ends. */
const fake = (seconds: number, spread: number[], phase = 0): FightCurve => ({ phase, timeFor: (x) => x * seconds, dealtBy: (s) => s / seconds, spreadAt: () => spread });

const RADII = [3, 3, 5, 6, 9, 30];

const setups: [string, Partial<RoomSetup>, { count: number; respawn: number | null }][] = [
  ['no spread, no respawn', { curves: [fake(0.4, [])] }, { count: 100, respawn: null }],
  ['electricity, gas and blast spread, instant respawn', { curves: [fake(0.25, [60, 30, 120, 0, 0, 0])] }, { count: 100, respawn: 0 }],
  ['every source, respawn 1.5 s, 300 enemies', { curves: [fake(0.2, [40, 40, 90, 80, 120, 60])] }, { count: 300, respawn: 1.5 }],
  ['overspheres shared by the enemies in reach', { curves: [fake(0.3, [0, 0, 0, 0, 0, 500])], shared: [false, false, false, false, false, true] }, { count: 150, respawn: 0 }],
  ['range falloff and a reach of 35 m', { curves: [fake(0.3, [50, 0, 100, 0, 0, 0])], falloff: (d: number) => (d < 12 ? 1 : 0.5), reach: 35 }, { count: 200, respawn: 0.7 }],
  ['a reach of 30 m leaves enemies out of it, and the room idles until respawns', { curves: [fake(0.5, [0, 0, 150, 0, 0, 0])], reach: 30 }, { count: 400, respawn: 12 }],
  ['a magazine cycle with a reload: two curves, the phase picks', { curves: [fake(0.3, [50, 0, 0, 0, 0, 0], 0), fake(0.6, [50, 0, 0, 0, 0, 0], 2)], cycle: 4, reloadTime: 1 }, { count: 100, respawn: 0 }],
];

for (const [name, over, options] of setups) {
  void test(`the room loop does what a scan of every enemy does: ${name}`, () => {
    const setup: RoomSetup = {
      options: missionOptions({ ...options, layouts: 1 }), curves: [fake(1, [])], cycle: Infinity, reloadTime: 0, minSeconds: 0.01,
      falloff: () => 1, reach: Infinity, radii: RADII, health: 100, ...over,
    };
    for (const seed of [1, 2, 3, 9]) {
      const log: KillLog[] = [];
      const run = runLayout(setup, seed, log);
      const scan = new Scan(setup, seed).run();
      assert.ok(scan.kills.length > 20, `${name}: the setup kills enough to say something (${String(scan.kills.length)})`);
      assert.deepEqual(log, scan.kills, `${name}, seed ${String(seed)}: same kills, same order, same seconds`);
      assert.equal(run.kills, scan.kills.length);
      assert.equal(run.spreadKills, scan.spreadKills);
      assert.equal(run.idle, scan.idle);
    }
  });
}

void test('the comparison covers spread kills and idle seconds', () => {
  const base = { cycle: Infinity, reloadTime: 0, minSeconds: 0.01, falloff: () => 1, reach: Infinity, radii: RADII, health: 100 };
  const spread = runLayout({ ...base, options: missionOptions({ count: 100, respawn: 0, layouts: 1 }), curves: [fake(0.25, [60, 30, 120, 0, 0, 0])] }, 1);
  assert.ok(spread.spreadKills > 0, 'the spread kills');
  const short = runLayout({ ...base, reach: 30, options: missionOptions({ count: 400, respawn: 12, layouts: 1 }), curves: [fake(0.5, [0, 0, 150, 0, 0, 0])] }, 1);
  assert.ok(short.idle > 0 && short.outOfReach > 0, 'the room waits for respawns with enemies out of reach');
});
