/** Searches with Berserker Fury keep the builds of a walk that gives nothing up (docs/performance_research.md, appendix C, section 25). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runShard } from '../src/engine/bruteforce.ts';
import { game, planOf } from './leaf-ceiling-check.ts';

const MELEE = ['Berserker Fury', 'Primed Pressure Point', 'Organ Shatter', 'True Steel', 'Molten Impact', 'Shocking Touch', 'Primed Fever Strike', 'North Wind', 'Galvanized Steel', 'Weeping Wounds'];
const WALKS: [string, object][] = [
  ['Nikana Prime', { objective: 'group' }],
  ['Nikana Prime', { objective: 'ttk' }],
  ['Glaive Prime', { objective: 'group', enemy: 'Corpus Tech', base: { stackMode: 'max' } }],
  ['Kronen Prime', { objective: 'kpm', level: 80 }],
];

for (const [weapon, request] of WALKS) {
  void test(`a search with Berserker Fury keeps the builds of one that gives nothing up: ${weapon} ${JSON.stringify(request)}`, (t) => {
    const plan = planOf(weapon, MELEE, { kills: 10, ...request });
    const pruned = runShard(game, plan, { limit: 20 });
    const full = runShard(game, plan, { limit: 20, prune: false });
    t.diagnostic(`${String(pruned.givenUp)} of ${String(pruned.evaluated)} given up`);
    assert.deepEqual(pruned.top, full.top);
    assert.equal(pruned.evaluated, full.evaluated);
    assert.ok(pruned.givenUp > 0, 'nothing was given up');
    assert.ok(full.top.some(({ mods }) => mods.some(({ name }) => name === 'Berserker Fury')), 'no build kept has the mod');
  });
}
