/**
 * Toxic Lash and Xata's Whisper are extra hits (#449; wiki: Extra Hit, Toxic Lash, Xata's Whisper), and the elemental augments and
 * Arcane Thermodynamic add elements that combine with nothing (wiki: Shock Trooper, Freeze Force, Fireball Frenzy, Arcane Thermodynamic).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build, type ResolvedBuild } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { simulateKill } from '../src/engine/simulate.ts';
import type { WeaponStats } from '../src/types.ts';
import { close, defined, mod, snapshot, weapon } from './builders.ts';

const game = loadSnapshot();
const PLAIN = { impact: 100, critChance: 0, statusChance: 0 };
const MODS = [mod('Cold Mod', 0, ['+90% Cold']), mod('Toxin Mod', 0, ['+90% Toxin']), mod('Heat Mod', 0, ['+90% Heat'])];
const shot = (extra: Partial<Build> = {}, data: Parameters<typeof weapon>[1] = {}, own: Partial<WeaponStats> = {}): ResolvedBuild =>
  resolveBuild({ ...snapshot([weapon({ ...PLAIN, ...own }, data)], MODS), abilities: game.abilities, arcanes: game.arcanes }, { weapon: 'Test Weapon', mods: [], quantize: false, ...extra });
/** So much health that it outlives every fight here; no armour, no shields. */
const target = { ...scaleTarget(game, {}, game.enemies.Charger, 1), health: 1e9 };
const hit = (build: ResolvedBuild) => hitEnemy(game, build, target);
const rawOf = (build: ResolvedBuild, type: string): number => hit(build).breakdown.find((entry) => entry.type === type)?.raw ?? 0;
const dotOf = (build: ResolvedBuild, type: string) => hit(build).dot.find((entry) => entry.type === type);
const takenOf = (type: 'toxin' | 'electricity' | 'impact' | 'void'): number => 1 + (game.modifiers[type]?.[target.enemy.healthClass] ?? 0) / 100;
/** The damage types a build has, without those at nothing. */
const typesOf = (build: ResolvedBuild) => Object.fromEntries(Object.entries(build.damage.perProjectile).filter(([, amount]) => amount > 0));

void test('Toxic Lash is a hit of its own: it pairs with no element and takes the whole hit, elements included', () => {
  const build = shot({ mods: ['Cold Mod'], buffs: ['toxic-lash'] });
  assert.deepEqual(typesOf(build), { impact: 100, cold: 90 });
  close(rawOf(build, 'toxin'), 0.3 * 190);
  // A guaranteed Toxin status a hit, seeded by that hit.
  const toxin = defined(dotOf(build, 'toxin'));
  close(toxin.damagePerProc / toxin.ticks, (57 + 1) * 0.5 * takenOf('toxin'));
  const two = defined(dotOf(shot({ mods: ['Cold Mod'], buffs: ['toxic-lash'] }, {}, { multishot: 2 }), 'toxin'));
  close(two.procsPerSecond, 2 * toxin.procsPerSecond);
});

void test('Toxic Lash is 30%, 60% on melee weapons, times Ability Strength, and works on Incarnon forms, battery weapons and archguns', () => {
  const lash = (extra: Partial<Build> = {}, data: Parameters<typeof weapon>[1] = {}) => shot({ buffs: ['toxic-lash'], ...extra }, data).extraHits;
  assert.deepEqual(lash(), [{ type: 'toxin', share: 0.3 }]);
  assert.deepEqual(lash({ abilityStrength: 200 }), [{ type: 'toxin', share: 0.6 }]);
  assert.deepEqual(lash({}, { category: 'melee' }), [{ type: 'toxin', share: 0.6 }]);
  assert.deepEqual(lash({}, { category: 'archgun' }), [{ type: 'toxin', share: 0.3 }]);
  for (const extra of [{ weapon: 'Cycron' }, { weapon: 'Braton Prime', incarnon: ['form'] }]) {
    assert.equal(resolveBuild(game, { mods: [], buffs: ['toxic-lash', 'xatas-whisper'], ...extra }).extraHits.length, 2, extra.weapon);
  }
});

void test("Xata's Whisper: 26% Void of the whole hit, its status at the weapon's status chance and not guaranteed", () => {
  const build = shot({ mods: ['Cold Mod'], buffs: ['xatas-whisper'] }, {}, { statusChance: 0.3 });
  assert.deepEqual(typesOf(build), { impact: 100, cold: 90 });
  close(rawOf(build, 'void'), 0.26 * 190);
  assert.deepEqual(build.forcedProcs, [{ type: 'void', chance: 0.3, requiresCrit: false }]);
  assert.deepEqual(shot({ buffs: ['xatas-whisper'] }).forcedProcs, []);
  // Its own roll: the weapon's statuses keep their shares.
  const shares = (one: ResolvedBuild) => hit(one).breakdown.filter((entry) => entry.type !== 'void').map((entry) => [entry.type, entry.procShare]);
  assert.deepEqual(shares(build), shares(shot({ mods: ['Cold Mod'] }, {}, { statusChance: 0.3 })));
});

