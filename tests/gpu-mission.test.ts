/**
 * The mission room in the GPU pre-filter (#267, part F of #261): over every combination of a 12-mod pool the CPU's winner must be
 * inside a keep of 1% of the proxy's ranking, in the default room and in a crowd of 300. The ranks are reported with each case.
 * The table and the proxy's reading of it are in tests/gpu-room-table.test.ts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { planBruteForce, scoreCombinations, twinRequirements, type BruteForcePlan, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { vectorModel, type GpuModel } from '../src/engine/gpu-model.ts';
import { P, ROOM, cpuSearch, proxyScore } from '../src/web/gpu-search.js';
import { byCodeUnit } from '../src/sort.ts';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();

/** The request with all but `free` standard slots fixed to the best-ranked candidates that fit together. */
function withFree(request: BruteForceRequest, free: number): BruteForceRequest {
  const probe = planBruteForce(snapshot, request);
  const fixed: string[] = [];
  for (const name of probe.candidates) {
    const clash = snapshot.mods[name].incompatible.some((other) => fixed.includes(other));
    if (!clash && fixed.length < probe.freeSlots - free) fixed.push(name);
  }
  return { ...request, fixed };
}

function* choose(size: number, count: number): Generator<number[]> {
  const at = Array.from({ length: count }, (_, i) => i);
  for (;;) {
    yield [...at];
    let i = count - 1;
    while (i >= 0 && at[i] === size - count + i) i--;
    if (i < 0) return;
    at[i]++;
    for (let j = i + 1; j < count; j++) at[j] = at[j - 1] + 1;
  }
}

/** One case: the plan (2 layouts, to keep the exact scoring short), its proxy model and the CPU's winner. */
interface Case { plan: BruteForcePlan; model: GpuModel; combos: number[][]; winner: number[] }

function runCase(weapon: string, enemy: string, count: number, enemyLevel = { level: 150, steelPath: true }): Case {
  const request = withFree({ weapon, enemy, ...enemyLevel, objective: 'mission', missionCount: count, pool: 12, simulate: true, limit: 1 }, 5);
  const plan0 = planBruteForce(snapshot, { ...request, allCombinations: true });
  const plan = { ...plan0, mission: { ...defined(plan0.mission), layouts: 2 } };
  const model = vectorModel(snapshot, plan, plan.candidates.map((name) => ({ name, mods: [{ name }] })), { keep: 1, requires: twinRequirements(snapshot, plan) });
  const combos = [...choose(plan.candidates.length, model.slots)];
  const exact = scoreCombinations(snapshot, plan, combos.map((combo) => combo.map((i) => plan.candidates[i])), 1).top[0];
  const wanted = exact.mods.map((mod) => mod.name).filter((name) => plan.candidates.includes(name)).toSorted(byCodeUnit);
  const winner = defined(combos.find((combo) => combo.map((i) => plan.candidates[i]).toSorted(byCodeUnit).join('|') === wanted.join('|')));
  return { plan, model, combos, winner };
}

/** 1% of the combinations, and at least 25: on these reduced pools (5 free slots, under 800 combinations) the exact top builds are near ties and 1% is a handful. */
const keepOf = ({ combos }: Case): number => Math.max(Math.ceil(combos.length / 100), 25);

/** The 1-based rank of the CPU's winner in the proxy's ranking of every combination; ties count against it. */
function rankOf({ model, combos, winner }: Case): number {
  const target = proxyScore(model, winner);
  return 1 + combos.filter((combo) => proxyScore(model, combo) > target).length;
}

const CASES: [string, string][] = [['Soma Prime', 'Corpus Tech'], ['Hek', 'Bombard'], ['Kuva Zarr', 'Heavy Gunner'], ['Ignis Wraith', 'Heavy Gunner']];

for (const [weapon, enemy] of CASES) {
  for (const count of [50, 300]) {
    void test(`the mission pre-filter keeps the CPU winner in the keep: ${weapon} vs ${enemy}, ${String(count)} enemies`, (t) => {
      const found = runCase(weapon, enemy, count);
      const keep = keepOf(found);
      const rank = rankOf(found);
      t.diagnostic(`proxy rank ${String(rank)} of ${String(found.combos.length)} (keep ${String(keep)})`);
      assert.ok(rank <= keep, `${weapon} vs ${enemy} (${String(count)}): the CPU winner is the proxy's number ${String(rank)}, outside a keep of ${String(keep)}`);
      const kept = cpuSearch(found.model, keep).map(({ combo }) => combo.join());
      assert.ok(kept.includes(found.winner.join()), 'cpuSearch\'s keep holds the winner');
    });
  }
}

/** The proxy with the room's spread zeroed: no neighbour is reached by any source. */
function withoutSpread(model: GpuModel): GpuModel {
  const params = [...model.params];
  params[P.exodia] = 0;
  params.fill(0, P.roomNear, P.roomNear + ROOM.near);
  return { ...model, params };
}

void test('the spread term is what keeps the winner: zeroed, the proxy ranks it outside the keep', () => {
  const found = runCase('Kuva Nukor', 'Charger', 500, { level: 30, steelPath: false });
  const keep = keepOf(found);
  assert.ok(rankOf(found) <= keep, 'with its spread the winner is inside the keep');
  const rank = rankOf({ ...found, model: withoutSpread(found.model) });
  assert.ok(rank > keep, `without the spread the winner is number ${String(rank)}, inside a keep of ${String(keep)}`);
});
