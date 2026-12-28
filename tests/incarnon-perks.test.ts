/**
 * Evolution perks against the wiki (#473): crit and status after mods, the form's own status
 * values, and the lines that were not read. Percentages are the ones each weapon's page gives.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { resolveBuild, type Build, type ResolvedBuild } from '../src/engine/build.ts';
import { uncovered } from '../src/engine/leaf-ceiling.ts';
import { parseEvolutions, unfilledPerks } from '../tools/fetch-incarnon.ts';
import { close, defined } from './builders.ts';
import { checkShape, planOf, scaledFor } from './leaf-ceiling-check.ts';

const snapshot = loadSnapshot();
const FEWER_THAN_THREE = 'enemies_suffering_from_fewer_than_3_status_effects_will_receive';

const resolve = (weapon: string, incarnon: string[], build: Partial<Build> = {}): ResolvedBuild => resolveBuild(snapshot, { weapon, mods: [], incarnon, ...build });
const near = (actual: number, expected: number, what: string): void => { assert.ok(Math.abs(actual - expected) < 5e-4, `${what}: ${String(actual)}, not ${String(expected)}`); };

/** Status chance without mods, per projectile, untransformed and in the Incarnon form. */
const STATUS: [weapon: string, perk: string, normal: number, form: number][] = [
  // "Bonuses are added after mods as a flat value": without mods a plain sum.
  ['Phenmor', "Survivor's Edge", 0.3, 0.3],
  ['Laetum', 'Elemental Excess', 0.42, 0.42],
  ['Onos', 'Elemental Excess', 0.42, 0.38],
  // "Status Chance bonus is divided by the base multishot of 4, for only +2.5% (+5%) Status Chance per pellet"; the form has 1.
  ['Felarx', 'Brutal Edge', 0.08, 0.3],
  ['Felarx', 'Racking Wrath', 0.105, 0.4],
  // "+11%", "+132% for Incarnon Form", which "has a base multishot of 1".
  ['Strun', 'Elemental Balance', 0.16, 1.72],
  ['Mk1-Strun', 'Elemental Balance', 0.17, 1.5],
  ['Strun Wraith', 'Elemental Balance', 0.22, 1.44],
  ['Strun Prime', 'Elemental Balance', 0.1797, 1.82],
  ['Strun Wraith', 'Brutal Edge', 0.168, 0.92],
  ['Mk1-Strun', 'Brutal Edge', 0.08, 0.6],
  ['Boar Prime', 'Elemental Balance', 0.2325, 1.2],
  ['Boar', "Survivor's Edge", 0.135, 0.68],
  // "Status Chance increase for Incarnon Form is divided by the innate multishot" of 6; Kunai: "among the 2 projectiles".
  ['Vasto', "Survivor's Edge", 0.18, 0.0433],
  ['Vasto Prime', "Survivor's Edge", 0.32, 0.0833],
  ['Kunai', "Survivor's Edge", 0.2, 0.22],
  ['Mk1-Kunai', "Survivor's Edge", 0.145, 0.11],
  // "+15% Effect doubles in Incarnon Form"; "Sybaris Prime gains +23%, rather than the expected +16%".
  ['Dex Sybaris', 'Elemental Dominance', 0.25, 0.5],
  ['Sybaris Prime', 'Elemental Dominance', 0.33, 0.53],
  // Notes: "Sybaris Prime with Survivor's Edge: 40% Status Chance".
  ['Sybaris Prime', "Survivor's Edge", 0.35, 0.4],
  ['Despair', 'Elemental Balance', 0.4, 0.44],
  // "Increase Base Status by +20% per projectile", "+20% for Incarnon Form"; Prime 18% and 72%.
  ['Ballistica', 'Elemental Balance', 0.3, 0.4],
  ['Rakta Ballistica', 'Elemental Balance', 0.3, 0.45],
  ['Ballistica Prime', 'Elemental Balance', 0.33, 1.02],
  ['Ballistica Prime', "Survivor's Edge", 0.22, 0.58],
  // "Increase Base Status Chance to 12%"; patch 37.0.4: "Increased ... Critical Chance and Status Chance from +9% to +12%".
  ['Sicarus', "Survivor's Edge", 0.18, 0.32],
  ['Sicarus Prime', "Survivor's Edge", 0.29, 0.29],
];

for (const [weapon, perk, normal, form] of STATUS) {
  void test(`${weapon}, ${perk}: status chance ${String(normal)}, in the Incarnon form ${String(form)}`, () => {
    near(resolve(weapon, [perk]).statusChance, normal, 'normal');
    near(resolve(weapon, ['form', perk]).statusChance, form, 'form');
  });
}

void test('crit chance of the same perks', () => {
  near(resolve('Phenmor', ['form', "Survivor's Edge"]).critChance, 0.3, 'Phenmor +10%');
  near(resolve('Laetum', ['form', 'Elemental Excess']).critChance, 0.12, 'Laetum -10%');
  near(resolve('Felarx', ['Brutal Edge']).critChance, 0.3, 'Felarx, not divided per pellet');
  near(resolve('Sybaris Prime', ['form', "Survivor's Edge"]).critChance, 0.3, 'Sybaris Prime +5%');
  near(resolve('Sicarus', ['form', "Survivor's Edge"]).critChance, 0.32, 'Sicarus +12%');
});

