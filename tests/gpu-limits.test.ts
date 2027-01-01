/** Which reload buffs the GPU model may cut short (src/engine/gpu-limits.ts): the conditions of the proofs, one by one. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import type { BruteForceRequest } from '../src/engine/bruteforce.ts';
import { damageCannotTurn, reloadRule, type ModelSums } from '../src/engine/gpu-limits.ts';
import { gpuModel } from '../src/engine/gpu-model.ts';
import { CH, CHANNELS, P, RELOAD_FIELDS, RELOAD_FOREVER, RELOAD_RULE, STRIDE } from '../src/web/gpu-search.js';

const snapshot = loadSnapshot();
const NC = CHANNELS.length;
const MAX = { stackMode: 'max' as const };
const AIMING = { ...MAX, conditions: { aiming: 1 } };
const PLATED = { ...MAX, arcanes: ['Primary Plated Round'] };

const ruleOf = (weapon: string, base: BruteForceRequest['base'], rest: Partial<BruteForceRequest> = {}): number =>
  gpuModel(snapshot, { weapon, enemy: 'Bombard', level: 150, pool: 60, simulate: true, base, ...rest }, 1, { reloadTiming: true }).params[P.reload];
const riven = (malus: string) => ({ stats: ['multishot', 'critChance'], malus, roll: 1 });

void test('Plated Round on real weapons, with every mod of the pool', () => {
  assert.equal(ruleOf('Latron Prime', PLATED), RELOAD_RULE.plated);
  assert.equal(ruleOf('Soma Prime', { ...PLATED, hit: 'head' }), RELOAD_RULE.plated);
  assert.equal(ruleOf('Latron Prime', { ...PLATED, riven: riven('impact') }), RELOAD_RULE.plated);
  assert.equal(ruleOf('Latron Prime', { ...PLATED, riven: riven('faction-grineer') }), RELOAD_RULE.plated);
  assert.equal(ruleOf('Latron Prime', { ...PLATED, riven: riven('damage') }), RELOAD_RULE.plated);
});

void test('Arcane Awakening moves only the base damage, Spring-Loaded Chamber the fire rate', () => {
  assert.equal(ruleOf('Lex Prime', { ...AIMING, warframeArcanes: ['Arcane Awakening'] }), RELOAD_RULE.limit);
  assert.equal(ruleOf('Latron Prime', AIMING, { fixed: ['Spring-Loaded Chamber'] }), RELOAD_RULE.timed);
});

void test('nothing is cut short while something else moves between the passes', () => {
  assert.equal(ruleOf('Latron Prime', { ...PLATED, warframeArcanes: ['Arcane Acceleration'] }), RELOAD_RULE.timed);
  assert.equal(ruleOf('Latron Prime', { ...PLATED, conditions: { statusTypes: 0 } }), RELOAD_RULE.timed);
});

void test('a second reload slot keeps its own rule', () => {
  const model = gpuModel(snapshot, { weapon: 'Latron Prime', enemy: 'Bombard', level: 150, pool: 60, simulate: true, base: { ...AIMING, arcanes: ['Primary Plated Round'] } }, 1, { reloadTiming: true });
  const at = [0, 1].map((j) => P.reload + j * RELOAD_FIELDS);
  assert.equal(model.params[at[0]], RELOAD_RULE.plated);
  assert.equal(model.candidates[model.params[at[1] + 1]], 'Spring-Loaded Chamber');
  assert.equal(model.params[at[1]], RELOAD_RULE.timed);
});

/** A model of nothing but zeros, with the given channels in the fixed part and in one item (A half, B half). */
function sums({ base = {}, item = {}, itemB = {}, params = {} }: { base?: Record<string, number>; item?: Record<string, number>; itemB?: Record<string, number>; params?: Record<string, number> }): ModelSums {
  const half = (values: Record<string, number>): number[] => CHANNELS.map((_, c) => Object.entries(values).reduce((sum, [name, value]) => (CH[name] === c ? value : sum), 0));
  const all = new Array<number>(P.size).fill(0);
  all[P.fixedStatusTypes] = -1;
  for (const [name, value] of Object.entries(params)) all[P[name]] = value;
  return { params: all, base: [...half(base), ...half({})], setVector: new Array<number>(2 * NC).fill(0), items: [{ name: 'item' }], vectors: [...half(item), ...half(itemB), 0, -1] };
}

