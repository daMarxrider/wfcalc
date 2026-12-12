/** Equal-score builds rank the same whatever the worker count (#233). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, planBruteForce, runShard } from '../src/engine/bruteforce.ts';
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

void test('a kept list is the same however the leaves are split into shards', () => {
  const plan = planBruteForce(snapshot, hek);
  const whole = runShard(snapshot, plan, { limit: 20 }).top;
  const parts = [0, 1, 2, 3].map((shard) => runShard(snapshot, plan, { shard, shards: 4, limit: 20 }));
  const merged = parts.flatMap((part) => part.top).toSorted(byScore).slice(0, 20);
  assert.ok(new Set(whole.map((entry) => entry.score)).size < whole.length, 'the case has equal scores in the kept list');
  assert.deepEqual(names(merged), names(whole));
});

void test('Hek vs Corpus Tech: 1 and 4 workers give the identical ordered list', async () => {
  const run = (workers: number) => bruteForce(snapshot, { ...hek, simulate: false, limit: 20, workers });
  const [one, four] = [await run(1), await run(4)];
  assert.equal(four.workers, 4);
  assert.deepEqual(four.builds, one.builds);
});
