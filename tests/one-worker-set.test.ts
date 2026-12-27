/** In a browser tab the idle warm workers end before a tree walk starts its own threads (#438). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce } from '../src/engine/bruteforce.ts';
import { poolSettings, poolSize, releasePool, warmExactPool } from '../src/engine/bruteforce-pool.ts';

const snapshot = loadSnapshot();

/** A small search on two threads with two idle ones around: its builds, and the warm threads alive while the tree is walked. */
async function search(oneSetOnly: boolean): Promise<{ builds: unknown; idle: number }> {
  const before = poolSettings.oneSetOnly;
  poolSettings.oneSetOnly = oneSetOnly;
  try {
    warmExactPool(undefined, 2);
    let idle = -1;
    const onProgress = (_done: number, _total: number, phase?: string): void => { if (phase === undefined && idle < 0) idle = poolSize(); };
    const { builds } = await bruteForce(snapshot, { weapon: 'Hek', enemy: 'Corpus Tech', level: 150, pool: 8, limit: 3, objective: 'dps', simulate: false, workers: 2, onProgress });
    return { builds, idle };
  } finally {
    poolSettings.oneSetOnly = before;
    releasePool();
  }
}

void test('with one set of threads only, no idle worker is alive during the walk, and the builds are the same', async () => {
  const one = await search(true);
  const both = await search(false);
  assert.equal(one.idle, 0);
  assert.equal(both.idle, 2, 'the premise: without the setting they stay');
  assert.deepEqual(one.builds, both.builds);
});

void test('Node keeps its warm workers: a thread has its own heap there', () => {
  assert.equal(poolSettings.oneSetOnly, false);
});
