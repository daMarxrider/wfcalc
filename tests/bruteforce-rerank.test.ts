/** The simulated final re-rank of a brute force, split across the warm worker pool (#223). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { planBruteForce, runShard, orderSimulated, runOnPool, type ScoredCombination } from '../src/engine/bruteforce.ts';

const snapshot = loadSnapshot();
// Hek has Heat innate, so most builds have several element orders to simulate.
const plan = planBruteForce(snapshot, { weapon: 'Hek', enemy: 'Corpus Tech', level: 150, pool: 11, kills: 1 });
const { top } = runShard(snapshot, plan, { limit: 12 });
const order = (ranked: ScoredCombination[], at = plan): object => ({ kind: 'order', plan: at, ranked });

void test('the simulated order on worker threads is exactly the in-thread one', async () => {
  const slices = [top.slice(0, 3), top.slice(3, 6), top.slice(6, 9), top.slice(9)];
  const pooled = (await runOnPool<ScoredCombination[]>(undefined, slices.map((slice) => order(slice)))).flat();
  assert.ok(top.length > 8);
  assert.deepEqual(pooled, orderSimulated(snapshot, plan, top));
});

void test('a failed job on the pool does not leak its late answers into the next search', async () => {
  const first = runOnPool(undefined, [order(top.slice(0, 1), { ...plan, weapon: 'No Such Weapon' }), order(top.slice(0, 8))]);
  const second = runOnPool<ScoredCombination[]>(undefined, [order(top.slice(8, 10)), order(top.slice(10, 12))]);
  await assert.rejects(first);
  assert.deepEqual(await second, [orderSimulated(snapshot, plan, top.slice(8, 10)), orderSimulated(snapshot, plan, top.slice(10, 12))]);
});
