/**
 * More gaps the #282 review found (#263): the options reaching the planning searches, the part search, the all-rounder, a run
 * on two workers, and calc's kills floor and strict numbers.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleApi, snapshot } from '../src/api.ts';
import { findEnemy } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { missionOptions } from '../src/engine/room.ts';
import { search } from '../src/engine/search.ts';
import { arcaneSetsFor, bruteForce, greedySearch, planBruteForce, planContext, planningScorer, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { modularParts } from '../src/engine/modular.ts';
import { partScorer, partSearch, type PartSearchRequest } from '../src/engine/part-search.ts';
import { byCodeUnit } from '../src/sort.ts';
import { defined } from './builders.ts';

const post = async (path: string, body: unknown) => {
  const reply = await handleApi('POST', new URL(`https://x${path}`), body);
  assert.ok(reply, `${path} is not an endpoint`);
  return reply;
};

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

void test('the mission fields reach the planning searches: the shortlist follows the room asked for', () => {
  const request: BruteForceRequest = { ...SOMA, objective: 'mission', pool: 10, simulate: false };
  const big = planBruteForce(snapshot, { ...request, missionCount: 500, missionRespawn: null });
  const standard = planBruteForce(snapshot, request);
  assert.notDeepEqual(big.candidates, standard.candidates, 'the premise: another room, another shortlist');
  assert.equal(defined(big.mission).count, 500);
  assert.equal(defined(big.mission).respawn, null);
});

void test('the mission fields reach the arcane sets of a search with chosen arcanes', () => {
  const request: BruteForceRequest = { ...SOMA, objective: 'mission', pool: 10, simulate: false, chooseArcane: true };
  const big = arcaneSetsFor(snapshot, { ...request, missionCount: 500, missionRespawn: null, missionPack: 1 });
  const standard = arcaneSetsFor(snapshot, request);
  assert.notDeepEqual(big, standard, 'the premise: another room, other arcanes');
});

void test('the shortlist of a mission planned with 1 kill is the one planned with 10', () => {
  const request: BruteForceRequest = { ...SOMA, objective: 'mission', pool: 10, simulate: true };
  assert.deepEqual(planBruteForce(snapshot, { ...request, kills: 1 }).candidates, planBruteForce(snapshot, { ...request, kills: 10 }).candidates);
  // The premise: for another objective the two runs of kills shortlist differently.
  const other = { ...request, objective: 'kpm' as const };
  assert.notDeepEqual(planBruteForce(snapshot, { ...other, kills: 1 }).candidates, planBruteForce(snapshot, { ...other, kills: 10 }).candidates);
});

void test('a part search for the mission scores parts over at least 10 kills, and finds its best', () => {
  const parts = modularParts(defined(snapshot.modular))['kitgun-primary'].map((list) => list.slice(0, 2));
  const request: PartSearchRequest = { kind: 'kitgun-primary', objective: 'mission', enemy: 'Bombard', level: 100, simulate: true, budget: 200, top: 2, parts, missionCount: 20 };
  const result = partSearch(snapshot, request);
  assert.equal(result.objective, 'mission');
  assert.equal(result.results.length, 2);
  const scores = result.results.map((entry) => defined(entry.build.missionScore));
  assert.ok(scores[0] >= scores[1]);
  // The scorer prices the room as the searches do: kills 1 is read as 10.
  const build = result.results[0].build;
  const score = (kills: number, objective: 'mission' | 'kpm' = 'mission'): number => partScorer(snapshot, { ...request, kills }, objective)(result.results[0].parts, build);
  assert.equal(score(1), score(10));
  assert.ok(score(10) > 0);
  // The premise: priced from one kill, the same parts score differently.
  assert.notEqual(score(1, 'kpm'), score(10, 'kpm'));
});

void test('an all-rounder mission names the room, scores each enemy in it and ranks by the ratios', async () => {
  const single = withFree({ ...SOMA, objective: 'mission', pool: 10, simulate: true, missionCount: 20 }, 2);
  const request: BruteForceRequest = { ...single, enemies: [{ enemy: 'Crewman', level: 40 }, { enemy: 'Moa', level: 40 }], limit: 2, workers: 1 };
  const result = await bruteForce(snapshot, request);
  const line = result.assumptions.find((entry) => entry.startsWith('Objective: all-rounder')) ?? '';
  assert.match(line, /room of 20/);
  assert.match(line, /mission score/);
  for (const build of result.builds) {
    assert.equal(defined(build.enemies).length, 2);
    for (const enemy of defined(build.enemies)) {
      const row = defined(enemy.mission);
      assert.ok(row.kills > 0 && Number.isFinite(row.killsPerMinute));
      assert.ok(enemy.ratio > 0);
    }
  }
  assert.ok(defined(result.builds[0].aggregateRatio) <= defined(result.builds[1].aggregateRatio));
});

void test('a mission brute force on two workers finds the winner of one worker', async () => {
  const request: BruteForceRequest = withFree({ ...SOMA, objective: 'mission', pool: 18, limit: 2, simulate: false, missionCount: 20 }, 4);
  const planned = planBruteForce(snapshot, request).plannedCombinations;
  assert.ok(planned >= 2000, `the tree is big enough for threads (${String(planned)})`);
  const one = await bruteForce(snapshot, { ...request, workers: 1 });
  const two = await bruteForce(snapshot, { ...request, workers: 2 });
  assert.equal(two.workers, 2);
  assert.deepEqual(two.builds.map((build) => [names(build.mods), build.missionScore]), one.builds.map((build) => [names(build.mods), build.missionScore]));
});

const MODS = ['Hunter Munitions', 'Serration', 'Point Strike', 'Vital Sense', 'Split Chamber', 'Continuous Misery', 'Rifle Elementalist', 'Heavy Caliber'];

void test('calc prices the room over at least 10 kills, as the searches do', async () => {
  const body = { weapon: 'Soma Prime', mods: MODS, enemy: 'Bombard', level: 100, simulate: true, missionCount: 30 };
  const score = async (extra: object): Promise<number> => {
    const reply = await post('/api/calc', { ...body, ...extra });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return (reply.body as { target: { mission: { score: number } } }).target.mission.score;
  };
  assert.equal(await score({ kills: 1 }), await score({ kills: 10 }));
  assert.equal(await score({}), await score({ kills: 10 }));
  // The premise: priced from one kill the same build would score differently.
  const input = { weapon: 'Soma Prime', mods: MODS.map((name) => ({ name })) };
  const target = scaleEnemy(snapshot, defined(findEnemy(snapshot, 'Bombard').item), 100, {});
  const direct = (kills: number): number => defined(hitEnemy(snapshot, resolveBuild(snapshot, input), target, { input, simulate: true, kills, mission: missionOptions({ count: 30 }) }).mission).score;
  assert.notEqual(direct(1), direct(10));
});

const notNumbers: [string, unknown][] = [['missionCount', true], ['missionCount', [5]], ['missionRespawn', false], ['missionRespawn', [1]], ['missionSeed', {}]];
for (const [field, value] of notNumbers) {
  void test(`the API refuses ${field} ${JSON.stringify(value)}: not a number`, async () => {
    const reply = await post('/api/search', { weapon: 'Soma Prime', objective: 'mission', enemy: 'Bombard', simulate: false, budget: 50, [field]: value });
    assert.equal(reply.status, 400);
    assert.equal((reply.body as { code: string }).code, 'invalid_argument');
  });
}

void test('the greedy searches of the plan run in the room asked for', () => {
  const request: BruteForceRequest = { weapon: 'Hek', enemy: 'Crewman', level: 40, objective: 'mission', pool: 10, simulate: false };
  const target = { enemy: 'Crewman', level: 40 };
  const best = (extra: object): number => defined(greedySearch(planContext(snapshot, { ...request, ...extra }), new Set(), target, { mustInclude: [], limit: 1, model: false, starts: false }).builds[0].missionScore);
  const standard = best({});
  const big = best({ missionCount: 500, missionRespawn: null });
  assert.notEqual(big, standard, 'the premise: the room changes the best build or its score');
  const direct = search(snapshot, { weapon: 'Hek', objective: 'mission', enemy: 'Crewman', level: 40, limit: 1, missionCount: 500, missionRespawn: null }).builds[0].missionScore;
  assert.equal(big, direct);
});

void test('the planning scorer prices the room over at least 10 kills', () => {
  const request: BruteForceRequest = { weapon: 'Soma Prime', enemy: 'Bombard', level: 100, objective: 'mission', pool: 10, simulate: true, missionCount: 30 };
  const mods = ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Hunter Munitions', 'Continuous Misery', 'Rifle Elementalist', 'Heavy Caliber'].map((name) => ({ name, rank: snapshot.mods[name].maxRank }));
  const price = (extra: object): number => planningScorer(planContext(snapshot, { ...request, ...extra }))(mods, null);
  assert.equal(price({ kills: 1 }), price({ kills: 10 }));
  // The premise: another objective prices one kill and ten differently.
  assert.notEqual(price({ objective: 'kpm', kills: 1 }), price({ objective: 'kpm', kills: 10 }));
});
