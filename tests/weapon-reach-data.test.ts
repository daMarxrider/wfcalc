import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { loadSnapshot } from '../src/data.ts';
import type { Snapshot, WeaponData, WeaponMode } from '../src/types.ts';
import { attackFactsFrom, followThroughOf, reachOf } from '../tools/lib/attack-facts.ts';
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

void test('melee attacks that are not the plain swing keep their own reach or none, not the swing\'s MeleeRange (#265 review)', () => {
  // Exalted Blade's default mode sends a wave 40 m (module Range).
  // Mutation: meleeReachOf returns MeleeRange for every attack again.
  for (const name of ['Exalted Blade', 'Exalted Prime Blade', 'Exalted Umbra Blade']) assert.equal(modeNamed(name, 'Normal Attack').range, 40, name);
  assert.equal(modeNamed('Nepheri', 'Fireballs').range, 20);
  assert.equal(modeNamed('Verdilac', 'Energy Wave').range, 35);
  assert.equal(modeNamed('Verdilac', 'Energy Wave Explosion').range, undefined);
  assert.equal(modeNamed('Zenistar', 'Disc Impact').range, 9);
  assert.equal(modeNamed('Zenistar', 'Disc Aura').range, undefined);
  assert.equal(modeNamed('Zenistar', 'Attacks While Disc Deployed').range, undefined);
  assert.equal(modeNamed('Orvius', 'Hover Attack').range, undefined);
  assert.equal(modeNamed('Telos Boltace', 'Stormpath Slide Attack').range, undefined);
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
  assert.deepEqual(reachOf({ AttackName: 'Normal Attack' }, { MeleeRange: 2.5 }), { range: 2.5 });
  assert.deepEqual(reachOf({ AttackName: 'Normal Attack' }, { MeleeRange: 2.5 }), { range: 2.5 });
  assert.deepEqual(reachOf({ AttackName: 'Heavy Attack' }, { MeleeRange: 2.5 }), { range: 2.5 });
  assert.deepEqual(reachOf({ AttackName: 'Hover Attack' }, { MeleeRange: 1.3 }), {});
  assert.deepEqual(reachOf({ AttackName: 'Stormpath Slide Attack' }, { MeleeRange: 2.5 }), {});
  assert.deepEqual(reachOf({ AttackName: 'Normal Attack', AttackParentIndex: 1 }, { MeleeRange: 2.5 }), {});
  // An attack with its own Range: a wave or disc longer than the swing reaches that far; a radius, a shorter Range or a falloff does not count.
  assert.deepEqual(reachOf({ AttackName: 'Normal Attack', Range: 40 }, { MeleeRange: 2.8 }), { range: 40 });
  assert.deepEqual(reachOf({ AttackName: 'Energy Wave', Range: 35 }, { MeleeRange: 3 }), { range: 35 });
  assert.deepEqual(reachOf({ AttackName: 'Energy Wave Explosion', Range: 2 }, { MeleeRange: 3 }), {});
  assert.deepEqual(reachOf({ AttackName: 'Disc Aura', Range: 4, Falloff: { EndRange: 4 } }, { MeleeRange: 2.6 }), {});
  assert.deepEqual(reachOf({ AttackName: 'Normal Attack', Range: 5 }, { MeleeRange: 10 }), {});
  assert.deepEqual(reachOf({ AttackName: 'Normal Attack', Range: 3 }, { MeleeRange: 3 }), {});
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

/** A one-weapon snapshot whose modes carry the given ranges: what applyReach is run on without data/raw. */
function tiny(name: string, ranges: (number | undefined)[]): Snapshot {
  const base = weaponNamed('Ignis Wraith');
  const modes = ranges.map((range, index) => ({ ...base.modes[0], range: undefined, name: `Mode ${String(index)}`, ...(range === undefined ? {} : { range }) }));
  return { weapons: { [name]: { ...base, name, modes } } } as unknown as Snapshot;
}
const facts = (name: string, ranges: (number | undefined)[]): ReturnType<typeof attackFactsFrom> => attackFactsFrom([{ Weapons: { [name]: { Attacks: ranges.map((range, index) => ({
  AttackName: `Mode ${String(index)}`, ShotType: 'Hit-Scan', ...(range === undefined ? {} : { Range: range }) })) } } }]);

void test('applyReach sets a missing range, replaces a stale one, removes one the facts do not have, and a second run changes nothing (no data/raw needed)', () => {
  // Mutation: stale ranges kept (`continue` for undefined), writes without comparing, or the set branch dropped.
  const snap = tiny('Beam', [undefined, 99, 5]);
  const wiki = facts('Beam', [27, 40, undefined]);
  assert.equal(applyReach(snap, wiki).length, 3);
  assert.deepEqual(snap.weapons.Beam.modes.map((mode) => mode.range), [27, 40, undefined]);
  assert.equal('range' in snap.weapons.Beam.modes[2], false);
  assert.deepEqual(applyReach(snap, wiki), []);
});

void test('applyReach leaves a weapon alone that the cached modules do not have (an uncached module keeps its snapshot values)', () => {
  // Mutation: a weapon missing from the facts has its ranges wiped (the archwing path).
  const snap = tiny('Arch Gun', [12, undefined]);
  assert.deepEqual(applyReach(snap, facts('Other', [27])), []);
  assert.deepEqual(snap.weapons['Arch Gun'].modes.map((mode) => mode.range), [12, undefined]);
});

void test('follow-through: on the swings alone, from the wiki module (#396)', () => {
  // Wiki, Follow Through: not for slams, projectiles, throws or explosions. Mutation: every melee attack gets it; Shadow Clones' 50 m counts as a blade.
  assert.equal(modeNamed('Skana', 'Normal Attack').followThrough, 0.6);
  assert.equal(modeNamed('Nikana Prime', 'Normal Attack').followThrough, 0.7);
  assert.equal(modeNamed('Kuva Ghoulsaw', 'Normal Attack').followThrough, 1);
  for (const [weapon, mode] of [['Skana', 'Slam Attack'], ['Glaive Prime', 'Throw'], ['Zenistar', 'Disc Impact'], ['Exalted Blade', 'Normal Attack'], ['Shadow Clones', 'Normal Attack']]) {
    assert.equal(modeNamed(weapon, mode).followThrough, undefined, `${weapon} ${mode}`);
  }
  for (const weapon of Object.values(snapshot.weapons)) for (const mode of weapon.modes) {
    if (mode.followThrough === undefined) continue;
    assert.ok(weapon.category.includes('melee') && mode.range !== undefined && mode.followThrough >= 0.4 && mode.followThrough <= 1, `${weapon.name} ${mode.name}`);
  }
});

void test('applyReach writes follow-through beside the reach and removes a stale one (#396)', () => {
  const melee = (attack: Record<string, unknown>): ReturnType<typeof attackFactsFrom> => attackFactsFrom([{ Weapons: { Blade: { MeleeRange: 3, FollowThrough: 0.6, Attacks: [{ AttackName: 'Normal Attack', ...attack }] } } }]);
  const base = modeNamed('Skana', 'Normal Attack');
  const snap = { weapons: { Blade: { ...weaponNamed('Skana'), name: 'Blade', modes: [{ ...base, range: 3, followThrough: undefined }] } } } as unknown as Snapshot;
  delete snap.weapons.Blade.modes[0].followThrough;
  assert.equal(applyReach(snap, melee({})).length, 1);
  assert.equal(snap.weapons.Blade.modes[0].followThrough, 0.6);
  assert.deepEqual(applyReach(snap, melee({})), []);
  // The same attack as a wave with a longer range of its own (Exalted Blade): no blade.
  applyReach(snap, melee({ Range: 40 }));
  assert.equal('followThrough' in snap.weapons.Blade.modes[0], false);
  assert.equal(snap.weapons.Blade.modes[0].range, 40);
});

void test('a shot under a swing\'s name, a slide and a clone have no follow-through (#396)', () => {
  const entry = { MeleeRange: 3, FollowThrough: 0.6 };
  assert.deepEqual(followThroughOf({ AttackName: 'Normal Attack' }, entry), { followThrough: 0.6 });
  assert.deepEqual(followThroughOf({ AttackName: 'Heavy Attack' }, entry), { followThrough: 0.6 });
  assert.deepEqual(followThroughOf({ AttackName: 'Normal Attack', ShotType: 'Projectile' }, entry), {});
  assert.deepEqual(followThroughOf({ AttackName: 'Slide Attack' }, entry), {});
  assert.deepEqual(followThroughOf({ AttackName: 'Normal Attack' }, { ...entry, MeleeRange: 50 }), {});
});
