import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { baseSum, radialOf } from '../src/engine/attacks.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { attackFactsFrom } from '../tools/lib/attack-facts.ts';
import { onTheGround } from '../tools/lib/archgun-ground.ts';
import type { WeaponData, WeaponMode } from '../src/types.ts';

// #470: archguns are calculated for the ground. Values: the "(Atmosphere)" rows of the wiki's
// Module:Weapons/data/archwing (2026-12-28), written out here so that a build from the space rows fails.

const snapshot = loadSnapshot();
const weaponNamed = (name: string): WeaponData => {
  const found = (snapshot.weapons as Partial<typeof snapshot.weapons>)[name];
  assert.ok(found, `${name} is missing`);
  return found;
};
const modeNamed = (weapon: string, name: string): WeaponMode => {
  const found = weaponNamed(weapon).modes.find((mode) => mode.name === name);
  assert.ok(found, `${weapon} has no ${name}`);
  return found;
};
const near = (actual: number, expected: number, what: string): void => {
  assert.ok(Math.abs(actual - expected) < 1e-6 * expected, `${what}: ${String(actual)}, expected ${String(expected)}`);
};

/** Arsenal damage, reload, and the damage of each attack in order. */
const GROUND: Record<string, [arsenal: number, reload: number, attacks: number[]]> = {
  Arbucep: [260, 2, [32, 228, 32, 228, 32, 228, 32, 228, 32, 228, 32, 228]],
  Cortege: [180, 2.5, [180, 20, 2000]],
  'Corvas Prime': [960, 2, [560, 960]],
  Cyngas: [240, 1.2, [240]],
  'Dual Decurion': [190, 1.4, [190]],
  'Prisma Dual Decurions': [220, 1.4, [220]],
  Fluctus: [500, 3, [500]],
  Grattler: [535, 2, [225, 310]],
  'Kuva Grattler': [375, 2.5, [140, 235]],
  Imperator: [100, 2, [100]],
  'Imperator Vandal': [100, 2, [100]],
  'Kuva Ayanga': [410, 3, [130, 280]],
  Larkspur: [180, 2.5, [180, 840, 1600]],
  'Larkspur Prime': [180, 2.5, [180, 840, 1600]],
  Mandonel: [180, 2, [180, 1800]],
  Mausolon: [180, 2, [180, 72, 1500, 4500]],
  Morgha: [392, 3, [64, 328, 200, 7200]],
  Phaedra: [116, 2, [116]],
  Velocitus: [3200, 2, [1200, 3200]],
};

for (const [name, [arsenal, reload, attacks]] of Object.entries(GROUND)) {
  void test(`${name} deals its ground damage and reloads in ${String(reload)} s`, () => {
    const weapon = weaponNamed(name);
    near(baseSum(weapon.stats), arsenal, 'arsenal damage');
    assert.equal(weapon.modes.length, attacks.length);
    weapon.modes.forEach((mode, i) => { near(baseSum(mode.stats), attacks[i], mode.name); });
    assert.deepEqual([weapon.stats, ...weapon.modes.map((mode) => mode.stats)].map((stats) => stats.reloadTime), Array.from({ length: attacks.length + 1 }, () => reload));
  });
}

void test('every archgun of the data is in the table, or left out for a stated reason', () => {
  // Corvas: the patch notes and the wiki disagree (#470); Arquebex is a Necramech weapon with no second row.
  const listed = Object.values(snapshot.weapons).filter((weapon) => weapon.category === 'archgun').map((weapon) => weapon.name);
  assert.deepEqual(new Set(listed), new Set([...Object.keys(GROUND), 'Arquebex', 'Corvas']));
});

void test('the ground has no long-range falloff, and its own explosion radius', () => {
  for (const [weapon, mode] of [['Imperator Vandal', 'Normal Attack'], ['Mausolon', 'Auto'], ['Kuva Ayanga', 'Grenade Impact']]) assert.equal(modeNamed(weapon, mode).falloff, undefined, weapon);
  assert.deepEqual(modeNamed('Kuva Ayanga', 'Explosion').falloff, { start: 0, end: 6, reduction: 0.5 });
  assert.deepEqual(modeNamed('Morgha', 'Charged Shot Explosion').falloff, { start: 0, end: 12, reduction: 0.6 });
  // The ground row gives no falloff here; the wiki page's 100% to 60% over 8 m stays.
  assert.deepEqual(modeNamed('Mausolon', 'Charged Shot Explosion').falloff, { start: 0, end: 8, reduction: 0.4 });
});

