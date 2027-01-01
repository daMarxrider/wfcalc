/**
 * Condition Overload and its like (#476; wiki: Condition Overload (Mechanic), read 2026-12-30): evolution damage is left out where
 * the bonus adds, some attacks take a share of their own, and Microwave counts as a status type.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { resolveBuild, type Build, type ResolvedBuild } from '../src/engine/build.ts';
import { runShard } from '../src/engine/bruteforce.ts';
import { close } from './builders.ts';
import { checkSet, checkShape, planOf, type Checked } from './leaf-ceiling-check.ts';

const snapshot = loadSnapshot();
const resolve = (weapon: string, mods: string[], extra: Partial<Build> = {}): ResolvedBuild => resolveBuild(snapshot, { weapon, mods, quantize: false, ...extra });
const total = (build: ResolvedBuild): number => build.damage.projectileTotal;
/** Galvanized Shot at its cap: +120% per status type. */
const TWO_TYPES = { conditions: { statusTypes: 2, onKill: 3 } };
const TOXOCYST = ['Carnage Reign', 'form'];

void test('Dual Toxocyst form: the bonus is on the 75 of the form and not on the 60 of Carnage Reign (the example of #476)', () => {
  const build = resolve('Dual Toxocyst', ['Hornet Strike', 'Galvanized Shot'], { incarnon: TOXOCYST, ...TWO_TYPES });
  // Two types at 120% + 33% each.
  close(total(build), 75 * (1 + 2.2 + 3.06) + 60 * (1 + 2.2));
  // The ticks start from the same damage.
  close(build.dotSeed, total(build));
  // Without the bonus 432 are left.
  close(total(build) * build.withoutOverload, 135 * 3.2);
});

void test('a final multiplier: on the ticks of all the damage but the bonus', () => {
  const build = resolve('Dual Toxocyst', ['Hornet Strike', 'Galvanized Shot'], { incarnon: TOXOCYST, ...TWO_TYPES, buffs: ['eclipse'] });
  const factor = build.bonusTotals.damageMultiplier;
  assert.ok(factor > 1.2);
  close(build.dotSeed, 75 * (3.2 * factor + 3.06) + 60 * 3.2 * factor);
});

void test('Kunai: the form multiplies all of its damage, the normal throw adds to its own', () => {
  const at = (incarnon: string[], mods: string[]): number => total(resolve('Kunai', mods, { incarnon, ...TWO_TYPES }));
  close(at(["Sage's Resolve", 'form'], ['Hornet Strike', 'Galvanized Shot']), (40 + 80) * 3.2 * 3.4);
  const base = total(resolve('Kunai', []));
  close(at(["Sage's Resolve"], ['Hornet Strike', 'Galvanized Shot']), base * (3.2 + 2.4) + 80 * 3.2);
  const form = resolve('Kunai', ['Hornet Strike', 'Galvanized Shot'], { incarnon: ["Sage's Resolve", 'form'], ...TWO_TYPES });
  close(total(form) * form.withoutOverload, 120 * 3.2);
});

/** What Condition Overload adds at two status types (0.8 each), as a share of the bonus on `base` damage. */
const shareOf = (weapon: string, base: number, extra: Partial<Build>): number => {
  const at = (mods: string[]): number => total(resolve(weapon, mods, { ...extra, conditions: { statusTypes: 2 } }));
  return (at(['Condition Overload']) - at([])) / (1.6 * base);
};
/** Twelve times combo. */
const COMBO = { heavyAttack: true, comboHits: 220 };

for (const [weapon, mode, damage, share] of [
  // 60% of its element comes with the weapon.
  ['Tenet Agendus', 'Energy Disk', 1.6 * 2880, 0.2],
  ['Argo & Vel', 'Heavy Attack Glaive', 600, 1 / 3],
  ['Arum Spinosa', 'First Heavy Attack - Toxic Spines', 175, 0.2],
  ['Arum Spinosa', 'Second Heavy Attack - Toxic Spines', 350, 0.1],
  ['Quassus Prime', 'First Heavy Attack - Ethereal Daggers', 190, 0.4],
  ['Quassus Prime', 'Second Heavy Attack - Ethereal Daggers', 380, 0.2],
] as const) {
  void test(`${weapon}, ${mode}: ${String(Math.round(share * 100))}% of the bonus, and no combo on it`, () => {
    const plain = total(resolve(weapon, [], { mode }));
    close(plain, damage);
    close(total(resolve(weapon, [], { mode, ...COMBO })), 12 * damage);
    close(shareOf(weapon, damage, { mode, heavyAttack: true }), share);
    close(shareOf(weapon, damage, { mode, ...COMBO }), share);
  });
}

