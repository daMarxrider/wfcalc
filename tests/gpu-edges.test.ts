/** Edges where the exact engine, the GPU pre-filter's JS copy and its shader once gave different answers. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { atLeastTen } from '../src/engine/dot.ts';
import { gpuModel } from '../src/engine/gpu-model.ts';
import { CH, P, STRIDE, atLeastTen as proxyAtLeastTen, proxyScore } from '../src/web/gpu-search.js';

const means = Array.from({ length: 400 }, (_, i) => 0.01 * (i + 1));

void test('the chance of 10 or more procs rises with every step of the mean, also where it is tiny', () => {
  // As 1 - (chance of 9 or fewer) it came out as 0 or 1.1e-16 by luck below a mean of about 0.2.
  let last = 0;
  for (const mean of means) {
    const chance = atLeastTen(mean);
    assert.ok(chance > last, `mean ${String(mean)}: ${String(chance)} after ${String(last)}`);
    last = chance;
  }
  assert.equal(atLeastTen(0), 0);
});

void test('the chance of 10 or more procs is the Poisson tail', () => {
  // Leading terms for a small mean: e^-m m^10 / 10! x (1 + m / 11 + m^2 / 132 + ...).
  const small = (Math.exp(-0.01) * 0.01 ** 10 / 3_628_800) * (1 + 0.01 / 11 + 0.01 ** 2 / 132);
  assert.ok(Math.abs(atLeastTen(0.01) / small - 1) < 1e-9);
  // Poisson tables: P(X <= 9) = 0.9682 at mean 5 and 0.4579 at mean 10.
  assert.ok(Math.abs(atLeastTen(5) - 0.0318) < 5e-5);
  assert.ok(Math.abs(atLeastTen(10) - 0.5421) < 5e-5);
});

void test('the pre-filter\'s copy of the chance is the engine\'s', () => {
  for (const mean of [0, ...means, 5, 10, 40]) assert.equal(proxyAtLeastTen(mean), atLeastTen(mean), `mean ${String(mean)}`);
});

void test('a build that never kills scores 0 in the JS copy too, not Infinity or NaN', () => {
  // Status damage far below -100% (no real mod): ticks heal, while Toxin hits still go past the shields, so the
  // settled rates look as if they killed and the stepped fight never ends.
  const model = gpuModel(loadSnapshot(), { weapon: 'Hek', enemy: 'Corpus Tech', level: 150, pool: 14, simulate: true, kills: 10, limit: 1 }, 10);
  const toxin = model.candidates.findIndex((_, i) => model.vectors[i * STRIDE + STRIDE - 1] === 3);
  assert.ok(toxin >= 0 && model.params[P.toxinBypass] > 0);
  const combo = [toxin, ...model.candidates.keys()].filter((index, i, all) => all.indexOf(index) === i).slice(0, model.slots).sort((a, b) => a - b);
  const score = (kills: number, statusDamage: number): number => {
    const params = [...model.params];
    params[P.size + CH.statusDamage] = statusDamage;
    params[P.kills] = kills;
    params[P.capacityHalf] = 1e9;
    return proxyScore({ ...model, params, clash: model.clash.map(() => 0), requires: model.requires.map(() => -1) }, combo);
  };
  for (const kills of [1, 10]) {
    assert.ok(score(kills, 0) > 0, `${String(kills)} kills: the build kills as it is`);
    assert.equal(score(kills, -1000), 0, `${String(kills)} kills`);
  }
});
