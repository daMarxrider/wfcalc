/**
 * The travel plan and the movement table (#269, part H of #261). All expected seconds are worked by
 * hand from the wiki numbers in the table: sprint 7.5 m/s at 12 m/s^2 (ramp 0.625 s, 2.34375 m),
 * Slash Dash lock 20 m at 75 m/s, free dash 36 m/s for up to 0.87 s (31.32 m, can be cut short by a
 * roll), Wrathful Advance 25 m with a 1 s cooldown. The search is also checked against an
 * independent brute force in tests/movement-brute.test.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { frameStatsOf } from '../src/engine/frame-stats.ts';
import { MOVEMENT_ABILITIES, cooldownsAfter, movementAbilitiesOf, sprintOnly, travelPlan, type MovementAbility } from '../src/engine/movement.ts';
import { close, defined } from './builders.ts';

const stats = (abilityRange = 1) => ({ metersPerSecond: 7.5, acceleration: 12, abilityRange });
const slashDash = defined(MOVEMENT_ABILITIES.find((ability) => ability.name === 'Slash Dash'));
const wrathful = defined(MOVEMENT_ABILITIES.find((ability) => ability.name === 'Wrathful Advance'));
const W = 'Wrathful Advance';
/** Seconds to walk `metres` from a standstill, worked by hand: the 2.34375 m run-up takes 0.625 s. */
const walk = (metres: number) => (metres <= 2.34375 ? Math.sqrt(metres / 6) : 0.625 + (metres - 2.34375) / 7.5);

// ------------------------------------------------------------------ sprint

void test('sprint only: 30 m is 30 / 7.5 + 7.5 / 24 = 4.3125 s; 1 m is inside the run-up, sqrt(2 / 12)', () => {
  close(travelPlan(30, stats()).seconds, 4.3125);
  close(travelPlan(1, stats()).seconds, Math.sqrt(2 / 12));
  close(sprintOnly(30, stats()), 4.3125);
  assert.deepEqual(travelPlan(30, stats()).casts, {});
});

void test('sprint only: Gauss accelerates at 20 m/s^2, so the run-up is shorter', () => {
  close(travelPlan(30, { metersPerSecond: 10.5, acceleration: 20, abilityRange: 1 }).seconds, 30 / 10.5 + 10.5 / 40);
});

void test('a distance of 0, or a negative one, takes no time and casts nothing', () => {
  for (const distance of [0, -5]) {
    const plan = travelPlan(distance, stats(), [slashDash, wrathful]);
    assert.deepEqual([plan.seconds, plan.casts], [0, {}]);
  }
});

void test('NaN and infinite distances throw, so a bad number cannot become a travel time', () => {
  for (const distance of [Number.NaN, Infinity, -Infinity]) assert.throws(() => travelPlan(distance, stats(), [slashDash]), /distance/);
  assert.throws(() => travelPlan(10, { ...stats(), metersPerSecond: 0 }), /metersPerSecond/);
  assert.throws(() => travelPlan(10, stats(), [], { stopWithin: Number.NaN }), /stopWithin/);
});

// ------------------------------------------------------------------ Slash Dash

void test('Slash Dash locked on: 15 m is one cast of 15 / 75 = 0.2 s', () => {
  const plan = travelPlan(15, stats(), [slashDash]);
  close(plan.seconds, 0.2);
  assert.deepEqual(plan.casts, { 'Slash Dash': 1 });
});

void test('Slash Dash lock range scales with Ability Range: 21 m needs a 1 m dash first at Range 1, locks at once at 1.45 (29 m)', () => {
  const near = travelPlan(21, stats(1), [slashDash]);
  close(near.seconds, 1 / 36 + 20 / 75);
  assert.deepEqual(near.casts, { 'Slash Dash': 2 });
  close(travelPlan(21, stats(1.45), [slashDash]).seconds, 21 / 75);
});

void test('Slash Dash with Stretch (Range 1.45): 40 m is an 11 m dash at 52.2 m/s, then the 29 m lock', () => {
  close(travelPlan(40, stats(1.45), [slashDash]).seconds, 11 / 52.2 + 29 / 75);
});

