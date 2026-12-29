/**
 * The group limit of slot orders that spread (docs/performance_research.md, appendix C, section 19): no group is cleared
 * sooner than leaf-ceiling-seconds.ts says, and no kill takes more of its neighbours' health than mostCarried allows.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runShard, slotOrdersOf, type BruteForcePlan, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build, type BuildMod } from '../src/engine/build.ts';
import { GROUP_SIZE, groupWork, hitEnemy } from '../src/engine/damage.ts';
import { makeLeafCeiling, orderCeilings } from '../src/engine/leaf-ceiling.ts';
import { mostCarried } from '../src/engine/leaf-ceiling-seconds.ts';
import { game, planOf, scaledFor } from './leaf-ceiling-check.ts';
import { defined } from './builders.ts';

const RIFLE = ['Serration', 'Split Chamber', 'Rifle Aptitude', 'Point Strike', 'Vital Sense', 'Hellfire', 'Stormbringer', 'Infected Clip', 'Cryo Rounds', 'Continuous Misery'];
const PISTOL = ['Hornet Strike', 'Barrel Diffusion', 'Lethal Torrent', 'Primed Pistol Gambit', 'Heated Charge', 'Convulsion', 'Pathogen Rounds', 'Deep Freeze', 'Perpetual Agony'];
const SHOTGUN = ['Point Blank', "Hell's Chamber", 'Shotgun Savvy', 'Ravage', 'Incendiary Coat', 'Charged Shell', 'Contagious Spread', 'Chilling Grasp', 'Lingering Torment'];
const MELEE = ['Pressure Point', 'Organ Shatter', 'Fury', 'Molten Impact', 'Shocking Touch', 'Fever Strike', 'North Wind', 'Melee Prowess', 'Lasting Sting'];

interface Seen { orders: number; sharper: number; closest: number }

/** Checks slot orders of a plan's sets that spread: their real runs, and their first fights, against what the ceiling says of them. */
function checkerOf(plan: BruteForcePlan, seen: Seen): (orders: BuildMod[][]) => void {
  const scaled = scaledFor(plan);
  const ceilings = defined(orderCeilings(game, { ...plan, targets: GROUP_SIZE }, scaled));
  const group = defined(makeLeafCeiling(game, { ...plan, targets: GROUP_SIZE }, scaled));
  const single = defined(makeLeafCeiling(game, { ...plan, targets: undefined }, scaled));
  return (orders) => {
    const all = defined(ceilings(orders, null, 16384));
    const [grouped, alone] = [group, single].map((limits) => defined(limits(orders, null, 16384)));
    for (const [at, mods] of orders.entries()) {
      if (!all[at].spreads) continue;
      const input: Build = { ...plan.base, weapon: plan.weapon, mods };
      const build = resolveBuild(game, input);
      const priced = (kills: number) => hitEnemy(game, build, scaled, { attenuation: plan.attenuation, steadyStatus: true, kills, targets: GROUP_SIZE, input });
      const label = `${plan.weapon} vs ${plan.enemy} ${JSON.stringify(mods)}`;
      const real = defined(priced(plan.kills).groupTimeToKill, label) * plan.kills;
      seen.orders++;
      if (grouped[at] > 1.2 * alone[at]) seen.sharper++;
      seen.closest = Math.max(seen.closest, grouped[at] / real);
      for (const limit of [16384, 1.5 * real, real, 0.6 * real].map((seconds) => Math.min(16384, seconds))) {
        const fewest = defined(group(orders, null, limit))[at];
        assert.ok(fewest > 0 && fewest <= limit && fewest <= real, `${label}: at least ${String(fewest)} s, asked for at most ${String(limit)} s, the clears take ${String(real)} s`);
      }
      // One fight from a full magazine that stays on the time grid: the work its spread leaves.
      const fight = priced(1);
      const seconds = defined(fight.timeToKill, label);
      if (seconds > 150) continue;
      const work = defined(fight.groupTimeToKill, label) / seconds;
      const least = groupWork(GROUP_SIZE, mostCarried(all[at])(seconds));
      assert.ok(work >= least * (1 - 1e-12), `${label}: one kill leaves ${String(work)} kills of work, at least ${String(least)}`);
    }
  };
}

// `sharper`: the least share of the orders that spread whose limit is over 1.2 times the one that takes them for a single kill.
const CASES: [string, string, string[], Partial<BruteForceRequest> & { sharper: number }][] = [
  ['Electricity and Gas on a rifle', 'Soma Prime', RIFLE, { level: 60, sharper: 0.7 }],
  ['short kills', 'Braton Prime', RIFLE, { level: 5, sharper: 0.7 }],
  ['a weapon that deals Gas itself', 'Ignis Wraith', RIFLE, { level: 60, sharper: 0.7 }],
  ['a beam with Electricity of its own, on shields', 'Amprex', RIFLE, { enemy: 'Corpus Tech', sharper: 0.7 }],
  ['Blast past ten stacks', 'Kohm', SHOTGUN, { sharper: 0.7 }],
  ['Blast from an explosion, few procs a pull', 'Tonkor', RIFLE, { level: 60, sharper: 0.7 }],
  ['on-kill stacks', 'Soma Prime', RIFLE, { base: { arcanes: ['Primary Merciless'] }, level: 60, sharper: 0.7 }],
  ['on-kill stacks on a pistol and shields', 'Lex Prime', PISTOL, { base: { arcanes: ['Secondary Merciless'] }, enemy: 'Corpus Tech', sharper: 0.7 }],
  ['melee, which never reloads', 'Nikana Prime', MELEE, { level: 60, sharper: 0.7 }],
  ['kills of minutes', 'Nikana Prime', MELEE, { sharper: 0 }],
];

for (const [label, weapon, pool, { sharper, ...request }] of CASES) {
  void test(`no group is cleared sooner than the limit of an order that spreads: ${label}`, (t) => {
    const plan = planOf(weapon, pool, { objective: 'group', kills: 4, ...request });
    const seen: Seen = { orders: 0, sharper: 0, closest: 0 };
    const check = checkerOf(plan, seen);
    for (let from = 0; from < pool.length; from++) {
      // Neighbours of the pool, and every third mod of it.
      for (const [size, stride] of [[3, 1], [6, 1], [3, 3], [5, 3]]) {
        const names = new Set(Array.from({ length: size }, (_, i) => pool[(from + stride * i) % pool.length]));
        check(slotOrdersOf(game, plan)([...names].map((name) => ({ name }))));
      }
    }
    t.diagnostic(JSON.stringify(seen));
    assert.ok(seen.orders >= 20 && seen.sharper >= sharper * seen.orders, JSON.stringify(seen));
  });

  void test(`the walk keeps the builds of one that gives nothing up: ${label}`, () => {
    const plan = planOf(weapon, pool, { objective: 'group', kills: 4, ...request });
    const pruned = runShard(game, plan, { limit: 5 });
    const full = runShard(game, plan, { limit: 5, prune: false });
    assert.deepEqual(pruned.top, full.top);
    assert.equal(pruned.evaluated, full.evaluated);
    assert.ok(pruned.givenUp > 0, 'nothing was given up');
  });
}
