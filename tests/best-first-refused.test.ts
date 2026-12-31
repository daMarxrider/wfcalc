/**
 * Orders the floor of a block's start already refuses (bruteforce.ts priceBlock): counted as never priced and not stored. The kept
 * builds and the counts are those of storing them.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { KeptBuilds, priceBlock, type ScoredCombination } from '../src/engine/bruteforce.ts';
import { secondsAllowed } from '../src/engine/pruning.ts';
import { LONGEST_RUN } from '../src/engine/set-key.ts';

const KILLS = 10;
const allowedAt = (floor: number): number => secondsAllowed('ttk', KILLS, floor);
/** An order of a set of one: its run's seconds, and its cheap limit (0: nothing proven, then the exact minimum decides; null: it never scores). */
interface Order { name: string; seconds: number; cheap: number; exact?: number | null }

interface Block { counts: { orders: number; unpriced: number }; priced: string[]; /** Lengths of the lists sorted. */ sorted: number[]; shares: number[]; top: ScoredCombination[] }

/** The lengths of the lists sorted while `work` runs. A mock of the test runner cannot stand in on Array.prototype. */
function lengthsSorted(work: () => void): number[] {
  const lengths: number[] = [];
  const own = Object.getOwnPropertyDescriptor(Array.prototype, 'sort');
  assert.ok(own);
  const sort = own.value as (this: unknown[], compare?: (a: unknown, b: unknown) => number) => unknown[];
  Object.defineProperty(Array.prototype, 'sort', { ...own, value(this: unknown[], compare?: (a: unknown, b: unknown) => number) { lengths.push(this.length); return sort.call(this, compare); } });
  try { work(); } finally { Object.defineProperty(Array.prototype, 'sort', own); }
  return lengths;
}

function priceOrders(orders: Order[], { limit = 1, before = [] }: { limit?: number; before?: ScoredCombination[] } = {}): Block {
  const kept = new KeptBuilds({ limit });
  for (const build of before) kept.add(build);
  const byName = new Map(orders.map((order) => [order.name, order]));
  const orderOf = (name: string): Order => {
    const order = byName.get(name);
    assert.ok(order);
    return order;
  };
  const priced: string[] = [];
  const shares: number[] = [];
  let counts = { orders: 0, unpriced: 0 };
  const sorted = lengthsSorted(() => { counts = priceBlock({
    ordersOf: ([set]) => [[{ name: orders[set].name }]],
    scoreOf: ([{ name }]) => { priced.push(name); return KILLS / orderOf(name).seconds; },
    exilus: null, keepAbove: -Infinity, kept,
    bound: {
      secondsAllowed: allowedAt,
      fewestSeconds: ([{ name }], _exilus, most) => { const { exact = 0 } = orderOf(name); return exact === null ? null : Math.min(most, exact); },
      ceiling: (asked, _exilus, most) => asked.map(([{ name }]) => Math.min(most, orderOf(name).cheap)),
    },
  }, orders.map((_, i) => [i]), (share) => { shares.push(share); }); });
  return { counts, priced, sorted, shares, top: kept.top };
}

const FLOOR: ScoredCombination = { mods: [{ name: 'm' }], score: 1 };
const slow = (name: string): Order => ({ name, seconds: 100, cheap: 50 });

void test('orders the starting floor refuses are not sorted, and are counted as never priced', () => {
  const orders: Order[] = [slow('a'), { name: 'b', seconds: 5, cheap: 4 }, slow('c'), { name: 'd', seconds: 100, cheap: 0, exact: 60 }, { name: 'never', seconds: 1, cheap: 0, exact: null }, { name: 'open', seconds: 40, cheap: 0 }];
  const { counts, priced, sorted, top } = priceOrders(orders, { before: [FLOOR] });
  assert.deepEqual(sorted, [1]);
  // The one that never scores is counted as an order only.
  assert.deepEqual(counts, { orders: 6, unpriced: 3 });
  assert.deepEqual(priced, ['b', 'open']);
  assert.deepEqual(top.map(({ mods }) => mods[0].name), ['b']);
});

void test('an order as good as the floor is priced, and the name decides as ever', () => {
  // Its run takes 10 s, exactly what a score of 1 stands for, and its limit says so to the last digit.
  const tie = (name: string): Order => ({ name, seconds: 10, cheap: 10 });
  const first = priceOrders([tie('a')], { before: [FLOOR] });
  assert.deepEqual(first.priced, ['a']);
  assert.deepEqual(first.top.map(({ mods, score }) => [mods[0].name, score]), [['a', 1]]);
  assert.deepEqual(priceOrders([tie('z')], { before: [FLOOR] }).top, [FLOOR]);
  // At the very seconds the floor allows an order is refused, one step below it is not.
  const edge = allowedAt(1);
  assert.deepEqual(priceOrders([{ name: 'a', seconds: 10, cheap: edge }], { before: [FLOOR] }).counts, { orders: 1, unpriced: 1 });
  assert.deepEqual(priceOrders([{ name: 'a', seconds: 10, cheap: edge * (1 - 2 ** -52) }], { before: [FLOOR] }).priced, ['a']);
});

void test('without a floor nothing is refused at the start, not even a run past the longest one asked for', () => {
  const { counts, sorted, priced, top } = priceOrders([{ name: 'weak', seconds: 5 * LONGEST_RUN, cheap: 4 * LONGEST_RUN }]);
  assert.deepEqual(sorted, [1]);
  assert.deepEqual(priced, ['weak']);
  assert.equal(counts.unpriced, 0);
  assert.equal(top.length, 1);
});

void test('the shares a block reports count what is priced of all its orders', () => {
  const fast = Array.from({ length: 300 }, (_, i): Order => ({ name: `fast ${String(i)}`, seconds: 5, cheap: 1 }));
  const { shares, counts } = priceOrders([...fast, ...Array.from({ length: 300 }, (_, i) => slow(`slow ${String(i)}`))], { before: [FLOOR] });
  assert.deepEqual(shares, [0.5 + 256 / 600 / 2]);
  assert.deepEqual(counts, { orders: 600, unpriced: 300 });
});
