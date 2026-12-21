/** The planned combination count against the budget and the GPU cut that keeps the extension (#228). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, cutForGpu, gpuPlan, planBruteForce, scoreCombinations } from '../src/engine/bruteforce.ts';
import type { EnemyData } from '../src/types.ts';
import { mod, snapshot as makeSnapshot, weapon } from './builders.ts';

const snapshot = loadSnapshot();
// Plain, cut shortlist: the extension pushes the Boltor Prime plan past the budget (#225).
const request = { weapon: 'Boltor Prime', enemy: 'Corrupted Heavy Gunner', level: 150, objective: 'ttk' as const, simulate: false, maxEvaluations: 200_000 };
const count = (value: number): string => value.toLocaleString('en-US');

/** C(n, k) by the multiplicative rule, kept apart from the engine's own count. */
function choose(n: number, k: number): number {
  let result = 1;
  for (let i = 1; i <= k; i++) result = (result * (n - k + i)) / i;
  return Math.round(result);
}

void test('the plan reports its planned count and budget, and the notes say how far past the budget the extension went', () => {
  const plan = planBruteForce(snapshot, request);
  assert.equal(plan.budget, 200_000);
  assert.equal(plan.plannedCombinations, choose(plan.candidates.length, plan.freeSlots));
  assert.ok(plan.added > 0 && plan.plannedCombinations > 200_000, `not extended: ${String(plan.plannedCombinations)}`);
  const note = plan.notes.find((line) => line.includes('past the budget'));
  assert.ok(note, plan.notes.join(' | '));
  assert.ok(note.includes(`${count(plan.plannedCombinations)} combinations planned against the budget of ${count(200_000)}`), note);
  assert.ok(note.includes(`${count(plan.plannedCombinations - 200_000)} (${(plan.plannedCombinations / 200_000).toFixed(1)}x) over`), note);
});

void test('extensionMods are the mods past the first shortlist: a pool of the first shortlist size lacks exactly them', () => {
  const plan = planBruteForce(snapshot, request);
  const first = planBruteForce(snapshot, { ...request, pool: plan.candidates.length - plan.added });
  assert.equal(plan.extensionMods.length, plan.added);
  assert.deepEqual(plan.candidates.filter((name) => !first.candidates.includes(name)).toSorted((a, b) => a.localeCompare(b)), plan.extensionMods.toSorted((a, b) => a.localeCompare(b)));
  assert.deepEqual(first.extensionMods, []);
});

void test('no budget is reported with allCombinations or pool, and none is exceeded without an extension', () => {
  assert.equal(planBruteForce(snapshot, { ...request, allCombinations: true }).budget, null);
  assert.equal(planBruteForce(snapshot, { ...request, pool: 12 }).budget, null);
  const exact = planBruteForce(snapshot, { ...request, weapon: 'Sicarus Prime' });
  assert.equal(exact.added, 0);
  assert.ok(exact.plannedCombinations <= 200_000);
  assert.ok(!exact.notes.some((line) => line.includes('past the budget')));
});

void test('the result carries the planned count and the budget', async () => {
  const small = { ...request, maxEvaluations: 300 };
  const result = await bruteForce(snapshot, { ...small, workers: 1, limit: 1 });
  assert.equal(result.budget, 300);
  assert.equal(result.plannedCombinations, planBruteForce(snapshot, small).plannedCombinations);
  assert.ok(result.combinations <= result.plannedCombinations);
});

void test('cutForGpu keeps every extension mod and fills the rest by rank', () => {
  const ranked = Array.from({ length: 100 }, (_, i) => `M${String(i)}`);
  const cut = cutForGpu(ranked, ['M80', 'M97', 'M10']);
  assert.equal(cut.length, 64);
  for (const name of ['M80', 'M97', 'M10']) assert.ok(cut.includes(name), name);
  // M10 is among the best-ranked anyway: 62 of the others by rank, then the two low-ranked extension mods.
  assert.deepEqual(cut, [...ranked.slice(0, 62), 'M80', 'M97']);
});

void test('cutForGpu is the plain rank cut with no extension, and keeps the best-ranked extension mods when they alone are too many', () => {
  const ranked = Array.from({ length: 100 }, (_, i) => `M${String(i)}`);
  assert.deepEqual(cutForGpu(ranked, []), ranked.slice(0, 64));
  assert.deepEqual(cutForGpu(ranked, ranked.slice(30)), ranked.slice(30, 94));
});

const heavy: EnemyData = {
  id: 'Heavy', name: 'Heavy', faction: 'grineer', healthClass: 'Grineer', kind: 'Grineer', baseLevel: 1,
  health: 300, shield: 0, armor: 500,
  pools: [{ type: 'Alloy Armor', category: 'armor', amount: 500 }, { type: 'Cloned Flesh', category: 'health', amount: 300 }],
  toxinBypassesShields: true,
};

