/**
 * Multishot and reload time per attack (#463). The values are the wiki's (Module:Weapons/data, read on 2026-12-28).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { attackStatsFrom, byWikiName } from '../tools/lib/attack-facts.ts';
import { SPLIT_SWORD_DUALS, withSplitSword } from '../tools/lib/split-sword.ts';
import type { WeaponMode } from '../src/types.ts';

const snapshot = loadSnapshot();
const modeOf = (weapon: string, name: string): WeaponMode => {
  const mode = snapshot.weapons[weapon].modes.find((candidate) => candidate.name === name);
  assert.ok(mode, `${weapon}: no attack "${name}"`);
  return mode;
};
const resolve = (build: Build) => resolveBuild(snapshot, { ...build, quantize: false, elementBonus: { type: 'heat', value: 0 } });

const MULTISHOT: [weapon: string, attacks: string[], multishot: number][] = [
  ['Zarr', ['Barrage Mode'], 10],
  ['Kuva Zarr', ['Barrage Mode'], 10],
  ['Zarr', ['Cannon Mode Cluster Bomb Contact', 'Cannon Mode Cluster Bomb Explosion'], 6],
  ['Kuva Zarr', ['Cannon Mode Cluster Bomb Contact', 'Cannon Mode Cluster Bomb Explosion'], 3],
  ['Kuva Bramma', ['Cluster Bomb Contact', 'Cluster Bomb Explosion'], 3],
  ['Kuva Hek', ['Alt-Fire'], 28],
  ['Basmu', ['Held'], 2],
  ['Cedo', ['Alt-Fire Glaive', 'Glaive Radial Attack'], 1],
  ['Cedo Prime', ['Alt-Fire Glaive', 'Glaive Radial Attack'], 1],
  ['Phantasma', ['Plasma Bomb Impact', 'Plasma Bomb Explosion'], 1],
  ['Phantasma', ['Cluster Bombs Impact', 'Cluster Bombs Explosion'], 5],
  ['Scyotid', ['Semi'], 1],
  ['Kohm', ['Single Pellet'], 1],
  ['Kuva Kohm', ['Single Pellet'], 1],
  ['Kohmak', ['Single Pellet'], 1],
  ['Twin Kohmak', ['Single Pellet'], 1],
  ['Euphona Prime', ['Buckshot'], 10],
  ['Efv-5 Jupiter', ['Buckshot'], 11],
  ['Zymos', ['Homing Spore Contact', 'Homing Spore Explosion'], 6],
  ['Coda Bassocyst', ['Alt-Fire'], 6],
  ['Kulstar', ['Cluster Bombs', 'Cluster Bomb Explosion'], 3],
  ['Fusilai', ['Semi-Auto Mode'], 3],
  ['Coda Catabolyst', ['Partial Reload Impact', 'Partial Reload Explosion', 'Reload From Empty Impact', 'Reload From Empty Explosion'], 3],
  // Not in the issue's table, the same fault.
  ['Redeemer', ['Ranged Attack'], 10],
  ['Vastilok', ['Ranged Attack'], 9],
  ['Quassus', ['First Heavy Attack - Ethereal Daggers'], 12],
];
for (const [weapon, attacks, multishot] of MULTISHOT) {
  void test(`${weapon}, ${attacks.join(' and ')}: multishot ${String(multishot)}`, () => {
    for (const attack of attacks) assert.equal(modeOf(weapon, attack).stats.multishot, multishot, attack);
  });
}

void test('the main attack keeps the multishot of the weapon', () => {
  for (const [weapon, attack, multishot] of [['Kuva Hek', 'Normal Attack', 7], ['Cedo', 'Normal Attack', 6], ['Phantasma', 'Beam', 6], ['Kuva Zarr', 'Cannon Mode Projectile', 1]] as const) {
    assert.equal(modeOf(weapon, attack).stats.multishot, multishot, weapon);
  }
});

void test('attacks corrected by hand before #463 are still one projectile', () => {
  const single: [string, string[]][] = [
    ['Corinth', ['Air Burst Projectile', 'Air Burst Explosion']], ['Corinth Prime', ['Air Burst Projectile', 'Air Burst Explosion']],
    ['Bubonico', ['Burst', 'Radial Attack']], ['Coda Bubonico', ['Burst', 'Radial Attack']], ['Mandonel', ['Charge']],
    ...['Quanta', 'Quanta Vandal', 'Tenet Quanta'].map((name): [string, string[]] => [name, ['Cube (direct hit)', 'Cube Explosion', 'Cube (shot by player)']]),
    ['Phantasma Prime', ['Plasma Bomb Impact', 'Plasma Bomb Explosion']],
  ];
  for (const [weapon, attacks] of single) for (const attack of attacks) assert.equal(modeOf(weapon, attack).stats.multishot, 1, `${weapon} ${attack}`);
});

void test('open until checked in game: Kohm fully spooled 9, Phantasma Prime clusters 1; Arbucep keeps its six rockets (#222)', () => {
  assert.equal(modeOf('Kohm', 'Fully Spooled').stats.multishot, 9);
  assert.equal(modeOf('Kuva Kohm', 'Fully Spooled').stats.multishot, 9);
  assert.equal(modeOf('Phantasma Prime', 'Cluster Bombs Impact').stats.multishot, 1);
  assert.ok(snapshot.weapons.Arbucep.modes.every(({ stats }) => stats.multishot === 6));
});

const RELOAD: [weapon: string, attack: string, seconds: number][] = [
  ['Kuva Kraken', 'Alt-Fire', 2], ['Tenet Plinx', 'Alt-Fire', 2.5], ['Tenet Tetra', 'Grenade Impact', 1.8],
  ['Nagantaka', 'Burst Shot', 2], ['Nagantaka Prime', 'Burst Shot', 2], ['Zenith', 'Semi-Auto Mode', 1.4],
  ['Ferrox', 'Spear Throw', 2], ['Tenet Ferrox', 'Spear Throw', 2], ['Scourge', 'Spear Throw Impact', 0.6], ['Scourge Prime', 'Spear Throw', 0.6],
  ['Javlok', 'Spear Throw Impact', 0.6], ['Catabolyst', 'Reload From Empty Impact', 2.1], ['Coda Catabolyst', 'Reload From Empty Impact', 2.1],
];
void test('reload time per attack', () => {
  for (const [weapon, attack, seconds] of RELOAD) assert.equal(modeOf(weapon, attack).stats.reloadTime, seconds, `${weapon} ${attack}`);
  assert.equal(modeOf('Kuva Kraken', 'Normal Attack').stats.reloadTime, 1.5);
});

void test('a build fires the pellets of its attack: Kuva Hek 28 at once', () => {
  assert.equal(resolve({ weapon: 'Kuva Hek', mods: [], mode: 'Alt-Fire' }).multishot, 28);
  assert.equal(resolve({ weapon: 'Kuva Hek', mods: [] }).multishot, 7);
});

void test('Efv-5 Jupiter: the 11 pellets cost 15 rounds and a second of charging', () => {
  const { ammoCost, chargeTime } = modeOf('Efv-5 Jupiter', 'Buckshot');
  assert.deepEqual([ammoCost, chargeTime], [15, 1]);
});

void test('Battacor: the explosion goes off with the alternate fire, not with the normal shot', () => {
  assert.equal(modeOf('Battacor', 'Secondary Fire AoE').parent, 'Secondary Fire');
  assert.ok(Math.abs(resolve({ weapon: 'Battacor', mods: [], mode: 'Normal Attack' }).damage.projectileTotal - 66) < 0.01);
  assert.ok(Math.abs(resolve({ weapon: 'Battacor', mods: [], mode: 'Secondary Fire' }).damage.projectileTotal - 416) < 0.01);
});

void test('Dark Split-Sword is the heavy blade unless told otherwise', () => {
  const { damage, critChance, critMultiplier, statusChance, fireRate } = resolve({ weapon: 'Dark Split-Sword', mods: [] });
  assert.deepEqual([damage.projectileTotal, critChance, critMultiplier, statusChance, fireRate], [230, 0.15, 2, 0.25, 0.917]);
  const { heavyAttack, windUp, modes } = snapshot.weapons['Dark Split-Sword'];
  assert.deepEqual([heavyAttack, windUp, modes[0].range, modes[0].followThrough], [1380, 1.1, 2.8, 0.6]);
  assert.deepEqual(snapshot.forcedProcs?.['Dark Split-Sword'], { 'Slam Attack': ['impact'] });
});

void test('its dual swords are a weapon of their own, heavy attack included', () => {
  const { damage, critChance, critMultiplier, statusChance, fireRate } = resolve({ weapon: SPLIT_SWORD_DUALS, mods: [] });
  assert.deepEqual([damage.projectileTotal, critChance, critMultiplier, statusChance, fireRate], [116, 0.25, 2.5, 0.15, 1.17]);
  const { heavyAttack, windUp, modes } = snapshot.weapons[SPLIT_SWORD_DUALS];
  assert.deepEqual([heavyAttack, windUp, modes[0].range, modes[0].followThrough], [464, 0.7, 2.4, 0.5]);
  assert.equal(snapshot.weapons[SPLIT_SWORD_DUALS].image, snapshot.weapons['Dark Split-Sword'].image);
  assert.deepEqual(snapshot.forcedProcs?.[SPLIT_SWORD_DUALS], { 'Slam Attack': ['impact'] });
});

const clusterNotes = (build: Build): string[] => resolve(build).warnings.filter((line) => line.includes('cluster bombs'));
void test('a shot that scatters cluster bombs says that they are not counted', () => {
  const note = ["Kuva Bramma's cluster bombs are not counted in this attack: 3 x 49 + 3 x 57 = 318 base damage"];
  assert.deepEqual(clusterNotes({ weapon: 'Kuva Bramma', mods: [] }), note);
  assert.deepEqual(clusterNotes({ weapon: 'Kuva Bramma', mods: [], mode: 'Charged Shot' }), note);
  assert.equal(clusterNotes({ weapon: 'Phantasma', mods: [], mode: 'Plasma Bomb Impact' }).length, 1);
});
void test('no cluster note on an attack without them, nor on the clusters themselves', () => {
  for (const [weapon, mode] of [['Kuva Zarr', 'Barrage Mode'], ['Phantasma', undefined], ['Kuva Bramma', 'Cluster Bomb Contact'], ['Soma Prime', undefined]] as const) {
    assert.deepEqual(clusterNotes({ weapon, mods: [], ...(mode ? { mode } : {}) }), [], `${weapon} ${String(mode)}`);
  }
});

void test('the data build reads both per attack, and leaves out what the wiki does not give', () => {
  const table = attackStatsFrom([{ Weapons: { 'EFV-1': { Attacks: { 1: { AttackName: 'Auto', Multishot: 7 }, 2: { AttackName: 'Alt', Multishot: 1, Reload: 2 }, 3: { AttackName: 'Bare' } } } } }]);
  assert.deepEqual([...(byWikiName(table, 'Efv-1') ?? [])], [['Auto', { multishot: 7 }], ['Alt', { multishot: 1, reloadTime: 2 }], ['Bare', {}]]);
  assert.equal(byWikiName(table, 'EFV-2'), undefined);
});

void test('the split sword takes the heavy blade row; a module without it stays as it is', () => {
  const row = { HeavyAttack: 1380 };
  assert.equal(withSplitSword({ 'Dark Split-Sword (Heavy Blade)': row })['Dark Split-Sword'], row);
  const other = { Skana: row };
  assert.equal(withSplitSword(other), other);
});