void test("Cortege's alternate fire launches three grenades on the ground, its beam stays one", () => {
  assert.deepEqual(weaponNamed('Cortege').modes.map((mode) => mode.stats.multishot), [1, 3, 3]);
});

void test("Grattler's arsenal block is its shell plus its explosion, so the explosion counts as one", () => {
  // The space modes (150 + 205) did not add up to the block (535): the explosion was not found.
  assert.equal(radialOf(weaponNamed('Grattler'), null)?.name, 'Explosion');
});

void test('an unmodded Imperator Vandal resolves to 100 damage and a 2 s reload', () => {
  const build = resolveBuild(snapshot, { weapon: 'Imperator Vandal', mods: [] });
  near(build.damage.projectileTotal, 100, 'damage');
  assert.equal(build.reloadTime, 2);
});

void test('a beam reaches as far as on the ground, in the data and in the build', () => {
  assert.deepEqual([modeNamed('Cortege', 'Held').range, modeNamed('Larkspur', 'Normal Attack').range, modeNamed('Larkspur Prime', 'Normal Attack').range], [28, 40, 50]);
  const beam = (Range: number): Record<string, unknown> => ({ Attacks: { 1: { AttackName: 'Normal Attack', ShotType: 'Hit-Scan', Range, AmmoCost: 2 } } });
  const facts = attackFactsFrom([{ Testgun: beam(160), 'Testgun (Atmosphere)': beam(40), Rifle: beam(27) }]);
  assert.deepEqual(facts.get('Testgun')?.get('Normal Attack'), { ammoCost: 2, range: 40 });
  assert.equal(facts.get('Rifle')?.get('Normal Attack')?.range, 27);
});

const spaceGun = (name: string): WeaponData => {
  const source = weaponNamed('Kuva Ayanga');
  const zeroed = { ...source.stats, impact: 0, blast: 0, reloadTime: 9 };
  return {
    ...source, name, stats: { ...zeroed, impact: 10, blast: 20 },
    modes: [
      { name: 'Shell', trigger: 'Projectile', stats: { ...zeroed, impact: 10 }, falloff: { start: 1000, end: 2000, reduction: 0.5 } },
      { name: 'Boom', trigger: 'AoE', parent: 'Shell', stats: { ...zeroed, blast: 20 }, falloff: { start: 0, end: 9, reduction: 0.5 } },
    ],
  };
};
const rowFor = (name: string): Record<string, unknown> => ({
  [`${name} (Atmosphere)`]: { Reload: 2, Attacks: { 1: { Damage: { Impact: 30 }, Multishot: 2, ShotType: 'Projectile' }, 2: { Damage: { Blast: 50 }, Multishot: 2, ShotType: 'AoE', Falloff: { StartRange: 0, EndRange: 4, Reduction: 0.3 } } } },
});

void test('the data build lays the ground row over the space stats, attack by attack', () => {
  const ground = onTheGround(spaceGun('Testgun'), rowFor('Testgun'));
  assert.deepEqual([ground.stats.impact, ground.stats.blast, ground.stats.reloadTime], [30, 50, 2]);
  assert.deepEqual(ground.modes.map((mode) => [mode.name, baseSum(mode.stats), mode.stats.multishot, mode.stats.reloadTime, mode.falloff]),
    [['Shell', 30, 2, 2, undefined], ['Boom', 50, 2, 2, { start: 0, end: 4, reduction: 0.3 }]]);
});

void test('Corvas and a gun without a ground row stay as they are; a row with other attacks stops the build', () => {
  const corvas = spaceGun('Corvas');
  assert.equal(onTheGround(corvas, rowFor('Corvas')), corvas);
  const other = spaceGun('Testgun');
  assert.equal(onTheGround(other, rowFor('Corvas')), other);
  assert.throws(() => onTheGround({ ...other, modes: other.modes.slice(0, 1) }, rowFor('Testgun')), /does not match/);
});
