// The quick search gives a build up once its run of kills is proven too long to be taken (#383's rule,
// used inside the search). It must find the same builds, with the same numbers, after the same count of
// evaluations as a search that prices every build in full.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { BestSwaps, search, type SearchRequest } from '../src/engine/search.ts';

const snapshot = loadSnapshot();
const bombard = { enemy: 'Bombard', level: 150, simulate: true, kills: 10 };

const cases: [string, SearchRequest][] = [
  ['a left-out mod forced in, as the brute force plans', { ...bombard, weapon: 'Hek', objective: 'ttk', mustInclude: ['Blaze'], limit: 1 }],
  ['kills per minute', { ...bombard, weapon: 'Soma Prime', objective: 'kpm', mustInclude: ['Hammer Shot'], limit: 1 }],
  ['a melee weapon with three builds asked for', { ...bombard, weapon: 'Nikana Prime', objective: 'ttk', limit: 3 }],
  // Several empty slots try the same additions, which must count as one build each.
  ['a build that cannot fill its slots', { ...bombard, weapon: 'Hek', objective: 'ttk', capacity: 30, maxForma: 0, limit: 3 }],
  // The budget ends inside a round, so a build priced ahead of its turn must not be counted early.
  ['a budget that ends in the greedy fill', { ...bombard, weapon: 'Lex Prime', objective: 'ttk', budget: 150, limit: 3 }],
  ['a budget that ends in the local search', { ...bombard, weapon: 'Lex Prime', objective: 'ttk', budget: 700, limit: 3 }],
  ['a budget that ends in the restarts', { ...bombard, weapon: 'Lex Prime', objective: 'ttk', budget: 1100, limit: 3 }],
  // Its first run only settles the arcane's stacks, so it proves nothing and is never given up.
  ['an arcane that builds up during the fight', { ...bombard, weapon: 'Braton Prime', objective: 'ttk', base: { arcanes: ['Primary Blight'] }, limit: 1 }],
];
for (const [name, request] of cases) {
  void test(`the search finds the same builds as one that prices every build in full: ${name}`, () => {
    const full = search(snapshot, { ...request, prune: false });
    const pruned = search(snapshot, request);
    assert.deepEqual(pruned.builds, full.builds);
    assert.equal(pruned.evaluated, full.evaluated);
  });
}

void test('the same addition offered by every empty slot takes one place among the best three swaps', () => {
  const swaps = new BestSwaps();
  for (let slot = 0; slot < 3; slot++) swaps.add(5, { slot: 6, name: 'Blaze' });
  assert.equal(swaps.bar(), -Infinity);
  swaps.add(4, { slot: 0, name: 'Blaze' });
  swaps.add(3, { slot: 6, name: 'Hell\'s Chamber' });
  assert.equal(swaps.bar(), 3);
});
