/** Whole searches with a Sensate mod among the candidates: the leaf ceiling gives orders up and the kept builds stay the same (docs/performance_research.md, appendix C, section 21). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { runShard } from '../src/engine/bruteforce.ts';
import { makeLeafCeiling } from '../src/engine/leaf-ceiling.ts';
import { game, planOf, scaledFor } from './leaf-ceiling-check.ts';

const SHOTGUN = ['Sensate Shell', 'Point Blank', "Hell's Chamber", 'Incendiary Coat', 'Chilling Grasp', 'Contagious Spread', 'Sweeping Serration', 'Breach Loader', 'Blunderbuss'];
const RIFLE = ['Sensate Rounds', 'Serration', 'Split Chamber', 'Vital Sense', 'Infected Clip', 'Hellfire', 'Rupture', 'Sawtooth Clip', 'Point Strike'];

for (const [weapon, pool, objective] of [
  ['Hek', SHOTGUN, 'ttk'], ['Hek', SHOTGUN, 'dps'], ['Hek', SHOTGUN, 'group'],
  ['Soma Prime', RIFLE, 'ttk'], ['Soma Prime', RIFLE, 'dps'], ['Soma Prime', RIFLE, 'group'],
] as const) {
  void test(`a search with Tau keeps the builds of one without pruning: ${weapon}, ${objective}`, () => {
    const plan = planOf(weapon, [...pool], { objective, kills: 4, level: 100 });
    const pruned = runShard(game, plan, { limit: 5 });
    const full = runShard(game, plan, { limit: 5, prune: false });
    assert.deepEqual(pruned.top, full.top);
    assert.equal(pruned.evaluated, full.evaluated);
    assert.ok(pruned.givenUp > 0);
    // The orders with Tau have a ceiling too.
    assert.ok(makeLeafCeiling(game, plan, scaledFor(plan))?.([pool.slice(0, 8).map((name) => ({ name }))], null, 16384)?.[0]);
  });
}