/**
 * `damage` Damage mods of falling worth and a critical pair that only pays off together: the
 * weapon has next to no crit, so each alone is worth little and the pair ranks last.
 */
function pairSnapshot(damage: number) {
  const mods = Array.from({ length: damage }, (_, i) => mod(`Wide ${String(i)}`, 5, [`+${String(200 - i * 2)}% Damage`], { polarity: null as never }));
  mods.push(mod('Pair CC', 5, ['+5000% Critical Chance'], { polarity: null as never }), mod('Pair CD', 5, ['+400% Critical Damage'], { polarity: null as never }));
  const stats = { impact: 100, critChance: 0.01, critMultiplier: 1 };
  return makeSnapshot([weapon(stats, { modClasses: ['Rifle'], name: 'Test Weapon' })], mods, [heavy]);
}

const pairRequest = { weapon: 'Test Weapon', enemy: 'Heavy', level: 100, objective: 'ttk' as const, simulate: false, capacity: 400 };
const PAIR = ['Pair CC', 'Pair CD'];

void test('a GPU plan over more than 64 mods keeps the mods only the extension finds, which a rank cut drops', () => {
  const wide = pairSnapshot(70);
  const all = planBruteForce(wide, { ...pairRequest, allCombinations: true });
  assert.equal(all.candidates.length, 72);
  // The pair ranks last of the 72: a plain cut by rank loses it.
  for (const name of PAIR) assert.ok(!all.candidates.slice(0, 64).includes(name), `${name} ranks inside the first 64`);
  const plan = gpuPlan(wide, pairRequest);
  assert.equal(plan.candidates.length, 64);
  for (const name of PAIR) assert.ok(plan.candidates.includes(name), `${name} was cut from the GPU plan`);
  assert.ok(!plan.exhaustive);
  assert.equal(plan.leftOut.length, 8);
  // The best build of the cut set uses the pair: with the pair cut it cannot be reached.
  const best = scoreCombinations(wide, plan, [[...PAIR, ...plan.candidates.filter((name) => !PAIR.includes(name)).slice(0, plan.freeSlots - 2)]], 1).top[0];
  const without = scoreCombinations(wide, plan, [plan.candidates.filter((name) => !PAIR.includes(name)).slice(0, plan.freeSlots)], 1).top[0];
  assert.ok(best.score > without.score, `${String(best.score)} (pair) vs ${String(without.score)}`);
});

void test('the GPU plan plans its extension for the 64-candidate tree whatever budget the request names', () => {
  const wide = pairSnapshot(70);
  // A budget of 1 leaves the CPU shortlist at its floor (the seeds fill it), so the CPU plan has no anchors and no extension.
  const floor = planBruteForce(wide, { ...pairRequest, maxEvaluations: 1 });
  assert.deepEqual(floor.extensionMods, []);
  const tree = planBruteForce(wide, { ...pairRequest, maxEvaluations: choose(64, floor.freeSlots) });
  assert.ok(PAIR.every((name) => tree.extensionMods.includes(name)), tree.extensionMods.join(', '));
  for (const budget of [1, undefined]) {
    const plan = gpuPlan(wide, { ...pairRequest, maxEvaluations: budget });
    for (const name of PAIR) assert.ok(plan.candidates.includes(name), `${name} was cut from the GPU plan at budget ${String(budget)}`);
  }
  assert.deepEqual(gpuPlan(wide, pairRequest).candidates, cutForGpu(planBruteForce(wide, { ...pairRequest, allCombinations: true }).candidates, tree.extensionMods));
});

void test('an extension that makes the shortlist exhaustive is noted, with what was added', () => {
  const plan = planBruteForce(pairSnapshot(26), pairRequest);
  assert.ok(plan.exhaustive && plan.added === 2, `exhaustive ${String(plan.exhaustive)}, added ${String(plan.added)}`);
  const note = plan.notes.find((line) => line.startsWith('Shortlist extended past the budget'));
  assert.ok(note?.includes('2 mods were added'), plan.notes.join(' | '));
  assert.ok(!plan.notes.some((line) => line.startsWith('Exhaustive over')));
});

void test('a shortlist past the budget by its seeds alone is noted without claiming an extension', () => {
  const plan = planBruteForce(snapshot, { ...request, weapon: 'Boltor Prime', maxEvaluations: 300 });
  assert.equal(plan.added, 0);
  assert.ok(plan.plannedCombinations > 300);
  assert.ok(plan.notes.some((line) => line.startsWith("The shortlist holds the seed builds' mods") && line.includes(`${count(plan.plannedCombinations)} combinations planned`)), plan.notes.join(' | '));
  assert.ok(!plan.notes.some((line) => line.includes('extended past the budget')));
});
