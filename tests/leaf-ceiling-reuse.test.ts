/**
 * What a search's ceiling (leaf-ceiling.ts) keeps between its questions and uses again: a mod's mirror by its name, the types
 * of an element hierarchy, one pair of damage lists for the slot orders of a set. An answer may not depend on what was asked before.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { BuildMod } from '../src/engine/build.ts';
import { makeFightLimit, makeLeafCeiling, orderCeilings, type OrderCeiling } from '../src/engine/leaf-ceiling.ts';
import { slotOrdersOf, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { drawn, game, planOf, scaledFor, seeded } from './leaf-ceiling-check.ts';

const named = (...names: string[]): BuildMod[] => names.map((name) => ({ name }));

/** Asks one search for every set in turn, and a new search, which has nothing kept, for each slot order by itself. */
function checkReuse(weapon: string, sets: BuildMod[][], { request = {}, exilus = null }: { request?: Partial<BruteForceRequest>; exilus?: BuildMod | null } = {}): OrderCeiling[][] {
  const plan = planOf(weapon, [], request);
  const scaled = scaledFor(plan);
  const fresh = (order: BuildMod[], limit: number): OrderCeiling | undefined => orderCeilings(game, plan, scaled)?.([order], exilus, limit)?.[0];
  const kept = orderCeilings(game, plan, scaled);
  assert.ok(kept);
  return sets.map((mods) => {
    const orders = slotOrdersOf(game, plan)(mods);
    for (const limit of [16384, 5]) {
      const alone = orders.map((order) => fresh(order, limit));
      assert.ok(alone.every((one) => one !== undefined), `no answer for ${JSON.stringify(mods)}`);
      assert.deepEqual(kept(orders, exilus, limit), alone, JSON.stringify(mods));
    }
    return kept(orders, exilus, 16384) ?? [];
  });
}

void test('the slot orders of a set are answered as each is by itself: every pairing of four elements, Tau, an innate element', () => {
  const elements = named('Hellfire', 'Primed Cryo Rounds', 'Infected Clip', 'Stormbringer');
  // Every choice of the four, so hierarchies of one to four elements that differ in one place.
  const sets = Array.from({ length: 15 }, (_, i) => [...named('Serration'), ...elements.filter((__, at) => (i + 1) & (1 << at))]);
  const several = checkReuse('Soma Prime', sets).filter((orders) => orders.length > 1);
  assert.ok(several.length >= 5);
  // The orders of a set deal other types: lists that kept something of the order before would show.
  for (const orders of several) assert.notDeepEqual(orders[0].most, orders[1].most);
  checkReuse('Soma Prime', sets.toReversed());
  // The Ignis Wraith deals Heat, which goes last in the hierarchy unless a mod adds it.
  checkReuse('Ignis Wraith', sets);
  checkReuse('Soma Prime', sets.map((set) => [...set, ...named('Sensate Rounds', 'Rupture', 'Sawtooth Clip')]), { request: { enemy: 'Corpus Tech' } });
});

void test('a mod at two ranks, and a mod of a set with other pieces beside it, are not taken for one another', () => {
  const [[full], [low]] = checkReuse('Soma Prime', [named('Serration'), [{ name: 'Serration', rank: 2 }], named('Serration')]);
  assert.ok(low.most.direct.health < full.most.direct.health);
  // Sacrificial Steel is worth more with Sacrificial Pressure beside it.
  const [[alone], [both]] = checkReuse('Nikana Prime', [named('Sacrificial Steel'), named('Sacrificial Steel', 'Sacrificial Pressure'), named('Sacrificial Steel')]);
  const [[plain]] = checkReuse('Nikana Prime', [named('Sacrificial Pressure')]);
  assert.ok(both.most.direct.health > alone.most.direct.health && both.most.direct.health > plain.most.direct.health);
});

for (const [weapon, request, always] of [
  ['Hek', { enemy: 'Corpus Tech' }, ['Toxic Barrage', 'Primed Charged Shell']],
  ['Nikana Prime', {}, ['Virulent Scourge', 'Vicious Frost']],
  ['Torid', { base: { incarnon: ['form'] } }, ['Infected Clip', 'Hellfire']],
] as [string, Partial<BruteForceRequest>, string[]][]) {
  void test(`random sets are answered as by a search that has met no other: ${weapon}`, () => {
    const plan = planOf(weapon, [], request);
    const sets = [...drawn({ weapon, request, always }, plan, seeded(7))].map(({ mods }) => mods);
    checkReuse(weapon, sets, { request });
  });
}

/** The texts looked up in a Map while `work` runs. */
function textsLookedUp(t: test.TestContext, work: () => void): string[] {
  const get = t.mock.method(Map.prototype, 'get');
  try { work(); } finally { get.mock.restore(); }
  return get.mock.calls.map((call) => call.arguments[0] as unknown).filter((key) => typeof key === 'string');
}

void test('a slot order asks for the mirror of each mod by name and for nothing else by a text', (t) => {
  const plan = planOf('Nikana Prime', [], {});
  const scaled = scaledFor(plan);
  const ceiling = makeLeafCeiling(game, plan, scaled);
  const fights = makeFightLimit(game, plan, scaled);
  assert.ok(ceiling && fights);
  const orders = slotOrdersOf(game, plan)(named('Primed Pressure Point', 'Virulent Scourge', 'Vicious Frost', 'Volcanic Edge', 'Organ Shatter', 'Primed Fury'));
  assert.ok(orders.length > 1);
  const ask = (): void => {
    ceiling(orders, null, 100);
    fights(orders[0], null, 100);
  };
  // The first time each mod is mirrored and each hierarchy paired.
  ask();
  assert.deepEqual(textsLookedUp(t, ask), [...orders, orders[0]].flat().map((mod) => mod.name));
});
