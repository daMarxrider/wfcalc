/** Primary Compression goes by the attack: one without a row in the wiki's table gets nothing from the arcane (#566). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { lookup } from '../src/lookup.ts';
import { close } from './builders.ts';

const snapshot = loadSnapshot();
const resolve = (weapon: string, mode?: string, arcanes: string[] = []) => resolveBuild(snapshot, { weapon, mode, mods: [], arcanes, conditions: { aiming: 1 } });
/** What the arcane does to one attack: its damage factor and the Ammo Efficiency it adds. */
function effect(weapon: string, mode?: string): { damage: number; ammo: number } {
  const [plain, compressed] = [resolve(weapon, mode), resolve(weapon, mode, ['Primary Compression'])];
  return { damage: compressed.damage.projectileTotal / plain.damage.projectileTotal, ammo: compressed.ammo.efficiency - plain.ammo.efficiency };
}

void test('a weapon whose table row is the alternate fire: nothing on its primary fire, the whole bonus on the other', () => {
  for (const [weapon, primary, other, radius] of [['Cedo', 'Normal Attack', 'Alt-Fire Glaive', 6], ['Ambassador', 'Auto', 'Charge', 6], ['Stahlta', 'Auto', 'Alt-Fire', 7.2]] as const) {
    for (const mode of [undefined, primary]) assert.deepEqual(effect(weapon, mode), { damage: 1, ammo: 0 }, `${weapon} ${String(mode)}`);
    close(effect(weapon, other).damage, 1 + 0.8 * radius, 1e-6);
    close(effect(weapon, other).ammo, 0.055 * 0.8 * radius, 1e-9);
  }
  assert.ok(resolve('Cedo', undefined, ['Primary Compression']).warnings.some((line) => line.startsWith('Primary Compression does nothing for this attack of Cedo')));
  assert.equal(resolve('Cedo', undefined, ['Primary Compression']).blastRadiusMultiplier, 1);
});

void test("Larkspur: its charged shot has the bonus of the table's ground row, its beam has none", () => {
  for (const weapon of ['Larkspur', 'Larkspur Prime']) {
    assert.deepEqual(effect(weapon), { damage: 1, ammo: 0 });
    assert.deepEqual(effect(weapon, 'Normal Attack'), { damage: 1, ammo: 0 });
    close(effect(weapon, 'Alt-Fire Projectile Impact').damage, 1 + 0.8 * 9.6, 1e-6);
  }
});

void test('the default attack of a charged weapon is its charged shot', () => {
  close(effect('Evensong').damage, 1 + 0.8 * 4, 1e-6);
  close(effect('Evensong', 'Quick Shot').damage, 1);
  close(effect('Miter').damage, 1 + 0.8 * 0.2, 1e-6);
  close(effect('Miter', 'Uncharged Shot').damage, 1);
});

/** Read off the wiki's table: the attacks its rows do not name, or name with "Doesn't Work". A weapon that is not here has the bonus on every attack. */
const WITHOUT: Record<string, string[]> = {
  Aeolak: ['Normal Attack'], Afentis: ['Spear Throw'], 'Afentis Prime': ['Spear Throw'], Alternox: ['Normal Attack'], 'Alternox Prime': ['Normal Attack'], Ambassador: ['Auto'],
  'Artemis Bow': ['Base Uncharged Shot', 'Base Charged Shot'], 'Artemis Bow Prime': ['Base Uncharged Shot', 'Base Charged Shot'], Basmu: ['Held'], Battacor: ['Normal Attack'],
  Bubonico: ['Auto'], 'Coda Bubonico': ['Auto'], Cedo: ['Normal Attack'], 'Cedo Prime': ['Normal Attack'], Corinth: ['Buckshot'], 'Corinth Prime': ['Buckshot'], Cortege: ['Held'],
  Evensong: ['Quick Shot'], Ferrox: ['Spear Throw', 'Attraction Field'], 'Tenet Ferrox': ['Spear Throw', 'Attraction Field'], 'Kuva Bramma': ['Cluster Bomb Contact', 'Cluster Bomb Explosion'],
  Larkspur: ['Normal Attack'], 'Larkspur Prime': ['Normal Attack'], Miter: ['Uncharged Shot'], 'Mutalist Quanta': ['Normal Attack'], Panthera: ['Alt-Fire'], 'Panthera Prime': ['Alt-Fire'],
  Phantasma: ['Beam', 'Cluster Bombs Impact', 'Cluster Bombs Explosion'], 'Phantasma Prime': ['Beam', 'Cluster Bombs Impact', 'Cluster Bombs Explosion'], 'Proboscis Cernos': ['Appendages'],
  Quanta: ['Beam'], 'Quanta Vandal': ['Beam'], 'Tenet Quanta': ['Beam'], Stahlta: ['Auto'], 'Synoid Simulor': ['Fully Stacked Orb Singularity'], 'Tenet Tetra': ['Normal Attack'],
  Zarr: ['Cannon Mode Cluster Bomb Contact', 'Cannon Mode Cluster Bomb Explosion', 'Barrage Mode'], 'Kuva Zarr': ['Cannon Mode Cluster Bomb Contact', 'Cannon Mode Cluster Bomb Explosion', 'Barrage Mode'],
};

void test("every weapon of the table: exactly the attacks it names get the arcane's Ammo Efficiency", () => {
  const names = new Set(Object.keys(snapshot.compression ?? {}).map((name) => name.replace(' (Atmosphere)', '')));
  // Kitguns are built from parts; an Incarnon weapon's only row is its form's (mission-aoe-build.test.ts).
  const weapons = [...names].flatMap((name) => lookup(snapshot.weapons, name) ?? []).filter(({ name }) => snapshot.compression?.[name]?.every((row) => !/incarnon/i.test(row.attack)) ?? true);
  assert.ok(weapons.length > 60);
  for (const { name, modes } of weapons) {
    const without = modes.filter((mode) => !/incarnon/i.test(mode.name) && effect(name, mode.name).ammo === 0).map((mode) => mode.name);
    assert.deepEqual(without, lookup(WITHOUT, name) ?? [], name);
  }
});
