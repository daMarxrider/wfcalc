/** Group searches whose builds spread keep the builds of a walk that gives nothing up (docs/performance_research.md, appendix C, section 24). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runShard } from '../src/engine/bruteforce.ts';
import { game, planOf } from './leaf-ceiling-check.ts';

const RIFLE = ['Serration', 'Galvanized Chamber', 'Rifle Aptitude', 'Vital Sense', 'Vile Acceleration', 'Hellfire', 'Stormbringer', 'Infected Clip', 'Cryo Rounds', 'Malignant Force'];
const WALKS: [string, string[], object?][] = [
  ['Tonkor', RIFLE],
  ['Amprex', RIFLE, { enemy: 'Corpus Tech' }],
  ['Kohm', ['Primed Point Blank', 'Galvanized Hell', 'Blunderbuss', 'Primed Ravage', 'Incendiary Coat', 'Toxic Barrage', 'Chilling Grasp', 'Charged Shell', 'Accelerated Blast', 'Vicious Spread']],
  ['Glaive Prime', ['Primed Pressure Point', 'Organ Shatter', 'True Steel', 'Primed Fury', 'Molten Impact', 'Shocking Touch', 'Primed Fever Strike', 'North Wind', 'Galvanized Steel', 'Virulent Scourge']],
];

for (const [weapon, mods, request] of WALKS) {
  void test(`a group search whose builds spread keeps the builds of one that gives nothing up: ${weapon}`, (t) => {
    const plan = planOf(weapon, mods, { objective: 'group', kills: 10, ...request });
    const pruned = runShard(game, plan, { limit: 20 });
    const full = runShard(game, plan, { limit: 20, prune: false });
    t.diagnostic(`${String(pruned.givenUp)} of ${String(pruned.evaluated)} given up`);
    assert.deepEqual(pruned.top, full.top);
    assert.equal(pruned.evaluated, full.evaluated);
    assert.ok(pruned.givenUp > 0, 'nothing was given up');
  });
}
