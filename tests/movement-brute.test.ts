/**
 * The travel plan against an independent brute force (#269). The reference tries every cast time
 * on a fixed grid (and every dash length on a grid) and simulates the walk with plain kinematics,
 * sharing no code with src/engine/movement.ts. The plan searches a superset of those choices, so
 * it must never be slower than the grid optimum, and it may be faster only by what the grid
 * rounds off: a cast time moves the arrival by at most the same amount, so by at most one step.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MOVEMENT_ABILITIES, travelPlan } from '../src/engine/movement.ts';
import { defined } from './builders.ts';

const TOP = 7.5;
const ACC = 12;
const stats = (abilityRange = 1) => ({ metersPerSecond: TOP, acceleration: ACC, abilityRange });

/** Seconds and metres of a sprint from a standstill, by closed forms written out again here. */
const metresIn = (t: number): number => (t <= TOP / ACC ? 0.5 * ACC * t * t : (TOP * TOP) / (2 * ACC) + TOP * (t - TOP / ACC));
const timeFor = (m: number): number => (m <= (TOP * TOP) / (2 * ACC) ? Math.sqrt((2 * m) / ACC) : TOP / ACC + (m - (TOP * TOP) / (2 * ACC)) / TOP);

/** Wrathful Advance: up to three hops of 25 m x range at grid times, at least 1 s apart, the first no earlier than `cooldown`. */
function bruteWrathful(distance: number, range: number, cooldown: number, step: number): number {
  const hop = 25 * range;
  let best = timeFor(distance);
  const times: number[] = [];
  for (let t = cooldown; t <= 6; t += step) times.push(Math.round(t / step) * step);
  const run = (left: number, last: number, readyAt: number, depth: number): void => {
    if (depth === 3) return;
    for (const t of times) {
      if (t < readyAt - 1e-9 || t < last) continue;
      const rest = left - metresIn(t - last);
      if (rest <= 0) continue;
      const after = rest - hop;
      if (after <= 0) best = Math.min(best, t);
      else {
        best = Math.min(best, t + timeFor(after));
        run(after, t, t + 1, depth + 1);
      }
    }
  };
  run(distance, 0, cooldown, 0);
  return best;
}

/** From a standstill `left` m away: walk it, or walk for a grid time until within `lock` m and lock on at 75 m/s. */
function lockOrWalk(left: number, lock: number, step: number): number {
  let best = timeFor(left);
  for (let wait = 0; wait <= 4; wait += step) {
    const rest = left - metresIn(wait);
    if (rest > 0 && rest <= lock) best = Math.min(best, wait + rest / 75);
  }
  return best;
}

/** Slash Dash: two dashes of any length on a grid, then a wait on a grid and a lock if in range, or a walk. */
function bruteSlash(distance: number, range: number, step: number): number {
  const speed = 36 * range;
  const full = speed * 0.87;
  const lock = 20 * range;
  let best = timeFor(distance);
  const lengths: number[] = [0];
  for (let m = step * 2; m < full; m += step * 2) lengths.push(m);
  lengths.push(full);
  for (const a of lengths) {
    for (const b of lengths) {
      const left = distance - a - b;
      const spent = (a + b) / speed;
      if (left <= 0) {
        // Overshooting dashes are cut where they reach the target: the same time as a shorter dash.
        best = Math.min(best, distance / speed);
        continue;
      }
      best = Math.min(best, spent + lockOrWalk(left, lock, step / 4));
    }
  }
  return best;
}

void test('Wrathful Advance: the plan is never slower than the brute force over hop times, and is within one grid step of it', () => {
  const step = 0.05;
  for (const distance of [20, 30, 45, 60, 75, 90]) {
    for (const range of [1, 1.3]) {
      for (const cooldown of [0, 0.5]) {
        const brute = bruteWrathful(distance, range, cooldown, step);
        const plan = travelPlan(distance, stats(range), [defined(MOVEMENT_ABILITIES[1])], { cooldowns: { 'Wrathful Advance': cooldown } }).seconds;
        const label = `${String(distance)} m, range ${String(range)}, cooldown ${String(cooldown)}`;
        assert.ok(plan <= brute + 1e-9, `${label}: plan ${String(plan)} slower than brute ${String(brute)}`);
        assert.ok(brute - plan <= step + 1e-9, `${label}: brute ${String(brute)} far from plan ${String(plan)}`);
      }
    }
  }
});

void test('Slash Dash: the plan is never slower than the brute force over dash lengths and lock times, and is within one grid step of it', () => {
  const step = 0.5;
  for (const distance of [5, 15, 25, 31, 40, 60, 80]) {
    for (const range of [1, 1.45]) {
      const brute = bruteSlash(distance, range, step);
      const plan = travelPlan(distance, stats(range), [defined(MOVEMENT_ABILITIES[0])]).seconds;
      const label = `${String(distance)} m, range ${String(range)}`;
      assert.ok(plan <= brute + 1e-9, `${label}: plan ${String(plan)} slower than brute ${String(brute)}`);
      assert.ok(brute - plan <= step / 36 + 0.02, `${label}: brute ${String(brute)} far from plan ${String(plan)}`);
    }
  }
});
