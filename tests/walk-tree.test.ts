/**
 * Which sets a shard's walk visits (bruteforce.ts runShard), against a list of every subset: the walk keeps one list that grows
 * and shrinks, so a set it hands on, or a node it goes back to, could be changed behind its back.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { runShard, scoreCombinations, type BruteForcePlan } from '../src/engine/bruteforce.ts';
import { game, planOf } from './leaf-ceiling-check.ts';

const MODS = ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Primed Cryo Rounds', 'Infected Clip', 'Hellfire', 'Speed Trigger'];
/** Two pairs that exclude each other, where only one of the two says so: the earlier candidate, then the later one. */
const oneSided = {
  ...game,
  mods: {
    ...game.mods, ...Object.fromEntries(MODS.map((name) => [name, { ...game.mods[name], incompatible: [] as string[] }])),
    Serration: { ...game.mods.Serration, incompatible: ['Infected Clip'] }, Hellfire: { ...game.mods.Hellfire, incompatible: ['Split Chamber'] },
  },
};
const clashing = (names: string[]): boolean => [['Serration', 'Infected Clip'], ['Hellfire', 'Split Chamber']].some((pair) => pair.every((name) => names.includes(name)));

const subsets = MODS.reduce<string[][]>((all, name) => [...all, ...all.map((set) => [...set, name])], [[]]);

/** The sets the walk has to visit: those that fit and are full or cannot grow. */
function leavesOf(plan: BruteForcePlan): string[][] {
  // Each subset by itself: scored when it fits.
  const fitting = subsets.filter((names) => names.length <= plan.freeSlots && scoreCombinations(oneSided, plan, [names], 1).evaluated > 0);
  assert.ok(fitting.every((names) => !clashing(names)));
  return fitting.filter((names) => names.length === plan.freeSlots || !fitting.some((other) => other.length === names.length + 1 && names.every((name) => other.includes(name))));
}

for (const [label, change] of [
  ['room for every set', { capacity: 1000, freeSlots: 4 }],
  ['a capacity most full sets are over', { capacity: 34, freeSlots: 5, maxForma: 0 }],
] as [string, Partial<BruteForcePlan>][]) {
  void test(`the walk visits every set that fits and cannot grow, once: ${label}`, () => {
    const plan: BruteForcePlan = { ...planOf('Soma Prime', MODS, {}, oneSided), ...change };
    const leaves = leavesOf(plan);
    const sizes = new Set(leaves.map((names) => names.length));
    assert.ok(change.maxForma === 0 ? sizes.size > 1 : sizes.size === 1, [...sizes].join());
    const every = scoreCombinations(oneSided, plan, leaves, 1000, { prune: false });
    assert.equal(every.top.length, leaves.length);
    // In tree order, and in blocks, which keep the sets for later.
    for (const options of [{ prune: false }, { block: 0 }, { block: 3 }, {}]) {
      const walked = runShard(oneSided, plan, { limit: 1000, ...options });
      assert.equal(walked.combinations, leaves.length);
      assert.equal(walked.evaluated, every.evaluated);
      assert.deepEqual(walked.top, every.top, JSON.stringify(options));
    }
    // Every full set of the tree is counted, visited or pruned: 8 over 4 and 8 over 5.
    let done = 0;
    runShard(oneSided, plan, { limit: 5, onProgress: (count) => { done = count; } });
    assert.equal(done, plan.freeSlots === 4 ? 70 : 56);
  });
}