void test("a headshot counts twice in Xata's hit and once in Toxic Lash's", () => {
  const build = shot({ hit: 'head', buffs: ['toxic-lash', 'xatas-whisper'] });
  close(hitEnemy(game, build, target).damagePerShotHealth, 3 * (100 * takenOf('impact') + 30 * takenOf('toxin') + 3 * 26 * takenOf('void')));
});

void test('extra hits stack, also two of one element: each brings its own status, and none triggers another', () => {
  const build = shot({ buffs: ['toxic-lash', 'xatas-whisper', 'resupply'], resupplyElement: 'toxin' });
  close(rawOf(build, 'toxin'), 55);
  close(rawOf(build, 'void'), 26);
  const one = defined(dotOf(shot({ buffs: ['toxic-lash'] }), 'toxin'));
  const both = defined(dotOf(build, 'toxin'));
  close(both.procsPerSecond, 2 * one.procsPerSecond);
  // (30 + 1) + (25 + 1) against 30 + 1.
  close(both.dps / one.dps, 57 / 31);
});

void test('the fight step by step deals both extra hits and their ticks', () => {
  const build = shot({ buffs: ['toxic-lash', 'resupply'], resupplyElement: 'toxin' });
  const fight = simulateKill(game, build, target, { factionMultiplier: 1, debuffs: {}, maxSeconds: 300, step: 0.05 });
  const ticks = 6 * (30 + 1 + 25 + 1) * 0.5 * takenOf('toxin');
  const ratio = fight.damageBySource.toxin / fight.damageBySource.direct / (ticks / (100 * takenOf('impact') + 55 * takenOf('toxin')));
  assert.ok(Math.abs(ratio - 1) < 0.04, String(ratio));
});

for (const [buff, element, own] of [['shock-trooper', 'electricity', 'Toxin Mod'], ['freeze-force', 'cold', 'Toxin Mod'], ['fireball-frenzy', 'heat', 'Cold Mod']] as const) {
  void test(`${buff} adds 100% ${element} that pairs with nothing and raises that element's ticks`, () => {
    const build = shot({ mods: [own], buffs: [buff] });
    assert.deepEqual(typesOf(build), { impact: 100, [own === 'Toxin Mod' ? 'toxin' : 'cold']: 90, [element]: 100 });
    assert.equal(build.elementBonuses[element], 1);
  });
}

void test('Arcane Thermodynamic: Cold and Heat stay apart from each other and from the mods', () => {
  const build = shot({ mods: ['Toxin Mod'], warframeArcanes: ['Arcane Thermodynamic'], conditions: { onEnergyPickup: 10, onHealthPickup: 10 } });
  assert.deepEqual(Object.keys(typesOf(build)).sort(), ['cold', 'heat', 'impact', 'toxin']);
  close(build.damage.perProjectile.cold ?? 0, 240);
  close(build.damage.perProjectile.heat ?? 0, 240);
});

void test('two mods still combine next to a separate element', () => {
  const types = typesOf(shot({ mods: ['Toxin Mod', 'Cold Mod'], buffs: ['freeze-force'] }));
  close(types.viral, 180);
  close(types.cold, 100);
});

void test('the elemental augments do not work on exalted weapons, and Shock Trooper not on archguns', () => {
  const refused = (build: ResolvedBuild, why: string): void => {
    assert.deepEqual(build.elementBonuses, {});
    assert.ok(build.warnings.some((warning) => warning.includes(why)), build.warnings.join('; '));
  };
  const exalted = defined(Object.values(game.weapons).find((one) => one.exalted), 'an exalted weapon').name;
  const real = (name: string, buff: string): ResolvedBuild => resolveBuild(game, { weapon: name, mods: [], buffs: [buff] });
  for (const buff of ['shock-trooper', 'freeze-force', 'fireball-frenzy']) refused(real(exalted, buff), 'does not work on exalted weapons');
  for (const buff of ['smite-infusion', 'venom-dose']) assert.deepEqual(real(exalted, buff).damage, resolveBuild(game, { weapon: exalted, mods: [] }).damage);
  const archgun = shot({ buffs: ['shock-trooper'] }, { category: 'archgun' });
  assert.deepEqual(typesOf(archgun), { impact: 100 });
  assert.ok(archgun.warnings.some((warning) => warning.startsWith('Shock Trooper: ')));
  assert.equal(shot({ buffs: ['freeze-force'] }, { category: 'archgun' }).elementBonuses.cold, 1);
});
