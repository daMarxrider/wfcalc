/** Gladiator and Vigilante (#444): the first adds to the crit chance mods like Blood Rush, and both count the pieces on the Warframe. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { gpuPlan, runShard, scoreCombinations } from '../src/engine/bruteforce.ts';
import { framePiecesOf, resolveBuild, type Build } from '../src/engine/build.ts';
import { gpuModel } from '../src/engine/gpu-model.ts';
import { proxyScore } from '../src/web/gpu-search.js';
import { close } from './builders.ts';
import { checkShape, planOf, type Shape } from './leaf-ceiling-check.ts';

const snapshot = loadSnapshot();
const resolve = (weapon: string, mods: string[], extra: Partial<Build> = {}): ReturnType<typeof resolveBuild> => resolveBuild(snapshot, { weapon, mods, ...extra });

const GLADIATOR = ['Gladiator Might', 'Gladiator Rush', 'Gladiator Vice'];
const GLADIATOR_FRAME = ['Gladiator Aegis', 'Gladiator Finesse', 'Gladiator Resolve'];
const VIGILANTE = ['Vigilante Armaments', 'Vigilante Fervor', 'Vigilante Offense', 'Vigilante Supplies'];
const VIGILANTE_FRAME = ['Vigilante Pursuit', 'Vigilante Vigor'];
/** 220 hits: 12x. */
const FULL_COMBO = { comboHits: 220 };

void test('25% crit chance, 3 Gladiator mods and 12x combo are 107.5%', () => {
  const base = resolve('Orthos Prime', [], FULL_COMBO).baseStats.critChance;
  const build = resolve('Orthos Prime', GLADIATOR, FULL_COMBO);
  close(build.critChance, base * (1 + 0.3 * 11));
  close((build.critChance / base) * 0.25, 1.075);
});

void test('Gladiator adds to Blood Rush: +40% and +30% per combo step on the same base', () => {
  const base = resolve('Orthos Prime', []).baseStats.critChance;
  close(resolve('Orthos Prime', ['Blood Rush'], FULL_COMBO).critChance, base * (1 + 0.4 * 11));
  close(resolve('Orthos Prime', ['Blood Rush', ...GLADIATOR], FULL_COMBO).critChance, base * (1 + 0.7 * 11));
});

void test('Gladiator gives nothing without combo', () => {
  assert.equal(resolve('Orthos Prime', GLADIATOR).critChance, resolve('Orthos Prime', []).critChance);
});

void test('Gladiator mods on the Warframe raise a melee weapon\'s crit chance, with and without pieces on the weapon', () => {
  const base = resolve('Orthos Prime', []).baseStats.critChance;
  const worn = { ...FULL_COMBO, frameMods: GLADIATOR_FRAME };
  close(resolve('Orthos Prime', [], worn).critChance, base * (1 + 0.3 * 11));
  close(resolve('Orthos Prime', GLADIATOR, worn).critChance, base * (1 + 0.6 * 11));
});

void test('4 Vigilante weapon mods with Vigor and Pursuit enhance 30% of the crits, 20% without them', () => {
  assert.equal(resolve('Braton', VIGILANTE).critTierBonus, 0.2);
  assert.equal(resolve('Braton', VIGILANTE, { frameMods: VIGILANTE_FRAME }).critTierBonus, 0.3);
  assert.equal(resolve('Braton', [], { frameMods: [{ name: 'Vigilante Vigor' }] }).critTierBonus, 0.05);
});

void test('Vigilante on the Warframe is for primary weapons, Gladiator for melee weapons', () => {
  const frameMods = [...VIGILANTE_FRAME, ...GLADIATOR_FRAME];
  const pieces = (weapon: string): number[] => ['Vigilante Set', 'Gladiator Set'].map((set) => framePiecesOf(snapshot, { frameMods }, snapshot.weapons[weapon], set));
  assert.deepEqual(pieces('Braton'), [2, 0]);
  assert.deepEqual(pieces('Orthos'), [0, 3]);
  assert.deepEqual(pieces('Lex'), [0, 0]);
  assert.deepEqual(pieces('Corvas'), [0, 0]);
  assert.equal(resolve('Lex', [], { frameMods }).critTierBonus, 0);
});

const MELEE = ['Primed Pressure Point', 'Primed Fury', 'Organ Shatter', 'Blood Rush', 'Primed Fever Strike', 'Molten Impact', 'Weeping Wounds'];
const RIFLE = ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Speed Trigger', 'Hellfire', 'Infected Clip'];
const CASES: { label: string; weapon: string; set: string[]; others: string[]; base: Partial<Build> }[] = [
  { label: 'Gladiator with combo', weapon: 'Orthos Prime', set: GLADIATOR, others: MELEE, base: FULL_COMBO },
  { label: 'Gladiator on the Warframe too', weapon: 'Orthos Prime', set: GLADIATOR, others: MELEE, base: { ...FULL_COMBO, frameMods: GLADIATOR_FRAME } },
  { label: 'Vigilante on the Warframe too', weapon: 'Braton Prime', set: VIGILANTE.slice(0, 3), others: RIFLE, base: { frameMods: VIGILANTE_FRAME } },
];

for (const [index, { label, weapon, set, others, base }] of CASES.entries()) {
  void test(`no number of the ceiling is below the build's own: ${label}`, () => {
    const shape: Shape = { weapon, request: { enemy: 'Bombard', level: 100, base }, always: set.slice(0, 2) };
    checkShape(shape, 40 + index);
  });

  for (const objective of ['ttk', 'group'] as const) {
    void test(`giving builds up early keeps the best ones: ${label}, ${objective}`, (t) => {
      const plan = planOf(weapon, [...set, ...others], { objective, kills: 10, base });
      const pruned = runShard(snapshot, plan, { limit: 20 });
      t.diagnostic(`${String(pruned.givenUp)} of ${String(pruned.evaluated)} given up`);
      assert.deepEqual(pruned.top, runShard(snapshot, plan, { limit: 20, prune: false }).top);
      assert.ok(pruned.givenUp > 0, 'nothing was given up');
    });
  }

  void test(`the GPU model scores the set like the exact ranking: ${label}`, () => {
    const request = { weapon, enemy: 'Bombard', level: 150, pool: 80, limit: 1, workers: 1, simulate: false, base };
    const model = gpuModel(snapshot, request, 1);
    for (const names of [[...set, others[0]], [set[0], ...others.slice(0, 3)], others.slice(0, 4)]) {
      const combo = names.map((name) => model.candidates.indexOf(name)).sort((a, b) => a - b);
      assert.ok(!combo.includes(-1), `not all of ${names.join(', ')} are candidates`);
      const ratio = proxyScore(model, combo) / scoreCombinations(snapshot, gpuPlan(snapshot, request), [names], 1).top[0].score;
      assert.ok(Math.abs(ratio - 1) < 0.01, `${names.join(', ')}: proxy/exact ${String(ratio)}`);
    }
  });
}
