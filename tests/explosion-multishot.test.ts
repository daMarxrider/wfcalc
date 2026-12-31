/** Explosions that multishot does not repeat (#477): Opticor, Opticor Vandal, Trumna, Trumna Prime and Mausolon, by their own wiki pages. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { resolveBuild, resolveExplosion, type Build } from '../src/engine/build.ts';
import { explosionsOf } from '../src/engine/attacks.ts';
import { runShard } from '../src/engine/bruteforce.ts';
import { defined } from './builders.ts';
import { planOf } from './leaf-ceiling-check.ts';

const snapshot = loadSnapshot();
const SPLIT = [{ name: 'Split Chamber' }];
const resolve = (weapon: string, mode: string | undefined, extra: Partial<Build> = {}) => resolveBuild(snapshot, { weapon, mode, mods: SPLIT, quantize: false, ...extra });
const close = (actual: number, expected: number): void => { assert.ok(Math.abs(actual / expected - 1) < 1e-6, `${String(actual)}, expected ${String(expected)}`); };

for (const [weapon, mode, direct, explosion] of [
  ['Opticor', 'Charged Shot', 1000, 400], ['Opticor', 'Quick Shot', 500, 200],
  ['Opticor Vandal', 'Charged Shot', 400, 200], ['Opticor Vandal', 'Quick Shot', 200, 100],
  ['Trumna', 'Auto', 82, 50], ['Trumna Prime', 'Auto', 85, 50],
] as const) {
  void test(`${weapon}, ${mode}: Split Chamber repeats the shot and not the explosion`, () => {
    close(resolve(weapon, mode, { mods: [] }).shotDamage, direct + explosion);
    close(resolve(weapon, mode).shotDamage, 1.9 * direct + explosion);
    // Serration raises both.
    close(resolve(weapon, mode, { mods: [...SPLIT, { name: 'Serration' }] }).shotDamage, 2.65 * (1.9 * direct + explosion));
  });
}

void test('Mausolon: Dual Rounds repeats the primary shot and not its explosion; the charged shot is not in the list', () => {
  const mods = [{ name: 'Dual Rounds' }];
  const bonus = resolve('Mausolon', 'Auto', { mods }).multishot;
  assert.ok(bonus > 1.5);
  close(resolve('Mausolon', 'Auto', { mods }).shotDamage, bonus * 180 + 72);
  close(resolve('Mausolon', 'Charged Shot Laser', { mods }).shotDamage, bonus * resolve('Mausolon', 'Charged Shot Laser', { mods: [] }).shotDamage);
});

void test('the direct hit is a larger part of each pellet: headshots, Condition Overload, distance', () => {
  // The explosion's 200 are a body hit: 1.9 x 400 at 3x and 200 at 1x.
  close(resolve('Opticor Vandal', 'Charged Shot', { hit: 'head' }).shotDamage, 1.9 * 400 * 3 + 200);
  // Galvanized Aptitude raises the direct hit only, so its worth grows with the multishot.
  const added = (mods: Build['mods']): number => {
    const at = (statusTypes: number): number => resolve('Opticor Vandal', 'Charged Shot', { mods: [...mods, { name: 'Galvanized Aptitude' }], stackMode: 'max', conditions: { statusTypes } }).shotDamage;
    return at(2) - at(1);
  };
  close(added(SPLIT) / added([]), 1.9);
  // 4.6 m from the centre 40% of the explosion is left.
  close(resolve('Opticor Vandal', 'Charged Shot', { aoeDistance: 4.6 }).shotDamage, 1.9 * 400 + 0.4 * 200);
});

void test('an explosion on its own is one hit: in a room and as an attack by name', () => {
  for (const [weapon, damage] of [['Opticor Vandal', 200], ['Trumna', 50]] as const) {
    const build = resolve(weapon, undefined);
    assert.equal(build.multishot, 1.9);
    const alone = resolveExplosion(snapshot, build, defined(explosionsOf(build)[0]));
    assert.equal(alone.multishot, 1);
    close(alone.shotDamage, damage);
  }
  close(resolve('Opticor Vandal', 'Charged Shot AoE').shotDamage, 200);
});

void test('explosions their own page does not name keep the multishot: Ambassador, Ferrox, Trumna\'s grenade', () => {
  for (const [weapon, mode] of [['Ambassador', 'Charge'], ['Ferrox', 'Charged Shot'], ['Trumna', 'Grenade Impact'], ['Kuva Bramma', undefined]] as const) {
    close(resolve(weapon, mode).shotDamage / resolve(weapon, mode, { mods: [] }).shotDamage, 1.9);
  }
});

const RIFLE = ['Serration', 'Split Chamber', 'Galvanized Chamber', 'Galvanized Aptitude', 'Point Strike', 'Vital Sense', 'Hellfire', 'Stormbringer', 'Infected Clip', 'Vigilante Armaments'];
for (const objective of ['ttk', 'group'] as const) {
  for (const [weapon, mode] of [['Trumna', 'Auto'], ['Opticor Vandal', 'Charged Shot']] as const) {
    void test(`giving builds up early keeps the best ones: ${weapon}, ${objective}`, () => {
      const plan = planOf(weapon, RIFLE, { objective, kills: 10, base: { mode, stackMode: 'max' } });
      assert.deepEqual(runShard(snapshot, plan, { limit: 20 }).top, runShard(snapshot, plan, { limit: 20, prune: false }).top);
    });
  }
}
