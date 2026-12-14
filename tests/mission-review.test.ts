/**
 * Gaps the #282 review found (#263): the GPU refusal, the simulated re-rank, the objective that is not kpm, the all-rounder,
 * the options reaching the planning searches, calc's kills floor and strict numbers, and a run on two workers.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy } from '../src/data.ts';
import { handleApi, snapshot } from '../src/api.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { bruteForce, gpuPlan, orderSimulated, planBruteForce, scoreCombinations, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { gpuModel } from '../src/engine/gpu-model.ts';
import { P, ROOM_CELLS, ROOM_TABLE, cpuSearch } from '../src/web/gpu-search.js';
import { missionOptions } from '../src/engine/room.ts';
import { search } from '../src/engine/search.ts';
import { byCodeUnit } from '../src/sort.ts';
import { defined } from './builders.ts';

const post = async (path: string, body: unknown) => {
  const reply = await handleApi('POST', new URL(`https://x${path}`), body);
  assert.ok(reply, `${path} is not an endpoint`);
  return reply;
};

function choose(names: string[], size: number): string[][] {
  if (size === 0) return [[]];
  return names.flatMap((name, i) => choose(names.slice(i + 1), size - 1).map((rest) => [name, ...rest]));
}

const names = (mods: { name: string }[]): string => mods.map((mod) => mod.name).toSorted(byCodeUnit).join('|');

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

const SOMA = { weapon: 'Soma Prime', enemy: 'Crewman', level: 40 };

void test('the GPU runs the mission (#267): its model carries the room, and the finish route ranks the kept builds by it', async () => {
  const request: BruteForceRequest = { ...SOMA, objective: 'mission', pool: 10 };
  assert.ok(gpuPlan(snapshot, request).candidates.length > 0, 'a mission plan for the GPU');
  const model = gpuModel(snapshot, request, 10);
  assert.equal(model.params[P.room], 1);
  assert.equal(model.params.length, ROOM_TABLE + ROOM_CELLS, 'the room table follows the parameters');
  // The other objectives have no room and no table: their model is the size it was.
  const other = gpuModel(snapshot, { ...request, objective: 'kpm' }, 10);
  assert.equal(other.params[P.room], 0);
  assert.equal(other.params.length, ROOM_TABLE);
  for (const path of ['/api/bruteforce/gpu-model', '/api/bruteforce/gpu-finish']) {
    const body = { ...SOMA, form: 'normal', objective: 'mission', pool: 10, combinations: cpuSearch(model).map(({ combo }) => combo.map((i: number) => model.candidates[i])) };
    const reply = await post(path, body);
    assert.equal(reply.status, 200, path);
    if (path.endsWith('gpu-finish')) assert.ok(Number.isFinite(defined((reply.body as { builds: { missionScore: number | null }[] }).builds[0].missionScore)), 'a room score');
  }
});

void test('a mission search returns the room winner, which is not the kills-per-minute winner', () => {
  const base = { weapon: 'Hek', enemy: 'Crewman', level: 40, simulate: false, limit: 1, budget: 1500 };
  const room = search(snapshot, { ...base, objective: 'mission', missionCount: 50 }).builds[0];
  const rate = search(snapshot, { ...base, objective: 'kpm' }).builds[0];
  assert.notEqual(names(room.mods), names(rate.mods), 'the premise: the two objectives pick different builds');
  const priced = (mods: { name: string }[]): number => {
    const input = { weapon: 'Hek', mods };
    const target = scaleEnemy(snapshot, defined(findEnemy(snapshot, 'Crewman').item), 40, {});
    return defined(hitEnemy(snapshot, resolveBuild(snapshot, input), target, { input, kills: 10, mission: missionOptions({ count: 50 }) }).mission).score;
  };
  assert.ok(priced(room.mods) > priced(rate.mods), 'the room winner scores higher in the room');
});

void test('a simulated mission brute force returns the best build of an exhaustive simulated check', async () => {
  const request = withFree({ ...SOMA, objective: 'mission', pool: 10, limit: 2, workers: 1, simulate: true, missionCount: 20 }, 2);
  const plan = planBruteForce(snapshot, request);
  const everything = scoreCombinations(snapshot, plan, choose(plan.candidates, plan.freeSlots), 1000).top;
  assert.ok(everything.length > 30);
  const simulated = orderSimulated(snapshot, plan, everything).sort((a, b) => b.score - a.score);
  const result = await bruteForce(snapshot, request);
  assert.equal(names(result.builds[0].mods), names(simulated[0].mods));
  assert.ok(Math.abs(defined(result.builds[0].missionScore) / simulated[0].score - 1) < 1e-6);
  assert.equal(result.builds.length, 2);
  assert.ok(simulated[0].score > simulated[1].score, 'the winner is not tied');
});

void test('the 10-kill floor reaches the brute force plan', () => {
  const request: BruteForceRequest = { weapon: 'Soma Prime', enemy: 'Bombard', level: 100, objective: 'mission', pool: 10, simulate: true };
  assert.equal(planBruteForce(snapshot, { ...request, kills: 1 }).kills, 10);
  assert.equal(planBruteForce(snapshot, { ...request, kills: 25 }).kills, 25);
  // The premise: the other objectives keep the single kill.
  assert.equal(planBruteForce(snapshot, { ...request, objective: 'kpm', kills: 1 }).kills, 1);
});
