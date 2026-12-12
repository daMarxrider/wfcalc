import test from 'node:test';
import assert from 'node:assert/strict';
import { TopList, justBelow } from '../src/web/gpu-search.js';
import { byCodeUnit } from '../src/sort.ts';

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

void test('a full list: a candidate tying the last place wins it only by name', () => {
  const full: Entry[] = [[9, [0, 1]], [5, [2, 3]]]; // Alpha+Zeta; Beta+Mid
  const lose = feed(2, [...full, [5, [0, 4]]]); // Omega+Zeta sorts after Beta+Mid
  assert.deepEqual(lose.map(([, combo]) => combo), [[0, 1], [2, 3]]);
  const win = feed(2, [...full, [5, [1, 5]]]); // Alpha+Gamma sorts before Beta+Mid
  assert.deepEqual(win.map(([, combo]) => combo), [[0, 1], [1, 5]]);
  // Same answer when the challenger comes first.
  assert.deepEqual(feed(2, [[5, [1, 5]], ...full]), win);
  assert.deepEqual(feed(2, [[5, [0, 4]], ...full]), lose);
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
});
