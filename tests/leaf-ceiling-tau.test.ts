/**
 * Tau from mods (the Sensate mods) in the leaf ceiling: alone, and paired with a physical mod into Bind, Marrow or Rend, against
 * real runs. Proof: docs/performance_research.md, appendix C, section 21. Whole walks: leaf-ceiling-tau-walk.test.ts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuild, type Build, type BuildMod } from '../src/engine/build.ts';
import { makeLeafCeiling, uncovered } from '../src/engine/leaf-ceiling.ts';
import type { ModData } from '../src/types.ts';
import { checkSet, checkShape, game, planOf, scaledFor, type Checked, type Shape } from './leaf-ceiling-check.ts';

const GRINEER = { enemy: 'Bombard', level: 100 };
const TECH = { enemy: 'Corpus Tech', level: 80 };
/** A riven whose Impact leads the pairing from its slot, and one that takes a third of the Slash away. */
const impactRiven = { stats: ['impact', 'crit-damage'], malus: 'slash', values: { impact: 120, 'crit-damage': 100, slash: 33 }, rank: 8 };

const SHAPES: Record<string, Shape> = {
  'a rifle, Tau alone or with whatever else is drawn': { weapon: 'Soma Prime', request: GRINEER, always: ['Sensate Rounds'], tight: 0.1 },
  'a rifle, two physical types to pair with': { weapon: 'Soma Prime', request: GRINEER, always: ['Sensate Rounds', 'Rupture', 'Sawtooth Clip'], tight: 0.1 },
  'a shotgun on shields': { weapon: 'Hek', request: TECH, always: ['Sensate Shell', 'Primed Point Blank'] },
  'a shotgun with a per-status bonus, which counts Tau': { weapon: 'Vaykor Hek', request: { ...GRINEER, base: { stackMode: 'max' } }, always: ['Sensate Shell', 'Galvanized Savvy'] },
  'a pistol on armour and Overguard': { weapon: 'Lex Prime', request: { ...GRINEER, eximus: true, steelPath: true }, always: ['Sensate Shot', 'Hornet Strike'] },
  'a pistol with a high status chance': { weapon: 'Kuva Nukor', request: GRINEER, always: ['Sensate Shot'] },
  'Eclipse': { weapon: 'Hek', request: { ...GRINEER, base: { buffs: ['eclipse'] } }, always: ['Sensate Shell', 'Primed Point Blank'] },
  'a riven that leads the pairing before the mods': { weapon: 'Soma Prime', request: { ...GRINEER, base: { riven: impactRiven, rivenSlot: 0 } }, always: ['Sensate Rounds', 'Sawtooth Clip'], tight: 0.1 },
  'the same riven behind every mod': { weapon: 'Soma Prime', request: { ...GRINEER, base: { riven: impactRiven } }, always: ['Sensate Rounds', 'Sawtooth Clip'], tight: 0.1 },
};

for (const [index, [label, shape]] of Object.entries(SHAPES).entries()) {
  void test(`no number of the ceiling is below the build's own: ${label}`, () => {
    checkShape(shape, index + 201);
  });
}

const named = (...names: string[]): BuildMod[] => names.map((name) => ({ name }));
const none = (): Checked => ({ orders: 0, proven: 0, tight: 0, loose: true });

void test('orders of one set asked together, each with its own type in the lead', () => {
  const plan = planOf('Soma Prime', [], GRINEER);
  const orders = [named('Rupture', 'Sawtooth Clip', 'Sensate Rounds', 'Serration'), named('Sawtooth Clip', 'Rupture', 'Sensate Rounds', 'Serration')];
  // The danger: the two builds deal different types, and one ceiling answers for both.
  const [bind, rend] = orders.map((mods) => resolveBuild(game, { weapon: plan.weapon, mods }).damage.perProjectile);
  assert.ok(bind.bind && !bind.rend && rend.rend && !rend.bind);
  for (const given of [orders, orders.toReversed()]) {
    checkSet(plan, [], none(), { given });
    const secondsOf = (asked: BuildMod[][]): number[] | null | undefined => makeLeafCeiling(game, plan, scaledFor(plan))?.(asked, null, 16384);
    assert.deepEqual(secondsOf(given), given.map((order) => secondsOf([order])?.[0]));
    assert.notEqual(secondsOf(given)?.[0], secondsOf(given)?.[1]);
  }
});

void test('a physical mod of a type the weapon lacks does not lead', () => {
  // The Ignis Wraith deals Heat only.
  const plan = planOf('Ignis Wraith', [], GRINEER);
  const mods = named('Rupture', 'Sensate Rounds', 'Serration');
  assert.ok(resolveBuild(game, { weapon: plan.weapon, mods }).damage.perProjectile.tau);
  checkSet(plan, [], none(), { given: [mods] });
});

void test('a malus on the lead leaves less to move than its mods added', () => {
  const plan = planOf('Soma Prime', [], { ...GRINEER, base: { riven: { stats: ['crit-damage', 'multishot'], malus: 'impact', values: { 'crit-damage': 50, multishot: 50, impact: 90 }, rank: 8 } } });
  checkSet(plan, [], none(), { given: [named('Rupture', 'Sensate Rounds', 'Serration', 'Vital Sense')] });
});

/** The game with mods and a set no real one has. */
const madeMod = (name: string, effect: Partial<ModData['effects'][number]>, set: string | null = null): ModData => ({ ...game.mods['Sensate Rounds'], id: name, name, set, effects: [{ target: 'element', op: 'add', value: 0.5, raw: name, ...effect }] });
const made = {
  ...game,
  mods: { ...game.mods, ...Object.fromEntries([
    madeMod('Impact per Status', { element: 'impact', perStatusType: true }), madeMod('Tau while Aiming', { element: 'tau', condition: 'aiming' }),
    madeMod('Set Tau', { element: 'tau' }, 'Test Set'), madeMod('Less Tau', { element: 'tau', value: -0.6 }),
  ].map((mod) => [mod.name, mod])) },
  setBonuses: { ...game.setBonuses, 'Test Set': { ...game.setBonuses['Sacrificial Set'], amplify: { 1: { '*': 0.5 } } } },
} as typeof game;

void test('Tau or a physical bonus that is there in some states only has no answer', () => {
  const plan = planOf('Soma Prime', [], GRINEER);
  const answers = (...names: string[]): boolean => Boolean(makeLeafCeiling(made, plan, scaledFor(plan))?.([named('Serration', ...names)], null, 100));
  assert.ok(answers('Sensate Rounds') && answers('Set Tau'));
  for (const names of [['Impact per Status'], ['Tau while Aiming'], ['Set Tau', 'Less Tau']]) assert.equal(answers(...names), false, names.join(' + '));
});

void test('Tau that is not from a mod stays refused', () => {
  const arcanes = { ...game.arcanes, 'Primary Merciless': { ...game.arcanes['Primary Merciless'], effects: madeMod('', { element: 'tau' }).effects } };
  const base: Partial<Build> = { arcanes: ['Primary Merciless'] };
  const plan = { ...planOf('Soma Prime', [], GRINEER), base };
  assert.equal(uncovered(game, plan, scaledFor(plan)), null);
  assert.equal(uncovered({ ...game, arcanes }, plan, scaledFor(plan)), 'Tau damage');
});
