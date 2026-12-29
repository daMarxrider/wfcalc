/** Group searches keep the builds of a walk that gives nothing up, with the group's limits on each run (docs/performance_research.md, appendix C, section 23). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runShard } from '../src/engine/bruteforce.ts';
import { game, planOf } from './leaf-ceiling-check.ts';

const RIFLE = ['Serration', 'Galvanized Chamber', 'Point Strike', 'Vital Sense', 'Vile Acceleration', 'Hellfire', 'Stormbringer', 'Infected Clip', 'Cryo Rounds', 'Primed Bane of Grineer'];
const WALKS: [string, string[], object?][] = [
  ['Hek', ['Primed Point Blank', 'Galvanized Hell', 'Blunderbuss', 'Primed Ravage', 'Scattering Inferno', 'Toxic Barrage', 'Frigid Blast', 'Primed Charged Shell', 'Accelerated Blast', 'Vicious Spread']],
  ['Lex Prime', ['Hornet Strike', 'Galvanized Diffusion', 'Lethal Torrent', 'Primed Pistol Gambit', 'Primed Target Cracker', 'Heated Charge', 'Convulsion', 'Pathogen Rounds', 'Deep Freeze', 'Augur Pact'], { base: { arcanes: ['Secondary Merciless'] } }],
  ['Torid', RIFLE],
  ['Nikana Prime', ['Primed Pressure Point', 'Organ Shatter', 'True Steel', 'Primed Fury', 'Molten Impact', 'Shocking Touch', 'Primed Fever Strike', 'North Wind', 'Galvanized Steel', 'Spoiled Strike']],
  ['Soma Prime', RIFLE, { enemy: 'Corpus Tech' }],
];

for (const [weapon, mods, request] of WALKS) {
  void test(`a group search keeps the builds of one that gives nothing up: ${weapon}`, (t) => {
    const plan = planOf(weapon, mods, { objective: 'group', kills: 10, ...request });
    const pruned = runShard(game, plan, { limit: 20 });
    const full = runShard(game, plan, { limit: 20, prune: false });
    t.diagnostic(`${String(pruned.givenUp)} of ${String(pruned.evaluated)} given up`);
    assert.deepEqual(pruned.top, full.top);
    assert.equal(pruned.evaluated, full.evaluated);
    assert.ok(pruned.givenUp > 0, 'nothing was given up');
  });
}
