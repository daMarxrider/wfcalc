/** Planning runs off the main thread (#227): the same plan as the sequential one, a free event loop, a Stop that ends the threads. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, planBruteForce, planBruteForceAsync, runShard, setRowsInWorkers, setRowsOf, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { poolSize, runOnPool, warmExactPool } from '../src/engine/bruteforce-pool.ts';

const snapshot = loadSnapshot();
const best = { ranking: 1, final: 1 };
const bestOf = (enemy: string, level: number) => ({ enemy, level, best });
/** Both cut the shortlist and extend it past the budget (added > 0), so the anchored searches and their folding are in the plan. */
const simulated: BruteForceRequest = { weapon: 'Soma Prime', enemy: 'Bombard', level: 100, maxEvaluations: 3000, workers: 4 };
const plain: BruteForceRequest = { weapon: 'Hek', enemy: 'Bombard', level: 100, simulate: false, maxEvaluations: 20_000, workers: 4 };
/** A drawback twin (Heavy Caliber) is anchored with its clean mod (Serration); the pooled fold must keep it as a twin build (#229). */
const twin: BruteForceRequest = { weapon: 'Soma Prime', enemy: 'Corrupted Heavy Gunner', level: 150, simulate: false, maxForma: 0, maxEvaluations: 20_000, workers: 4 };
const allRounder: BruteForceRequest = { weapon: 'Hek', enemies: [bestOf('Bombard', 100), bestOf('Corpus Tech', 100)], simulate: false, maxEvaluations: 20_000, workers: 4 };

for (const [name, request] of [['a simulated plan', simulated], ['a plain plan', plain], ['an all-rounder plan', allRounder], ['a twin-anchor plan', twin]] as const) {
  void test(`${name} planned on the pool is the sequential plan: candidates, added, combinations, order`, async () => {
    const pooled = await planBruteForceAsync(snapshot, request);
    const sequential = planBruteForce(snapshot, request);
    assert.ok(sequential.added > 0, 'the case exercises the extension');
    assert.deepEqual(pooled.candidates, sequential.candidates);
    assert.equal(pooled.added, sequential.added);
    assert.equal(pooled.plannedCombinations, sequential.plannedCombinations);
    assert.deepEqual(pooled.leftOut, sequential.leftOut);
    assert.deepEqual(pooled, sequential);
    if (request === twin) for (const name of ['Heavy Caliber', 'Serration']) assert.ok(pooled.candidates.includes(name), `${name} is on the shortlist`);
  });
}

void test('planning on the pool reports a line before its first search and each finished one, and the plan stays the same (#300)', async () => {
  const steps: [number, number][] = [];
  const plan = await planBruteForceAsync(snapshot, { ...twin, onProgress: (done, total, phase) => { if (phase === 'planning') steps.push([done, total]); } });
  assert.deepEqual(plan, planBruteForce(snapshot, twin));
  const [first, ...searches] = steps;
  assert.deepEqual(first, [0, 0], 'the number of searches is not known yet');
  const total = searches[0][1];
  assert.ok(total > 2, 'the case runs several searches');
  assert.deepEqual(searches, Array.from({ length: total + 1 }, (_, done) => [done, total]), 'one line per finished search');
});

void test('the event loop keeps turning while a simulated plan is made (its sequential run blocks it for seconds)', async () => {
  let gap = 0;
  let last = performance.now();
  let running = true;
  const tick = (): void => {
    const now = performance.now();
    gap = Math.max(gap, now - last);
    last = now;
    if (running) setImmediate(tick);
  };
  setImmediate(tick);
  await planBruteForceAsync(snapshot, simulated);
  running = false;
  // The sequential plan holds the thread ~1.8 s at a time in this case.
  assert.ok(gap < 500, `the loop stood still for ${gap.toFixed(0)} ms`);
});