void test('Slash Dash from afar: 60 m = a full dash (31.32 m), a 8.68 m dash to the 20 m lock, then the lock: 40 / 36 + 20 / 75', () => {
  const plan = travelPlan(60, stats(), [slashDash]);
  close(plan.seconds, 40 / 36 + 20 / 75);
  assert.deepEqual(plan.casts, { 'Slash Dash': 3 });
});

void test('Slash Dash free dash length scales with Ability Range: at 1.45 it is 52.2 m/s, so 50 m is a 21 m dash plus the 29 m lock', () => {
  const plan = travelPlan(50, stats(1.45), [slashDash]);
  close(plan.seconds, 21 / 52.2 + 29 / 75);
  assert.deepEqual(plan.casts, { 'Slash Dash': 2 });
});

void test('the free dash can be cut short by a roll: just short of its length there is no jump in the travel time', () => {
  // The old rule (a dash may not overshoot) gave 2.086 s at 31.30 m and 0.870 s at 31.32 m.
  close(travelPlan(31.3, stats(), [slashDash]).seconds, 11.3 / 36 + 20 / 75);
  close(travelPlan(31.32, stats(), [slashDash]).seconds, 11.32 / 36 + 20 / 75);
  close(travelPlan(45, stats(1), [slashDash]).seconds, 25 / 36 + 20 / 75);
  close(travelPlan(45, stats(1.45), [slashDash]).seconds, 16 / 52.2 + 29 / 75);
  close(travelPlan(32, stats(1), [slashDash]).seconds, 12 / 36 + 20 / 75);
  close(travelPlan(32, stats(1.1), [slashDash]).seconds, 10 / 39.6 + 22 / 75);
});

void test('travel time never falls with distance and never rises with Ability Range, 0 to 80 m in 0.5 m steps', () => {
  for (const abilities of [[slashDash], [wrathful], [slashDash, wrathful]]) {
    const ranges = [1, 1.1, 1.45];
    const last: number[] = ranges.map(() => 0);
    for (let metres = 0; metres <= 80; metres += 0.5) {
      const times = ranges.map((range) => travelPlan(metres, stats(range), abilities).seconds);
      times.forEach((seconds, index) => {
        assert.ok(seconds >= last[index] - 1e-9, `${String(metres)} m at range ${String(ranges[index])} got faster with distance`);
        last[index] = seconds;
      });
      assert.ok(times[1] <= times[0] + 1e-9, `${String(metres)} m: range 1.1 slower than 1`);
      assert.ok(times[2] <= times[1] + 1e-9, `${String(metres)} m: range 1.45 slower than 1.1`);
    }
  }
});

// ------------------------------------------------------------------ Wrathful Advance

void test('Wrathful Advance: 60 m = hop 25 at once, sprint 10 m until the target is within 25 m, hop to it (1.6458 s, 2 casts)', () => {
  const plan = travelPlan(60, stats(), [wrathful]);
  // 35 m left after the first hop; the second hop waits until 10 m are walked (0.625 s + 7.65625 / 7.5), past the 1 s cooldown.
  close(plan.seconds, walk(10));
  close(plan.seconds, 0.625 + 7.65625 / 7.5);
  assert.deepEqual(plan.casts, { [W]: 2 });
  assert.ok(plan.seconds < 1.9583, 'beats the greedy "hop the moment the cooldown ends" plan');
});

void test('Wrathful Advance: the teleport reaches the target at once when it is within 25 m x Ability Range', () => {
  close(travelPlan(25, stats(), [wrathful]).seconds, 0);
  close(travelPlan(30, stats(1.25), [wrathful]).seconds, 0);
  close(travelPlan(26, stats(), [wrathful]).seconds, walk(1));
});

void test('Wrathful Advance on cooldown at the start: 0.5 s left, 60 m = walk 0.5 s, hop, walk 8.5 m, hop to the target', () => {
  // The first hop at 0.5 s leaves 33.5 m; the second waits until 8.5 m more are walked: 0.5 + walk(8.5).
  const plan = travelPlan(60, stats(), [wrathful], { cooldowns: { [W]: 0.5 } });
  close(plan.seconds, 0.5 + walk(8.5));
  assert.equal(plan.casts[W], 2);
});

