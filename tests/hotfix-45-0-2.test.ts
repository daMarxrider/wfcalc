/**
 * Hotfix 45.0.2 (#209): the renamed Caustic mods still load under their old names, Stena-Zix
 * (like every weapon without a riven slot) ignores a riven, and mod drain follows DE's export.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuild } from '../src/engine/build.ts';
import { byExactName, loadSnapshot } from '../src/data.ts';
import { RENAMED_MODS } from '../src/web/renamed-mods.js';

const real = loadSnapshot();
const riven = { stats: ['damage', 'multishot'], malus: 'zoom', roll: 1, rank: 8 };

void test('every renamed mod resolves under its old name to the new card', () => {
  for (const [old, current] of Object.entries(RENAMED_MODS)) {
    assert.equal(real.mods[old], undefined, `${old} should be gone from the snapshot`);
    assert.equal(byExactName(real.mods, old)?.name, current);
  }
});

void test('a build saved with Caustic Trigger keeps the mod', () => {
  const resolved = resolveBuild(real, { weapon: 'Braton', mods: [{ name: 'Caustic Trigger', rank: 3 }] });
  assert.deepEqual(resolved.warnings.filter((line) => line.includes('not found')), []);
  assert.ok(resolved.damage.projectileTotal > resolveBuild(real, { weapon: 'Braton', mods: [] }).damage.projectileTotal);
});

void test('weapons without a riven slot ignore a riven (Stena-Zix since 45.0.2)', () => {
  const plain = resolveBuild(real, { weapon: 'Stena-Zix', mods: [] });
  const withRiven = resolveBuild(real, { weapon: 'Stena-Zix', mods: [], riven });
  assert.equal(withRiven.damage.projectileTotal, plain.damage.projectileTotal);
  assert.ok(withRiven.warnings.some((line) => line.includes('no riven slot')), JSON.stringify(withRiven.warnings));
  assert.ok(resolveBuild(real, { weapon: 'Braton', mods: [], riven }).damage.projectileTotal > resolveBuild(real, { weapon: 'Braton', mods: [] }).damage.projectileTotal);
});

void test('mod drain comes from DE\'s export where the wiki module is wrong', () => {
  // Wiki pages' own cost tables: Split Chamber 10 -> 15, Point Strike 4 -> 9; Sensate Barrel is an Uncommon 4.
  assert.deepEqual(['Split Chamber', 'Point Strike', 'Sensate Barrel'].map((name) => real.mods[name].baseDrain), [10, 4, 4]);
  assert.equal(real.mods['Sensate Barrel'].rarity, 'Uncommon');
});
