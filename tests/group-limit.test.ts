/** The group objective's limits (#526): clearing a group takes at least one kill, and all of them when the build spreads nothing. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runShard, slotOrdersOf, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { GROUP_SIZE, hitEnemy } from '../src/engine/damage.ts';
import { makeLeafCeiling } from '../src/engine/leaf-ceiling.ts';
import { game, planOf, scaledFor } from './leaf-ceiling-check.ts';
import { defined } from './builders.ts';

const RIFLE = ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Galvanized Chamber', 'Hellfire', 'Stormbringer', 'Infected Clip', 'Cryo Rounds', 'Malignant Force'];
const PISTOL = ['Hornet Strike', 'Barrel Diffusion', 'Lethal Torrent', 'Primed Pistol Gambit', 'Primed Target Cracker', 'Heated Charge', 'Convulsion', 'Pathogen Rounds', 'Deep Freeze'];
const MELEE = ['Pressure Point', 'Organ Shatter', 'True Steel', 'Fury', 'Molten Impact', 'Shocking Touch', 'Fever Strike', 'North Wind', 'Spoiled Strike', 'Buzz Kill', 'Heavy Trauma'];
const SHOTGUN = ['Point Blank', "Hell's Chamber", 'Blunderbuss', 'Ravage', 'Incendiary Coat', 'Charged Shell', 'Contagious Spread', 'Chilling Grasp', 'Accelerated Blast'];
const CASES: [string, string, string[], Partial<BruteForceRequest>?][] = [
  ['a rifle', 'Soma Prime', RIFLE],
  ['a shotgun on shields', 'Hek', SHOTGUN, { enemy: 'Corpus Tech' }],
  ['a beam that chains', 'Amprex', RIFLE],
  ['an explosion with Blast', 'Tonkor', RIFLE],
  ['a guaranteed Electricity status', 'Simulor', RIFLE.filter((name) => name !== 'Stormbringer')],
  ['a kitgun that leaves a zone', 'Catchmoon / Gibber / Bashrack', PISTOL, { base: { arcanes: ['Residual Malodor'] } }],
  ['a zaw with Exodia Force', 'Balla / Kroostra / Vargeet Jai II', MELEE, { base: { arcanes: ['Exodia Force'] } }],
];

for (const [label, weapon, pool, request] of CASES) {
  // An order that spreads through a zone or Exodia Force counts as one kill; what its damage types spread has a limit of its own (group-spread.test.ts).
  const mostKills = /zone|Exodia/.test(label) ? 1 + 1e-6 : Infinity;
  void test(`no run of a group search is shorter than its limit: ${label}`, () => {
    const plan = planOf(weapon, pool, { objective: 'group', kills: 10, level: 60, ...request });
    const scaled = scaledFor(plan);
    const ceilingFor = (targets?: number) => defined(makeLeafCeiling(game, { ...plan, targets }, scaled), 'ceiling');
    const [group, single] = [ceilingFor(GROUP_SIZE), ceilingFor()];
    const seen = { spreads: 0, whole: 0 };
    // Sets of six, from each place of the pool on, in every slot order.
    for (let from = 0; from < pool.length; from++) {
      const orders = slotOrdersOf(game, plan)(Array.from({ length: 6 }, (_, i) => ({ name: pool[(from + i) % pool.length] })));
      for (const [at, mods] of orders.entries()) {
        const input: Build = { ...plan.base, weapon, mods };
        const hit = hitEnemy(game, resolveBuild(game, input), scaled, { steadyStatus: true, kills: plan.kills, targets: GROUP_SIZE, input });
        if (hit.timeToKill === null || hit.groupTimeToKill === null) continue;
        assert.ok(hit.groupTimeToKill >= hit.timeToKill * (1 - 1e-12));
        const run = hit.groupTimeToKill * plan.kills;
        for (const limit of [16384, run, 0.5 * run].map((seconds) => Math.min(16384, seconds))) {
          const fewest = defined(group(orders, null, limit))[at];
          assert.ok(fewest <= limit, `${String(fewest)} s, asked for at most ${String(limit)} s`);
          assert.ok(fewest > 0 && fewest < run * (1 + 1e-9), `${JSON.stringify(mods)}: at least ${String(fewest)} s, the clears take ${String(run)} s`);
        }
        const ratio = defined(group(orders, null, 16384))[at] / defined(single(orders, null, 16384))[at];
        if (hit.groupTimeToKill < hit.timeToKill * GROUP_SIZE * (1 - 1e-9)) {
          seen.spreads++;
          assert.ok(ratio > 1 - 1e-6 && ratio < mostKills, `${JSON.stringify(mods)} spreads, but its limit is ${String(ratio)} kills long`);
        } else if (Math.abs(ratio - GROUP_SIZE) < 1e-6) seen.whole++;
      }
    }
    // Both kinds of order, but for the bases that always spread.
    assert.ok(seen.spreads > 0);
    assert.equal(seen.whole > 0, !/zone|Exodia|Blast|guaranteed/.test(label), JSON.stringify(seen));
  });

  void test(`a group search keeps the same builds and leaves most orders unpriced: ${label}`, () => {
    const plan = planOf(weapon, pool, { objective: 'group', kills: 10, ...request });
    const pruned = runShard(game, plan, { limit: 5 });
    const full = runShard(game, plan, { limit: 5, prune: false });
    assert.deepEqual(pruned.top, full.top);
    assert.equal(pruned.evaluated, full.evaluated);
    assert.ok(pruned.givenUp > 0, 'nothing was given up');
  });
}
