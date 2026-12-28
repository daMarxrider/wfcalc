/**
 * Arcanes on exalted weapons and the ability combo of Whipclaw and Shattered Lash (#451), against
 * wiki.warframe.com: Exalted Weapon (Update 38.5), the ability pages, Akimbo Slip Shot.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arcaneSlotsOf, resolveBuild, type Build } from '../src/engine/build.ts';
import { exaltedInfo } from '../src/engine/exalted.ts';
import { search } from '../src/engine/search.ts';
import { loadSnapshot } from '../src/data.ts';
import { close } from './builders.ts';

const snapshot = loadSnapshot();
const shot = (weapon: string, build: Partial<Build> = {}) => resolveBuild(snapshot, { weapon, mods: [], quantize: false, ...build });
const SLOTS: Record<string, string[]> = { primary: ['primary', 'bow', 'shotgun'], secondary: ['secondary'], melee: ['melee'] };
const exalted = Object.values(snapshot.weapons).filter((weapon) => weapon.exalted);
/** The exalted weapons that refuse the arcane. */
const refusing = (arcane: string, slot: string): string[] => exalted.filter((weapon) => weapon.category === slot)
  .filter((weapon) => shot(weapon.name, { arcanes: [arcane] }).warnings.some((line) => line.startsWith(`${arcane} cannot go on ${weapon.name}`)))
  .map((weapon) => weapon.name).sort((a, b) => a.localeCompare(b));

void test('every exalted weapon takes the arcanes of its type (Update 38.5), and the UI is told so', () => {
  for (const weapon of exalted) {
    assert.deepEqual(arcaneSlotsOf(weapon), SLOTS[weapon.category], weapon.name);
    assert.equal(exaltedInfo(weapon)?.arcanes, true, weapon.name);
  }
  assert.deepEqual(new Set(exalted.map((weapon) => weapon.category)), new Set(['primary', 'secondary', 'melee']));
});

void test('Artemis Bow with Serration and Primary Merciless at 12 stacks deals x6.25, not x2.65', () => {
  const mods = [{ name: 'Serration' }];
  const base = shot('Artemis Bow').shotDamage;
  close(shot('Artemis Bow', { mods }).shotDamage, base * 2.65);
  const merciless = shot('Artemis Bow', { mods, arcanes: ['Primary Merciless'], conditions: { onKill: 12 } });
  close(merciless.shotDamage, base * 6.25);
  assert.deepEqual(merciless.warnings, []);
});

void test('an arcane of another type still does not fit', () => {
  const wrong = shot('Artemis Bow', { arcanes: ['Secondary Merciless'], stackMode: 'max' });
  close(wrong.shotDamage, shot('Artemis Bow').shotDamage);
  assert.ok(wrong.warnings.some((line) => line.includes('does not fit')), wrong.warnings.join('; '));
});

void test('Melee Crescendo does not go on the exalted weapons without finishers', () => {
  assert.deepEqual(refusing('Melee Crescendo', 'melee'),
    ['Landslide Fists', 'Landslide Fists Prime', 'Shattered Lash', 'Shattered Lash Prime', 'Whipclaw', 'Whipclaw Prime']);
});

void test('Melee Animosity does not go on the exalted weapons without heavy attacks', () => {
  assert.deepEqual(refusing('Melee Animosity', 'melee'),
    ['Landslide Fists', 'Landslide Fists Prime', 'Shadow Clones', 'Shadow Clones Prime', 'Shattered Lash', 'Shattered Lash Prime', 'Whipclaw', 'Whipclaw Prime']);
});

void test('Akimbo Slip Shot goes on no exalted weapon, and on other dual pistols', () => {
  const pistols = exalted.filter((weapon) => weapon.category === 'secondary').map((weapon) => weapon.name).sort((a, b) => a.localeCompare(b));
  assert.ok(pistols.includes('Dex Pixia'));
  assert.deepEqual(refusing('Akimbo Slip Shot', 'secondary'), pistols);
  assert.deepEqual(shot('Akstiletto Prime', { arcanes: ['Akimbo Slip Shot'] }).warnings, []);
});

