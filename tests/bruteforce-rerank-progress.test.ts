/** The simulated re-rank reports the builds it simulates (#308), stops when asked, and gives the same rows for any worker count. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { poolSize, warmExactPool } from '../src/engine/bruteforce-pool.ts';

const snapshot = loadSnapshot();
const best = { ranking: 1, final: 1 };
const single: BruteForceRequest = { weapon: 'Hek', enemy: 'Corpus Tech', level: 150, pool: 11, kills: 1, limit: 20, rerank: 40 };
const set: BruteForceRequest = { weapon: 'Hek', enemies: [{ enemy: 'Corpus Tech', level: 150, best }, { enemy: 'Bombard', level: 100, best }], pool: 11, kills: 1, limit: 20, rerank: 40 };

/** A run's result and its [done, total] counts of the 'simulating' phase. */
async function followed(request: BruteForceRequest) {
  const counts: [number, number][] = [];
  const result = await bruteForce(snapshot, { ...request, onProgress: (done, total, phase) => { if (phase === 'simulating') counts.push([done, total]); } });
  return { result, counts };
}

for (const [name, request] of [['a single-enemy search', single], ['an all-rounder search', set]] as const) {
  void test(`${name} counts the builds it simulates, on the pool and in this thread`, async () => {
    for (const workers of [1, 4]) {
      const { counts } = await followed({ ...request, workers });
      assert.deepEqual(counts[0], [0, 40], `${String(workers)} workers: the first count is the first chunk, nothing simulated`);
      const last = counts[counts.length - 1];
      assert.equal(last[0], last[1], `${String(workers)} workers: every build is counted at the end`);
      const done = counts.map(([count]) => count);
      assert.deepEqual(done, done.toSorted((a, b) => a - b), `${String(workers)} workers: the count never falls`);
      assert.ok(new Set(done).size > 3, `${String(workers)} workers: it moves while the builds are simulated`);
    }
  });
}

void test('an all-rounder list with equal times to kill is the same for 1, 2 and 8 workers', async () => {
  const [one, two, eight] = [await followed({ ...set, workers: 1 }), await followed({ ...set, workers: 2 }), await followed({ ...set, workers: 8 })];
  const times = one.result.builds.map((build) => build.enemies?.map((on) => on.timeToKill).join(' '));
  assert.ok(new Set(times).size < times.length, 'the list has builds with equal times');
  for (const other of [two, eight]) {
    assert.deepEqual(other.result.builds, one.result.builds);
    assert.deepEqual(other.result.set, one.result.set);
  }
});

void test('Stop during the all-rounder re-rank ends its threads, and the next search is not held up', async () => {
  warmExactPool(undefined, 4);
  const before = poolSize();
  const controller = new AbortController();
  const stopped = bruteForce(snapshot, {
    ...set, workers: 4, signal: controller.signal,
    onProgress: (done, _total, phase) => { if (phase === 'simulating' && done > 0) controller.abort(); },
  });
  await assert.rejects(stopped, { name: 'AbortError' });
  assert.ok(poolSize() < before, `pool stayed at ${String(poolSize())}`);
  assert.equal((await bruteForce(snapshot, { ...set, workers: 4 })).builds.length, 20);
});
