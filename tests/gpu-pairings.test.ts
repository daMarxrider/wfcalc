import test from 'node:test';
import assert from 'node:assert/strict';
import { pairings, shaderSource } from '../src/web/gpu-search.js';

const ELEMENTS = [0, 1, 2, 3];
const permutations = (items: number[]): number[][] => (items.length
  ? items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]))
  : [[]]);
/** What an order makes once the elements behind it (arcanes', innate) follow: its pairs, either way round. */
const made = (order: number[], tail: number[]): string => {
  const hierarchy = [...order, ...tail.filter((element) => !order.includes(element))];
  const pairs = hierarchy.flatMap((_, i) => (i % 2 ? [] : [hierarchy.slice(i, i + 2).sort((a, b) => a - b).join('+')]));
  return pairs.toSorted((a, b) => a.localeCompare(b)).join(' ');
};

void test('pairings: every result a permutation can make, each of them once, whatever elements follow', () => {
  for (let mask = 0; mask < 16; mask++) {
    const elements = ELEMENTS.filter((element) => mask & (1 << element));
    for (const tail of permutations(ELEMENTS).flatMap((order) => ELEMENTS.map((length) => order.slice(0, length)))) {
      const all = new Set(permutations(elements).map((order) => made(order, tail)));
      const ours = pairings(mask).map((order) => made(order, tail));
      assert.deepEqual(new Set(ours), all, `mask ${String(mask)}, tail ${tail.join()}`);
      assert.equal(ours.length, all.size, `mask ${String(mask)}, tail ${tail.join()}: an order twice`);
    }
  }
});

void test('the shader tries as many orders as pairings lists, from the row where they start', () => {
  const code = shaderSource({ slots: 8 });
  const table = (name: string): number[] => (new RegExp(`${name}: array<u32, \\d+> = array<u32, \\d+>\\(([^)]*)\\)`).exec(code)?.[1] ?? '').split(',').map((value) => parseInt(value, 10));
  const [orders, starts, counts] = ['PERMS', 'PERM_START', 'PERM_COUNT'].map(table);
  [0, 1, 3, 7, 15].forEach((mask, size) => {
    const rows = Array.from({ length: counts[size] }, (_, i) => orders.slice((starts[size] + i) * 4, (starts[size] + i) * 4 + size));
    assert.deepEqual(rows, pairings(mask));
  });
});