void test('a refused arcane leaves the slot to the next one', () => {
  const both = shot('Whipclaw', { arcanes: ['Melee Crescendo', 'Melee Exposure'], comboHits: 20 });
  assert.equal(both.warnings.length, 1, both.warnings.join('; '));
});

void test('the ability combo multiplies every hit of Whipclaw and both Shattered Lash attacks, 1x per tier up to 12x', () => {
  for (const name of ['Whipclaw', 'Whipclaw Prime', 'Shattered Lash', 'Shattered Lash Prime']) {
    const plain = shot(name, { comboHits: 19 }).shotDamage;
    for (const [comboHits, factor] of [[20, 2], [60, 4], [220, 12], [500, 12]]) close(shot(name, { comboHits }).shotDamage, plain * factor);
  }
  close(shot('Whipclaw', { abilityStrength: 100, comboHits: 0 }).shotDamage, 150);
  close(shot('Whipclaw', { abilityStrength: 100, comboHits: 220 }).shotDamage, 1800);
  close(shot('Shattered Lash', { comboHits: 220 }).damage.perProjectile.puncture ?? 0, 4800);
  close(shot('Shattered Lash', { comboHits: 220, mode: 'Arcing Damage' }).damage.perProjectile.slash ?? 0, 4800);
});

void test('Whipclaw and Shattered Lash cannot heavy attack: the flag is ignored with a warning', () => {
  for (const name of ['Whipclaw', 'Shattered Lash']) {
    const heavy = shot(name, { comboHits: 220, heavyAttack: true });
    close(heavy.shotDamage, shot(name, { comboHits: 220 }).shotDamage);
    assert.ok(heavy.warnings.includes(`${name} cannot heavy attack; "heavy attack" ignored`), heavy.warnings.join('; '));
  }
});

void test('Initial Combo is the least the ability combo stands at', () => {
  const charge = (comboHits: number, rank?: number) => shot('Whipclaw', { mods: [{ name: 'Corrupt Charge', rank }], comboHits });
  // +30 at max rank: 2x without a cast. Not added to a counter that is past it already.
  assert.equal(charge(0).comboMultiplier, 2);
  assert.equal(charge(30).comboMultiplier, 2);
  assert.equal(charge(60).comboMultiplier, 4);
  close(charge(0).shotDamage, 300);
  // Half of it at rank 1 of 3.
  assert.equal(charge(0, 1).comboMultiplier, 1);
  for (const name of ['Shattered Lash', 'Landslide Fists', 'Shadow Clones']) assert.equal(shot(name, { mods: [{ name: 'Corrupt Charge' }] }).comboMultiplier, 2, name);
  assert.equal(shot('Exalted Blade', { mods: [{ name: 'Corrupt Charge' }] }).comboMultiplier, 1);
});

void test('Initial Combo from kills counts with its stacks, and two mods add up', () => {
  const reflex = (extra: Partial<Build>) => shot('Whipclaw', { mods: [{ name: 'Galvanized Reflex' }], ...extra }).comboMultiplier;
  assert.equal(reflex({}), 1);
  assert.equal(reflex({ conditions: { onKill: 2 } }), 3);
  assert.equal(reflex({ stackMode: 'max' }), 5);
  assert.equal(reflex({ stackMode: 'max', sourceStacks: { 'Galvanized Reflex': 1 } }), 2);
  // 30 + 80 = 110 hits: 6x.
  assert.equal(reflex({ stackMode: 'max', mods: [{ name: 'Corrupt Charge' }, { name: 'Galvanized Reflex' }] }), 6);
});

void test('the arcane search offers arcanes for an exalted weapon, never a refused one', () => {
  const request = { enemy: 'Bombard', level: 100, objective: 'dps' as const, chooseArcane: true };
  const picked = (weapon: string, base: Partial<Build>) => search(snapshot, { weapon, ...request, base }).builds[0].arcanes.map((arcane) => arcane.name);
  const bow = picked('Artemis Bow', { stackMode: 'max' });
  assert.equal(bow.length, 1);
  // With heavy attacks asked for, Melee Animosity counts as a candidate: it must not win here.
  const whip = picked('Whipclaw', { stackMode: 'max', heavyAttack: true });
  assert.equal(whip.length, 1);
  assert.ok(!['Melee Animosity', 'Melee Crescendo'].includes(whip[0]), whip.join());
});
