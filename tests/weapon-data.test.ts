/**
 * Weapon data from the shipped snapshot that must match the in-game arsenal (#145). Each expectation
 * comes from an arsenal screen with the mod equipped, not from our data. The fix belongs where the
 * data is built (tools/build-data.ts or its overrides), so these tests fail until a rebuild carries it.
 * Marked todo until then: drop the option when the fix lands.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot, modsForWeapon } from '../src/data.ts';
import type { Snapshot, WeaponData } from '../src/types.ts';

const snap = loadSnapshot();
const weaponNamed = (name: string): WeaponData => {
  const found = snap.weapons[name];
  assert.ok(found, `weapon ${name} is missing from the snapshot`);
  return found;
};
/** Whether the weapon's mod list offers the mod, i.e. the mod can go on it. */
const takes = (weapon: string, mod: string): boolean =>
  modsForWeapon(snap, weaponNamed(weapon)).some((candidate) => candidate.name === mod);
/** Weapons with an Incarnon form whose evolutions cannot be chosen (no perks in snapshot.incarnons). */
const formsWithoutPerks = (data: Snapshot): string[] =>
  Object.values(data.weapons)
    .filter((weapon) => weapon.incarnonForm && (data.incarnons[weapon.name] ?? []).length === 0)
    .map((weapon) => weapon.name)
    .sort((a, b) => a.localeCompare(b));

const TODO = { todo: '#145: weapon data disagrees with the arsenal' };

// Coda Bubonico takes shotgun mods in game (TheKengineer's, LeyzarGamingViews' and Brozime's builds).
void test('Coda Bubonico is a shotgun', TODO, () => {
  assert.equal(weaponNamed('Coda Bubonico').type, 'Shotgun');
});

void test('Coda Bubonico takes shotgun mods: Point Blank fits', TODO, () => {
  assert.equal(takes('Coda Bubonico', 'Point Blank'), true);
});

void test('Coda Bubonico does not take rifle mods: Serration does not fit', TODO, () => {
  assert.equal(takes('Coda Bubonico', 'Serration'), false);
});

// MHBlacky's build runs Target Acquired, a Sniper mod, on Perigale Prime.
void test('Perigale Prime takes Sniper mods: Target Acquired fits', TODO, () => {
  assert.equal(takes('Perigale Prime', 'Target Acquired'), true);
});

// A creator build runs Primed Sniper Ammo Mutation in Kuva Ogris's Exilus slot. Which other
// launchers take the sniper ammo mutations is still to be checked (see the issue).
void test('Kuva Ogris takes Primed Sniper Ammo Mutation', TODO, () => {
  assert.equal(takes('Kuva Ogris', 'Primed Sniper Ammo Mutation'), true);
});

void test('Vectis Prime has Incarnon evolution perks to choose from', TODO, () => {
  assert.ok((snap.incarnons['Vectis Prime'] ?? []).length > 0);
});

// Every Incarnon weapon in game has evolutions next to its form, so a form without perks is a data gap.
void test('every weapon with an Incarnon form has evolution perks', TODO, () => {
  assert.deepEqual(formsWithoutPerks(snap), []);
});
