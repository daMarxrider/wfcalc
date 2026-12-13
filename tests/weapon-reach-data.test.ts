import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { loadSnapshot } from '../src/data.ts';
import type { WeaponData, WeaponMode } from '../src/types.ts';
import { attackFactsFrom, reachOf } from '../tools/lib/attack-facts.ts';
import { applyReach, cachedFacts } from '../tools/patch-weapon-reach.ts';

// #265 (part D of #261): the reach of a mode, from the wiki modules (Range of a hit-scan beam, MeleeRange of a melee swing).
// Wiki, Damage Falloff: hit-scan weapons are limited to 300 m, "continuous weapons have range limits that are unique to each
// weapon"; Primed Reach: "+3 Range" for melee weapons (mods are not modelled here). Each test names its mutation.

const snapshot = loadSnapshot();
const weaponNamed = (name: string): WeaponData => {
  const found = snapshot.weapons[name];
  assert.ok(found, `weapon ${name} is missing from the snapshot`);
  return found;
};
const modeNamed = (weapon: string, mode: string): WeaponMode => {
  const found = weaponNamed(weapon).modes.find((candidate) => candidate.name === mode);
  assert.ok(found, `${weapon} has no mode ${mode}`);
  return found;
};

void test('Ignis Wraith fires a beam with the wiki module range of 27 m', () => {
  // Mutation: the beam's Range not read (reachOf returns {}).
  assert.equal(modeNamed('Ignis Wraith', 'Normal Attack').range, 27);
});

void test('a hit-scan rifle has no range: its Range is the 300 m hit-scan limit, not a reach', () => {
  // Mutation: the `< HITSCAN_LIMIT` test dropped (Soma Prime would reach 300 m).
  for (const name of ['Soma Prime', 'Braton Prime', 'Latron Prime']) assert.equal(weaponNamed(name).modes[0].range, undefined, name);
});

void test('a melee swing has its weapon\'s MeleeRange; the slams, whose Range is a radius, have none', () => {
  // Mutation: MeleeRange not read; or read for the AoE attacks too (Skana's slam would reach 2.5 m).
  assert.equal(modeNamed('Skana', 'Normal Attack').range, 2.5);
  assert.equal(modeNamed('Skana', 'Slam Attack').range, undefined);
  assert.equal(modeNamed('Skana', 'Heavy Slam Attack').range, undefined);
  assert.equal(modeNamed('Ack & Brunt', 'Spectral Axe').range, undefined);
});

void test('no mode has a range of 0 or below, and an explosion never has one', () => {
  for (const weapon of Object.values(snapshot.weapons)) {
    for (const mode of weapon.modes) {
      if (mode.range !== undefined) assert.ok(Number.isFinite(mode.range) && mode.range > 0, `${weapon.name} / ${mode.name}: ${String(mode.range)}`);
      if (mode.trigger === 'AoE' || mode.parent !== undefined) assert.equal(mode.range, undefined, `${weapon.name} / ${mode.name} is an explosion`);
    }
  }
});

void test('reachOf: each attack kind of a module entry', () => {
  // Mutations: any one condition of reachOf removed or inverted turns one line red.
  assert.deepEqual(reachOf({ ShotType: 'Hit-Scan', Range: 27 }, {}), { range: 27 });
  assert.deepEqual(reachOf({ ShotType: 'Hit-Scan', Range: 299.5 }, {}), { range: 299.5 });
  assert.deepEqual(reachOf({ ShotType: 'Hit-Scan', Range: 300 }, {}), {});
  assert.deepEqual(reachOf({ ShotType: 'Hit-Scan', Range: 1000 }, {}), {});
  assert.deepEqual(reachOf({ ShotType: 'Hit-Scan' }, {}), {});
  assert.deepEqual(reachOf({ ShotType: 'Hit-Scan', Range: 20, AttackParentIndex: 1 }, {}), {});
  assert.deepEqual(reachOf({ ShotType: 'AoE', Range: 7 }, {}), {});
  assert.deepEqual(reachOf({ ShotType: 'Projectile', Range: 12 }, {}), {});
  assert.deepEqual(reachOf({}, { MeleeRange: 2.5 }), { range: 2.5 });
  assert.deepEqual(reachOf({ Range: 9 }, { MeleeRange: 2.5 }), { range: 2.5 });
  assert.deepEqual(reachOf({ ShotType: 'AoE', Range: 7 }, { MeleeRange: 2.5 }), {});
  assert.deepEqual(reachOf({ ShotType: 'Thrown', Range: 30 }, { MeleeRange: 2.5 }), {});
  assert.deepEqual(reachOf({}, { MeleeRange: 0 }), {});
  assert.deepEqual(reachOf({}, {}), {});
});

void test('attackFactsFrom carries the range to the attack by name, next to the other facts', () => {
  // Mutation: reachOf left out of weaponFacts: build-data and the tool would drop every range.
  const facts = attackFactsFrom([{ Weapons: {
    Beam: { Attacks: { 1: { AttackName: 'Normal Attack', ShotType: 'Hit-Scan', Range: 27, AmmoCost: 2 } } },
    Sword: { MeleeRange: 3, Attacks: { 1: { AttackName: 'Normal Attack' }, 2: { AttackName: 'Slam', ShotType: 'AoE', Range: 8 } } },
  } }]);
  assert.deepEqual(facts.get('Beam')?.get('Normal Attack'), { ammoCost: 2, range: 27 });
  assert.deepEqual(facts.get('Sword')?.get('Normal Attack'), { range: 3 });
  assert.equal(facts.get('Sword')?.has('Slam'), false);
});

const RAW = new URL('../data/raw/', import.meta.url).pathname;
const hasRaw = existsSync(`${RAW}module-weapons-primary.lua`) && existsSync(`${RAW}module-weapons-melee.lua`);

void test('the shipped snapshot holds exactly the ranges that build-data and the patch tool compute from the cached modules', { skip: !hasRaw && 'data/raw is not downloaded' }, () => {
  // build-data.ts spreads attackFactsFrom into each mode and the tool applies the same facts.
  // Mutation: a range edited or dropped in data/snapshot.json, or the tool's rule drifting from reachOf.
  assert.deepEqual(applyReach(structuredClone(snapshot), cachedFacts(RAW)), []);
  const ranged = Object.values(snapshot.weapons).filter((weapon) => weapon.modes.some((mode) => mode.range !== undefined));
  assert.ok(ranged.length > 250, `${String(ranged.length)} weapons with a range`);
});

void test('the patch tool puts back what is missing or stale, and a second run changes nothing', { skip: !hasRaw && 'data/raw is not downloaded' }, () => {
  // Mutation: the tool leaves a stale range alone, or reports changes on a second run.
  const facts = cachedFacts(RAW);
  const copy = structuredClone(snapshot);
  delete copy.weapons['Ignis Wraith'].modes[0].range;
  copy.weapons.Skana.modes[0].range = 99;
  copy.weapons.Skana.modes[1].range = 5;
  const first = applyReach(copy, facts);
  assert.equal(first.length, 3, first.join(' | '));
  assert.equal(copy.weapons['Ignis Wraith'].modes[0].range, 27);
  assert.equal(copy.weapons.Skana.modes[0].range, 2.5);
  assert.equal('range' in copy.weapons.Skana.modes[1], false);
  assert.deepEqual(applyReach(copy, facts), []);
});