void test('Edun and Innodem: 25% and 200%, with the combo like the attack', () => {
  close(shareOf('Edun', 480, { mode: 'Polearm Throw', heavyAttack: true }), 0.25);
  close(shareOf('Edun', 12 * 480, { mode: 'Polearm Throw', ...COMBO }), 0.25);
  close(shareOf('Innodem', total(resolve('Innodem', [], { mode: 'Dagger Projectile' })), { mode: 'Dagger Projectile' }), 2);
});

void test('the other attacks of these weapons keep the whole bonus', () => {
  for (const [weapon, mode] of [['Edun', 'Normal Attack'], ['Innodem', 'Normal Attack'], ['Argo & Vel', 'Normal Attack'], ['Stropha', 'Ranged Attack']] as const) {
    close(shareOf(weapon, total(resolve(weapon, [], { mode })), { mode }), 1);
  }
});

void test('Microwave is a status type more on Nukor and Kuva Nukor', () => {
  const bonus = (weapon: string, extra: Partial<Build> = {}): ResolvedBuild => resolve(weapon, ['Galvanized Shot'], extra);
  // Radiation, and Microwave.
  assert.equal(bonus('Nukor').statusTypes, 2);
  assert.equal(bonus('Kuva Nukor').statusTypes, 2);
  assert.equal(bonus('Nukor', { extraStatusTypes: 3 }).statusTypes, 5);
  assert.equal(bonus('Atomos').statusTypes, 1);
  // A total the player gives is the total.
  assert.equal(bonus('Nukor', { conditions: { statusTypes: 1 } }).statusTypes, 1);
});

/** Searches in which each change could make a limit too low: a form that adds, one that multiplies, shares under and over 1, Microwave. */
const PISTOL = ['Hornet Strike', 'Galvanized Shot', 'Barrel Diffusion', 'Galvanized Diffusion', 'Primed Pistol Gambit', 'Primed Target Cracker', 'Primed Heated Charge', 'Convulsion', 'Pathogen Rounds', 'Deep Freeze'];
const MELEE = ['Condition Overload', 'Primed Pressure Point', 'Primed Fever Strike', 'Shocking Touch', 'Molten Impact', 'North Wind', 'Organ Shatter', 'True Steel', 'Primed Fury', 'Berserker Fury'];
const SEARCHES: [string, string[], Partial<Build>][] = [
  // Not Carnage Reign: its own bonus per status type is one the limit does not follow.
  ['Dual Toxocyst', PISTOL, { incarnon: ['Fevered Frenzy', 'form'], stackMode: 'max' }],
  ['Kunai', PISTOL, { incarnon: ["Sage's Resolve", 'form'], stackMode: 'max' }],
  ['Kuva Nukor', PISTOL, { stackMode: 'max' }],
  ['Innodem', MELEE, { mode: 'Dagger Projectile' }],
  ['Tenet Agendus', MELEE, { mode: 'Energy Disk' }],
];
for (const objective of ['ttk', 'group'] as const) {
  for (const [weapon, mods, base] of SEARCHES) {
    void test(`giving builds up early keeps the best ones: ${weapon}, ${objective}`, () => {
      const plan = planOf(weapon, mods, { objective, kills: 10, base });
      const best = runShard(snapshot, plan, { limit: 5 }).top;
      assert.equal(best.length, 5);
      assert.deepEqual(best, runShard(snapshot, plan, { limit: 5, prune: false }).top);
    });
  }
}

void test('the limit stays above every run, and close to it', () => {
  const checked: Checked = { orders: 0, proven: 0, tight: 0 };
  for (const [weapon, mods, base] of SEARCHES.slice(0, 3)) {
    const plan = planOf(weapon, [], { kills: 10, base });
    for (const names of [mods.slice(0, 6), [...mods.slice(0, 2), ...mods.slice(4, 8)]]) checkSet(plan, names, checked);
  }
  assert.ok(checked.orders > 0 && checked.tight > 0.5 * checked.orders, JSON.stringify(checked));
});

for (const [index, [weapon, , base]] of SEARCHES.slice(0, 3).entries()) {
  void test(`random builds: ${weapon}`, () => { checkShape({ weapon, request: { base }, always: ['Galvanized Shot'], tight: 0 }, 476 + index); });
}
