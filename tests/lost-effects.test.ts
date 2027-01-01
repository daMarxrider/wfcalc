/** Mods that lose an effect say so; the auras for one weapon class too; unreleased mods are not in the data (#481). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuild } from '../src/engine/build.ts';
import { game } from './leaf-ceiling-check.ts';

void test('a mod that loses a damage effect is a lower bound', () => {
  const lost = ['Energy Channel', 'Lohk Canticle', 'Hunter Synergy', 'Mecha Overdrive', 'True Punishment', 'Assassin Posture', 'Protector Posture'];
  assert.deepEqual(lost.filter((name) => !game.mods[name].partial), []);
  // What the user sees in the calculator.
  const unsupported = (weapon: string, mod: string): string[] => resolveBuild(game, { weapon, mods: [{ name: mod }] }).unsupportedMods;
  assert.deepEqual([unsupported('Skana', 'Energy Channel'), unsupported('Skana', 'True Punishment'), unsupported('Skana', 'Body Count')], [['Energy Channel'], ['True Punishment'], []]);
  assert.deepEqual(unsupported('Grimoire', 'Lohk Canticle'), ['Lohk Canticle']);
});

void test('a mod whose other lines do no damage is not', () => {
  for (const name of ['Fass Canticle', 'Elusive Posture', 'Balanced Posture', 'Relentless Combination']) assert.ok(!game.mods[name].partial, name);
});

void test('the posture mods keep the effect behind their first sentence', () => {
  const effects = (name: string): (string | number | undefined)[][] => game.mods[name].effects.map(({ target, element, value }) => [target, element, value]);
  assert.deepEqual(effects('Persistent Posture'), [['element', 'impact', 0.4]]);
  assert.deepEqual(effects('Frenzied Posture'), [['statusDuration', undefined, 0.8]]);
});

void test('combo duration is not read as combo count', () => {
  const targets = (name: string): string[] => game.mods[name].effects.map(({ target }) => target);
  assert.deepEqual([targets('True Punishment'), targets('Body Count'), targets('Quickening').includes('comboCount')], [['comboDuration'], ['comboDuration'], true]);
});

void test('Dead Eye warns like the other auras for one weapon class', () => {
  const warned = (aura: string): boolean => resolveBuild(game, { weapon: 'Vectis', mods: [], frameMods: [aura] }).warnings.some((warning) => warning.startsWith(`${aura}: weapon-class auras`));
  assert.deepEqual(['Dead Eye', 'Rifle Amp', 'Sniper Scavenger', 'Mecha Empowered'].map(warned), [true, true, false, false]);
});

void test('Primed Electrified Barrel is hidden until it is released; Electrified Barrel stays', () => {
  assert.deepEqual([Object.hasOwn(game.mods, 'Primed Electrified Barrel'), Object.hasOwn(game.mods, 'Electrified Barrel')], [false, true]);
});
