/** The Compare tab's "B vs A" (#573, src/web/compare.js): B relative to A, and green only when B is better. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { compareStats } from '../src/web/compare.js';

const result = (damage: number, seconds: number | null) =>
  ({ projectileTotal: damage, burstDps: damage * 10, sustainedDps: damage * 5, target: { timeToKill: seconds } });
const weak = result(35, 100);
const strong = result(91, 25);
const changes = (a: typeof weak, b: typeof weak) => compareStats(a, b).map((row) => [row.change.text, row.change.tone]);

void test('a stronger B is better in every row: more damage, a faster kill', () => {
  assert.deepEqual(changes(weak, strong), [['+160.0%', 'up'], ['+160.0%', 'up'], ['+160.0%', 'up'], ['4.00× faster', 'up']]);
});

void test('a weaker B is worse in every row: less damage, a slower kill', () => {
  assert.deepEqual(changes(strong, weak), [['-61.5%', 'down'], ['-61.5%', 'down'], ['-61.5%', 'down'], ['4.00× slower', 'down']]);
});

void test('equal builds, and differences too small to show, have no tone', () => {
  assert.deepEqual(changes(weak, weak), Array(4).fill(['same', '']));
  assert.deepEqual(changes(result(100_000, 100), result(100_001, 100.1)), Array(4).fill(['same', '']));
});

void test('without a kill on either side the time has no comparison, the damage still has', () => {
  for (const [a, b] of [[weak, result(91, null)], [result(35, null), strong]] as const) {
    assert.deepEqual(changes(a, b), [['+160.0%', 'up'], ['+160.0%', 'up'], ['+160.0%', 'up'], ['—', '']]);
  }
  assert.equal(compareStats(weak, { ...strong, target: null })[3]?.b, null);
});
