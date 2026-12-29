/**
 * The steps of the proof behind the group limit of orders that spread (docs/performance_research.md, appendix C, section 19),
 * each on fights that need it: random builds come too seldom close enough to tell a broken step from a right one.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build, type BuildMod } from '../src/engine/build.ts';
import { cappedBuild, GROUP_SIZE, groupWork, hitEnemy, pullCeiling } from '../src/engine/damage.ts';
import type { ScaledEnemy } from '../src/engine/enemy.ts';
import { makeLeafCeiling, orderCeilings, type CeilingPlan, type OrderCeiling } from '../src/engine/leaf-ceiling.ts';
import { fewestGroupSeconds, mostCarried } from '../src/engine/leaf-ceiling-seconds.ts';
import { GRID_SECONDS } from '../src/engine/run-bound.ts';
import { game as real } from './leaf-ceiling-check.ts';
import { defined, weapon } from './builders.ts';

/** The game, a gun that takes a minute to reload, and one so weak that the +1 of a Gas tick (dot.ts dotEntry) is a tenth of it. */
const SLOW = weapon({ gas: 1000, heat: 25, critChance: 0, critMultiplier: 1, fireRate: 10, magazineSize: 150, reloadTime: 60 }, { name: 'Slow Reloader' });
const WEAK = weapon({ gas: 10, critChance: 0, critMultiplier: 1, fireRate: 1 }, { name: 'Weak Gas' });
const game = { ...real, weapons: { ...real.weapons, [SLOW.name]: SLOW, [WEAK.name]: WEAK } };

const named = (...names: string[]): BuildMod[] => names.map((name) => ({ name }));
const planFor = (weaponName: string): CeilingPlan => ({ weapon: weaponName, base: {}, kills: 2, attenuation: null, targets: GROUP_SIZE });

interface Asked { mods: BuildMod[]; scaled: ScaledEnemy }
function ceilingOf(plan: CeilingPlan, { mods, scaled }: Asked): OrderCeiling {
  return defined(orderCeilings(game, plan, scaled)?.([mods], null, 16384), plan.weapon)[0];
}
/** The seconds of a run's mean kill and of its mean group. */
function fought(plan: CeilingPlan, { mods, scaled }: Asked, kills = plan.kills): { kill: number; group: number } {
  const input: Build = { ...plan.base, weapon: plan.weapon, mods };
  const hit = hitEnemy(game, resolveBuild(game, input), scaled, { attenuation: null, steadyStatus: true, kills, targets: GROUP_SIZE, input });
  return { kill: defined(hit.timeToKill), group: defined(hit.groupTimeToKill) };
}

void test('a kill whose group clears sooner when it takes longer: each length is asked with the spread of the longest beside it', () => {
  // The Electricity of a kill grows with the square of its length, so group seconds can fall while the kill gets longer. This one ends in such a dip.
  const mods = named('Rifle Aptitude', 'Rifle Elementalist', 'Split Chamber', 'High Voltage');
  for (const overguard of [2850, 2985, 3300]) {
    const scaled = scaleTarget(game, { overguard }, game.enemies.Charger, 60);
    const plan = planFor('Alternox Prime');
    const real = 2 * fought(plan, { mods, scaled }).group;
    const [fewest] = defined(makeLeafCeiling(game, plan, scaled)?.([mods], null, 16384));
    assert.ok(fewest <= real, `${String(overguard)} Overguard: at least ${String(fewest)} s, the clears take ${String(real)} s`);
    assert.ok(fewest > 0.9 * real, `${String(overguard)} Overguard: ${String(fewest)} s is not close to ${String(real)} s: the case tests nothing`);
  }
});

void test('a kill at the edge of a shot carries what the moment past it fires', () => {
  // The step that kills is booked up to a few millionths of a second past the kill (appendix B, L5).
  let edges = 0;
  for (const name of ['Sancti Castanas', 'Castanas', 'Lanka']) {
    const plan = planFor(name);
    for (const enemy of ['Charger', 'Butcher', 'Crewman']) {
      for (let level = 1; level <= 40; level++) {
        const scaled = scaleTarget(game, {}, game.enemies[enemy], level);
        const { kill, group } = fought(plan, { mods: [], scaled }, 1);
        const carried = mostCarried(ceilingOf(plan, { mods: [], scaled }));
        const label = `${name} vs ${enemy} ${String(level)}, ${String(kill)} s`;
        assert.ok(group / kill >= groupWork(GROUP_SIZE, carried(kill)) * (1 - 1e-12), `${label}: carries more than the ceiling`);
        if (group / kill < groupWork(GROUP_SIZE, carried(kill)) * (1 + 1e-6)) edges++;
      }
    }
  }
  assert.ok(edges > 20, `only ${String(edges)} kills came close`);
});

