/** One failed worker thread ends the others of its search (#461): no result can come any more, and they would run on at full load. */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Worker } from 'node:worker_threads';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, planBruteForce, runShard, type BruteForceRequest, type ScoredCombination } from '../src/engine/bruteforce.ts';
import { poolSize, releasePool, runOnPool, warmExactPool } from '../src/engine/bruteforce-pool.ts';

const snapshot = loadSnapshot();
const started: { worker: Worker; exited: boolean }[] = [];
process.on('worker', (worker) => {
  const thread = { worker, exited: false };
  started.push(thread);
  worker.once('exit', () => { thread.exited = true; });
});
// A thread that is left over keeps node alive when a test fails.
after(() => { for (const { worker } of started) void worker.terminate(); });

// Two threads that would each walk far longer than the test runs, and give nothing up.
const long: BruteForceRequest = { weapon: 'Hek', enemy: 'Corpus Tech', level: 150, pool: 20, kills: 1, limit: 5, workers: 2, simulate: false };

for (const [how, breakIt, message] of [
  ['an error, as when it runs out of memory', (worker: Worker) => { worker.emit('error', new Error('out of memory')); }, /out of memory/],
  ['its thread dying', (worker: Worker) => { void worker.terminate(); }, /exited with code 1/],
] as const) {
  void test(`tree walk: ${how} in one worker ends all of them before the search reports it`, async () => {
    let walkers: typeof started = [];
    const onProgress = (_done: number, _total: number, phase?: string): void => {
      // The planning reports with a phase, on warm threads of its own; the walk's two are the last ones started.
      if (phase !== undefined || walkers.length) return;
      walkers = started.slice(-2);
      assert.deepEqual(walkers.map(({ exited }) => exited), [false, false], 'the premise: both are walking');
      breakIt(walkers[0].worker);
    };
    await assert.rejects(bruteForce(snapshot, { ...long, onProgress }), message);
    assert.deepEqual(walkers.map(({ exited }) => exited), [true, true]);
  });
}

void test('warm pool: a failed job ends the other jobs of its search, its own error is reported, and the next search gets its own results', async () => {
  const plan = planBruteForce(snapshot, { weapon: 'Hek', enemy: 'Corpus Tech', level: 150, pool: 11, kills: 1 });
  const { top } = runShard(snapshot, plan, { limit: 4 });
  const order = (ranked: ScoredCombination[]): object => ({ kind: 'order', plan, ranked });
  const heavy = Array.from({ length: 2000 }, () => top).flat();
  releasePool();
  started.length = 0;
  warmExactPool(undefined, 2);
  let progress = 0;
  // The second job has no plan to work with.
  await assert.rejects(runOnPool(undefined, [order(heavy), { kind: 'order' }], undefined, (job, done) => { if (job === 0) progress = done; }), /undefined/);
  assert.ok(progress < heavy.length, 'the long job ran to its end');
  assert.equal(poolSize(), 0);
  const [again] = await runOnPool<ScoredCombination[]>(undefined, [order(top.slice(0, 2))]);
  assert.equal(again.length, 2);
  releasePool();
});
