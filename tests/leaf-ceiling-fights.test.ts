/**
 * The question about the shortest fight of a slot order's run (leaf-ceiling-fights.ts), on hand-made triggers and ceilings.
 * Proof: docs/performance_research.md, appendix C, section 22. Real builds: leaf-fight-limit.test.ts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fightTooLong, type OrderFights } from '../src/engine/leaf-ceiling-fights.ts';
import type { FightCeiling, TickingStatus } from '../src/engine/run-bound.ts';

/** Without a magazine and a reload it never stops, as every melee weapon does. */
const trigger = (fireRate: number, magazineSize = 1, reloadTime = 0): OrderFights['firing'] => ({ fireRate, magazineSize, reloadTime, ammo: { perShot: 1, efficiency: 0, cost: 1, buffs: [], multipliers: [] }, spoolSeconds: 0, startPhase: 0 });
/** An enemy with health only, hit for `direct` a pull. */
const against = (health: number, direct: number, ticking: TickingStatus[] = []): FightCeiling => {
  const heat = ticking.find(({ type }) => type === 'heat')?.health ?? 0;
  const dot = { shield: 0, health: ticking.reduce((sum, status) => sum + (status.type === 'heat' ? 0 : status.ticks * status.health), 0) };
  return { most: { pools: { overguard: 0, shield: 0, health }, direct: { overguard: 0, shield: 0, health: direct, bypass: 0 }, dot, heatPerSecond: { shield: 0, health: heat }, heatSeconds: 6 }, ticking };
};
/** An order whose ceiling is always the same, and what it was asked for. */
function order(firing: OrderFights['firing'], ceiling: FightCeiling, idleMost = firing.reloadTime): OrderFights & { asked: number[][] } {
  const asked: number[][] = [];
  return { firing, idleMost, asked, ceilingAt: (seconds, pulls) => { asked.push([seconds, pulls]); return ceiling; } };
}

void test('the shortest fight has the mean seconds, the pulls of a full magazine in them, and windows that hold both', () => {
  // 4 pulls a second that never stop: 8 in the 2 s a kill has on average.
  const needs = (pulls: number): ReturnType<typeof order> => order(trigger(4), against(1000, 1000 / pulls));
  const fits = needs(7.99);
  assert.equal(fightTooLong(fits, 5, 10), false);
  assert.equal(fightTooLong(needs(8.02), 5, 10), true);
  assert.equal(fits.asked.length, 1);
  const [[seconds, pulls]] = fits.asked;
  assert.ok(seconds >= 2 + 1e-6 && seconds < 2.001 && pulls >= 8 + 1e-6 && pulls < 8.001, `asked for ${String(pulls)} pulls in ${String(seconds)} s`);
});

void test('a magazine that runs out holds fewer pulls: those of a full one first', () => {
  // 10 pulls in 1 s, then 9 s of reload: 10 in the 5 s a kill has on average.
  const says = (pulls: number): boolean => fightTooLong(order(trigger(10, 10, 9), against(1000, 1000 / pulls)), 4, 20);
  assert.equal(says(9.99), false);
  assert.equal(says(10.02), true);
});

// 4 pulls a second that never stop, a kill every 2 s: the tick-seconds up to t are 2 x t^2. Each status ticks for 1 a pull and second.
for (const [type, ticks, most] of [
  // Read at each grid step's middle, from 1 s on: [1, 1.5], [1.5, 1.75] and [1.75, 2] (damage.ts), 4 pulls a second at 1.25, 1.625 and 1.875 s.
  ['heat', 6, 4 * (0.5 * 1.25 + 0.25 * 1.625 + 0.25 * 1.875)],
  ['slash', 6, 2], ['toxin', 6, 2],
  // One hit 1.5 s after the shot, booked over a quarter of a second at four times its size.
  ['blast', 1, 4 * 2 * 0.5 ** 2], ['electricity', 6, 8], ['gas', 6, 8],
] as const) {
  void test(`the ticks that land inside the shortest fight count, and no fewer: ${type}`, () => {
    const says = (health: number): boolean => fightTooLong(order(trigger(4), against(health, 0, [{ type, ticks, shield: 0, health: 1 }])), 2, 4);
    // Up to 0.1% of the health may be left at the kill.
    assert.equal(says(most), false);
    // Heat is read up to half a step ahead of its time.
    assert.equal(says(most * (type === 'heat' ? 1.3 : 1.01)), true);
  });
}

void test('a fight that may leave its time grid is not asked about, the silence between two magazines included', () => {
  const weak = against(1e9, 1);
  const asks = (firing: OrderFights['firing'], idleMost: number, kills: number, seconds: number): number => {
    const one = order(firing, weak, idleMost);
    fightTooLong(one, kills, seconds);
    return one.asked.length;
  };
  // 173 s: a run of 100 s, 50 s a kill, and the reload.
  assert.equal(asks(trigger(4), 122, 2, 100), 1);
  assert.equal(asks(trigger(4), 124, 2, 100), 0);
});