void test('Stop during planning ends the planning threads and the next plan is not held up', async () => {
  warmExactPool(undefined, 2);
  const before = poolSize();
  const controller = new AbortController();
  const events: string[] = [];
  const stopped = planBruteForceAsync(snapshot, {
    ...simulated, workers: 2, signal: controller.signal,
    onProgress: (done, total, phase) => {
      events.push(`${String(phase)} ${String(done)}`);
      // The number of searches is known as the anchored ones go to the pool: stop with them running.
      if (total > 0 && done === 0) setImmediate(() => { controller.abort(); });
    },
  });
  await assert.rejects(stopped, { name: 'AbortError' });
  assert.deepEqual(events, ['planning 0', 'planning 0']);
  // One thread per search job, at most the two asked for: the ones running the searches were terminated and left the pool.
  assert.ok(poolSize() < before && poolSize() >= before - 2, `pool went from ${String(before)} to ${String(poolSize())}`);
  const next = await planBruteForceAsync(snapshot, plain);
  assert.deepEqual(next, planBruteForce(snapshot, plain));
});

void test('a plan stopped before it starts touches no thread', async () => {
  warmExactPool(undefined, 2);
  const before = poolSize();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(planBruteForceAsync(snapshot, { ...simulated, signal: controller.signal }), { name: 'AbortError' });
  assert.equal(poolSize(), before);
});

void test('an all-rounder search gives the same builds whether its final order is measured in this thread or on the pool', async () => {
  const request: BruteForceRequest = { weapon: 'Hek', enemies: [bestOf('Bombard', 100), bestOf('Corpus Tech', 100)], pool: 11, kills: 1, limit: 5 };
  const inThread = await bruteForce(snapshot, { ...request, workers: 1 });
  const onPool = await bruteForce(snapshot, { ...request, workers: 4 });
  assert.ok(inThread.builds.length > 1);
  assert.deepEqual(onPool.builds, inThread.builds);
  assert.deepEqual(onPool.set, inThread.set);
});

void test('the in-thread plan (a snapshot built in memory) is the sequential plan, reports each step, stops between them and uses no thread', async () => {
  const memory = structuredClone(snapshot);
  const request: BruteForceRequest = { weapon: 'Boltor Prime', enemy: 'Corrupted Heavy Gunner', level: 150, simulate: false };
  const size = poolSize();
  const steps: [number, number][] = [];
  const plan = await planBruteForceAsync(memory, { ...request, onProgress: (done, total, phase) => { if (phase === 'planning') steps.push([done, total]); } });
  assert.deepEqual(plan, planBruteForce(memory, request));
  assert.ok(steps.length > 1, 'a progress event per step');
  assert.deepEqual(steps.at(-1), [steps[0][1], steps[0][1]]);
  const stopper = new AbortController();
  let seen = 0;
  await assert.rejects(planBruteForceAsync(memory, { ...request, signal: stopper.signal, onProgress: () => { seen++; stopper.abort(new Error('stopped')); } }), /stopped/);
  assert.equal(seen, 1, 'stopped after exactly one step');
  assert.equal(poolSize(), size, 'no pool thread was started');
});

/** A kept top list of an all-rounder plan, for the set-rows jobs. */
function setPlan() {
  const plan = planBruteForce(snapshot, { weapon: 'Hek', enemies: [bestOf('Bombard', 100), bestOf('Corpus Tech', 100)], pool: 11, kills: 1 });
  return { plan, ranked: runShard(snapshot, plan, { limit: 12 }).top };
}

void test('a set-rows job on the pool gives the rows the thread computes', async () => {
  const { plan, ranked } = setPlan();
  const [rows] = await runOnPool<unknown>(undefined, [{ kind: 'set-rows', plan, ranked: ranked.slice(0, 4) }]);
  assert.deepEqual(rows, setRowsOf(snapshot, plan, ranked.slice(0, 4)));
});

void test('Stop while an all-rounder final order is measured on the pool ends the threads', async () => {
  const { plan } = setPlan();
  const ranked = runShard(snapshot, plan, { limit: 40 }).top;
  warmExactPool(undefined, 3);
  const before = poolSize();
  const controller = new AbortController();
  const stopped = setRowsInWorkers(snapshot, plan, ranked, { weapon: 'Hek', workers: 3, signal: controller.signal });
  setImmediate(() => { controller.abort(); });
  await assert.rejects(stopped, { name: 'AbortError' });
  assert.ok(poolSize() < before, `pool stayed at ${String(poolSize())}`);
});
