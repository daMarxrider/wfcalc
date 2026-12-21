import test from 'node:test';
import assert from 'node:assert/strict';
import { TopList, justBelow, raisedThreshold, cpuSearch, proxyScore } from '../src/web/gpu-search.js';
import { byCodeUnit } from '../src/sort.ts';
import { loadSnapshot } from '../src/data.ts';
import { gpuModel } from '../src/engine/gpu-model.ts';

// Candidate names in an order unlike alphabetical, so index order and name order disagree.
const names = ['Zeta', 'Alpha', 'Mid', 'Beta', 'Omega', 'Gamma'];
type Entry = [number, number[]];

const feed = (limit: number, entries: Entry[]): Entry[] => {
  const top = new TopList(limit, names);
  for (const [score, combo] of entries) top.add(score, [...combo]);
  return top.result().map(({ score, combo }: { score: number; combo: number[] }) => [score, combo]);
};

const tied: Entry[] = [[5, [0, 1]], [5, [2, 3]], [5, [1, 4]], [5, [3, 5]], [5, [0, 5]], [5, [2, 4]]];
const shuffles = (list: Entry[]): Entry[][] => [list, [...list].reverse(), [...list.slice(3), ...list.slice(0, 3)], [list[2], list[5], list[0], list[4], list[1], list[3]]];

void test('tied combinations: the kept set and order do not depend on arrival order', () => {
  for (const limit of [2, 3, 6]) {
    const [first, ...others] = shuffles(tied).map((order) => feed(limit, order));
    for (const other of others) assert.deepEqual(other, first, `limit ${String(limit)}`);
  }
});

void test('tied combinations are ordered by sorted mod names', () => {
  const kept = feed(6, tied).map(([, combo]) => combo.map((i) => names[i]).sort(byCodeUnit).join('+'));
  assert.deepEqual(kept, [...kept].sort(byCodeUnit));
  assert.equal(kept[0], 'Alpha+Omega');
});

/** A list of two, filled and trimmed so it is full before the challenger arrives. */
const fullThen = (challenger: Entry): Entry[] => {
  const top = new TopList(2, names);
  top.add(9, [0, 1]); // Alpha+Zeta
  top.add(5, [2, 3]); // Beta+Mid
  top.trim();
  top.add(...challenger);
  return top.result().map(({ score, combo }) => [score, combo]);
};

void test('a full list: a challenger tying the last place loses when its names sort later', () => {
  // Omega+Zeta sorts after Beta+Mid
  assert.deepEqual(fullThen([5, [0, 4]]).map(([, combo]) => combo), [[0, 1], [2, 3]]);
});

void test('a full list: a challenger tying the last place wins when its names sort earlier', () => {
  // Alpha+Gamma sorts before Beta+Mid
  assert.deepEqual(fullThen([5, [1, 5]]).map(([, combo]) => combo), [[0, 1], [1, 5]]);
});

void test('a full list: the challenger gives the same answer arriving before the others', () => {
  const full: Entry[] = [[9, [0, 1]], [5, [2, 3]]];
  assert.deepEqual(feed(2, [[5, [1, 5]], ...full]), fullThen([5, [1, 5]]));
  assert.deepEqual(feed(2, [[5, [0, 4]], ...full]), fullThen([5, [0, 4]]));
});

void test('the threshold is the last place score, and a lower score is dropped', () => {
  const top = new TopList(2, names);
  top.add(9, [0, 1]); top.add(5, [2, 3]); top.trim();
  assert.equal(top.threshold, 5);
  top.add(4, [4, 5]);
  assert.equal(top.result().length, 2);
});

void test('without ties nothing changes: higher scores first, lower ones dropped', () => {
  const entries: Entry[] = [[3, [0, 1]], [8, [2, 3]], [1, [4, 5]], [6, [1, 2]], [7, [0, 5]], [2, [3, 4]], [0, [0, 2]]];
  assert.deepEqual(feed(3, entries).map(([score]) => score), [8, 7, 6]);
  assert.deepEqual(feed(3, [...entries].reverse()), feed(3, entries));
  // Many entries so trims happen mid-stream.
  const many: Entry[] = Array.from({ length: 50 }, (_, i) => [1 + ((i * 7) % 50), [i % 6, (i + 1) % 6]]);
  const best = [...many].sort((a, b) => b[0] - a[0]).slice(0, 4).map(([score]) => score);
  assert.deepEqual(feed(4, many).map(([score]) => score), best);
});

void test('justBelow is the previous float32, so a strict shader test keeps ties', () => {
  const score = Math.fround(123.456);
  const below = justBelow(score);
  assert.ok(below < score);
  assert.equal(Math.fround(below), below);
  assert.equal(justBelow(0), 0);
  assert.equal(justBelow(1), 1 - 2 ** -24);
});

void test('raisedThreshold: just below the K-th best when that clears the bar, so its ties stay', () => {
  const kth = Math.fround(7.5);
  const raised = raisedThreshold(2, [9, 8, kth, 3, 1], 3);
  assert.equal(raised, justBelow(kth));
  assert.ok(raised < kth && raised > 2);
});

void test('raisedThreshold: the strict K-th best when the float below it does not clear the bar', () => {
  const bar = justBelow(Math.fround(7.5));
  const raised = raisedThreshold(bar, [9, 8, Math.fround(7.5), 3], 3);
  assert.equal(raised, Math.fround(7.5));
});

void test('raisedThreshold: a small bump when the K-th best is not above the bar, and always above it', () => {
  assert.equal(raisedThreshold(8, [9, 8, 3], 3) > 8, true);
  assert.ok(raisedThreshold(0, [0], 1) > 0, 'a zero bar with a zero K-th best still moves up');
  assert.equal(raisedThreshold(8, [9, 8, 3], 3), 8 * 1.0001);
  for (const bar of [0, 1e-35, 4, 7.5]) assert.ok(raisedThreshold(bar, [7.5, 7.5, 7.5, 7.5], 2) > bar);
  assert.equal(raisedThreshold(0, [5, 5, 5], 5), justBelow(5), 'fewer hits than keep uses the lowest');
});

const snapshot = loadSnapshot();
const rankKey = (combo: number[], model: { candidates: string[] }): string => combo.map((i) => model.candidates[i]).sort(byCodeUnit).join('|');

void test('cpuSearch keeps the name-ordered best when many combinations tie', () => {
  const model = gpuModel(snapshot, { weapon: 'Kuva Bramma', enemy: 'Charger', level: 150, pool: 14, simulate: false, kills: 1, limit: 1 }, 30);
  const all: { score: number; key: string }[] = [];
  const n = model.candidates.length;
  const pick = (start: number, chosen: number[]): void => {
    if (chosen.length === model.slots) { all.push({ score: proxyScore(model, chosen), key: rankKey(chosen, model) }); return; }
    for (let i = start; i < n; i++) pick(i + 1, [...chosen, i]);
  };
  pick(0, []);
  all.sort((a, b) => b.score - a.score || byCodeUnit(a.key, b.key));
  assert.deepEqual(cpuSearch(model, 9).map(({ combo }) => rankKey(combo, model)), all.slice(0, 9).map(({ key }) => key));
});
