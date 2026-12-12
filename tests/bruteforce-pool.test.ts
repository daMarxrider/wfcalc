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

void test('stopping a pooled job ends its workers and the next search still gets its own results', async () => {
  // Far longer than the stop: only a real early stop leaves the pool without the workers that ran it.
  const heavy = Array.from({ length: 30 }, () => top).flat();
  warmExactPool(undefined, 2);
  const size = poolSize();
  const controller = new AbortController();
  const stopped = runOnPool(undefined, [order(heavy), order(heavy)], controller.signal);
  setTimeout(() => { controller.abort(); }, 300);
  await assert.rejects(stopped, { name: 'AbortError' });
  assert.equal(poolSize(), size - 2, 'the stopped job workers were terminated and dropped');
  const behind = await runOnPool<ScoredCombination[]>(undefined, [order(top.slice(0, 2)), order(top.slice(2, 4))]);
  assert.deepEqual(behind, [orderSimulated(snapshot, plan, top.slice(0, 2)), orderSimulated(snapshot, plan, top.slice(2, 4))]);
});

void test('a search stopped while it waits its turn starts no job and touches no worker', async () => {
  warmExactPool(undefined, 2);
  const size = poolSize();
  const blocker = runOnPool(undefined, [order(top.slice(0, 2))]);
  const controller = new AbortController();
  // Three jobs: a pool that started them would have grown to three workers.
  const waiting = runOnPool(undefined, [order(top), order(top), order(top)], controller.signal);
  controller.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  await blocker;
  assert.equal(poolSize(), size);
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

void test('a job that outlasts the idle time keeps its workers', async () => {
  const before = poolSettings.idleMs;
  poolSettings.idleMs = 20;
  try {
    const slices = [top.slice(0, 6), top.slice(6)];
    assert.deepEqual(await runOnPool(undefined, slices.map((slice) => order(slice))), slices.map((slice) => orderSimulated(snapshot, plan, slice)));
    assert.deepEqual(await runOnPool(undefined, [order(top.slice(0, 2))]), [orderSimulated(snapshot, plan, top.slice(0, 2))]);
  } finally {
    poolSettings.idleMs = before;
  }
});

void test('a worker that errors leaves the pool at once and its thread is ended', async () => {
  const [worker] = warmExactPool(undefined, 1);
  const size = poolSize();
  const exited = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error('the errored worker thread was never terminated')); }, 5000);
    worker.once('exit', () => { clearTimeout(timer); resolve(); });
  });
  worker.emit('error', new Error('boom'));
  assert.equal(poolSize(), size - 1);
  await exited;
});
