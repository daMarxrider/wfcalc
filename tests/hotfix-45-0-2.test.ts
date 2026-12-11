/**
 * Hotfix 45.0.2 (#209): the renamed Caustic mods still load under their old names, Stena-Zix
 * (like Arquebex and exalted weapons) ignores a riven, and mod drain follows DE's export.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuild } from '../src/engine/build.ts';
import { byExactName, loadSnapshot } from '../src/data.ts';
import { search } from '../src/engine/search.ts';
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

void test('Stena-Zix (since 45.0.2) and Arquebex ignore a riven; companion weapons keep theirs', () => {
  const total = (weapon: string, withRiven: boolean) => resolveBuild(real, { weapon, mods: [], ...(withRiven ? { riven } : {}) }).damage.projectileTotal;
  const stena = resolveBuild(real, { weapon: 'Stena-Zix', mods: [], riven });
  assert.equal(stena.damage.projectileTotal, total('Stena-Zix', false));
  assert.ok(stena.warnings.some((line) => line.includes('no riven slot')), JSON.stringify(stena.warnings));
  // Robotic weapons take Companion Weapon rivens (wiki Riven Mods).
  for (const weapon of ['Vulklok', 'Akaten', 'Braton']) assert.ok(total(weapon, true) > total(weapon, false), weapon);
});

void test('the search gives no slot or drain to a riven the weapon cannot take', () => {
  const request = { weapon: 'Arquebex', enemy: 'Bombard', level: 100, limit: 1 };
  const plain = search(real, request).builds[0];
  const withRiven = search(real, { ...request, base: { riven } }).builds[0];
  assert.deepEqual([withRiven.mods.length, withRiven.capacityUsed], [plain.mods.length, plain.capacityUsed]);
  assert.ok(search(real, { ...request, base: { riven } }).assumptions.some((line) => line.includes('no riven slot')));
});

void test('the search takes old mod names in mustInclude and exclude', () => {
  const request = { weapon: 'Braton Prime', enemy: 'Bombard', level: 100, limit: 1 };
  assert.ok(search(real, { ...request, mustInclude: ['Caustic Trigger'] }).builds[0].mods.some((mod) => mod.name === 'Caustic Induction'));
  assert.ok(!search(real, { ...request, exclude: ['Caustic Trigger'] }).builds[0].mods.some((mod) => mod.name === 'Caustic Induction'));
});

void test('mod drain comes from DE\'s export where the wiki module is wrong', () => {
  // Wiki pages' own cost tables: Split Chamber 10 -> 15, Point Strike 4 -> 9, Flawed Chilling Grasp 2 -> 5; Sensate Barrel is an Uncommon 4.
  assert.deepEqual(['Split Chamber', 'Point Strike', 'Flawed Chilling Grasp', 'Sensate Barrel'].map((name) => real.mods[name].baseDrain), [10, 4, 2, 4]);
  // Two export cards are named Health Conversion (the Tau one is Unairu): the Warframe mod stays Vazarin.
  assert.equal(real.mods['Health Conversion'].polarity, 'vazarin');
  assert.equal(real.mods['Sensate Barrel'].rarity, 'Uncommon');
});
