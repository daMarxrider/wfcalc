/** Brute-force shortlist planning (#220): the async plan matches the sync one, reports and stops. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { planBruteForce, planBruteForceAsync } from '../src/engine/bruteforce.ts';

const snapshot = loadSnapshot();
// Plain, cut shortlist with room: the anchored greedy searches run (the #220 Boltor Prime case).
const request = { weapon: 'Boltor Prime', enemy: 'Corrupted Heavy Gunner', level: 150, objective: 'ttk' as const, simulate: false };

void test('the async plan reports its greedy searches and plans what the sync one does', async () => {
  const steps: [number, number][] = [];
  const plan = await planBruteForceAsync(snapshot, { ...request, onProgress: (done, total, phase) => { if (phase === 'planning') steps.push([done, total]); } });
  assert.ok(steps.length > 0, 'no planning progress');
  assert.deepEqual(steps.at(-1), [steps[0][1], steps[0][1]]);
  assert.deepEqual(plan.candidates, planBruteForce(snapshot, request).candidates);
});

void test('aborting stops the plan between greedy searches', async () => {
  const stopper = new AbortController();
  let steps = 0;
  await assert.rejects(planBruteForceAsync(snapshot, { ...request, signal: stopper.signal, onProgress: () => { steps++; stopper.abort(new Error('stopped')); } }), /stopped/);
  assert.equal(steps, 1);
});
