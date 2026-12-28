/**
 * The Virtuos converters (#466, wiki: Virtuos Forge): 24% per rank, 96% at max rank ("not 98% as shown
 * in-game"). Several split min(sum, 98%) by their own shares; the rest stays Void.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuild } from '../src/engine/build.ts';
import { loadSnapshot } from '../src/data.ts';
import { close } from './builders.ts';

const snapshot = loadSnapshot();
/** An amp of exactly 1,000 Void a shot. */
const AMP = 'Rahn Prism / Propa Scaffold / Certus Brace';
type Arcane = [name: string, rank?: number];
const damageWith = (...arcanes: Arcane[]) => {
  const { damage, warnings } = resolveBuild(snapshot, { weapon: AMP, mods: [], quantize: false, arcanes: arcanes.map(([name, rank]) => ({ name: `Virtuos ${name}`, rank })) });
  assert.deepEqual(warnings, []);
  close(damage.projectileTotal, 1000);
  return damage.perProjectile;
};
const assertDamage = (arcanes: Arcane[], amounts: Record<string, number>) => {
  const damage = damageWith(...arcanes) as Record<string, number | undefined>;
  for (const type of new Set([...Object.keys(damage), ...Object.keys(amounts)])) close(damage[type] ?? 0, amounts[type] ?? 0);
};

void test('one converter: 24% / 48% / 72% / 96% by rank, for each of the four', () => {
  for (const [name, type] of [['Forge', 'heat'], ['Surge', 'electricity'], ['Spike', 'puncture'], ['Trojan', 'viral']]) {
    [240, 480, 720, 960].forEach((amount, rank) => { assertDamage([[name, rank]], { void: 1000 - amount, [type]: amount }); });
    assertDamage([[name]], { void: 40, [type]: 960 });
  }
});

void test('two at max rank share 98%: Forge and Surge make 980 Radiation and leave 20 Void, in either order', () => {
  assertDamage([['Forge'], ['Surge']], { void: 20, radiation: 980 });
  assertDamage([['Surge'], ['Forge']], { void: 20, radiation: 980 });
});

void test('the wiki\'s example: Forge at max rank with Trojan at rank 2 gives 560 Heat and 420 Viral, in either order', () => {
  assertDamage([['Forge'], ['Trojan', 2]], { void: 20, heat: 560, viral: 420 });
  assertDamage([['Trojan', 2], ['Forge']], { void: 20, heat: 560, viral: 420 });
});

void test('two below 98% together convert their full shares', () => {
  assertDamage([['Forge', 0], ['Trojan', 1]], { void: 280, heat: 240, viral: 480 });
  // 48% + 48% = 96%, still under the cap; 24% + 96% = 120% is not.
  assertDamage([['Forge', 1], ['Spike', 1]], { void: 40, heat: 480, puncture: 480 });
  assertDamage([['Forge', 0], ['Spike', 3]], { void: 20, heat: 980 * 0.2, puncture: 980 * 0.8 });
});
