/** The slot orders of a set (element-orders.ts elementalOrders) against the plain way to write them down, on every subset of a list of mods. */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { BuildMod } from '../src/engine/build.ts';
import { elementalOrders, type TauRole } from '../src/engine/element-orders.ts';
import type { BaseElement } from '../src/types.ts';

// Two mods of one element, two of one physical type, and plain ones between them.
const MODS: [string, BaseElement | null, TauRole][] = [
  ['Plain A', null, null], ['Heat', 'heat', null], ['Slash', null, 'slash'], ['Cold', 'cold', null], ['Tau', null, 'tau'], ['Heat Too', 'heat', null],
  ['Impact', null, 'impact'], ['Toxin', 'toxin', null], ['Slash Too', null, 'slash'], ['Electricity', 'electricity', null], ['Plain B', null, null],
];
const rowOf = new Map(MODS.map((row) => [row[0], row]));
const elementOf = (name: string): BaseElement | null => rowOf.get(name)?.[1] ?? null;
const roleOf = (name: string): TauRole => rowOf.get(name)?.[2] ?? null;

/** `mods` with those of each group of `keys` first, in the order of the groups; every mod keeps its place in its group. */
const grouped = <K>(mods: BuildMod[], keyOf: (name: string) => K, keys: K[]): BuildMod[] => [
  ...keys.flatMap((key) => mods.filter((mod) => keyOf(mod.name) === key)), ...mods.filter((mod) => !keys.includes(keyOf(mod.name))),
];

void test('each slot order groups the elements in its order, then the plain mods; a Tau mod adds one for each other physical type', () => {
  let withTau = 0;
  for (let bits = 1; bits < 1 << MODS.length; bits++) {
    const mods = MODS.filter((_, i) => bits & (1 << i)).map(([name]) => ({ name }));
    const paired = elementalOrders(mods, elementOf, ['heat']);
    const elementsIn = (order: BuildMod[]): BaseElement[] => [...new Set(order.map((mod) => elementOf(mod.name)).filter((element) => element !== null))];
    for (const order of paired) assert.deepEqual(order, elementsIn(mods).length < 2 ? mods : grouped(mods, elementOf, elementsIn(order)));
    // The mods themselves, not copies: a search keeps thousands of orders.
    assert.ok(paired.flat().every((mod) => mods.includes(mod)));
    const types = [...new Set(mods.map((mod) => roleOf(mod.name)).filter((role) => role !== null && role !== 'tau'))];
    const leads = mods.some((mod) => mod.name === 'Tau') && types.length > 1;
    if (leads) withTau++;
    const expected = paired.flatMap((order) => {
      const first = order.map((mod) => roleOf(mod.name)).find((role) => role !== null && role !== 'tau');
      return leads ? [order, ...types.filter((type) => type !== first).map((type) => grouped(order, roleOf, [type]))] : [order];
    });
    assert.deepEqual(elementalOrders(mods, elementOf, ['heat'], roleOf), expected);
  }
  assert.ok(withTau > 100);
});

void test('a set asks for the element of each mod once, however many orders it has', () => {
  const asked: string[] = [];
  const mods = MODS.map(([name]) => ({ name }));
  const orders = elementalOrders(mods, (name) => { asked.push(name); return elementOf(name); }, []);
  assert.ok(orders.length > 1);
  assert.deepEqual(asked, mods.map((mod) => mod.name));
});
