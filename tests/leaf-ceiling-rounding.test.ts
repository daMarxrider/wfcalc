/**
 * Where rounding decides whether a physical type is there at all (docs/performance_research.md, appendix C, section 21). A type whose
 * bonuses take exactly all of it can keep a crumb of 1e-16, depending on the order they are added in, and any amount counts as a
 * type: at least 1 a pellet against armour. The ceiling adds the bonuses once, in the first order's order.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuild, type Build, type BuildMod } from '../src/engine/build.ts';
import type { PhysicalType } from '../src/types.ts';
import { orderCeilings } from '../src/engine/leaf-ceiling.ts';
import { checkSet, game, planOf, scaledFor } from './leaf-ceiling-check.ts';

/** Every order of three mods. */
const slotOrders = (names: string[]): BuildMod[][] => [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]].map((order) => order.map((at) => ({ name: names[at] })));

/** A Convectrix whose hits are weak enough behind armour for that 1 a pellet to show, and a riven that takes `malus` % of a type. */
function crumbs(type: PhysicalType, malus: number, { mode, steelPath, orders }: { mode?: string; steelPath: boolean; orders: BuildMod[][] }): void {
  const base: Partial<Build> = { ...(mode ? { mode } : {}), quantize: false, rivenSlot: 0, riven: { stats: ['critChance', 'multishot'], malus: type, values: { [type]: malus } } };
  const plan = planOf('Convectrix', [], { enemy: 'Corrupted Heavy Gunner', level: 200, kills: 3, steelPath, base });
  const amounts = orders.map((mods) => resolveBuild(game, { ...base, weapon: 'Convectrix', mods }).damage.perProjectile[type] ?? 0);
  // The danger: nothing left in the order asked first, a crumb in the other.
  assert.ok(amounts[0] === 0 && amounts[1] > 0 && amounts[1] < 1e-12, amounts.join(', '));
  checkSet(plan, [], { orders: 0, proven: 0, tight: 0, loose: true }, { given: orders });
}

void test('all of the type moves with Tau, but for a crumb', () => {
  const [sensate, blast, breach, frail]: BuildMod[] = [{ name: 'Sensate Shell', rank: 0 }, { name: 'Accelerated Blast' }, { name: 'Breach Loader', rank: 0 }, { name: 'Frail Momentum' }];
  crumbs('puncture', 100, { mode: 'Alt-Fire', steelPath: false, orders: [[sensate, blast, breach, frail], [sensate, breach, blast, frail]] });
});

void test('a type at exactly -100% without Tau, but for a crumb', () => {
  const [serration, shredder]: BuildMod[] = [{ name: 'Sweeping Serration' }, { name: 'Shredder' }];
  crumbs('slash', 430, { steelPath: true, orders: [[serration, shredder], [shredder, serration]] });
});

void test('a magazine that is rounded up in one slot order only', () => {
  const plan = planOf('Braton Prime', [], { enemy: 'Bombard', level: 100 });
  const orders = slotOrders(['Magnetic Capacity', 'Tainted Mag', 'Wildfire']);
  const magazines = orders.map((mods) => resolveBuild(game, { weapon: plan.weapon, mods }).magazineSize);
  // The danger: the order asked first has a round less than another one of the set.
  const [least, most] = [Math.min(...magazines), Math.max(...magazines)];
  assert.equal(most, least + 1, magazines.join(', '));
  const smallFirst = orders.toSorted((a, b) => magazines[orders.indexOf(a)] - magazines[orders.indexOf(b)]);
  const ceilings = orderCeilings(game, plan, scaledFor(plan))?.(smallFirst, null, 16384);
  assert.ok(ceilings?.every(({ firing }) => firing.magazineSize >= most), JSON.stringify(ceilings?.map(({ firing }) => firing.magazineSize)));
});
