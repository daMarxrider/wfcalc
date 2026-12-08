/**
 * Weapon data from the shipped snapshot that must match the in-game arsenal (#145). Each expectation
 * comes from an arsenal screen with the mod equipped or from the wiki, not from our data. The fixes
 * live where the data is built (tools/build-data.ts, tools/fetch-incarnon.ts).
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

// Coda Bubonico takes shotgun mods in game (TheKengineer's, LeyzarGamingViews' and Brozime's builds).
void test('Coda Bubonico is a shotgun', () => {
  assert.equal(weaponNamed('Coda Bubonico').type, 'Shotgun');
});

void test('Coda Bubonico takes shotgun mods: Point Blank fits', () => {
  assert.equal(takes('Coda Bubonico', 'Point Blank'), true);
});

void test('Coda Bubonico does not take rifle mods: Serration does not fit', () => {
  assert.equal(takes('Coda Bubonico', 'Serration'), false);
});

// MHBlacky's build runs Target Acquired, a Sniper mod, on Perigale Prime.
void test('Perigale Prime takes Sniper mods: Target Acquired fits', () => {
  assert.equal(takes('Perigale Prime', 'Target Acquired'), true);
});

// A creator build runs Primed Sniper Ammo Mutation in Kuva Ogris's Exilus slot; the wiki tags the
// ammo mutations SNIPER_AMMO and LAUNCHER_AMMO, and every launcher counts as LAUNCHER_AMMO.
void test('Kuva Ogris takes Primed Sniper Ammo Mutation', () => {
  assert.equal(takes('Kuva Ogris', 'Primed Sniper Ammo Mutation'), true);
});

void test('a launcher takes no other Sniper mod: Target Acquired does not fit Kuva Ogris', () => {
  assert.equal(takes('Kuva Ogris', 'Target Acquired'), false);
});

// #117: Assault Rifle mods fit launchers (wiki, Tainted Mag: "will work on launchers like the Tonkor"),
// and the game's tags rule out the ones a launcher can't take.
void test('a launcher takes Assault Rifle mods: Tainted Mag fits Tonkor', () => {
  assert.equal(takes('Tonkor', 'Tainted Mag'), true);
});

// Wiki, Rifle: "Rifle Ammo Mutation can be equipped on the Braton but not on an Ogris, a launcher."
void test('Rifle Ammo Mutation needs the rifle ammo pool: Braton Prime yes, Ogris no', () => {
  assert.deepEqual([takes('Braton Prime', 'Rifle Ammo Mutation'), takes('Ogris', 'Rifle Ammo Mutation')], [true, false]);
});

// Tactical Reload is tagged incompatible with AOE weapons (the wiki lists Ogris, Tonkor, Acceltra...).
void test('Tactical Reload never goes on an AOE weapon: Braton Prime yes, Acceltra Prime and Tonkor no', () => {
  assert.deepEqual(['Braton Prime', 'Acceltra Prime', 'Tonkor'].map((weapon) => takes(weapon, 'Tactical Reload')), [true, false, false]);
});

// Update 38.5 re-enabled combo mods on Exalted weapons; the wiki's mod data still tags them POWER_WEAPON.
void test('Exalted weapons keep combo mods: Blood Rush fits Exalted Blade', () => {
  assert.equal(takes('Exalted Blade', 'Blood Rush'), true);
});

// The wiki's class is Bow; WFCD lists it as a Rifle, which kept every bow mod off it.
void test('Mutalist Cernos takes bow mods: Thunderbolt fits', () => {
  assert.equal(takes('Mutalist Cernos', 'Thunderbolt'), true);
});

void test('Vectis Prime has Incarnon evolution perks to choose from', () => {
  assert.ok((snap.incarnons['Vectis Prime'] ?? []).length > 0);
});

// Every Incarnon weapon in game has evolutions next to its form, so a form without perks is a data gap.
void test('every weapon with an Incarnon form has evolution perks', () => {
  assert.deepEqual(formsWithoutPerks(snap), []);
});