void test('a fight that leaves the time grid counts as no more than the grid less a reload', () => {
  // Past its 48 steps a fight books the rate of the last one through its reloads: with a reload of a minute far more than was fired.
  const charger = scaleTarget(game, {}, game.enemies.Charger, 1);
  const scaled = { ...charger, health: 1_872_000, pools: charger.pools.map((pool) => (pool.category === 'health' ? { ...pool, amount: 1_872_000 } : pool)) };
  const plan = planFor(SLOW.name);
  const asked = { mods: [], scaled };
  const { kill, group } = fought(plan, asked);
  assert.ok(kill > 2 * GRID_SECONDS);
  const one = ceilingOf(plan, asked);
  assert.ok(group / kill < 0.7 * groupWork(GROUP_SIZE, mostCarried(one)(kill)), 'the fight carries no more than the ceiling: the case tests nothing');
  const fewest = fewestGroupSeconds(one, { kills: 2, targets: GROUP_SIZE, limit: 16384 });
  assert.ok(fewest > 0 && fewest <= 2 * (GRID_SECONDS - 60), String(fewest));
  assert.ok(defined(makeLeafCeiling(game, plan, scaled)?.([[]], null, 16384))[0] <= 2 * group);
});

const SETS: [string, string[]][] = [
  ['Soma Prime', ['Serration', 'Stormbringer', 'Rifle Aptitude', 'Vital Sense']],
  ['Soma Prime', ['Hellfire', 'Infected Clip', 'Continuous Misery', 'Point Strike', 'Tainted Mag']],
  ['Soma Prime', ['Hellfire', 'Cryo Rounds', 'Stormbringer', 'Split Chamber']],
  ['Amprex', ['Hellfire', 'Infected Clip', 'Vile Precision', 'Tainted Mag']],
  ['Ignis Wraith', ['Infected Clip', 'Malignant Force', 'Split Chamber']],
  ['Gorgon Wraith', ['Stormbringer', 'Vile Precision', 'Magazine Warp', 'Tainted Mag']],
  ['Supra Vandal', ['Hellfire', 'Cryo Rounds', 'Critical Delay']],
  ['Simulor', ['Serration', 'Cryo Rounds']],
  [WEAK.name, []],
];

void test('what a pull spreads, and the longest silence of the trigger, are at least those of the resolved build', () => {
  const seen = { chain: 0, blast: 0, spool: 0 };
  for (const [name, names] of SETS) {
    for (const enemy of ['Bombard', 'Corpus Tech']) {
      const mods = named(...names);
      const plan = planFor(name);
      const scaled = scaleTarget(game, {}, game.enemies[enemy], 100);
      const input: Build = { weapon: name, mods };
      const build = resolveBuild(game, input);
      const options = { attenuation: null, steadyStatus: true, kills: plan.kills, input };
      const fight = { snapshot: game, build, scaled, options };
      const own = pullCeiling(fight, defined(cappedBuild(fight)), 16384);
      const one = ceilingOf(plan, { mods, scaled });
      const spread = defined(one.most.spread);
      const chains = own.ticking.filter(({ type }) => type === 'electricity' || type === 'gas');
      const blast = own.ticking.find(({ type }) => type === 'blast')?.health ?? 0;
      const label = `${name} vs ${enemy} ${names.join(', ')}: ${JSON.stringify(spread)}`;
      const atLeast = (mine: number, real: number, what: string) => { assert.ok(mine >= real * (1 - 1e-9), `${label}: ${what} is ${String(real)}`); };
      atLeast(spread.tick, chains.reduce((sum, { health }) => sum + health, 0), 'a second of ticks');
      atLeast(spread.chain, chains.reduce((sum, { health, ticks }) => sum + health * ticks, 0), 'every tick');
      // A burst deals 300% where a proc deals 30%.
      atLeast(spread.burst, 10 * blast, 'a burst');
      atLeast(spread.blastProcs, (own.hit.dot.find(({ type }) => type === 'blast')?.procsPerSecond ?? 0) / own.pulls, 'the Blast procs');
      atLeast(spread.fuse, 1.5 * (1 + build.statusDurationBonus), 'the fuse');
      atLeast(defined(one.idleMost), build.reloadTime + build.spoolSeconds, 'the silence');
      if (chains.length) seen.chain++;
      if (blast > 0) seen.blast++;
      if (build.spoolSeconds > 0) seen.spool++;
    }
  }
  assert.ok(seen.chain >= 10 && seen.blast >= 4 && seen.spool >= 4, JSON.stringify(seen));
});

void test('a longer kill never carries less', () => {
  for (const [name, names] of SETS) {
    const scaled = scaleTarget(game, {}, game.enemies.Bombard, 100);
    const carried = mostCarried(ceilingOf(planFor(name), { mods: named(...names), scaled }));
    let last = 0;
    for (let seconds = 0.01; seconds < 200; seconds *= 1.01) {
      const share = carried(seconds);
      assert.ok(share >= last && share <= 1, `${name}: ${String(share)} at ${String(seconds)} s after ${String(last)}`);
      last = share;
    }
    assert.ok(last > 0, `${name} ${names.join(', ')} spreads nothing`);
  }
});
