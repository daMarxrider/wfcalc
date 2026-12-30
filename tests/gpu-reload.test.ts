/** A kill during a reload has fired whole magazines: rounding must not charge the run of kills one reload more. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { gpuModel, type GpuModel } from '../src/engine/gpu-model.ts';
import { P, proxyScore } from '../src/web/gpu-search.js';

/** Every build of `size` out of the first `n` candidates. */
function builds(n: number, size: number, from = 0): number[][] {
  if (size === 0) return [[]];
  return Array.from({ length: n - from }, (_, i) => from + i).flatMap((first) => builds(n, size - 1, first + 1).map((rest) => [first, ...rest]));
}

const withParams = (model: GpuModel, changes: [number, number][]): GpuModel => {
  const params = [...model.params];
  for (const [at, value] of changes) params[at] = value;
  return { ...model, params };
};

void test('a run of kills never pays for a reload after which nothing is fired', () => {
  const model = gpuModel(loadSnapshot(), { weapon: 'Vectis Prime', enemy: 'Bombard', level: 150, pool: 12, simulate: true }, 10);
  const average = withParams(model, [[P.kills, 1], [P.kpm, 1]]);
  // The average pace spreads every reload over its magazine, so a real run is ahead of it by what is left to
  // pay: the whole reload when the last kill empties a magazine, nothing only if that reload was paid already.
  const lead = (combo: number[], kills: number, rate = model.params[P.fireRate]): number =>
    kills / proxyScore(withParams(average, [[P.fireRate, rate]]), combo) - kills / proxyScore(withParams(model, [[P.kills, kills], [P.fireRate, rate]]), combo);
  // Killing during a reload: every run ends on whole magazines, so the lead is the same after 2, 3 and 5 kills.
  const duringReload: number[][] = [];
  for (const combo of builds(model.candidates.length, model.slots).filter((_, i) => i % 7 === 0)) {
    const [two, three, five] = [2, 3, 5].map((kills) => lead(combo, kills));
    if (Math.abs(two - three) < 1e-6 && Math.abs(two - five) < 1e-6) duringReload.push(combo);
    if (duringReload.length === 6) break;
  }
  assert.equal(duringReload.length, 6);
  // Whether the rounding falls on the wrong side depends on the numbers, so many fire rates are tried.
  for (const combo of duringReload) {
    for (let faster = 0; faster < 12; faster++) {
      const rate = model.params[P.fireRate] * (1 + 0.07 * faster);
      for (const kills of [2, 3, 7, 10, 13]) assert.ok(lead(combo, kills, rate) > 1e-6, `${combo.join()}, fire rate ${String(rate)}: ${String(kills)} kills pay for a reload too many`);
    }
  }
});
