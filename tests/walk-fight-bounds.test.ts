/**
 * The bounds from one fight of a run (docs/performance_research.md, appendix B) in the walk of the brute force:
 * the same builds are kept as with nothing given up, for less work than without the bounds.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { KeptBuilds, makeRunBound, makeScorer, planBruteForce, priceBlock, runShard, scaleTarget, slotOrdersOf, type BruteForcePlan, type BruteForceRequest, type ScorerTarget } from '../src/engine/bruteforce.ts';
import { planSet } from '../src/engine/enemy-set.ts';
import type { Snapshot } from '../src/types.ts';
import { defined } from './builders.ts';
import { countedEnemy } from './counted-enemy.ts';

const snapshot = loadSnapshot();
const KEEP = 5;

/** The game data with one enemy that counts the work done against it. */
function countedWorld(name: string): { world: Snapshot; work: () => number } {
  const { enemy, work } = countedEnemy(snapshot.enemies[name]);
  return { world: { ...snapshot, enemies: { ...snapshot.enemies, [name]: enemy } }, work };
}

/** A plan over exactly these mods, with no Exilus and no shortlist. */
function planOf(weapon: string, mods: string[], request: Partial<BruteForceRequest>): BruteForcePlan {
  const plan = planBruteForce(snapshot, { weapon, enemy: 'Bombard', level: 150, pool: 8, ...request, maxEvaluations: 1 });
  return { ...plan, exilus: null, candidates: mods };
}

/** Every set of `size` of the `count` first candidates, in the order of the walk. */
function setsOf(count: number, size: number, start = 0): number[][] {
  if (size === 0) return [[]];
  return Array.from({ length: count - start }, (_, i) => start + i).flatMap((first) => setsOf(count, size - 1, first + 1).map((rest) => [first, ...rest]));
}

/** What the walk does with the plan (runShard), its scorer built here so that the bounds can be left out. */
function walk(plan: BruteForcePlan, fightBounds: boolean): { top: unknown; work: number } {
  const { world, work } = countedWorld(plan.enemy);
  const target: ScorerTarget = {
    scaled: scaleTarget(world, plan, world.enemies[plan.enemy], plan.level), objective: plan.objective, attenuation: plan.attenuation, mode: 'steady', kills: plan.kills, fightBounds,
  };
  const kept = new KeptBuilds({ limit: KEEP });
  const ordersOf = (chosen: number[]) => slotOrdersOf(world, plan)(chosen.map((i) => ({ name: plan.candidates[i] })));
  const bound = defined(makeRunBound(world, plan.weapon, plan.base, target));
  // The walk asks a melee weapon's fights before the build is resolved too (RunBounds.fights): without the bounds, neither.
  if (!fightBounds) bound.fights = null;
  const block = { ordersOf, scoreOf: makeScorer(world, plan.weapon, plan.base, target), exilus: null, bound, kept, keepAbove: -Infinity };
  priceBlock(block, setsOf(plan.candidates.length, plan.freeSlots), () => undefined);
  return { top: kept.top, work: work() };
}

// No two mods of a list exclude each other, so every set of them is a build of the walk.
const SHOTGUN = ['Galvanized Hell', 'Galvanized Savvy', 'Primed Point Blank', 'Scattered Justice', 'Primed Ravage', 'Toxic Barrage', 'Frigid Blast', 'Shotgun Barrage', 'Primed Charged Shell', 'Scattering Inferno'];
const MELEE = ['Primed Pressure Point', 'Condition Overload', 'Blood Rush', 'Weeping Wounds', 'Organ Shatter', 'Primed Fury', 'Virulent Scourge', 'Vicious Frost', 'Volcanic Edge', 'Galvanized Steel'];
const RIFLE = ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Hellfire', 'Cryo Rounds', 'Infected Clip', 'Stormbringer', 'Vile Acceleration', 'Hunter Munitions'];

// `saves`: at most this share of the work without the bounds. Trees this small rarely give them a run to save on Tonkor and on shields.
const WALKS: { what: string; weapon: string; mods: string[]; request: Partial<BruteForceRequest>; saves?: number }[] = [
  { what: 'a shotgun, time to kill', weapon: 'Hek', mods: SHOTGUN, request: {}, saves: 0.97 },
  { what: 'a shotgun, damage per second', weapon: 'Hek', mods: SHOTGUN, request: { objective: 'dps' }, saves: 0.97 },
  { what: 'a melee weapon, kills per minute', weapon: 'Nikana Prime', mods: MELEE, request: { objective: 'kpm' }, saves: 0.7 },
  { what: 'a bow', weapon: 'Paris Prime', mods: RIFLE, request: {}, saves: 0.9 },
  { what: 'Heat and Blast', weapon: 'Tonkor', mods: RIFLE, request: {} },
  { what: 'shields', weapon: 'Paris Prime', mods: RIFLE, request: { enemy: 'Corpus Tech', level: 120 } },
];
for (const { what, weapon, mods, request, saves = 1.01 } of WALKS) {
  void test(`the walk keeps the builds of one that gives nothing up, whatever one fight rules out: ${what} (${weapon})`, () => {
    const plan = planOf(weapon, mods, request);
    const { world, work } = countedWorld(plan.enemy);
    const { top } = runShard(world, plan, { limit: KEEP });
    const done = work();
    assert.deepEqual(top, runShard(snapshot, plan, { limit: KEEP, prune: false }).top);
    const without = walk(plan, false);
    assert.deepEqual(without.top, top);
    assert.ok(done <= saves * without.work, `${String(done)} of ${String(without.work)}`);
    // The scorer built here is the walk's own, but for the bounds.
    assert.equal(done, walk(plan, true).work);
  });
}

void test('an all-rounder walk keeps the builds of one that gives nothing up', () => {
  const plan = planOf('Hek', SHOTGUN, {});
  const enemies = ['Bombard', 'Corpus Tech', 'Charger'].map((enemy) => {
    const [best] = runShard(snapshot, { ...plan, enemy }, { limit: 1 }).top;
    return { enemy, level: 150, weight: 1, best: { ranking: best.score, final: best.score } };
  });
  for (const aggregate of ['mean', 'max'] as const) {
    const set = { ...plan, set: planSet(snapshot, { enemies, aggregate }) };
    const pruned = runShard(snapshot, set, { limit: KEEP });
    assert.deepEqual(pruned.top, runShard(snapshot, set, { limit: KEEP, prune: false }).top);
    assert.ok(pruned.givenUp > 0);
  }
});
