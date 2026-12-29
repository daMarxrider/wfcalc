/**
 * The two questions about one fight of a slot order's run (leaf-ceiling-fights.ts), on hand-made triggers and ceilings.
 * Proof: docs/performance_research.md, appendix C, section 22. Real builds: leaf-fight-limit.test.ts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fightTooLong, type OrderFights } from '../src/engine/leaf-ceiling-fights.ts';
import { creditedPulls, fewestPulls, killSlack, type FightCeiling, type TickingStatus } from '../src/engine/run-bound.ts';
import { pullsBy } from '../src/engine/dot.ts';

/** Without a magazine and a reload it never stops, as every melee weapon does. */
const trigger = (fireRate: number, magazineSize = 1, reloadTime = 0): OrderFights['firing'] => ({ fireRate, magazineSize, reloadTime, ammo: { efficiency: 0, cost: 1, buffs: [], multipliers: [] }, spoolSeconds: 0, startPhase: 0 });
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

/**
 * Two kills of 1,083.3 health. A pull deals 379.2 once more than ten pulls of its fight are in the status window and nothing before,
 * and its Heat ticks for 10 a second until the kill. 2.4 pulls a second, a magazine of 20, a reload of 11.67 s.
 */
const HEALTH = 1083.3;
const HEAT = 10;
const two = trigger(2.4, 20, 11.67);
const directAt = (pulls: number): number => (pulls > 10.5 ? 379.2 : 0);
const heatOnly = (pulls: number): FightCeiling => against(HEALTH, directAt(pulls), [{ type: 'heat', ticks: 6, shield: 0, health: HEAT }]);
/** What a fight of `pulls` pulls at 2.4 a second has dealt after `seconds`. */
const dealt = (pulls: number, seconds: number): number => Array.from({ length: pulls }, (_, i) => directAt(i + 1) + HEAT * (seconds - i / 2.4)).reduce((sum, one) => sum + one, 0);

void test('the fight with the fewest pulls can be the long one: its Heat ticks for the whole run', () => {
  // The run fits in 20 s: 12 pulls kill in 5 s, the 8 left in the magazine kill by their Heat in 15 s, over the reload.
  assert.ok(dealt(12, 5) >= HEALTH && dealt(8, 15) >= HEALTH);
  const seconds = 20.001;
  assert.equal(fightTooLong({ firing: two, idleMost: 11.67, ceilingAt: (_, pulls) => heatOnly(pulls) }, 2, seconds), false);
  // The danger: with Heat for the mean kill only, its pulls would not be enough.
  const pulls = creditedPulls(pullsBy(two, seconds), { fireRate: 2.4, kills: 2, seconds }) / 2;
  assert.ok(fewestPulls(heatOnly(pulls).most, 1, seconds / 2) > pulls);
});

void test('the fight with the fewest pulls has the run\'s pulls over its kills, and its windows hold them all', () => {
  // A magazine of 10 in 1 s and 9 s of reload: 20 pulls in a run of 20 s, 5 for each of 4 kills, 10 in a fight of 5 s from a full magazine.
  const firing = trigger(10, 10, 9);
  const needs = (pulls: number): ReturnType<typeof order> => order(firing, against(1000, 1000 / pulls));
  assert.equal(fightTooLong(needs(4.99), 4, 20), false);
  const refused = needs(5.02);
  assert.equal(fightTooLong(refused, 4, 20), true);
  const [[seconds, pulls]] = refused.asked;
  assert.ok(seconds >= 20 + 1e-6 && seconds < 20.001 && pulls >= 5 + 1e-6 && pulls < 5.001, `asked for ${String(pulls)} pulls in ${String(seconds)} s`);
});

void test('the shortest fight has the mean seconds, the pulls of a full magazine in them, and windows that hold both', () => {
  // 4 pulls a second that never stop: 8 in the 2 s a kill has on average. One question is enough.
  const needs = (pulls: number): ReturnType<typeof order> => order(trigger(4), against(1000, 1000 / pulls));
  const fits = needs(7.99);
  assert.equal(fightTooLong(fits, 5, 10), false);
  assert.equal(fightTooLong(needs(8.02), 5, 10), true);
  assert.equal(fits.asked.length, 1);
  const [[seconds, pulls]] = fits.asked;
  assert.ok(seconds >= 2 + 1e-6 && seconds < 2.001 && pulls >= 8 + 1e-6 && pulls < 8.001, `asked for ${String(pulls)} pulls in ${String(seconds)} s`);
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
  assert.equal(asks(trigger(4, 10, 5), 72, 2, 100), 1);
  // Not the run's fight with the fewest pulls any more, but the shortest one.
  const one = order(trigger(4, 10, 5), weak, 74);
  assert.equal(fightTooLong(one, 2, 100), true);
  assert.ok(one.asked[0][0] < 50 + 2 * killSlack(50));
});
