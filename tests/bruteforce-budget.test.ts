/** The planned combination count against the budget, the safety ceiling, and the GPU cut that keeps the extension (#228). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, cutForGpu, gpuPlan, planBruteForce } from '../src/engine/bruteforce.ts';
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
  assert.equal(plan.ceilingCut, false);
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

void test('the safety ceiling cuts the extension first, keeps the first shortlist, and says the search is not proven best', () => {
  const plan = planBruteForce(snapshot, request);
  const first = planBruteForce(snapshot, { ...request, pool: plan.candidates.length - plan.added });
  const ceiling = Math.floor((first.plannedCombinations + plan.plannedCombinations) / 2);
  const cut = planBruteForce(snapshot, { ...request, plannedCeiling: ceiling });
  assert.ok(cut.ceilingCut && !cut.exhaustive);
  assert.ok(cut.plannedCombinations <= ceiling && cut.added < plan.added, `${String(cut.plannedCombinations)} / ${String(ceiling)}`);
  for (const name of first.candidates) assert.ok(cut.candidates.includes(name), `${name} was cut with the extension`);
  // The extension mods that go are the lowest-ranked ones.
  const dropped = plan.extensionMods.filter((name) => !cut.candidates.includes(name));
  const kept = plan.extensionMods.filter((name) => cut.candidates.includes(name));
  assert.ok(dropped.length > 0);
  for (const name of dropped) for (const other of kept) assert.ok(plan.candidates.indexOf(name) > plan.candidates.indexOf(other), `${name} before ${other}`);
  assert.ok(cut.notes.some((line) => line.startsWith('NOT PROVEN BEST') && line.includes(count(ceiling))), cut.notes.join(' | '));
  assert.ok(!cut.notes.some((line) => line.startsWith('Exhaustive over')));
});

void test('a ceiling that fits the plan changes nothing', () => {
  const plan = planBruteForce(snapshot, request);
  const same = planBruteForce(snapshot, { ...request, plannedCeiling: plan.plannedCombinations });
  assert.deepEqual(same.candidates, plan.candidates);
  assert.ok(!same.ceilingCut && !same.notes.some((line) => line.includes('NOT PROVEN')));
});

void test('allCombinations is cut at the ceiling by rank, lowest first', () => {
  const full = planBruteForce(snapshot, { ...request, allCombinations: true });
  assert.ok(full.exhaustive && !full.ceilingCut);
  const cut = planBruteForce(snapshot, { ...request, allCombinations: true, plannedCeiling: 100_000 });
  assert.ok(cut.ceilingCut && !cut.exhaustive && cut.plannedCombinations <= 100_000);
  assert.deepEqual(cut.candidates, full.candidates.slice(0, cut.candidates.length));
  assert.ok(cut.notes.some((line) => line.startsWith('NOT PROVEN BEST')));
});

void test('the default ceiling leaves the largest GPU tree (64 mods, 8 slots) alone', () => {
  assert.ok(choose(64, 8) < 5_000_000_000);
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

/** Seventy distinct mods of falling worth: more candidates than the GPU takes. */
function wideSnapshot() {
  const mods = Array.from({ length: 70 }, (_, i) => mod(`Wide ${String(i)}`, 5, [`+${String(200 - i * 2)}% Damage`], { polarity: null as never }));
  return makeSnapshot([weapon({}, { modClasses: ['Rifle'], name: 'Test Weapon' })], mods, [heavy]);
}

void test('a GPU plan over more than 64 mods holds 64, the best-ranked, and the extension mods of the CPU plan', () => {
  const wide = wideSnapshot();
  const gpuRequest = { weapon: 'Test Weapon', enemy: 'Heavy', level: 100, objective: 'ttk' as const, simulate: false, capacity: 400, plannedCeiling: Infinity };
  const all = planBruteForce(wide, { ...gpuRequest, allCombinations: true });
  assert.ok(all.candidates.length > 64);
  const plan = gpuPlan(wide, gpuRequest);
  assert.equal(plan.candidates.length, 64);
  assert.ok(!plan.exhaustive && plan.leftOut.length === all.candidates.length - 64);
  const extension = planBruteForce(wide, { ...gpuRequest, maxEvaluations: choose(64, plan.freeSlots) }).extensionMods;
  for (const name of extension) assert.ok(plan.candidates.includes(name), `${name} was cut from the GPU plan`);
  assert.deepEqual(plan.candidates, cutForGpu(all.candidates, extension));
});
