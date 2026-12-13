/**
 * The travel plan and the movement table (#269, part H of #261). All expected seconds are worked by
 * hand from the wiki numbers in the table: sprint 7.5 m/s at 12 m/s^2 (ramp 0.625 s, 2.34375 m),
 * Slash Dash lock 20 m at 75 m/s, free dash 36 m/s for 0.87 s (31.32 m), Wrathful Advance 25 m with
 * a 1 s cooldown.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { frameStatsOf } from '../src/engine/frame-stats.ts';
import { MOVEMENT_ABILITIES, movementAbilitiesOf, sprintOnly, travelPlan, type MovementAbility } from '../src/engine/movement.ts';
import { close, defined } from './builders.ts';

const stats = (abilityRange = 1) => ({ metersPerSecond: 7.5, acceleration: 12, abilityRange });
const slashDash = defined(MOVEMENT_ABILITIES.find((ability) => ability.name === 'Slash Dash'));
const wrathful = defined(MOVEMENT_ABILITIES.find((ability) => ability.name === 'Wrathful Advance'));

void test('sprint only: 30 m is 30 / 7.5 + 7.5 / 24 = 4.3125 s; 1 m is inside the run-up, sqrt(2 / 12)', () => {
  close(travelPlan(30, stats()).seconds, 4.3125);
  close(travelPlan(1, stats()).seconds, Math.sqrt(2 / 12));
  close(sprintOnly(30, stats()), 4.3125);
  assert.deepEqual(travelPlan(30, stats()).casts, {});
});

void test('sprint only: Gauss accelerates at 20 m/s^2, so the run-up is shorter', () => {
  close(travelPlan(30, { metersPerSecond: 10.5, acceleration: 20, abilityRange: 1 }).seconds, 30 / 10.5 + 10.5 / 40);
});

void test('a distance of 0 takes no time and casts nothing', () => {
  const plan = travelPlan(0, stats(), [slashDash, wrathful]);
  assert.deepEqual([plan.seconds, plan.casts], [0, {}]);
});

void test('Slash Dash locked on: 15 m is one cast of 15 / 75 = 0.2 s', () => {
  const plan = travelPlan(15, stats(), [slashDash]);
  close(plan.seconds, 0.2);
  assert.deepEqual(plan.casts, { 'Slash Dash': 1 });
});

void test('Slash Dash lock range scales with Ability Range: 21 m is out of range at 1 and in range at 1.45 (29 m)', () => {
  // range 1: sprint 1 m to reach the 20 m lock (sqrt(2/12) s), then 20 / 75
  close(travelPlan(21, stats(1), [slashDash]).seconds, Math.sqrt(2 / 12) + 20 / 75);
  close(travelPlan(21, stats(1.45), [slashDash]).seconds, 21 / 75);
});

void test('Slash Dash free dash from afar: 60 m = dash 31.32 m in 0.87 s, sprint 8.68 m to the 20 m lock, lock dash', () => {
  const plan = travelPlan(60, stats(), [slashDash]);
  close(plan.seconds, 0.87 + 0.625 + (8.68 - 2.34375) / 7.5 + 20 / 75);
  close(plan.seconds, 2.6065, 1e-4);
  assert.deepEqual(plan.casts, { 'Slash Dash': 2 });
});

void test('Slash Dash free dash length scales with Ability Range: at 1.45 it is 45.414 m, so 50 m is a dash plus a 4.586 m lock', () => {
  const plan = travelPlan(50, stats(1.45), [slashDash]);
  close(plan.seconds, 0.87 + (50 - 36 * 1.45 * 0.87) / 75);
  assert.deepEqual(plan.casts, { 'Slash Dash': 2 });
});

void test('no waste: 25 m is shorter than the free dash (it would overshoot), so sprint 5 m then lock; one cast', () => {
  const plan = travelPlan(25, stats(), [slashDash]);
  close(plan.seconds, 0.625 + (5 - 2.34375) / 7.5 + 20 / 75);
  assert.deepEqual(plan.casts, { 'Slash Dash': 1 });
});

void test('Wrathful Advance: 60 m = hop 25, sprint 1 s through the cooldown, hop 25, walk the last 4.84375 m', () => {
  const plan = travelPlan(60, stats(), [wrathful]);
  // after the first hop 35 m left; 1 s from standstill covers 2.34375 + 0.375 x 7.5 = 5.15625 m; second hop leaves 4.84375 m
  close(plan.seconds, 1 + 0.625 + (4.84375 - 2.34375) / 7.5);
  assert.deepEqual(plan.casts, { 'Wrathful Advance': 2 });
  assert.deepEqual(Object.keys(plan.cooldowns), ['Wrathful Advance']);
});

void test('Wrathful Advance: the teleport reaches the target at once when it is within 25 m x Ability Range', () => {
  close(travelPlan(25, stats(), [wrathful]).seconds, 0);
  assert.ok(travelPlan(26, stats(), [wrathful]).seconds > 0);
  close(travelPlan(30, stats(1.25), [wrathful]).seconds, 0);
});

void test('Wrathful Advance on cooldown at the start: the cooldown state decides when the first hop happens', () => {
  // 0.5 s left: walk 1.5 m, hop (33.5 m left), walk 1 s from standstill (5.15625 m), hop (3.34375 m left), walk it
  const plan = travelPlan(60, stats(), [wrathful], { 'Wrathful Advance': 0.5 });
  close(plan.seconds, 1.5 + 0.625 + (3.34375 - 2.34375) / 7.5);
  assert.equal(plan.casts['Wrathful Advance'], 2);
  const ready = travelPlan(60, stats(), [wrathful], {});
  assert.ok(plan.seconds > ready.seconds + 0.25);
});

void test('a cooldown that outlasts the trip is never waited for and no cast is made', () => {
  const plan = travelPlan(10, stats(), [wrathful], { 'Wrathful Advance': 50 });
  close(plan.seconds, 10 / 7.5 + 0.3125);
  assert.deepEqual(plan.casts, {});
  close(defined(plan.cooldowns['Wrathful Advance']), 50 - plan.seconds);
});

void test('a frame without an entry gets the sprint-only plan; Volt has none of the table', () => {
  const snap = loadSnapshot();
  const volt = defined(snap.warframes.Volt);
  assert.deepEqual(movementAbilitiesOf(volt.abilities), []);
  close(travelPlan(60, stats(), movementAbilitiesOf(volt.abilities)).seconds, sprintOnly(60, stats()));
});

void test('the table names abilities the snapshot gives to Excalibur and Kullervo, and nothing else', () => {
  const snap = loadSnapshot();
  assert.deepEqual(movementAbilitiesOf(defined(snap.warframes.Excalibur).abilities).map((ability) => ability.name), ['Slash Dash']);
  assert.deepEqual(movementAbilitiesOf(defined(snap.warframes.Kullervo).abilities).map((ability) => ability.name), ['Wrathful Advance']);
  for (const ability of MOVEMENT_ABILITIES) {
    assert.ok(Object.values(snap.warframes).some((frame) => frame.abilities.includes(ability.name)), ability.name);
  }
});

void test('frame stats feed the plan: Excalibur with Stretch has range 1.45 and a 29 m lock', () => {
  const frame = defined(frameStatsOf(loadSnapshot(), { frame: 'Excalibur', frameMods: ['Stretch'], mods: [] }));
  close(frame.abilityRange, 1.45);
  close(travelPlan(21, frame, [slashDash]).seconds, 21 / 75);
});

void test('no waste: a dash slower than walking its own length is never cast (4 m in 1 s; walking 4 m takes 0.846 s)', () => {
  const crawl: MovementAbility = { name: 'Crawl', energyCost: 1, cooldown: 0, dash: { speed: 4, seconds: 1 } };
  const plan = travelPlan(20, stats(), [crawl]);
  assert.deepEqual(plan.casts, {});
  close(plan.seconds, sprintOnly(20, stats()));
});

void test('a new table entry works without code: a 10 m teleport with no cooldown', () => {
  const blink: MovementAbility = { name: 'Blink', energyCost: 10, cooldown: 0, teleport: { range: 10 } };
  const plan = travelPlan(35, stats(), [blink]);
  assert.equal(plan.casts.Blink, 4);
  close(plan.seconds, 0);
});