void test('Wrathful Advance, 40 m with 1 s of cooldown left: hop at 1 s (34.84 m left, hop 25), the next hop is ready at 2 s with the target 9.84 m away: 2 s', () => {
  const plan = travelPlan(40, stats(), [wrathful], { cooldowns: { [W]: 1 } });
  close(plan.seconds, 2);
  assert.deepEqual(plan.casts, { [W]: 2 });
});

void test('Wrathful Advance, 40 m with 1.5 s of cooldown left: walking 15 m (2.3125 s) beats hopping at 1.5 s and again at 2.5 s', () => {
  const plan = travelPlan(40, stats(), [wrathful], { cooldowns: { [W]: 1.5 } });
  close(plan.seconds, walk(15));
  assert.deepEqual(plan.casts, { [W]: 1 });
});

void test('a cooldown that outlasts the trip is never waited for, and is reported as what is left', () => {
  const plan = travelPlan(10, stats(), [wrathful], { cooldowns: { [W]: 50 } });
  close(plan.seconds, 10 / 7.5 + 0.3125);
  assert.deepEqual(plan.casts, {});
  close(defined(plan.cooldowns[W]), 50 - plan.seconds);
});

void test('a negative cooldown counts as ready', () => {
  const negative = travelPlan(60, stats(), [wrathful], { cooldowns: { [W]: -5 } });
  const ready = travelPlan(60, stats(), [wrathful]);
  close(negative.seconds, ready.seconds);
  assert.deepEqual(negative.casts, ready.casts);
});

void test('the cooldown left after a hop is reported: 1 s after the last cast', () => {
  // 60 m: hops at 0 and at 1.6458 s (the last one ends the trip), so a full second of cooldown is left on arrival.
  const plan = travelPlan(60, stats(), [wrathful]);
  assert.deepEqual(Object.keys(plan.cooldowns), [W]);
  close(defined(plan.cooldowns[W]), 1);
});

// ------------------------------------------------------------------ two abilities, a lock on cooldown, stop distance

void test('both abilities: 60 m = hop 25 (0 s), dash 15 m, lock 20 m: 15 / 36 + 20 / 75 with 1 + 2 casts', () => {
  const plan = travelPlan(60, stats(), [slashDash, wrathful]);
  close(plan.seconds, 15 / 36 + 20 / 75);
  assert.deepEqual(plan.casts, { 'Slash Dash': 2, [W]: 1 });
});

void test('a lock-only ability on cooldown with the target already in range is cast when it is ready: 0.1 s + 14.94 / 75', () => {
  const striker: MovementAbility = { name: 'Striker', energyCost: 25, cooldown: 3, lock: { range: 20, speed: 75 } };
  const plan = travelPlan(15, stats(), [striker], { cooldowns: { Striker: 0.1 } });
  // 0.1 s of sprinting covers 0.5 x 12 x 0.01 = 0.06 m
  close(plan.seconds, 0.1 + 14.94 / 75);
  assert.deepEqual(plan.casts, { Striker: 1 });
  close(defined(plan.cooldowns.Striker), 0.1 + 3 - plan.seconds);
});

void test('a lock-only ability is cast the moment the target is within 20 m x Ability Range: walk 1 m at Range 1.45 (29 m), 10 m at Range 1', () => {
  const striker: MovementAbility = { name: 'Striker', energyCost: 25, cooldown: 0, lock: { range: 20, speed: 75 } };
  close(travelPlan(30, stats(1.45), [striker]).seconds, walk(1) + 29 / 75);
  close(travelPlan(30, stats(1), [striker]).seconds, walk(10) + 20 / 75);
});

void test('a lock-only ability with a stop distance: the lock is measured to the enemy, so a 30 m target with stopWithin 4 is locked from 20 m (walk 10 m, dash 16 m)', () => {
  const striker: MovementAbility = { name: 'Striker', energyCost: 25, cooldown: 0, lock: { range: 20, speed: 75 } };
  const plan = travelPlan(30, stats(), [striker], { stopWithin: 4 });
  close(plan.seconds, walk(10) + 16 / 75);
  assert.deepEqual(plan.casts, { Striker: 1 });
});

void test('at Range 3 the free dash (108 m/s) is faster than the lock (75 m/s), and a 10 m target is a cut dash of 10 / 108 s', () => {
  const plan = travelPlan(10, stats(3), [slashDash]);
  close(plan.seconds, 10 / 108);
  assert.deepEqual(plan.casts, { 'Slash Dash': 1 });
});

