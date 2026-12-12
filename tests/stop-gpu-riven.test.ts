/** Stop reaches the two pool users that ignored it: the GPU exact pass and the riven picker (#236). */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForceFromCombinations, gpuPlan, runShard } from '../src/engine/bruteforce.ts';
import { poolSize, warmExactPool } from '../src/engine/bruteforce-pool.ts';
import { rivenPicker } from '../src/engine/riven-picker.ts';

const snapshot = loadSnapshot();

// A hung worker thread keeps node alive when a test fails on old code: end them all.
after(() => { for (const worker of [...warmExactPool(undefined, 0)]) void worker.terminate(); });

void test('stopping the GPU exact pass ends its workers', { timeout: 30_000 }, async () => {
  const request = { weapon: 'Hek', enemy: 'Corpus Tech', level: 150, pool: 11, kills: 1, workers: 2 };
  const plan = gpuPlan(snapshot, request);
  const { top } = runShard(snapshot, plan, { limit: 50 });
  // Far more combinations than the 300 ms before the stop can score: only a real early stop drops the workers.
  const combinations = Array.from({ length: 100_000 }, (_, index) => top[index % top.length].mods.map((mod) => mod.name).filter((name) => plan.candidates.includes(name)));
  warmExactPool(undefined, 2);
  const size = poolSize();
  const controller = new AbortController();
  const stopped = bruteForceFromCombinations(snapshot, { ...request, signal: controller.signal }, combinations, { combinations: combinations.length, elapsedMs: 0 });
  setTimeout(() => { controller.abort(); }, 300);
  await assert.rejects(stopped, { name: 'AbortError' });
  assert.equal(poolSize(), size - 2, 'the stopped pass workers were terminated and dropped');
});

void test('stopping the riven picker ends its workers', { timeout: 30_000 }, async () => {
  warmExactPool(undefined, 2);
  const size = poolSize();
  const controller = new AbortController();
  const stopped = rivenPicker(snapshot, { weapon: 'Hek', mods: [{ name: 'Serration' }, { name: 'Hellfire' }, { name: 'Cryo Rounds' }], workers: 2, signal: controller.signal });
  setTimeout(() => { controller.abort(); }, 300);
  await assert.rejects(stopped, { name: 'AbortError' });
  assert.equal(poolSize(), size - 2, 'the stopped picker workers were terminated and dropped');
});
