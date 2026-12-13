/**
 * The travel plan's tie rule, its search cap, its input checks, and the cases where it is known
 * not to be optimal (#269). Optimality is only claimed for Wrathful Advance alone and Slash Dash
 * alone (tests/movement-brute.test.ts); the two gap tests below pin today's values as UPPER
 * BOUNDS. If a later solver (#275) beats them, update these numbers: the game logic did not change,
 * the plan got better.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MOVEMENT_ABILITIES, sprintOnly, travelPlan, type MovementAbility } from '../src/engine/movement.ts';
import { close } from './builders.ts';

const stats = (abilityRange = 1) => ({ metersPerSecond: 7.5, acceleration: 12, abilityRange });
/** Seconds to walk `metres` from a standstill, worked by hand (run-up 2.34375 m in 0.625 s). */
const walk = (metres: number) => (metres <= 2.34375 ? Math.sqrt(metres / 6) : 0.625 + (metres - 2.34375) / 7.5);

// ------------------------------------------------------------------ ties

const hopA: MovementAbility = { name: 'A', energyCost: 1, cooldown: 0, teleport: { range: 10 } };
const hopB: MovementAbility = { name: 'B', energyCost: 1, cooldown: 0, teleport: { range: 20 } };

void test('ties in time go to the plan with fewer casts, whatever the table order: 20 m with 10 m and 20 m teleports is one 20 m cast', () => {
  for (const abilities of [[hopA, hopB], [hopB, hopA]]) {
    const plan = travelPlan(20, stats(), abilities);
    assert.equal(plan.seconds, 0);
    assert.deepEqual(plan.casts, { B: 1 });
  }
});

void test('a tie across three teleports: 30 m with 10, 20 and 30 m hops is the single 30 m cast in any order', () => {
  const hopC: MovementAbility = { name: 'C', energyCost: 1, cooldown: 0, teleport: { range: 30 } };
  for (const abilities of [[hopA, hopB, hopC], [hopC, hopB, hopA], [hopB, hopA, hopC]]) {
    assert.deepEqual(travelPlan(30, stats(), abilities).casts, { C: 1 });
  }
});

// ------------------------------------------------------------------ known gaps (upper bounds)

void test('KNOWN GAP A: a dash with a cooldown (30 m/s, 0.5 s, cooldown 2 s) over 40 m: the plan is 2.927 s, an upper bound; dash, walk 10 m, dash is 2.6458 s', () => {
  const lunge: MovementAbility = { name: 'Lunge', energyCost: 1, cooldown: 2, dash: { speed: 30, seconds: 0.5 } };
  const plan = travelPlan(40, stats(), [lunge]);
  const byHand = 0.5 + walk(10) + 0.5;
  close(byHand, 2.645833, 1e-6);
  assert.ok(byHand < plan.seconds - 0.2, 'a hand-made plan beats the search: the gap is still open');
  close(plan.seconds, 2.92696, 1e-4);
});

void test('KNOWN GAP B: [Slash Dash, Wrathful Advance] over 150 m: the plan is 2.1621 s, an upper bound; dashes cut to land hops at 1 s and 2 s are 2.04 s', () => {
  // hop 25 at 0, dash 36 m until 1 s, hop at 1 s, dash 36 m until 2 s, hop at 2 s: 25 + 36 + 25 + 36 + 25 = 147 m, the last 3 m locked on at 75 m/s.
  const byHand = 2 + 3 / 75;
  close(byHand, 2.04);
  const plan = travelPlan(150, stats(), [...MOVEMENT_ABILITIES]);
  assert.ok(byHand < plan.seconds - 0.1, 'a hand-made plan beats the search: the gap is still open');
  close(plan.seconds, 2.162096, 1e-5);
});

// ------------------------------------------------------------------ the search cap

void test('the search is capped by node count: 300 m with both abilities at Range 0.34 returns a plan no slower than sprinting, with a usable time', () => {
  const plan = travelPlan(300, stats(0.34), [...MOVEMENT_ABILITIES]);
  assert.ok(plan.seconds <= sprintOnly(300, stats(0.34)));
  assert.ok(plan.seconds < sprintOnly(300, stats(0.34)) / 2);
  // The value the capped search settles on (an upper bound; an uncapped search took 20 s to find a better one). Pinning it
  // is what ties the test to the cap: a cap raised far enough to take seconds gives a different number.
  close(plan.seconds, 18.646925, 1e-6);
  assert.deepEqual(plan, travelPlan(300, stats(0.34), [...MOVEMENT_ABILITIES]), 'the same input gives the same plan (the cap is by count, not by clock)');
});

// ------------------------------------------------------------------ input checks

void test('abilityRange must be a finite number from 0: NaN, negative and infinite throw', () => {
  for (const abilityRange of [Number.NaN, -1, Infinity]) assert.throws(() => travelPlan(10, stats(abilityRange), [...MOVEMENT_ABILITIES]), /abilityRange/);
});

void test('abilityRange 0 turns every ability to nothing: the plan is the sprint-only time, with no casts', () => {
  const plan = travelPlan(60, stats(0), [...MOVEMENT_ABILITIES]);
  close(plan.seconds, sprintOnly(60, stats(0)));
  assert.deepEqual(plan.casts, {});
});