void test('stopWithin: a target 24 m away with a 4 m engage is outside a 20 m lock; the dash goes to the stop point only', () => {
  // Out of range: dash 4 m (to bring the enemy to 20 m), then lock the remaining 16 m.
  const plan = travelPlan(24, stats(), [slashDash], { stopWithin: 4 });
  close(plan.seconds, 4 / 36 + 16 / 75);
  assert.deepEqual(plan.casts, { 'Slash Dash': 2 });
  // In range at 20 m: one lock over the 16 m to the stop point.
  close(travelPlan(20, stats(), [slashDash], { stopWithin: 4 }).seconds, 16 / 75);
  // Already inside the engage distance: nothing to do.
  assert.equal(travelPlan(4, stats(), [slashDash], { stopWithin: 4 }).seconds, 0);
});

void test('stopWithin shortens a sprint to the stop point', () => {
  close(travelPlan(30, stats(), [], { stopWithin: 10 }).seconds, walk(20));
});

void test('a long trip with both abilities finishes and is no slower than either ability alone', () => {
  const both = travelPlan(300, stats(), [slashDash, wrathful]).seconds;
  assert.ok(both <= travelPlan(300, stats(), [slashDash]).seconds + 1e-9);
  assert.ok(both <= travelPlan(300, stats(), [wrathful]).seconds + 1e-9);
  assert.ok(both < sprintOnly(300, stats()) / 3);
});

// ------------------------------------------------------------------ no waste, table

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

void test('a frame without an entry gets the sprint-only plan; Volt has none of the table', () => {
  const snap = loadSnapshot();
  const volt = defined(snap.warframes.Volt);
  assert.deepEqual(movementAbilitiesOf(volt.abilities), []);
  close(travelPlan(60, stats(), movementAbilitiesOf(volt.abilities)).seconds, sprintOnly(60, stats()));
});

void test('the table names abilities the snapshot gives to Excalibur, Prime and Umbra (Slash Dash) and Kullervo (Wrathful Advance)', () => {
  const snap = loadSnapshot();
  for (const frame of ['Excalibur', 'Excalibur Prime', 'Excalibur Umbra']) {
    assert.deepEqual(movementAbilitiesOf(defined(snap.warframes[frame], frame).abilities).map((ability) => ability.name), ['Slash Dash'], frame);
  }
  assert.deepEqual(movementAbilitiesOf(defined(snap.warframes.Kullervo).abilities).map((ability) => ability.name), [W]);
  for (const ability of MOVEMENT_ABILITIES) {
    assert.ok(Object.values(snap.warframes).some((frame) => frame.abilities.includes(ability.name)), ability.name);
  }
});

void test('frame stats feed the plan: Excalibur with Stretch has range 1.45 and a 29 m lock', () => {
  const frame = defined(frameStatsOf(loadSnapshot(), { frame: 'Excalibur', frameMods: ['Stretch'], mods: [] }));
  close(frame.abilityRange, 1.45);
  close(travelPlan(21, frame, [slashDash]).seconds, 21 / 75);
});

// ------------------------------------------------------------------ carrying cooldowns between trips

void test('cooldownsAfter subtracts the time that passed and drops what is done', () => {
  const left = cooldownsAfter({ [W]: 1, Other: 0.4 }, 0.4);
  close(defined(left[W]), 0.6);
  assert.deepEqual(Object.keys(left), [W]);
  assert.deepEqual(cooldownsAfter({ [W]: 1 }, 5), {});
  assert.throws(() => cooldownsAfter({ [W]: 1 }, -1), /seconds/);
});

void test('carried cooldowns change the next trip: a hop 0.3 s ago is still cooling, 2 s ago it is ready', () => {
  const first = travelPlan(60, stats(), [wrathful]);
  const soon = travelPlan(60, stats(), [wrathful], { cooldowns: cooldownsAfter({ [W]: 1 }, 0.3) });
  const late = travelPlan(60, stats(), [wrathful], { cooldowns: cooldownsAfter({ [W]: 1 }, 2) });
  close(late.seconds, first.seconds);
  assert.ok(soon.seconds > first.seconds + 0.05);
});
