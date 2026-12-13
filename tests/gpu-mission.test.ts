import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { gpuPlan, scoreCombinations } from '../src/engine/bruteforce.ts';
import type { BruteForceRequest } from '../src/engine/bruteforce.ts';
import { gpuModel } from '../src/engine/gpu-model.ts';
import { P, cpuSearch } from '../src/web/gpu-search.js';
import { byCodeUnit } from '../src/sort.ts';

const snapshot = loadSnapshot();

/** Every way to pick `size` of the names (in order). */
function choose(names: string[], size: number): string[][] {
  if (size === 0) return [[]];
  return names.flatMap((name, i) => choose(names.slice(i + 1), size - 1).map((rest) => [name, ...rest]));
}

const keyOf = (names: string[]): string => names.toSorted(byCodeUnit).join('|');

// #263: the mission objective keeps main's single-target proxy for the GPU pre-filter (part F models the room). The exact
// pass re-ranks what the pre-filter keeps, so the winner of the whole pool must be inside that keep. If it is not, the
// mission skips the GPU; the keep is never widened to hide it.
const cases: [string, string, boolean][] = [
  ['Soma Prime', 'Corpus Tech', false], ['Hek', 'Bombard', false], ['Kuva Zarr', 'Heavy Gunner', false],
  ['Kuva Zarr', 'Heavy Gunner', true],
];

/** The request with all but three standard slots fixed (to the best-ranked candidates), so that every combination can be scored one by one. */
function threeFree(request: BruteForceRequest): BruteForceRequest {
  const probe = gpuPlan(snapshot, request);
  const fixed: string[] = [];
  for (const name of probe.candidates) {
    const clashes = snapshot.mods[name].incompatible.some((other) => fixed.includes(other));
    if (!clashes && fixed.length < probe.freeSlots - 3) fixed.push(name);
  }
  return { ...request, fixed };
}
for (const [weapon, enemy, simulate] of cases) {
  void test(`mission winner is inside the GPU pre-filter's keep: ${weapon} vs ${enemy}${simulate ? ', steady estimate' : ', plain'}`, () => {
    const request: BruteForceRequest = threeFree({ weapon, enemy, level: 150, steelPath: true, pool: 12, limit: 1, workers: 1, simulate, objective: 'mission', missionCount: 100 });
    const plan = gpuPlan(snapshot, request);
    const everything = choose(plan.candidates, plan.freeSlots);
    const exact = scoreCombinations(snapshot, plan, everything, 1).top[0];
    const winner = keyOf(exact.mods.map((mod) => mod.name).filter((name) => !plan.fixed.some((fixed) => fixed.name === name)));
    // A tenth of the combinations: far more than the share a real search keeps, which the exact pass then re-ranks.
    const keep = Math.ceil(everything.length / 10);
    const model = gpuModel(snapshot, request, keep);
    assert.equal(model.params[P.kpm], 0, 'the mission uses the single-target time-to-kill proxy');
    const kept = cpuSearch(model).map(({ combo }: { combo: number[] }) => keyOf(combo.map((i) => model.candidates[i])));
    const rank = kept.findIndex((names) => names === winner);
    assert.ok(rank >= 0, `the winner ${winner} is outside the pre-filter's ${String(keep)} of ${String(everything.length)}`);
    console.log(`proxy rank of the mission winner, ${weapon} vs ${enemy}${simulate ? ' steady' : ' plain'}: ${String(rank + 1)} of ${String(everything.length)}`);
  });
}
