/** The warm worker pool's lifecycle: Stop reaches a running job (#231), idle release (#232), dead workers leave at once. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { planBruteForce, runShard, orderSimulated, type ScoredCombination } from '../src/engine/bruteforce.ts';
import { poolSettings, poolSize, runOnPool, warmExactPool } from '../src/engine/bruteforce-pool.ts';

const snapshot = loadSnapshot();
const plan = planBruteForce(snapshot, { weapon: 'Hek', enemy: 'Corpus Tech', level: 150, pool: 11, kills: 1 });
const { top } = runShard(snapshot, plan, { limit: 12 });
const order = (ranked: ScoredCombination[]): object => ({ kind: 'order', plan, ranked });

void test('stopping a pooled job rejects promptly and the next search still gets its own results', async () => {
  const heavy = Array.from({ length: 6 }, () => top).flat();
  const controller = new AbortController();
  const started = performance.now();
  const stopped = runOnPool(undefined, [order(heavy), order(heavy)], controller.signal);
  const behind = runOnPool<ScoredCombination[]>(undefined, [order(top.slice(0, 2)), order(top.slice(2, 4))]);
  setTimeout(() => { controller.abort(); }, 300);
  await assert.rejects(stopped, { name: 'AbortError' });
  assert.ok(performance.now() - started < 3000, 'the stopped re-rank did not run to the end');
  assert.deepEqual(await behind, [orderSimulated(snapshot, plan, top.slice(0, 2)), orderSimulated(snapshot, plan, top.slice(2, 4))]);
});

void test('a search stopped while it waits its turn starts no job', async () => {
  const blocker = runOnPool(undefined, [order(top.slice(0, 2))]);
  const controller = new AbortController();
  const waiting = runOnPool(undefined, [order(top)], controller.signal);
  controller.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  await blocker;
});

void test('idle workers are released after the idle time, and a later search starts fresh ones', async () => {
  const before = poolSettings.idleMs;
  poolSettings.idleMs = 200;
  try {
    warmExactPool(undefined, 3);
    assert.ok(poolSize() >= 3);
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(poolSize(), 0);
    assert.deepEqual(await runOnPool(undefined, [order(top.slice(0, 2))]), [orderSimulated(snapshot, plan, top.slice(0, 2))]);
  } finally {
    poolSettings.idleMs = before;
  }
});

void test('a worker that errors leaves the pool at once, not a tick later', () => {
  const [worker] = warmExactPool(undefined, 1);
  const size = poolSize();
  worker.emit('error', new Error('boom'));
  assert.equal(poolSize(), size - 1);
});
