/** The simulated final re-rank of a brute force, split across the warm worker pool (#223). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce } from '../src/engine/bruteforce.ts';

const snapshot = loadSnapshot();

void test('the simulated final order on worker threads matches the in-thread one', async () => {
  // Hek has Heat innate, so most builds have several element orders to simulate.
  const request = { weapon: 'Hek', enemy: 'Corpus Tech', level: 150, pool: 11, kills: 1, limit: 30 };
  const inThread = await bruteForce(snapshot, { ...request, workers: 1 });
  const pooled = await bruteForce(snapshot, { ...request, workers: 4 });
  // Exact ties (same time to kill) may come in another order: the tree walk's worker count already decides that.
  const times = (builds: typeof inThread.builds): (number | null | undefined)[] => builds.map((build) => build.timeToKill);
  const keys = (builds: typeof inThread.builds): string[] => builds.map((build) => `${String(build.timeToKill)} ${build.mods.map((mod) => mod.name).join('|')}`).sort((a, b) => a.localeCompare(b));
  assert.ok(inThread.builds.length > 8);
  assert.deepEqual(times(pooled.builds), times(inThread.builds));
  assert.deepEqual(keys(pooled.builds), keys(inThread.builds));
});
