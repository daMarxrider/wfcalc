/** Arcanes that differed from their wiki pages (#467). Each test names the page's rule. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { resolveBuild, type Build, type ResolvedBuild } from '../src/engine/build.ts';
import { runShard } from '../src/engine/bruteforce.ts';
import { gpuModel } from '../src/engine/gpu-model.ts';
import { runKillSources } from '../src/engine/arcanes.ts';
import { parseCompressionTable } from '../tools/fetch-compression.ts';
import { close } from './builders.ts';
import { checkShape, planOf } from './leaf-ceiling-check.ts';
import { P } from '../src/web/gpu-search.js';

const snapshot = loadSnapshot();
const resolve = (weapon: string, extra: Partial<Build> = {}): ResolvedBuild => resolveBuild(snapshot, { weapon, mods: [], ...extra });
const warns = (build: ResolvedBuild, start: string): boolean => build.warnings.some((line) => line.startsWith(start));

void test('Shotgun Chipflip: +150% Critical Chance after weak point hits, +150% Critical Damage after others', () => {
  const chip = (extra: Partial<Build>, rank = 5) => resolve('Hek', { arcanes: [{ name: 'Shotgun Chipflip', rank }], ...extra });
  const plain = resolve('Hek');
  const [head, body] = [chip({ hit: 'head' }), chip({ hit: 'body' })];
  close(head.critChance / plain.critChance, 2.5, 1e-9);
  close(head.critMultiplier, resolve('Hek', { hit: 'head' }).critMultiplier, 1e-9);
  close(body.critChance, plain.critChance, 1e-9);
  assert.ok(body.critMultiplier > 2 * plain.critMultiplier);
  // Both for a player who mixes the hits.
  const both = chip({ hit: 'body', sourceStacks: { 'Shotgun Chipflip': 1 } });
  close(both.critChance / plain.critChance, 2.5, 1e-9);
  close(both.critMultiplier, body.critMultiplier, 1e-9);
  // Its bonuses add to those of the mods, and it no longer adds weak point damage.
  close(resolve('Hek', { mods: ['Blunderbuss'], hit: 'head', arcanes: ['Shotgun Chipflip'] }).critChance / plain.critChance, 1 + 0.9 + 1.5, 1e-9);
  assert.equal(head.weakPointDamageBonus, 0);
});

void test('Shotgun Chipflip counts the pellets after multishot mods: 8 - rank of them', () => {
  const up = (mods: string[], rank: number): boolean => resolve('Hek', { mods, hit: 'head', arcanes: [{ name: 'Shotgun Chipflip', rank }] }).critChance > 1.2 * resolve('Hek', { mods, hit: 'head' }).critChance;
  // Hek: 7 pellets. Rank 0 needs 8.
  assert.ok(up([], 1) && !up([], 0) && up(["Hell's Chamber"], 0));
  assert.ok(resolve('Hek', { hit: 'head', arcanes: [{ name: 'Shotgun Chipflip', rank: 0 }] }).inactiveConditions.some((line) => line.startsWith('Shotgun Chipflip') && line.includes('8 pellets')));
});

const SHOTGUN = ['Blunderbuss', 'Ravage', "Hell's Chamber", 'Point Blank', 'Primed Ravage', 'Vicious Spread', 'Incendiary Coat', 'Charged Shell', 'Toxic Barrage'];
void test('Shotgun Chipflip in a search: the same builds with limits and without, and random ones stay under the limit', () => {
  // Rank 0 on a Hek: only builds with a multishot mod have it.
  for (const objective of ['ttk', 'group'] as const) {
    const request = { objective, kills: 5, base: { hit: 'head' as const, arcanes: [{ name: 'Shotgun Chipflip', rank: 0 }] } };
    const top = (prune: boolean) => runShard(snapshot, planOf('Hek', SHOTGUN, request), { limit: 5, prune }).top;
    const best = top(true);
    assert.ok(best.length > 1);
    assert.deepEqual(best, top(false));
  }
  for (const hit of ['head', 'body'] as const) checkShape({ weapon: 'Hek', request: { base: { hit, arcanes: [{ name: 'Shotgun Chipflip', rank: 0 }] } }, always: ["Hell's Chamber"] }, 467);
});

void test('Longbow Sharpshot multiplies with Serration and leaves an adding Galvanized Aptitude alone', () => {
  const shot = (mods: string[], arcane: boolean, statusTypes = 0) => resolve('Paris Prime', { mods, hit: 'head', conditions: { statusTypes, onKill: 0 }, arcanes: arcane ? ['Longbow Sharpshot'] : [] }).damage.projectileTotal;
  close(shot(['Serration'], true) / shot([], false), 2.65 * 4, 1e-6);
  close(shot([], true) / shot([], false), 4, 1e-6);
  assert.equal(resolve('Paris Prime', { hit: 'body', arcanes: ['Longbow Sharpshot'] }).damage.projectileTotal, shot([], false));
});

void test("Primary and Secondary Dexterity stack from melee kills, not from the gun's own", () => {
  for (const [weapon, name] of [['Braton', 'Primary Dexterity'], ['Lex', 'Secondary Dexterity']] as const) {
    const total = (conditions: Build['conditions']) => resolve(weapon, { arcanes: [name], conditions }).damage.projectileTotal;
    close(total({ onKill: 6 }), total({}), 1e-9);
    close(total({ onMeleeKill: 6 }) / total({}), 1 + 6 * 0.6, 1e-6);
    close(resolve(weapon, { arcanes: [{ name, rank: 0 }], conditions: { onMeleeKill: 9 } }).damage.projectileTotal / total({}), 1.6, 1e-6);
    assert.deepEqual(runKillSources(snapshot, { weapon, mods: [], arcanes: [name] }, resolve(weapon, { arcanes: [name], conditions: { onKill: 1 } })), []);
  }
});

const blade = (arcane: string, extra: Partial<Build> = {}, rank = 5) => resolve('Exalted Blade', { warframeArcanes: [{ name: arcane, rank }], ...extra }).damage.projectileTotal / resolve('Exalted Blade').damage.projectileTotal;
void test('Ability Strength from Bellicose, Impetus, Power Ramp, Camisado and Molt Vigor', () => {
  // Wiki: 6% per 250 Max Health, in 1% steps, 72% at 2,980.
  close(blade('Arcane Bellicose', { conditions: { maxHealth: 3000 } }), 1.72, 1e-6);
  close(blade('Arcane Bellicose', { conditions: { maxHealth: 2980 } }), 1.72, 1e-6);
  close(blade('Arcane Bellicose', { conditions: { maxHealth: 1000 } }), 1.24, 1e-6);
  close(blade('Arcane Bellicose', { conditions: { maxHealth: 9000 } }, 0), 1.12, 1e-6);
  // With no number given, the health of the frame.
  assert.ok(blade('Arcane Bellicose') > 1);
  close(blade('Arcane Impetus', { conditions: { onAbilityStatus: 5 } }), 1.3, 1e-6);
  close(blade('Arcane Power Ramp', { conditions: { onAbilityCast: 9 } }), 1.36, 1e-6);
  close(blade('Arcane Power Ramp', { conditions: { onAbilityCast: 2 } }, 2), 1.09, 1e-6);
  close(blade('Arcane Camisado', { conditions: { onMinionAttack: 10 } }), 1.6, 1e-6);
  close(blade('Molt Vigor', { conditions: { onOperatorAbility: 1 } }), 1.45, 1e-6);
  close(blade('Molt Vigor', { conditions: { onOperatorAbility: 1 } }, 1), 1.21, 1e-6);
  // The stack picker lists it and its number counts.
  const picked = resolve('Exalted Blade', { warframeArcanes: ['Arcane Camisado'], sourceStacks: { 'Arcane Camisado': 5 } });
  assert.deepEqual(picked.strengthSources.map(({ name, cap, stacks }) => ({ name, cap, stacks })), [{ name: 'Arcane Camisado', cap: 10, stacks: 5 }]);
  close(picked.damage.projectileTotal / resolve('Exalted Blade').damage.projectileTotal, 1.3, 1e-6);
});

void test('Pax Bolt: Ability Strength after a headshot kill, on top of the frame or the typed figure', () => {
  const strength = (extra: Partial<Build>, rank = 3) => resolve('Catchmoon / Gibber / Bashrack', { arcanes: [{ name: 'Pax Bolt', rank }], ...extra }).abilityStrength;
  const conditions = { onWeakPointKill: 1 };
  close(strength({ conditions }), 130, 1e-9);
  close(strength({ conditions }, 0), 107.5, 1e-9);
  close(strength({ conditions, abilityStrength: 200 }), 230, 1e-9);
  close(strength({ conditions, frameMods: ['Intensify'] }), 160, 1e-9);
  close(strength({ sourceStacks: { 'Pax Bolt': 1 } }), 130, 1e-9);
  close(strength({}), 100, 1e-9);
  // On a weapon that cannot hold it, nothing.
  close(resolve('Braton', { arcanes: ['Pax Bolt'], conditions }).abilityStrength, 100, 1e-9);
});

void test('caps by rank: Arcane Ice Storm 2% x 10 to 20, Melee Exposure 240% at every rank', () => {
  [10, 12, 14, 16, 18, 20].forEach((stacks, rank) => { close(blade('Arcane Ice Storm', { conditions: { on_enemy_frozen: 99 } }, rank), 1 + 0.02 * stacks, 1e-6); });
  for (let rank = 0; rank <= 5; rank += 1) {
    const build = resolve('Skana', { arcanes: [{ name: 'Melee Exposure', rank }], stackMode: 'max', quantize: false });
    close((build.damage.perProjectile.corrosive ?? 0) / resolve('Skana', { quantize: false }).damage.projectileTotal, 2.4, 1e-6);
  }
});

void test('Melee Scourge works up to and including 5x combo', () => {
  const on = (comboHits: number): boolean => !warns(resolve('Nikana Prime', { arcanes: ['Melee Scourge'], comboHits }), 'Melee Scourge is off');
  assert.ok(on(80) && on(99) && !on(100));
});

void test('Akimbo Slip Shot goes on the Dual Decurions too', () => {
  const ammo = (weapon: string) => resolve(weapon, { arcanes: ['Akimbo Slip Shot'], conditions: { sliding: true } }).ammo.efficiency;
  for (const name of ['Dual Decurion', 'Prisma Dual Decurions', 'Akstiletto Prime']) close(ammo(name), 0.65, 1e-9);
  assert.equal(ammo('Corvas'), 0);
});

const compressed = (weapon: string, mode?: string, rank = 5) => resolve(weapon, { mode, arcanes: [{ name: 'Primary Compression', rank }], conditions: { aiming: true } });
void test('Primary Compression: no damage on the bugged weapons, the Ammo Efficiency stays', () => {
  for (const [weapon, mode, radius] of [['Shedu', undefined, 6.6], ['Bubonico', 'Burst', 7], ['Coda Bubonico', 'Burst', 7], ['Trumna', 'Auto', 1.6], ['Trumna', 'Grenade Impact', 6], ['Trumna Prime', 'Grenade Impact', 6]] as const) {
    const [build, plain] = [compressed(weapon, mode), resolve(weapon, { mode, conditions: { aiming: true } })];
    close(build.shotDamage, plain.shotDamage, 1e-6);
    close(build.ammo.efficiency - plain.ammo.efficiency, 0.055 * 0.8 * radius, 1e-9);
    close(build.blastRadiusMultiplier, plain.blastRadiusMultiplier, 1e-9);
    assert.ok(warns(build, `Primary Compression: no damage bonus on ${weapon}`));
  }
});

void test('Primary Compression: a second explosion has its own row', () => {
  // Morgha's shots 3 m and its mortar 12 m on the ground (20 m in space); Javlok's shots 2.4 m and its throw 6 m.
  for (const [weapon, mode, radius] of [['Morgha', 'Auto-Burst', 3], ['Morgha', 'Charged Shot', 12], ['Javlok', 'Spear Throw Impact', 6], ['Javlok', 'Projectile Impact', 2.4]] as const) {
    close(compressed(weapon, mode).damage.projectileTotal / resolve(weapon, { mode }).damage.projectileTotal, 1 + 0.8 * radius, 1e-6);
  }
});

void test("the GPU's model keeps that Ammo Efficiency", () => {
  const { params } = gpuModel(snapshot, { weapon: 'Shedu', enemy: 'Bombard', level: 100, pool: 10, base: { arcanes: ['Primary Compression'], conditions: { aiming: true } } }, 1);
  assert.equal(params[P.compressionAdd] + params[P.compressionScale], 0);
  close(params[P.compressionAmmo], 1, 1e-6);
});

void test("the wiki's table: bugged rows keep the radius known before, one radius for each of two names", () => {
  const table = ['Primary Compression Effectiveness', '|-', '| {{Weapon|Shedu}} || Primary Fire + AoE || 0% || Bugged || N/A ', '| N/A', '|-',
    '| {{Weapon|Morgha}}/{{Weapon|Morgha (Atmosphere)}} || Alt-Fire + AoE || 100% || Multiplicative || Snapshot', '| 20.0m/12.0m', '|-',
    "| {{Weapon|Mutalist Cernos}} || Toxin Cloud || 0% || Doesn't Work || N/A", '| 2.5 m', '|}'].join('\n');
  const row = { attack: 'Primary Fire + AoE', effectiveness: 1, stacking: 'multiplies' as const, radius: 6.6 };
  assert.deepEqual(parseCompressionTable(table, { Shedu: [row] }), {
    Shedu: [{ ...row, effectiveness: 0 }],
    Morgha: [{ attack: 'Alt-Fire + AoE', effectiveness: 1, stacking: 'multiplies', radius: 20 }],
    'Morgha (Atmosphere)': [{ attack: 'Alt-Fire + AoE', effectiveness: 1, stacking: 'multiplies', radius: 12 }],
  });
});
