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
  const [done, total] = steps[steps.length - 1];
  assert.ok(total > 0, 'no planning progress');
  assert.equal(done, total);
  assert.deepEqual(plan.candidates, planBruteForce(snapshot, request).candidates);
});

void test('aborting stops the plan between greedy searches', async () => {
  const stopper = new AbortController();
  let steps = 0;
  await assert.rejects(planBruteForceAsync(snapshot, { ...request, signal: stopper.signal, onProgress: () => { steps++; stopper.abort(new Error('stopped')); } }), /stopped/);
  assert.equal(steps, 1);
});

void test('the extension never drops a mod of the first shortlist, and `pool` skips it', () => {
  // The review blocker: anchored builds once replaced first-shortlist mods (Sicarus Prime 12.35 s -> 15.54 s).
  for (const weapon of ['Boltor Prime', 'Sicarus Prime', 'Vasto Prime']) {
    const plan = planBruteForce(snapshot, { ...request, weapon });
    // The first shortlist is what `pool` of its size plans: the extension does not run with it.
    const first = planBruteForce(snapshot, { ...request, weapon, pool: plan.candidates.length - plan.added });
    assert.equal(first.added, 0, weapon);
    assert.equal(plan.candidates.length - first.candidates.length, plan.added, weapon);
    for (const name of first.candidates) assert.ok(plan.candidates.includes(name), `${weapon}: ${name} left the shortlist`);
  }
});
