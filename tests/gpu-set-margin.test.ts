/** The GPU all-rounder's shortlists, one per enemy (#542): setMargin above 1 proves that no build outside them is the set's best. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, bruteForceFromCombinations, gpuPlan } from '../src/engine/bruteforce.ts';
import { gpuModel, type GpuModel } from '../src/engine/gpu-model.ts';
import { cpuSearch, setMargin } from '../src/web/gpu-search.js';
import { close, defined } from './builders.ts';

const snapshot = loadSnapshot();
// Three free slots, and faction mods to choose from: the best build on one enemy is poor on the other.
const request = {
  weapon: 'Hek', level: 150, simulate: false, factionMods: true, limit: 1, workers: 1,
  fixed: ['Primed Point Blank', 'Galvanized Hell', 'Primed Ravage', 'Blunderbuss', 'Vicious Spread'],
};
const ENEMIES = ['Heavy Gunner', 'Corpus Tech'];
const WEIGHTS = [1, 3];

interface Winner { combo: number[]; score: number }
const nameKey = (model: GpuModel, combo: number[]): string => combo.map((i) => model.candidates[i]).sort((a, b) => (a < b ? -1 : 1)).join('|');
const every = ENEMIES.map((enemy) => {
  const model = gpuModel(snapshot, { ...request, enemy });
  return { model, winners: cpuSearch(model, model.combinations) };
});

/** Weighted mean of best / score over the enemies. */
const meanRatio = (scores: number[]): number => scores.reduce((sum, score, e) => sum + (WEIGHTS[e] * every[e].winners[0].score) / score, 0) / WEIGHTS.reduce((a, b) => a + b, 0);

const scoresByName = every.map(({ model, winners }) => new Map(winners.map(({ combo, score }) => [nameKey(model, combo), score])));
/** Every build that kills both enemies, with its ratio on the set, best first. */
const onSet = [...scoresByName[0]].filter(([name, score]) => score > 0 && (scoresByName[1].get(name) ?? 0) > 0)
  .map(([name, score]) => ({ name, ratio: meanRatio([score, defined(scoresByName[1].get(name))]) }))
  .sort((a, b) => a.ratio - b.ratio);

function shortlists(keep: number): { margin: number; union: Set<string>; lists: { model: GpuModel; winners: Winner[]; weight: number }[] } {
  const lists = every.map(({ model, winners }, e) => ({ model: { ...model, keep }, winners: winners.slice(0, keep), weight: WEIGHTS[e] }));
  return { margin: setMargin(lists), lists, union: new Set(lists.flatMap(({ model, winners }) => winners.map(({ combo }) => nameKey(model, combo)))) };
}

void test('the premise: the two models list the same mods in different orders', () => {
  assert.notDeepEqual(every[0].model.candidates, every[1].model.candidates);
  assert.deepEqual(new Set(every[0].model.candidates), new Set(every[1].model.candidates));
});

void test('short lists that miss the best compromise build are not called complete', () => {
  const { margin, union } = shortlists(1);
  assert.ok(!union.has(onSet[0].name), 'the premise: the best build on the set is on no list');
  assert.ok(margin < 1, String(margin));
});

void test('whenever the margin is above 1, the best build on the set is on some list', () => {
  let proven = 0;
  for (let keep = 1; keep < onSet.length / 2; keep = Math.ceil(keep * 1.5)) {
    const { margin, union } = shortlists(keep);
    if (margin <= 1) continue;
    proven++;
    assert.ok(union.has(onSet[0].name), `keep ${String(keep)}, margin ${String(margin)}`);
  }
  assert.ok(proven > 0, 'no list length was proven complete');
});

void test('the margin is the mean of best / last kept score over the best ratio on the lists, by the weights', () => {
  const keep = 300;
  const { margin, lists } = shortlists(keep);
  const tops = new Set(lists.flatMap(({ model, winners }) => winners.slice(0, 50).map(({ combo }) => nameKey(model, combo))));
  const best = defined(onSet.find((build) => tops.has(build.name)));
  close(margin, meanRatio(every.map(({ winners }) => winners[keep - 1].score)) / best.ratio);
});

void test('a list that is not full holds every build, and an empty one proves nothing', () => {
  const { lists } = shortlists(10);
  assert.equal(setMargin([{ ...lists[0], winners: every[0].winners, model: { ...every[0].model, keep: every[0].winners.length + 1 } }, lists[1]]), 1e9);
  assert.equal(setMargin([{ ...lists[0], winners: [] }, lists[1]]), 0);
});

void test('the result says whether the shortlists are proven complete', async () => {
  const enemies = [];
  for (const enemy of ENEMIES) enemies.push({ enemy, best: defined((await bruteForce(snapshot, { ...request, enemy, pool: 12 })).best) });
  const set = { ...request, enemies };
  const combos = [gpuPlan(snapshot, set).candidates.filter((name) => ['Scattering Inferno', 'Toxic Barrage', 'Accelerated Blast'].includes(name))];
  assert.equal(combos[0].length, 3);
  const note = async (margin: number | undefined, combinations = combos): Promise<string> => (await bruteForceFromCombinations(snapshot, set, combinations, { combinations: 1, elapsedMs: 0, margin })).notes[0];
  assert.match(await note(1.2), /no build outside the shortlists can beat/);
  for (const margin of [undefined, 0.9, 1]) assert.match(await note(margin), /compromise build .* can be missed/);
  assert.match(await note(1.2, [...combos, ['Not A Candidate', ...combos[0].slice(1)]]), /can be missed/, 'a skipped build could have been the best one');
});
