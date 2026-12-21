/**
 * The brute force winner is the room winner, in a pool where the kills-per-minute winner is another build (#263, #282 review).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snapshot } from '../src/api.ts';
import { bruteForce, planBruteForce, scoreCombinations, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { byCodeUnit } from '../src/sort.ts';
import { defined } from './builders.ts';

const names = (mods: { name: string }[]): string => mods.map((mod) => mod.name).toSorted(byCodeUnit).join('|');

function choose(list: string[], size: number): string[][] {
  if (size === 0) return [[]];
  return list.flatMap((name, i) => choose(list.slice(i + 1), size - 1).map((rest) => [name, ...rest]));
}

/** The request with all but three standard slots fixed to the best-ranked candidates that fit together. */
function threeFree(request: BruteForceRequest): BruteForceRequest {
  const probe = planBruteForce(snapshot, request);
  const fixed: string[] = [];
  for (const name of probe.candidates) {
    const clash = snapshot.mods[name].incompatible.some((other) => fixed.includes(other));
    if (!clash && fixed.length < probe.freeSlots - 3) fixed.push(name);
  }
  return { ...request, fixed };
}

void test('the brute force winner is the room winner where the kills-per-minute winner is another build (Hek vs Crewman)', async () => {
  const base = threeFree({ weapon: 'Hek', enemy: 'Crewman', level: 40, pool: 12, limit: 1, workers: 1, simulate: false });
  const best = (objective: 'mission' | 'kpm') => {
    const plan = planBruteForce(snapshot, { ...base, objective, missionCount: 50 });
    return scoreCombinations(snapshot, plan, choose(plan.candidates, plan.freeSlots), 1).top[0];
  };
  const roomBest = best('mission');
  assert.notEqual(names(roomBest.mods), names(best('kpm').mods), 'the premise: the two objectives pick different builds');
  const result = await bruteForce(snapshot, { ...base, objective: 'mission', missionCount: 50 });
  assert.equal(names(result.builds[0].mods), names(roomBest.mods));
  assert.ok(Math.abs(defined(result.builds[0].missionScore) / roomBest.score - 1) < 1e-6);
});
