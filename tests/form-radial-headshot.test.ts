/** The explosion of an Incarnon form gets no headshot bonus (#477; Update 32: "Radial damage no longer gains extra headshot damage"). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { gpuPlan, runShard, scoreCombinations } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build, type ResolvedBuild } from '../src/engine/build.ts';
import { gpuModel } from '../src/engine/gpu-model.ts';
import { hitProfile } from '../src/engine/hit.ts';
import { proxyScore } from '../src/web/gpu-search.js';
import { close } from './builders.ts';
import { checkShape, planOf } from './leaf-ceiling-check.ts';

const snapshot = loadSnapshot();
const FORM = { incarnon: ['form'], hit: 'head' as const };
const resolve = (weapon: string, extra: Partial<Build> = {}): ResolvedBuild => resolveBuild(snapshot, { weapon, mods: [], quantize: false, ...FORM, ...extra });

void test('a headshot multiplies the direct hit of a form and not its explosion', () => {
  // Direct x 3 + explosion.
  for (const [weapon, direct, explosion] of [['Braton Prime', 70, 70], ['Laetum', 100, 300], ['Zylok Prime', 500, 700], ['Latron Prime', 50, 140]] as const) {
    close(resolve(weapon).shotDamage, 3 * direct + explosion);
    close(resolve(weapon, { hit: 'body' }).shotDamage, direct + explosion);
    close(hitProfile(resolve(weapon), 'grineer').location, (3 * direct + explosion) / (direct + explosion));
  }
});

void test('only the direct hit doubles its crits', () => {
  const laetum = resolve('Laetum');
  const { critChance: chance, critMultiplier: crit } = laetum;
  close(laetum.averageShotDamage, 300 * (1 + chance * (2 * crit - 1)) + 300 * (1 + chance * (crit - 1)));
});

void test('a form without an explosion is a headshot as a whole', () => {
  assert.equal(resolve('Boar Prime').headShare, 1);
  close(resolve('Boar Prime').shotDamage, 3 * resolve('Boar Prime', { hit: 'body' }).shotDamage);
});

void test('away from the centre the explosion shrinks and the direct hit keeps its headshot', () => {
  // Laetum, 2 m away: 80% of the 300 left.
  close(resolve('Laetum', { aoeDistance: 2 }).shotDamage, 3 * 100 + 240);
  close(resolve('Laetum', { aoeDistance: 2 }).headShare, 100 / 340);
});

void test('the per-status bonus of a form follows the same share', () => {
  const share = (aoeDistance: number): number => {
    const bonus = (statusTypes: number): number => resolve('Latron Prime', { hit: 'body', aoeDistance, mods: [{ name: 'Galvanized Aptitude' }], stackMode: 'max', conditions: { statusTypes } }).shotDamage;
    const perType = bonus(2) - bonus(1);
    return perType / (bonus(1) - perType);
  };
  // 140 explosion at the centre, 112 at 4 m, beside the 50 of the direct hit.
  close(share(4) / share(0), (50 / 162) / (50 / 190));
});

void test("Burston's forms wait for the in-game check", () => {
  close(resolve('Burston Prime').shotDamage, 3 * 26);
});

const RIFLE = ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Hellfire', 'Stormbringer', 'Infected Clip', 'Cryo Rounds', 'Primary Acuity', 'Speed Trigger'];
const BASE = { incarnon: ['form'], hit: 'head' as const };

void test('no number of the ceiling is below the build\'s own', () => {
  checkShape({ weapon: 'Braton Prime', request: { enemy: 'Bombard', level: 100, base: BASE }, always: ['Serration'] }, 71);
});

for (const objective of ['ttk', 'group'] as const) {
  void test(`giving builds up early keeps the best ones: ${objective}`, (t) => {
    const plan = planOf('Braton Prime', RIFLE, { objective, kills: 10, base: BASE });
    const pruned = runShard(snapshot, plan, { limit: 20 });
    t.diagnostic(`${String(pruned.givenUp)} of ${String(pruned.evaluated)} given up`);
    assert.deepEqual(pruned.top, runShard(snapshot, plan, { limit: 20, prune: false }).top);
    assert.ok(pruned.givenUp > 0, 'nothing was given up');
  });
}

void test('the GPU model scores the head like the exact ranking', () => {
  const request = { weapon: 'Braton Prime', enemy: 'Bombard', level: 150, pool: 80, limit: 1, workers: 1, simulate: false, base: BASE };
  const model = gpuModel(snapshot, request, 1);
  const known = RIFLE.filter((name) => model.candidates.includes(name));
  assert.ok(known.length >= 6, `only ${known.join(', ')} are candidates`);
  for (const names of [known.slice(0, 4), known.slice(2, 6), known.slice(-4)]) {
    const combo = names.map((name) => model.candidates.indexOf(name)).sort((a, b) => a - b);
    const ratio = proxyScore(model, combo) / scoreCombinations(snapshot, gpuPlan(snapshot, request), [names], 1).top[0].score;
    assert.ok(Math.abs(ratio - 1) < 0.01, `${names.join(', ')}: proxy/exact ${String(ratio)}`);
  }
});
