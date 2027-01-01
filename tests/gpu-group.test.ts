/**
 * The group objective in the GPU's reduced model (#565), in its JS copy; tests/gpu-browser.test.ts holds the shader against it.
 * Up to #565 a group search ranked its builds by the time to kill one enemy, so here both scores were the same.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { gpuPlan, scoreCombinations, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { GROUP_SIZE } from '../src/engine/damage.ts';
import { gpuModel, vectorModel, type GpuModel } from '../src/engine/gpu-model.ts';
import { P, cpuSearch, proxyScore, rivenShaderSource, shaderSource } from '../src/web/gpu-search.js';
import { close } from './builders.ts';
import { barAt, broken, fourMods, lostAtTheirOwnBar, names, scoredBuilds } from './gpu-short-cuts.ts';

const snapshot = loadSnapshot();
const MAX = { stackMode: 'max' as const };
type Search = Partial<BruteForceRequest> & { weapon: string };
const FIGHT = { enemy: 'Bombard', level: 150, simulate: true, kills: 1, limit: 1, workers: 1, objective: 'group' as const };
const group = (request: Search, reloadTiming = false): GpuModel => fourMods({ objective: 'group', ...request }, reloadTiming);

/** The same model ranking by the time to kill one enemy. */
function oneEnemy(model: GpuModel): GpuModel {
  const params = [...model.params];
  params[P.group] = 0;
  return { ...model, params };
}
/** The kills' worth of time the group takes: 5 when nothing spreads, 1 when each kill takes the others' whole health. */
const workOf = (model: GpuModel, combo: number[]): number => proxyScore(oneEnemy(model), combo) / proxyScore(model, combo);
/** Made when first asked for, then kept. */
const once = <T>(make: () => T): (() => T) => { let made: T | undefined; return () => (made ??= make()); };

/** The same of the exact ranking, and both exact scores. */
function exactWork(request: Search, mods: string[]): { work: number; score: number } {
  const plan = gpuPlan(snapshot, { ...FIGHT, pool: 60, ...request });
  const score = (objective: 'ttk' | 'group'): number => scoreCombinations(snapshot, { ...plan, objective }, [mods], 1, { prune: false }).top[0].score;
  return { work: score('ttk') / score('group'), score: score('group') };
}

const modelOf = (request: Search): GpuModel => gpuModel(snapshot, { ...FIGHT, pool: 60, ...request }, 20);
const comboOf = (model: GpuModel, mods: string[]): number[] => mods.map((mod) => {
  const at = model.candidates.indexOf(mod);
  assert.notEqual(at, -1, `${mod} is not in the pool`);
  return at;
});

void test('a build that spreads nothing clears the group in a kill per enemy', () => {
  const model = modelOf({ weapon: 'Hek', kills: 10 });
  const combo = comboOf(model, ['Primed Point Blank', "Hell's Chamber", 'Toxic Barrage', 'Primed Charged Shell', 'Blaze']);
  // Corrosive and Heat.
  close(workOf(model, combo), GROUP_SIZE, 1e-12);
});

