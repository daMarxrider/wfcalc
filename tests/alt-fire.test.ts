/**
 * Alternate fire modes (#188): an attack fires with its own explosion, the dropdown lists one entry
 * per attack, and the old part names still resolve.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attackModes, resolveBuild as resolveQuantized, type Build } from '../src/engine/build.ts';
import { loadSnapshot } from '../src/data.ts';
import type { Snapshot } from '../src/types.ts';
import { close, snapshot, stats, weapon } from './builders.ts';

const resolveBuild = (snap: Snapshot, build: Build) => resolveQuantized(snap, { quantize: false, ...build });

/** Auto fire, and a grenade alt-fire whose impact sets off a separate explosion. */
function grenadeRifle() {
  const rifle = weapon({ impact: 20 });
  rifle.modes = [
    { name: 'Auto', stats: stats({ impact: 20 }), trigger: 'Projectile' },
    { name: 'Grenade Impact', stats: stats({ impact: 100, critChance: 0.1, statusChance: 0.2 }), trigger: 'Projectile' },
    { name: 'Grenade AoE', stats: stats({ blast: 300, critChance: 0.3, statusChance: 0.6 }), trigger: 'AoE', falloff: { start: 0, end: 6, reduction: 0.5 } },
  ];
  return snapshot([rifle], []);
}

void test('an alt-fire includes its own explosion', () => {
  const snap = grenadeRifle();
  const alt = resolveBuild(snap, { weapon: 'Test Weapon', mods: [], mode: 'Grenade Impact' });
  close(alt.damage.projectileTotal, 400);
  // Crit and status: weighted by the damage of each part (100 : 300).
  close(alt.critChance, 0.25);
  close(alt.statusChance, 0.5);
  // The explosion lands as a body hit: a headshot multiplies only the impact's quarter.
  close(alt.headShare, 0.25);
  // Its falloff applies to the explosion part only.
  close(resolveBuild(snap, { weapon: 'Test Weapon', mods: [], mode: 'Grenade Impact', aoeDistance: 6 }).damage.projectileTotal, 100 + 300 * 0.5);
});

void test('the explosion alone still resolves by its old name', () => {
  close(resolveBuild(grenadeRifle(), { weapon: 'Test Weapon', mods: [], mode: 'Grenade AoE' }).damage.projectileTotal, 300);
});

void test('the attack list hides explosions that go off with another attack', () => {
  assert.deepEqual(attackModes(grenadeRifle().weapons['Test Weapon']).map((mode) => mode.name), ['Auto', 'Grenade Impact']);
});

void test('melee slams stay their own attack', () => {
  const sword = weapon({ slash: 100 }, { category: 'melee', type: 'Sword', modClasses: ['Melee'] });
  sword.modes = [
    { name: 'Normal Attack', stats: stats({ slash: 100 }), trigger: null },
    { name: 'Slam Attack', stats: stats({ impact: 200 }), trigger: 'AoE', falloff: { start: 0, end: 5, reduction: 0.5 } },
  ];
  assert.deepEqual(attackModes(sword).map((mode) => mode.name), ['Normal Attack', 'Slam Attack']);
  close(resolveBuild(snapshot([sword], []), { weapon: 'Test Weapon', mods: [], mode: 'Normal Attack' }).damage.projectileTotal, 100);
});

void test('Stahlta alt-fire is its projectile plus its AoE', () => {
  const real = loadSnapshot();
  const projectile = resolveBuild(real, { weapon: 'Stahlta', mods: [], mode: 'Alt-Fire' });
  assert.equal(projectile.mode?.name, 'Alt-Fire');
  close(projectile.damage.projectileTotal, 120 + 180 + 300 + 1200);
  close(resolveBuild(real, { weapon: 'Stahlta', mods: [], mode: 'Alt-Fire AoE' }).damage.projectileTotal, 1200);
  assert.deepEqual(attackModes(real.weapons.Stahlta).map((mode) => mode.name), ['Auto', 'Alt-Fire']);
  assert.deepEqual(attackModes(real.weapons['Corinth Prime']).map((mode) => mode.name), ['Buckshot', 'Air Burst Projectile']);
});
