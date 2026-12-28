/** The Incarnon beams of Furis and Mk1-Furis start at full damage, so there is no ramp to average: the steady estimate made NaN of it (#524). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { bruteForce, gpuPlan, scoreCombinations } from '../src/engine/bruteforce.ts';
import { beamShare, hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { gpuModel } from '../src/engine/gpu-model.ts';
import { proxyScore } from '../src/web/gpu-search.js';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();

for (const weapon of ['Furis', 'Mk1-Furis']) {
  void test(`the steady estimate kills with ${weapon}'s Incarnon form, as fast as the simulation`, () => {
    const build = resolveBuild(snapshot, { weapon, mods: [], incarnon: ['form'] });
    for (const [from, to] of [[Infinity, Infinity], [0, 0.3], [0, 5], [4, 60]]) assert.equal(beamShare(build, from, to), 1);
    const enemy = scaleEnemy(snapshot, snapshot.enemies['Heavy Gunner'], 60);
    const steady = defined(hitEnemy(snapshot, build, enemy, { steadyStatus: true, kills: 3 }).timeToKill);
    const simulated = defined(hitEnemy(snapshot, build, enemy, { simulate: true, kills: 3 }).timeToKill);
    assert.ok(Math.abs(steady / simulated - 1) < 0.01, `${String(steady)} s estimated, ${String(simulated)} s simulated`);
  });
}

void test('a beam that does ramp keeps its share: Torid from 20%, over the first 0.6 s', () => {
  const build = resolveBuild(snapshot, { weapon: 'Torid', mods: [], incarnon: ['form'] });
  const share = beamShare(build, 0, 0.6);
  assert.ok(Math.abs(share - 0.6) < 1e-9, String(share));
});

const search = { weapon: 'Furis', enemy: 'Bombard', level: 100, objective: 'ttk' as const, kills: 10, pool: 9, limit: 3, workers: 1, simulate: false, base: { incarnon: ['form'] } };

void test('a brute force finds builds for the Furis form', async () => {
  const { builds } = await bruteForce(snapshot, { ...search, simulate: true });
  assert.equal(builds.length, 3);
  assert.ok(builds.every(({ timeToKill }) => timeToKill && timeToKill > 0));
});

void test('the GPU pre-filter scores the Furis form like the exact ranking', () => {
  const request = { ...search, kills: 10, simulate: true };
  const model = gpuModel(snapshot, request, 50);
  const combo = model.candidates.map((_, i) => i).slice(0, 8);
  const exact = defined(scoreCombinations(snapshot, gpuPlan(snapshot, request), [combo.map((i) => model.candidates[i])], 1).top[0]);
  const ratio = proxyScore(model, combo) / exact.score;
  assert.ok(ratio > 0.98 && ratio < 1.02, `proxy/exact ${String(ratio)}`);
});
