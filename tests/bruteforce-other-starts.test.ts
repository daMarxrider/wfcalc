/** The quick search's starts from other elements only ever add mods to the brute force's shortlist (#401). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { planBruteForce, planBruteForceAsync, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { search } from '../src/engine/search.ts';

const snapshot = loadSnapshot();
const plain = { enemy: 'Bombard', level: 150, objective: 'ttk', simulate: false, maxEvaluations: 200_000 } as const;
/** 3,000 combinations: 13 mods before the extension, so there is something to add. */
const small = { ...plain, maxEvaluations: 3000 };
const cases: BruteForceRequest[] = [
  { ...plain, weapon: 'Hek' }, { ...small, weapon: 'Hek' }, { ...small, weapon: 'Tigris Prime' }, { ...small, weapon: 'Ignis Wraith' },
  { ...small, weapon: 'Soma Prime', simulate: true }, { ...small, weapon: 'Gram Prime', simulate: true }, { ...small, weapon: 'Lex Prime', simulate: true },
];

void test('the shortlist holds every mod it holds without the other starts, on several weapons, and the quick search\'s best build', async (t) => {
  let grown = 0;
  for (const request of cases) {
    const { weapon } = request;
    const without = await planBruteForceAsync(snapshot, { ...request, otherStarts: false });
    const plan = await planBruteForceAsync(snapshot, request);
    const added = plan.candidates.filter((name) => !without.candidates.includes(name));
    t.diagnostic(`${weapon} ${request.simulate ? 'simulated' : 'plain'} ${String(request.maxEvaluations)} added: ${added.join(', ') || 'none'}; leaves: ${String(without.plannedCombinations)} -> ${String(plan.plannedCombinations)}`);
    assert.ok(!without.exhaustive, `${weapon}: the shortlist is not cut, so the case shows nothing`);
    assert.deepEqual(without.candidates.filter((name) => !plan.candidates.includes(name)), [], weapon);
    assert.deepEqual(plan.exilus, without.exilus, weapon);
    if (added.length) grown++;
    const { enemy, level, objective, simulate } = request;
    const best = search(snapshot, { weapon, enemy, level, objective, simulate, limit: 1 }).builds[0];
    assert.deepEqual(best.mods.map((mod) => mod.name).filter((name) => !plan.candidates.includes(name)), [], `${weapon}: mods of the quick search's best build`);
  }
  assert.ok(grown > 0, 'no weapon got a mod from the other starts, so the test shows nothing');
});

void test('simulated, on the pool: Hek keeps the mods its best build needs, which better seeds pushed out', async (t) => {
  const request: BruteForceRequest = { ...plain, weapon: 'Hek', simulate: true };
  const without = await planBruteForceAsync(snapshot, { ...request, otherStarts: false });
  const plan = await planBruteForceAsync(snapshot, request);
  t.diagnostic(`Hek simulated leaves: ${String(without.plannedCombinations)} -> ${String(plan.plannedCombinations)}`);
  assert.deepEqual(without.candidates.filter((name) => !plan.candidates.includes(name)), []);
  for (const name of ['Accelerated Blast', 'Primed Chilling Grasp']) assert.ok(plan.candidates.includes(name), name);
});

void test('an explicit pool has a fixed size: the other starts change nothing there', () => {
  const request: BruteForceRequest = { ...plain, weapon: 'Gram Prime', pool: 14 };
  assert.deepEqual(planBruteForce(snapshot, request), planBruteForce(snapshot, { ...request, otherStarts: false }));
});
