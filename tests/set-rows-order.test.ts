/**
 * The final order of an all-rounder search gives a slot order up once its score on the set cannot beat the build's
 * best order (setRows). Nothing may change by it: each row is the one that valuing every order whole would give.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { makeScorer, planBruteForce, runShard, scaleTarget, setRowsOf, slotOrdersOf, type BruteForcePlan, type BruteForceRequest, type ScoredCombination, type SetRow } from '../src/engine/bruteforce.ts';
import { setScore } from '../src/engine/enemy-set.ts';

const snapshot = loadSnapshot();

/** A plan over `candidates` alone, and the builds its walk keeps. */
function kept(request: BruteForceRequest, candidates: string[], limit: number): { plan: BruteForcePlan; ranked: ScoredCombination[] } {
  const plan = { ...planBruteForce(snapshot, { ...request, maxEvaluations: 1 }), exilus: null, candidates };
  // The mods back to front: the elements combine another way, so the build's own slot order is seldom its best one.
  return { plan, ranked: runShard(snapshot, plan, { limit }).top.map((winner) => ({ ...winner, mods: winner.mods.toReversed() })) };
}

/** The rows with every slot order valued on every enemy: the first of the best orders wins. */
function wholeRows(plan: BruteForcePlan, ranked: ScoredCombination[]): SetRow[] {
  const set = plan.set;
  assert.ok(set);
  const targets = set.enemies.map((entry) => ({ weight: entry.weight, best: entry.best?.final ?? 1 }));
  const scorers = set.enemies.map((entry) => makeScorer(snapshot, plan.weapon, plan.base, {
    scaled: scaleTarget(snapshot, { eximus: plan.eximus, overguard: plan.overguard, steelPath: entry.steelPath }, snapshot.enemies[entry.enemy], entry.level),
    objective: plan.objective, attenuation: plan.attenuation, mode: plan.simulate ? 'simulate' : 'plain', requireStatus: plan.requireStatus, kills: plan.kills,
  }));
  const ordersOf = slotOrdersOf(snapshot, plan);
  return ranked.map((winner) => {
    let best: { mods: SetRow['mods']; value: number[]; score: number } | null = null;
    for (const mods of ordersOf(winner.mods)) {
      const value = scorers.map((score) => score(mods, plan.exilus));
      const score = setScore(value, targets, set.aggregate);
      if (!best || score > best.score) best = { mods, value, score };
    }
    assert.ok(best);
    return { mods: best.mods, value: best.value };
  });
}

const HEK = ['Galvanized Hell', 'Galvanized Savvy', 'Primed Point Blank', "Hell's Chamber", 'Primed Ravage', 'Toxic Barrage', 'Frigid Blast', 'Shotgun Barrage', 'Primed Charged Shell', 'Scattering Inferno', 'Blaze', 'Chilling Reload'];
const SOMA = ['Galvanized Chamber', 'Galvanized Aptitude', 'Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Primed Cryo Rounds', 'Infected Clip', 'Malignant Force', 'Vile Acceleration', 'Hunter Munitions', 'Hellfire', 'Stormbringer'];
const three = (aggregate: 'mean' | 'max') => ({
  aggregate,
  enemies: [{ enemy: 'Corrupted Bombard', level: 150, best: { ranking: 0.5, final: 0.5 } }, { enemy: 'Corpus Tech', level: 150, best: { ranking: 1, final: 1 } }, { enemy: 'Ancient Healer', level: 150, best: { ranking: 2, final: 2 }, weight: 2 }],
});

const CASES: [string, BruteForceRequest, string[]][] = [
  ['simulated, the mean of three enemies', { weapon: 'Hek', ...three('mean'), simulate: true }, HEK],
  ['simulated, the worst of three enemies', { weapon: 'Soma Prime', ...three('max'), simulate: true }, SOMA],
  ['the steady estimate, one kill', { weapon: 'Hek', ...three('mean'), simulate: false, kills: 1 }, HEK],
];

for (const [name, request, candidates] of CASES) {
  void test(`all-rounder rows (${name}) are those of every slot order valued whole`, () => {
    const { plan, ranked } = kept(request, candidates, 6);
    assert.equal(ranked.length, 6);
    const rows = setRowsOf(snapshot, plan, ranked);
    const whole = wholeRows(plan, ranked);
    assert.deepEqual(rows, whole);
    const ordersOf = slotOrdersOf(snapshot, plan);
    assert.ok(ranked.some((winner) => ordersOf(winner.mods).length > 2), 'builds with several slot orders are in the case');
    const later = rows.filter((row, i) => JSON.stringify(row.mods) !== JSON.stringify(ordersOf(ranked[i].mods)[0])).length;
    assert.ok(later > 0, 'a later slot order wins somewhere: the case can tell a floor that is too high');
  });
}

void test('a build that is invalid has a row without values', () => {
  const { plan, ranked } = kept({ weapon: 'Hek', ...three('mean'), simulate: false, kills: 1 }, HEK, 1);
  const broken = [{ ...ranked[0], mods: [...ranked[0].mods, ranked[0].mods[0]] }];
  assert.deepEqual(setRowsOf(snapshot, plan, broken).map((row) => row.value), [null]);
});