void test('each condition of the proof turns the rules off on its own', () => {
  assert.ok(damageCannotTurn(sums({})));
  assert.equal(sums({}).vectors.length, STRIDE);
  for (const name of ['damageMultiplier', 'directDamage', 'statusDamage', 'faction', 'headshotMultiplier']) {
    assert.ok(damageCannotTurn(sums({ base: { [name]: -0.5 }, item: { [name]: -0.5 } })), `${name} down to -100%`);
    assert.ok(!damageCannotTurn(sums({ base: { [name]: -0.5 }, item: { [name]: -0.51 } })), `${name} under -100%`);
    assert.ok(!damageCannotTurn(sums({ itemB: { [name]: -0.1 } })), `${name} falling with the status types`);
  }
  for (const name of ['type:heat', 'type:viral', 'type:tau', 'forced:slash', 'forcedCrit:slash', 'impactProc:slash', 'baseDamageFlat', 'compression', 'weakPointDamage', 'overloadAdd']) {
    assert.ok(!damageCannotTurn(sums({ item: { [name]: -0.1 } })), `a negative ${name}`);
  }
  assert.ok(damageCannotTurn(sums({ item: { 'type:impact': -0.9 } })), 'the physical types are cut off at nothing');
  assert.ok(damageCannotTurn(sums({ item: { baseDamage: -1.2 } })), 'no damage at all scores nothing');
  assert.ok(damageCannotTurn(sums({ item: { 'physicalMod:impact': -0.9 } })), 'a physical malus alone');
  assert.ok(damageCannotTurn(sums({ item: { 'physicalMod:impact': -0.9, baseDamage: -0.9 } })), 'both, the damage above -100%');
  assert.ok(damageCannotTurn(sums({ item: { 'physicalMod:impact': -0.9, baseDamage: 0.5, overloadAdd: 1.4 } })), 'both, just above -100% without the per-status part');
  assert.ok(!damageCannotTurn(sums({ item: { 'physicalMod:impact': -0.9, baseDamage: -1.2 } })), 'both, the damage under -100%');
  assert.ok(!damageCannotTurn(sums({ item: { 'physicalMod:impact': -0.9, baseDamage: 0.5, overloadAdd: 1.6 } })), 'both, without the per-status part');
  for (const [name, value] of [['fixedStatusTypes', 0], ['healthMod', -1.1], ['overguardMod', -1.1], ['shieldTakes', -0.1], ['typeMult', -0.1], ['overguardMultiplier', -0.1], ['toxinStatusBonus', -1.1], ['killBuffs', 1], ['timedSeconds', 5], ['buildUp', 1]] as const) {
    assert.ok(!damageCannotTurn(sums({ params: { [name]: value } })), name);
  }
});

void test('a riven has one drawback: the worst one counts, not all of them', () => {
  const two = (drawbacks: boolean): ModelSums => {
    const one = sums({ item: { faction: -0.6 } });
    const item = drawbacks ? { name: '-faction', riven: { stats: [], malus: 'faction-grineer' } } : { name: 'item' };
    return { ...one, items: [item, item], vectors: [...one.vectors, ...one.vectors] };
  };
  assert.ok(damageCannotTurn(two(true)));
  assert.ok(!damageCannotTurn(two(false)));
});

void test('a slot gets a rule only for more damage, all the time, and nothing else', () => {
  const vector = (values: Record<string, number>, at = 0): number[] => {
    const out = new Array<number>(2 * NC).fill(0);
    for (const [name, value] of Object.entries(values)) out[at + CH[name]] = value;
    return out;
  };
  const params = sums({ params: { plated: 1 } }).params;
  const baseA = vector({ plated: 10 }).slice(0, NC);
  const rule = (v: number[], share = 1, changed: [number, number][] = [], base = baseA): number => {
    const own = [...params];
    for (const [at, value] of changed) own[at] = value;
    return reloadRule({ item: -1, seconds: RELOAD_FOREVER, share, vector: v }, own, base);
  };
  const { timed, limit, plated } = RELOAD_RULE;
  assert.equal(rule(vector({ plated: 10 })), plated);
  assert.equal(rule(vector({ plated: 10 }), 0.9), timed);
  assert.equal(rule(vector({ plated: 10, baseDamage: 1 })), limit);
  assert.equal(rule(vector({ baseDamage: 1 })), limit);
  assert.equal(rule(vector({ baseDamage: -1 })), timed);
  assert.equal(rule(vector({ baseDamage: 1, fireRate: 0.1 })), timed);
  assert.equal(rule(vector({ baseDamage: 1 }, NC)), timed);
  assert.equal(rule(vector({ plated: 10 }), 1, [[P.comboFactor, 1]]), timed);
  assert.equal(rule(vector({ plated: 10 }), 1, [[P.plated, 0]]), limit);
  assert.equal(rule(vector({ plated: 10 }), 1, [], vector({ plated: 12 }).slice(0, NC)), limit);
});
