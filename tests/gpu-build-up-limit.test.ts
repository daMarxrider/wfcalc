/** Searches with a buff that builds up (#561): which ones may drop a build on its fight with full stacks, and when the length of a fight has settled. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { gpuPlan, scoreCombinations, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { stacksOnlyAddDamage } from '../src/engine/gpu-limits.ts';
import { gpuModel, type GpuModel } from '../src/engine/gpu-model.ts';
import { CH, CHANNELS, P, UP_FIELDS, proxyScore } from '../src/web/gpu-search.js';
import { fourMods, names, scoredBuilds } from './gpu-short-cuts.ts';

const snapshot = loadSnapshot();
const FIGHT = { enemy: 'Bombard', level: 150, simulate: true, kills: 10, limit: 1, workers: 1 };
const MAX = { stackMode: 'max' as const };
const search = (request: Partial<BruteForceRequest> & { weapon: string }): GpuModel => gpuModel(snapshot, { ...FIGHT, pool: 60, ...request }, 20);

const comboOf = (model: GpuModel, mods: string[]): number[] => mods.map((mod) => {
  const at = model.candidates.indexOf(mod);
  assert.notEqual(at, -1, `${mod} is not in the pool`);
  return at;
});
/** The model with every stack up all the time: its one fight is the first of the two. */
const fullStacks = (model: GpuModel): GpuModel => {
  const params = [...model.params];
  for (let i = 0; i < 3; i++) params[P.buildUp + i * UP_FIELDS] = 0;
  return { ...model, params };
};

/** Builds that score higher with the stacks they have than with all of them. */
const FEWER_IS_MORE: [string, GpuModel, string[]][] = [
  // Lost for good: the faster gun reloads before its kill, so its limit, the start of the step it kills in, is too late as well.
  ['fire rate over a reload, Arcane Velocity', search({ weapon: 'Lex Prime', kills: 1, base: { ...MAX, hit: 'head', warframeArcanes: ['Arcane Velocity'] } }),
    ['Pathogen Rounds', 'Crack Shot', 'Scorch', 'Galvanized Shot']],
  ['fire rate, Arcane Acceleration', search({ weapon: 'Grinlok', fixed: ['Magazine Warp'], base: { ...MAX, warframeArcanes: ['Arcane Acceleration'] } }),
    ['Wildfire', 'Point Strike', 'Serration', 'Split Chamber', 'Vigilante Armaments', 'Malignant Force', 'Rime Rounds']],
  ['status chance, Primary Crux', search({ weapon: 'Grinlok', base: { ...MAX, hit: 'head', arcanes: ['Primary Crux'] } }),
    ['Primed Cryo Rounds', 'Rime Rounds', 'Primary Acuity', 'Hunter Track']],
];
for (const [name, model, mods] of FEWER_IS_MORE) {
  void test(`a build that is better with fewer stacks is kept: ${name}`, () => {
    const combo = comboOf(model, mods);
    const [score, full] = [proxyScore(model, combo), proxyScore(fullStacks(model), combo)];
    assert.ok(score > full * 1.005, `${String(score)} against ${String(full)} with full stacks: no longer an example`);
    assert.equal(proxyScore(model, combo, { bar: score * (1 - 1e-12), fights: 0 }), score);
  });
}

void test('only arcanes that add nothing but damage may drop a build on its first fight', () => {
  const pruned = (weapon: string, base: BruteForceRequest['base']): number => search({ weapon, pool: 2, base: { ...MAX, ...base } }).params[P.upPrune];
  assert.equal(pruned('Acceltra', { arcanes: ['Primary Deadhead'], hit: 'head' }), 1);
  assert.equal(pruned('Nikana Prime', { warframeArcanes: ['Arcane Fury'] }), 1);
  for (const [weapon, arcane] of [['Grinlok', 'Arcane Acceleration'], ['Lex Prime', 'Arcane Velocity'], ['Hek', 'Arcane Tempo'], ['Vectis Prime', 'Arcane Momentum'], ['Nikana Prime', 'Arcane Strike']]) {
    assert.equal(pruned(weapon, { warframeArcanes: [arcane] }), 0, arcane);
  }
  for (const arcane of ['Primary Crux', 'Primary Blight', 'Primary Frostbite', 'Shotgun Vendetta']) assert.equal(pruned('Hek', { arcanes: [arcane] }), 0, arcane);
});

void test('each channel on its own: damage and crit damage, upwards, whatever the status types', () => {
  const vector = (name: string, value: number, half = 0): number[] => CHANNELS.concat(CHANNELS).map((_, c) => (c === half * CHANNELS.length + CH[name] ? value : 0));
  assert.ok(stacksOnlyAddDamage([vector('baseDamage', 3), vector('critDamage', 1.2)]));
  assert.ok(!stacksOnlyAddDamage([vector('baseDamage', -1)]));
  assert.ok(!stacksOnlyAddDamage([vector('baseDamage', 1, 1)]));
  for (const name of CHANNELS.filter((channel) => channel !== 'baseDamage' && channel !== 'critDamage')) {
    assert.ok(!stacksOnlyAddDamage([vector('baseDamage', 3), vector(name, 1)]), name);
  }
});

void test('with an arcane that only adds damage no build scores higher with fewer stacks', () => {
  const model = fourMods({ weapon: 'Lex Prime', base: { ...MAX, hit: 'head', arcanes: ['Cascadia Flare'] } });
  const full = fullStacks(model);
  const priced = scoredBuilds(model).map(({ combo, score }) => ({ name: names(model, combo), score, limit: proxyScore(full, combo) }));
  assert.deepEqual(priced.filter(({ score, limit }) => score > limit).map(({ name }) => name), []);
  assert.ok(priced.some(({ score, limit }) => score < limit * 0.99));
});

// Its kill lands next to the first reload: three rounds stopped at a length the fight does not have, 9% too fast.
void test('the length of a fight with a reload buff settles as in the exact ranking', () => {
  const request = { ...FIGHT, weapon: 'Latron Prime', kills: 1, pool: 60, fixed: ['Magazine Warp'], base: { ...MAX, arcanes: ['Primary Plated Round'] } };
  const mods = ['Sensate Rounds', 'Infected Clip', 'High Voltage', 'Thermite Rounds', 'Split Chamber', 'Rime Rounds', 'Magnetic Capacity'];
  const model = gpuModel(snapshot, request, 20);
  assert.ok(model.params[P.reload] > 0);
  const exact = scoreCombinations(snapshot, gpuPlan(snapshot, request), [mods], 1, { prune: false }).top[0].score;
  const proxy = proxyScore(model, comboOf(model, mods));
  assert.ok(Math.abs(proxy / exact - 1) < 1e-3, `${String(proxy)}, exact ${String(exact)}`);
});