/** What spreads, one kind each, in one fight: a run of kills the model prices as one fight at its mean stacks, which is less exact. */
const SPREADS: [string, Search, string[], number?][] = [
  ['Electricity', { weapon: 'Latron Prime' }, ['Caustic Induction', 'Galvanized Aptitude', 'Galvanized Chamber', 'Hammer Shot', 'High Voltage', 'Rifle Elementalist', 'Semi-Rifle Cannonade', 'Stormbringer']],
  ['Gas', { weapon: 'Hek' }, ['Toxic Barrage', 'Blaze', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', "Hell's Chamber", 'Primed Point Blank']],
  ['Blast, mostly under ten stacks', { weapon: 'Hek' }, ['Primed Chilling Grasp', 'Blaze', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', "Hell's Chamber"]],
  ['Blast over ten stacks', { weapon: 'Kuva Nukor', level: 5 }, ['Hornet Strike', 'Barrel Diffusion', 'Primed Heated Charge', 'Deep Freeze']],
  ['a beam that starts weak, Electricity', { weapon: 'Amprex' }, ['Stormbringer', 'High Voltage', 'Speed Trigger', 'Serration', 'Split Chamber']],
  ['a beam that starts weak, Blast', { weapon: 'Ignis Wraith' }, ['Hellfire', 'Primed Cryo Rounds', 'Serration', 'Split Chamber']],
  ['shields', { weapon: 'Latron Prime', enemy: 'Corpus Tech' }, ['High Voltage', 'Stormbringer', 'Serration', 'Split Chamber']],
  ['random statuses', { weapon: 'Lex Prime', base: { arcanes: ['Secondary Encumber'] } }, ['Hornet Strike', 'Barrel Diffusion', 'Lethal Torrent']],
  ['ammo that a kill gives', { weapon: 'Lex Prime', base: { ...MAX, hit: 'head', warframeArcanes: ['Arcane Pistoleer'] } }, ['Hornet Strike', 'Barrel Diffusion', 'Primed Convulsion', 'Jolt'], 0.02],
  ['without the simulated fight, Electricity', { weapon: 'Soma Prime', simulate: false }, ['High Voltage', 'Stormbringer', 'Split Chamber', 'Serration']],
  ['without the simulated fight, Blast', { weapon: 'Soma Prime', simulate: false, level: 5 }, ['Hellfire', 'Primed Cryo Rounds', 'Serration', 'Split Chamber', 'Vile Acceleration', 'Malignant Force']],
  // Resupply's extra hit seeds its own guaranteed status (#450).
  ["Resupply's Electricity", { weapon: 'Lex Prime', level: 30, base: { buffs: ['resupply'], resupplyElement: 'electricity' } }, ['Hornet Strike', 'Barrel Diffusion', 'Lethal Torrent']],
  ["Resupply's Blast", { weapon: 'Lex Prime', level: 30, base: { buffs: ['resupply'], resupplyElement: 'blast' } }, ['Hornet Strike', 'Barrel Diffusion', 'Lethal Torrent']],
  // The exact ranking blends no group time for Overdrive: it takes the buffed fight.
  ["Athodai's Overdrive", { weapon: 'Athodai', base: { ...MAX, hit: 'head' } }, ['Primed Convulsion', 'Jolt', 'Galvanized Shot', 'Hornet Strike']],
];
for (const [name, request, mods, tolerance = 1e-3] of SPREADS) {
  void test(`one fight's group score is the exact ranking's: ${name}`, () => {
    const model = modelOf(request);
    const combo = comboOf(model, mods);
    const { work, score } = exactWork(request, mods);
    assert.ok(work > 1.05 && work < 4.9, `a group takes ${String(work)} kills' time: no longer an example`);
    assert.ok(Math.abs(proxyScore(model, combo) / score - 1) < tolerance, `${String(proxyScore(model, combo))}, exact ${String(score)}`);
  });
}

void test('a kill that takes the whole health of the others clears the group at once', () => {
  const model = modelOf({ weapon: 'Hek', level: 1 });
  close(workOf(model, comboOf(model, ['Primed Chilling Grasp', 'Blaze', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', "Hell's Chamber"])), 1, 1e-12);
});

// The example of #565 on a pool small enough to score every build. By the time to kill one enemy the best build stood at place 14.
void test('the list of a group search starts with the best builds of the exact ranking', () => {
  const request = { ...FIGHT, weapon: 'Latron Prime', pool: 60 };
  const pool = ['Caustic Induction', 'Galvanized Aptitude', 'Galvanized Chamber', 'Hammer Shot', 'High Voltage', 'Rifle Elementalist', 'Semi-Rifle Cannonade', 'Stormbringer', 'Malignant Force', 'Rime Rounds', 'Vital Sense', 'Point Strike'];
  const plan = { ...gpuPlan(snapshot, request), candidates: pool };
  const model = vectorModel(snapshot, plan, pool.map((name) => ({ name, mods: [{ name }] })), { keep: 495, requires: pool.map(() => -1) });
  const listOf = (ranked: GpuModel): string[] => cpuSearch(ranked).map(({ combo }) => names(ranked, combo));
  const list = listOf(model);
  assert.equal(list.length, 495);
  const fixed = new Set([...plan.fixed, ...(plan.exilus ? [plan.exilus] : [])].map((mod) => mod.name));
  const exact = scoreCombinations(snapshot, plan, list.map((build) => build.split(', ')), 5).top.map(({ mods }) => mods.map((mod) => mod.name).filter((name) => !fixed.has(name)));
  const placeIn = (order: string[], mods: string[]): number => 1 + order.findIndex((build) => mods.every((mod) => build.split(', ').includes(mod)));
  assert.deepEqual(exact.map((mods) => placeIn(list, mods)), [1, 2, 3, 4, 5]);
  const single = placeIn(listOf(oneEnemy(model)), exact[0]);
  assert.ok(single > 10, `by one enemy's time it is at place ${String(single)}: no longer an example`);
});

/** Models whose fights end in every way the limits of the group objective tell apart, with builds of four mods. */
const LIMITED = {
  chain: once(() => group({ weapon: 'Latron Prime' })),
  blast: once(() => group({ weapon: 'Hek' })),
  run: once(() => group({ weapon: 'Soma Prime', kills: 10 })),
  shields: once(() => group({ weapon: 'Latron Prime', enemy: 'Corpus Tech' })),
  beam: once(() => group({ weapon: 'Amprex' })),
  plated: once(() => group({ weapon: 'Latron Prime', base: { ...MAX, arcanes: ['Primary Plated Round'] } })),
  flare: once(() => group({ weapon: 'Kuva Nukor', base: { ...MAX, hit: 'head', arcanes: ['Cascadia Flare'] } })),
};
for (const [name, model] of Object.entries(LIMITED)) {
  void test(`a group search keeps the score of a build at the bar (${name})`, () => {
    const scored = scoredBuilds(model());
    const spread = scored.filter(({ combo }) => workOf(model(), combo) < 4.999).length;
    assert.ok(spread > 20 && spread < scored.length, `${String(spread)} of ${String(scored.length)} builds spread`);
    assert.deepEqual(lostAtTheirOwnBar(model()), []);
  });
}

/** Wrong versions of the limit, and a model that shows it. */
const WRONG_LIMITS: [string, string, string, () => GpuModel][] = [
  ['every build takes a kill per enemy', 'spread.chain > 0 || spread.stacks > 0 ? 1 :', 'false ? 1 :', LIMITED.chain],
  ['Blast does not spread', 'spread.chain > 0 || spread.stacks > 0 ? 1 :', 'spread.chain > 0 ? 1 :', LIMITED.blast],
  ['Electricity and Gas do not spread', 'spread.chain > 0 || spread.stacks > 0 ? 1 :', 'spread.stacks > 0 ? 1 :', LIMITED.chain],
  // The later fight is slower, so more Electricity lands on the others.
  ['no later fight scores above the first', 'Math.max(speed / out.leastWork, out.limit)', 'score', LIMITED.flare],
];
for (const [name, from, to, model] of WRONG_LIMITS) {
  void test(`the bar test catches a wrong limit: ${name}`, async () => {
    const wrong = await broken(from, to);
    assert.ok(lostAtTheirOwnBar(model(), wrong.proxyScore, 1).length > 0);
  });
}

void test('a build that spreads nothing is still given up below the bar', () => {
  const model = LIMITED.chain();
  const bar = barAt(model, 20);
  const plain = scoredBuilds(model).filter(({ combo, score }) => score < bar * 0.8 && workOf(model, combo) > GROUP_SIZE - 1e-9);
  assert.ok(plain.length > 100);
  const priced = plain.filter(({ combo }) => proxyScore(model, combo, { bar, fights: 0 }) > 0);
  assert.ok(priced.length < plain.length * 0.1, `${String(priced.length)} of ${String(plain.length)} priced to the end`);
});

void test('only the group objective sets the group, and only for an enemy with health', () => {
  for (const objective of ['ttk', 'dps', 'kpm'] as const) assert.equal(modelOf({ weapon: 'Hek', objective }).params[P.group], 0, objective);
  assert.equal(modelOf({ weapon: 'Hek' }).params[P.group], GROUP_SIZE);
});

void test('the shaders carry the group code only for a group search', () => {
  for (const source of [shaderSource, rivenShaderSource]) {
    for (const unroll of [true, false]) {
      assert.doesNotMatch(source(unroll, false), /clearWork|kSpread|kLeastWork/);
      assert.match(source(unroll, false, true), /score = speed \/ clearWork\(\)/);
    }
  }
});

// An all-rounder search makes one list per enemy, each with the model of a search against it alone (app.js gpuAllRounder).
void test('the same build has its own share of spread against each enemy', () => {
  const works = ['Bombard', 'Corpus Tech'].map((enemy) => {
    const model = modelOf({ weapon: 'Latron Prime', enemy });
    return workOf(model, comboOf(model, ['High Voltage', 'Stormbringer', 'Serration', 'Split Chamber']));
  });
  for (const work of works) assert.ok(work > 1.05 && work < 4.9, works.join());
  assert.ok(Math.abs(works[0] - works[1]) > 0.05, works.join());
});
