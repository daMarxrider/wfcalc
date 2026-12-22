/** The tree walk on the warm worker pool (#406): no new threads per walk, shared floor, progress, Stop and errors. */
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, planBruteForce, planBruteForceAsync, type BruteForceRequest, type ShardResult } from '../src/engine/bruteforce.ts';
import { poolSize, runOnPool, warmExactPool, workerLimits } from '../src/engine/bruteforce-pool.ts';
import { SharedFloor } from '../src/engine/pruning.ts';

const snapshot = loadSnapshot();
// Above the 2,000 combinations from which the walk uses threads, estimates only: planning and walk, no simulations.
const request: BruteForceRequest = { weapon: 'Hek', enemy: 'Corpus Tech', level: 150, pool: 12, kills: 1, simulate: false, limit: 5, workers: 3 };
const inThread = await bruteForce(snapshot, { ...request, workers: 1 });

// A hung worker thread keeps node alive when a test fails: end them all.
after(() => { for (const worker of [...warmExactPool(undefined, 0)]) void worker.terminate(); });

void test('a second search walks on the threads of the first and finds the builds of the walk in this thread', async () => {
  assert.ok(inThread.combinations >= 2000, 'the search is large enough for threads');
  assert.deepEqual((await bruteForce(snapshot, request)).builds, inThread.builds);
  let started = 0;
  const count = (): void => { started++; };
  process.on('worker', count);
  try {
    const again = await bruteForce(snapshot, request);
    assert.deepEqual(again.builds, inThread.builds);
    assert.equal(again.combinations, inThread.combinations);
    assert.equal(again.evaluated, inThread.evaluated);
  } finally {
    process.off('worker', count);
  }
  assert.equal(started, 0, 'no thread was started');
});

void test('every thread of a walk writes to one shared floor; where memory cannot be shared the builds are the same', async () => {
  const create = SharedFloor.sharedBuffer.bind(SharedFloor);
  const buffers: (SharedArrayBuffer | undefined)[] = [];
  const sharing = mock.method(SharedFloor, 'sharedBuffer', (shards: number) => {
    const buffer = create(shards);
    buffers.push(buffer);
    return buffer;
  });
  await bruteForce(snapshot, request);
  sharing.mock.restore();
  assert.equal(buffers.length, 1);
  assert.ok(buffers[0]);
  const published = new BigInt64Array(buffers[0]);
  assert.equal(published.length, 3);
  assert.ok(published.every((bits) => bits > 0n), `published: ${published.join(', ')}`);

  const alone = mock.method(SharedFloor, 'sharedBuffer', () => undefined);
  try {
    assert.deepEqual((await bruteForce(snapshot, request)).builds, inThread.builds);
  } finally {
    alone.mock.restore();
  }
});

void test('the walk reports its progress up to the number of combinations', async () => {
  const seen: number[] = [];
  let total = 0;
  await bruteForce(snapshot, { ...request, onProgress: (done, count, phase) => { if (!phase) { seen.push(done); total = count; } } });
  assert.ok(seen.length > 1, 'progress during the walk');
  assert.deepEqual(seen, seen.toSorted((a, b) => a - b), 'never goes back');
  assert.ok(seen.filter((done) => done === total).length <= 1, 'not full before every thread is done');
  const last = seen.at(-1) ?? 0;
  assert.ok(last > total / 2 && last <= total, `last ${String(last)} of ${String(total)}`);
});

void test('Stop during the walk ends its threads, and the next search is right', async () => {
  warmExactPool(undefined, 3);
  const size = poolSize();
  const controller = new AbortController();
  const stopped = bruteForce(snapshot, { ...request, signal: controller.signal, onProgress: (_done, _total, phase) => { if (!phase) controller.abort(); } });
  await assert.rejects(stopped, { name: 'AbortError' });
  assert.equal(poolSize(), size - 3, 'the walking threads were terminated and dropped');
  assert.deepEqual((await bruteForce(snapshot, request)).builds, inThread.builds);
});

void test('an error in a walk reaches the caller and its thread stays usable', async () => {
  const plan = planBruteForce(snapshot, request);
  const walk = (weapon: string): object => ({ kind: 'walk', plan: { ...plan, weapon }, options: { limit: 5 } });
  await assert.rejects(runOnPool(undefined, [walk('No Such Weapon')]), Error);
  const size = poolSize();
  const [{ top }] = await runOnPool<ShardResult>(undefined, [walk('Hek')]);
  assert.equal(top.length, 5);
  assert.equal(poolSize(), size);
});

void test('the planning starts its threads with the memory limits of the whole search, also when it needs only a few', async () => {
  for (const worker of [...warmExactPool(undefined, 0)]) await worker.terminate();
  await planBruteForceAsync(snapshot, { ...request, workers: 10 });
  const limits = warmExactPool(undefined, 0).map((worker) => worker.resourceLimits?.maxYoungGenerationSizeMb);
  assert.ok(limits.length > 0 && limits.length < 8, `${String(limits.length)} threads: fewer than get the small limit by themselves`);
  assert.deepEqual(new Set(limits), new Set([workerLimits(10).maxYoungGenerationSizeMb]));
});