void test('"added after mods" is not multiplied by them, a base bonus is', () => {
  const mods = ['Point Strike'];
  near(resolve('Phenmor', ['form', "Survivor's Edge"], { mods }).critChance, 0.2 * 2.5 + 0.1, 'Phenmor, after mods');
  near(resolve('Sybaris Prime', ['form', "Survivor's Edge"], { mods }).critChance, (0.25 + 0.05) * 2.5, 'Sybaris Prime, base');
});

void test('Latron, Critical Parallel: "+Yx" with Y = 0.6x, Wraith and Prime 0.2x', () => {
  for (const weapon of ['Latron', 'Latron Wraith', 'Latron Prime']) close(resolve(weapon, ['form', 'Critical Parallel'], { quantize: false }).critMultiplier, 3.6);
});

void test('Spiteful Defilement: +1x after Vital Sense, only below 3 status types', () => {
  const crit = (build: Partial<Build>): number => resolve('Phenmor', ['form', 'Spiteful Defilement'], { mods: ['Vital Sense'], quantize: false, conditions: { [FEWER_THAN_THREE]: true }, ...build }).critMultiplier;
  close(crit({}), 5.4); // the form deals Slash and Radiation
  close(crit({ conditions: { [FEWER_THAN_THREE]: true, statusTypes: 2 } }), 5.4);
  close(crit({ conditions: { [FEWER_THAN_THREE]: true, statusTypes: 3 } }), 4.4);
  close(crit({ extraStatusTypes: 1 }), 4.4);
  close(crit({ mods: ['Vital Sense', 'Hellfire'] }), 4.4); // the build's own third type
  close(crit({ conditions: {} }), 4.4);
});

// The brute force drops builds by the leaf ceiling: it must know the flat amounts and refuse the perk that reads the status types.
void test('the ceiling of the brute force does not follow Spiteful Defilement once it is switched on', () => {
  const plan = (conditions: Record<string, boolean>) => ({ ...planOf('Phenmor', []), base: { incarnon: ['Spiteful Defilement', 'form'], conditions } });
  const why = (conditions: Record<string, boolean>): string | null => uncovered(snapshot, plan(conditions), scaledFor(plan(conditions)));
  assert.equal(why({ [FEWER_THAN_THREE]: true }), 'a per-status effect outside the mods');
  assert.equal(why({}), null);
});

for (const [index, [weapon, incarnon, always]] of ([
  ['Phenmor', ["Survivor's Edge"], ['Point Strike']],
  ['Phenmor', ["Survivor's Edge", 'form'], ['Point Strike']],
  ['Laetum', ['Elemental Excess', 'form'], ['Hornet Strike']],
  ['Sybaris Prime', ['Elemental Dominance', 'form'], ['Vital Sense']],
  ['Latron', ['Critical Parallel', 'form'], ['Vital Sense']],
  ['Vasto', ["Survivor's Edge", 'form'], ['Hornet Strike']],
] as [string, string[], string[]][]).entries()) {
  void test(`no number of the ceiling is below the build's own: ${weapon} with ${incarnon.join(' and ')}`, () => {
    checkShape({ weapon, request: { enemy: 'Bombard', level: 100, base: { incarnon } }, always, tight: 0 }, index + 301);
  });
}

void test('every stored "Incarnon Form" mode has the multishot of the form', () => {
  for (const { name, modes, incarnonForm } of Object.values(snapshot.weapons)) {
    for (const mode of modes) if (mode.name === 'Incarnon Form') assert.equal(mode.stats.multishot, incarnonForm?.multishot, name);
  }
});

const table = (perk: string, values: string, notes = '| -'): string => `===Evolutions===
{|
! colspan="3" | Evolution
! {{Weapon|Test}}
! Notes
|-
! EVO4
| '''Perk''' [[File:X.png]]
|
${perk}
| ${values}
${notes}
|}`;

void test("a form's own value is shared by the projectiles of the form", () => {
  const text = table("* Increase Base Status Chance by '''+12%''' per projectile.\n* Increase Base Status Chance by '''+96%''' for Incarnon Form.", '-');
  const values = (form: number) => parseEvolutions(text, 'Test', { Test: { normal: 8, form } }).Test[0].effects.map((effect) => [effect.value, effect.form]);
  assert.deepEqual(values(1), [[0.12, 'normal'], [0.96, 'incarnon']]);
  assert.deepEqual(values(4), [[0.12, 'normal'], [0.24, 'incarnon']]);
});

void test('a perk text without its value is reported, and none is stored', () => {
  const perk = "* Increase Base Critical Damage Multiplier by '''+Yx'''.";
  assert.deepEqual(unfilledPerks(parseEvolutions(table(perk, 'X = 30%'), 'Test')), ['Test, Perk: Increase Base Critical Damage Multiplier by +Yx.']);
  const filled = parseEvolutions(table(perk, 'Y = 0.6x'), 'Test');
  assert.deepEqual(unfilledPerks(filled), []);
  assert.equal(defined(filled.Test[0].effects[0]).value, 0.6);
  assert.deepEqual(unfilledPerks(snapshot.incarnons), []);
});
