/** Equal-score builds rank the same whatever the worker count (#233). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, keepTop, mergeTop, planBruteForce, runShard, scoreCombinations, type ScoredCombination } from '../src/engine/bruteforce.ts';
import { byScore } from '../src/sort.ts';

const build = (score: number, ...names: string[]): { score: number; mods: { name: string }[] } => ({ score, mods: names.map((name) => ({ name })) });

void test('byScore: higher score first, equal scores by sorted mod names, then slot order', () => {
  assert.ok(byScore(build(2, 'Z'), build(1, 'A')) < 0);
  assert.ok(byScore(build(1, 'A'), build(2, 'Z')) > 0);
  assert.ok(byScore(build(1, 'B', 'A'), build(1, 'A', 'C')) < 0, 'A,B before A,C whatever the slot order');
  assert.ok(byScore(build(1, 'A', 'C'), build(1, 'B', 'A')) > 0);
  assert.ok(byScore(build(1, 'A'), build(1, 'A', 'B')) < 0, 'a prefix comes first');
  assert.ok(byScore(build(1, 'A', 'B'), build(1, 'B', 'A')) < 0, 'same set: slot order decides');
  assert.equal(byScore(build(1, 'A', 'B'), build(1, 'A', 'B')), 0);
  const shuffled = [build(1, 'C'), build(1, 'A'), build(1, 'B')];
  const sorted = shuffled.toSorted(byScore);
  assert.deepEqual(sorted.map((entry) => entry.mods[0].name), ['A', 'B', 'C']);
});

const snapshot = loadSnapshot();
const hek = { weapon: 'Hek', enemy: 'Corpus Tech', level: 150, pool: 11, kills: 1 };
const names = (top: { score: number; mods: { name: string }[] }[]): string[] => top.map((entry) => `${String(entry.score)} ${entry.mods.map((mod) => mod.name).join(',')}`);

const scored = (score: number, ...mods: string[]): ScoredCombination => build(score, ...mods) as ScoredCombination;
const listOf = (top: ScoredCombination[]): string[] => top.map((entry) => entry.mods.map((mod) => mod.name).join(','));

void test('keepTop: a full list keeps the same tied build whichever arrives first', () => {
  for (const order of [['B', 'A'], ['A', 'B']]) {
    const top: ScoredCombination[] = [];
    for (const name of order) keepTop(top, scored(1, name), 1);
    assert.deepEqual(listOf(top), ['A']);
  }
  const top: ScoredCombination[] = [];
  for (const entry of [scored(1, 'C'), scored(3, 'Z'), scored(1, 'A'), scored(2, 'M'), scored(1, 'B')]) keepTop(top, entry, 4);
  assert.deepEqual(listOf(top), ['Z', 'M', 'A', 'B']);
});

void test('keepTop: builds that sort last are appended to a list that is not full, and a worse or identical one is dropped from a full list', () => {
  const top: ScoredCombination[] = [];
  for (const [score, name] of [[3, 'X'], [2, 'Y'], [1, 'Z']] as const) keepTop(top, scored(score, name), 3);
  assert.deepEqual(listOf(top), ['X', 'Y', 'Z']);
  keepTop(top, scored(0, 'W'), 3);
  keepTop(top, scored(1, 'Z'), 3);
  assert.deepEqual(listOf(top), ['X', 'Y', 'Z']);
});

void test('mergeTop and the whole walk agree, whatever order the shards come in', () => {
  const plan = planBruteForce(snapshot, hek);
  const whole = runShard(snapshot, plan, { limit: 20 });
  const parts = [0, 1, 2, 3].map((shard) => runShard(snapshot, plan, { shard, shards: 4, limit: 20 }));
  assert.ok(new Set(whole.top.map((entry) => entry.score)).size < whole.top.length, 'the case has equal scores in the kept list');
  assert.deepEqual(names(mergeTop(parts, 20)), names(whole.top));
  assert.deepEqual(names(mergeTop(parts.toReversed(), 20)), names(whole.top));
});

void test('scoreCombinations ranks the same combinations the same in any input order', () => {
  const plan = planBruteForce(snapshot, hek);
  const candidates = new Set(plan.candidates);
  const combinations = runShard(snapshot, plan, { limit: 80 }).top.map((entry) => entry.mods.map((mod) => mod.name).filter((name) => candidates.has(name)));
  for (const limit of [60, 20, 13, 7]) {
    const forward = scoreCombinations(snapshot, plan, combinations, limit).top;
    const backward = scoreCombinations(snapshot, plan, combinations.toReversed(), limit).top;
    assert.deepEqual(names(backward), names(forward), `limit ${String(limit)}`);
  }
});

void test('Hek vs Corpus Tech time to kill, simulated: 1 and 4 workers give the identical ordered list', async () => {
  const run = (workers: number) => bruteForce(snapshot, { ...hek, objective: 'ttk', simulate: true, limit: 20, workers });
  const [one, four] = [await run(1), await run(4)];
  assert.equal(four.workers, 4);
  const times = one.builds.map((entry) => entry.timeToKill);
  assert.ok(times.some((time, i) => i > 0 && time !== null && time === times[i - 1]), 'the list has a pair of equal times to kill');
  assert.deepEqual(four.builds, one.builds);
});
