/** Stop through the API: gpu-finish and the riven picker stop their workers and send nothing (#236). */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { handleApi, snapshot } from '../src/api.ts';
import { gpuPlan, runShard } from '../src/engine/bruteforce.ts';
import { poolSize, warmExactPool } from '../src/engine/bruteforce-pool.ts';
import { enumerateRivens } from '../src/engine/riven-picker.ts';

// A hung worker thread keeps node alive when a test fails on old code: end them all.
after(() => { for (const worker of [...warmExactPool(undefined, 0)]) void worker.terminate(); });

const MODS = [{ name: 'Serration' }, { name: 'Hellfire' }, { name: 'Cryo Rounds' }];

/** POSTs `path`, aborts the request 300 ms in (as the server does), expects nothing sent and the 2 used workers gone. */
async function stoppedPost(path: string, body: unknown): Promise<void> {
  warmExactPool(undefined, 2);
  const size = poolSize();
  const stop = new AbortController();
  const answer = handleApi('POST', new URL(`https://x${path}`), body, { signal: stop.signal });
  setTimeout(() => { stop.abort(new Error('stopped by the client')); }, 300);
  assert.deepEqual(await answer, { status: 0, body: null });
  assert.equal(poolSize(), size - 2, 'the stopped request workers were terminated and dropped');
}

void test('POST /api/bruteforce/gpu-finish: Stop ends the exact pass and sends nothing', { timeout: 30_000 }, async () => {
  const request = { weapon: 'Hek', enemy: 'Corpus Tech', level: 150, pool: 11, kills: 1, workers: 2 };
  const plan = gpuPlan(snapshot, request);
  const { top } = runShard(snapshot, plan, { limit: 50 });
  const combinations = Array.from({ length: 100_000 }, (_, index) => top[index % top.length].mods.map((mod) => mod.name).filter((name) => plan.candidates.includes(name)));
  await stoppedPost('/api/bruteforce/gpu-finish', { ...request, combinations, gpu: {} });
});

void test('POST /api/riven-picker: Stop ends the picker and sends nothing', { timeout: 30_000 }, async () => {
  await stoppedPost('/api/riven-picker', { weapon: 'Hek', mods: MODS, workers: 2 });
});

void test('POST /api/riven-picker/gpu-finish: Stop ends the exact pass and sends nothing', { timeout: 30_000 }, async () => {
  const rivens = enumerateRivens(snapshot, 'Hek').slice(0, 20_000).map(({ stats, malus }) => ({ stats, malus }));
  await stoppedPost('/api/riven-picker/gpu-finish', { weapon: 'Hek', mods: MODS, workers: 2, rivens, gpu: {} });
});
