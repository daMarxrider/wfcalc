/**
 * The question about the shortest fight of a slot order's run (leaf-ceiling-fights.ts), on hand-made triggers and ceilings.
 * Proof: docs/performance_research.md, appendix C, section 22. Real builds: leaf-fight-limit.test.ts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fightTooLong, type OrderFights } from '../src/engine/leaf-ceiling-fights.ts';
import { fewestPullsTooLong } from '../src/engine/leaf-ceiling-fights.ts';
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

void test('a trigger that stops: the fight with the fewest pulls has the mean of the pulls the run fires', () => {
  // 4 pulls in 1 s, then 3 s of reload: 6 in 4.5 s, so one of the two fights has at most 3. The shortest one has 2.25 s and may have all 4.
  const asked = (health: number): ReturnType<typeof order> => order(trigger(4, 4, 3), against(health, 100));
  const tooMuch = asked(350);
  assert.equal(fewestPullsTooLong(tooMuch, 2, 4.5), true);
  assert.equal(fightTooLong(asked(350), 2, 4.5), false);
  assert.equal(fewestPullsTooLong(asked(290), 2, 4.5), false);
  // It may be as long as the run, and it has those pulls: both with a little more for the kill's own rounding, 2.25e-6 s. That is
  // 9e-6 pulls credited to each kill, and as many again fired by its last step.
  const [[seconds, pulls]] = tooMuch.asked;
  assert.ok(seconds >= 4.5 + 1e-6 && seconds < 4.501 && pulls >= 3 + 1.7e-5 && pulls < 3.001, `asked for ${String(pulls)} pulls in ${String(seconds)} s`);
});

void test('the fight with the fewest pulls: 5 a kill where the shortest one may have a magazine of 10', () => {
  // The trigger of "a magazine that runs out holds fewer pulls": 20 pulls in 20 s for 4 kills.
  const needs = (pulls: number): ReturnType<typeof order> => order(trigger(10, 10, 9), against(1000, 1000 / pulls));
  assert.equal(fewestPullsTooLong(needs(9.99), 4, 20), true);
  assert.equal(fightTooLong(needs(9.99), 4, 20), false);
  assert.equal(fewestPullsTooLong(needs(5.02), 4, 20), true);
  assert.equal(fewestPullsTooLong(needs(4.99), 4, 20), false);
});

void test('the fight with the fewest pulls has the Heat of the whole run: it need not be a short one', () => {
  // Two kills of 1,058 health. 2.4 pulls a second, 20 in the magazine, a reload of 11.67 s. Past ten pulls of its fight in the status window a pull
  // deals 379.2, before that nothing, and its Heat ticks for 10 a second until the kill. The run takes 20 s:
  // - 12 pulls in 5 s: two deal 379.2, and the Heat 10 x 2.4 x 5^2 / 2 = 300, together 1,058.4;
  // - the 8 left, all within 3.33 s, then the reload up to 15 s: 10 x 8 x (15 - 3.33 / 2) = 1,066.7 of Heat.
  const run: OrderFights = {
    firing: trigger(2.4, 20, 11.67), idleMost: 11.67,
    ceilingAt: (_, pulls) => against(1058, pulls > 10.5 ? 379.2 : 0, [{ type: 'heat', ticks: 6, shield: 0, health: 10 }]),
  };
  // With Heat for the mean of 10 s a kill the ten pulls would deal 1,000, and the run would be given up.
  assert.equal(fewestPullsTooLong(run, 2, 20.001), false);
  // The question does say no: at 10 s the run has 20 pulls as well, but ten pulls tick for 10 s at most.
  assert.equal(fewestPullsTooLong(run, 2, 10), true);
});

void test('a trigger that never stops, or a run that may leave the time grid, is not asked about its fewest pulls', () => {
  const asks = (firing: OrderFights['firing'], idleMost: number, seconds: number): number => {
    const one = order(firing, against(1e9, 1), idleMost);
    assert.equal(fewestPullsTooLong(one, 2, seconds), one.asked.length > 0);
    return one.asked.length;
  };
  assert.equal(asks(trigger(4), 0, 20), 0);
  // Its first magazine lasts longer than the run.
  assert.equal(asks(trigger(4, 100, 3), 3, 20), 0);
  assert.equal(asks(trigger(4, 40, 3), 3, 20), 1);
  // 173 s, the reload included: the whole run and not the mean, for this fight may last that long.
  assert.equal(asks(trigger(4, 40, 3), 72, 100), 1);
  assert.equal(asks(trigger(4, 40, 3), 74, 100), 0);
});
