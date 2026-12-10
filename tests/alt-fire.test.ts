/**
 * Alternate fire modes (#188): an attack fires with its own explosion, the dropdown lists one entry
 * per attack, and the old part names still resolve.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attackModes, fireModeChoices, resolveBuild as resolveQuantized, type Build } from '../src/engine/build.ts';
import { search } from '../src/engine/search.ts';
import { bruteForce } from '../src/engine/bruteforce.ts';
import { rivenPicker } from '../src/engine/riven-picker.ts';
import { loadSnapshot } from '../src/data.ts';
import type { EnemyData, Snapshot } from '../src/types.ts';
import { close, mod, snapshot, stats, weapon } from './builders.ts';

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

void test('the data\'s parent attack wins over the name rule (Lenz: both blasts go off with the charged shot)', () => {
  const lenz = weapon({ impact: 50 });
  lenz.modes = [
    { name: 'Charged Shot', stats: stats({ impact: 50 }), trigger: 'Projectile' },
    { name: 'Initial Blast', stats: stats({ cold: 10 }), trigger: 'AoE', falloff: { start: 0, end: 5, reduction: 0.5 } },
    { name: 'Bubble Collapse', stats: stats({ blast: 660 }), trigger: 'AoE', falloff: { start: 0, end: 5, reduction: 0.5 }, parent: 'Charged Shot' },
  ];
  assert.deepEqual(attackModes(lenz).map((mode) => mode.name), ['Charged Shot']);
  close(resolveBuild(snapshot([lenz], []), { weapon: 'Test Weapon', mods: [], mode: 'Charged Shot' }).damage.projectileTotal, 720);
});

void test('an attack that spends several rounds a shot holds fewer shots (wiki AmmoCost)', () => {
  const snap = grenadeRifle();
  const rifle = snap.weapons['Test Weapon'];
  rifle.modes[1] = { ...rifle.modes[1], ammoCost: 5 };
  // 10 rounds, 5 a grenade: 2 shots before the reload; the auto fire keeps its 10.
  close(resolveBuild(snap, { weapon: 'Test Weapon', mods: [], mode: 'Grenade Impact' }).magazineSize, 2);
  close(resolveBuild(snap, { weapon: 'Test Weapon', mods: [], mode: 'Auto' }).magazineSize, 10);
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

const dummy: EnemyData = {
  id: 'Dummy', name: 'Dummy', faction: 'grineer', healthClass: 'Grineer', kind: 'Grineer', baseLevel: 1,
  health: 50_000, shield: 0, armor: 0,
  pools: [{ type: 'Neutral Flesh', category: 'health', amount: 50_000 }],
  toxinBypassesShields: true,
};
const serration = mod('Serration', 10, ['+165% Damage']);
const hellfire = mod('Hellfire', 5, ['+90% Heat']);

/** The grenade rifle with mods and a target: its alt-fire out-damages the auto fire 400 to 40 per second. */
function grenadeRange(): Snapshot {
  const snap = grenadeRifle();
  snap.mods = { Serration: serration, Hellfire: hellfire };
  snap.enemies = { Dummy: dummy };
  return snap;
}

void test('best fire mode tries the arsenal profile and every other gun attack, not a picked one', () => {
  const rifle = grenadeRifle().weapons['Test Weapon'];
  assert.deepEqual(fireModeChoices(rifle), [undefined, 'Grenade Impact']);
  assert.deepEqual(fireModeChoices(rifle, { mode: 'Auto' }), ['Auto']);
});

void test('quick search with best fire mode picks the alt-fire and says so', () => {
  const request = { weapon: 'Test Weapon', enemy: 'Dummy', level: 1, objective: 'dps' as const, base: {} };
  const plain = search(grenadeRange(), request);
  const best = search(grenadeRange(), { ...request, bestMode: true });
  assert.equal(best.mode, 'Grenade Impact');
  assert.ok(best.builds[0].totalDps > plain.builds[0].totalDps);
  assert.match(best.notes[0], /Best fire mode: Grenade Impact \(tried arsenal, Grenade Impact\)/);
  assert.equal(plain.mode, undefined);
});

void test('brute force with best fire mode picks the alt-fire', async () => {
  const result = await bruteForce(grenadeRange(), { weapon: 'Test Weapon', enemy: 'Dummy', level: 1, objective: 'dps', simulate: false, bestMode: true });
  assert.equal(result.mode, 'Grenade Impact');
  close(result.builds[0].damagePerShot, resolveBuild(grenadeRange(), { weapon: 'Test Weapon', mods: result.builds[0].mods.map((entry) => entry.name), mode: 'Grenade Impact' }).averageShotDamage, 0.02);
});

void test('riven finder with best fire mode picks the alt-fire', async () => {
  const result = await rivenPicker(grenadeRange(), { weapon: 'Test Weapon', mods: [{ name: 'Serration' }, { name: 'Hellfire' }], enemy: 'Dummy', level: 1, objective: 'dps', bestMode: true });
  assert.equal(result.mode, 'Grenade Impact');
  assert.match(result.assumptions[0], /Best fire mode: Grenade Impact/);
});
