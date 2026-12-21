/**
 * The mission objective ranks builds by the room score (#263): the search, the brute force against an exhaustive check,
 * the kills floor, and the objectives that must not notice it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { bruteForce, planBruteForce, scoreCombinations, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { missionOptions } from '../src/engine/room.ts';
import { objectiveScore, search } from '../src/engine/search.ts';
import { buildScore } from '../src/engine/part-search.ts';
import { byCodeUnit } from '../src/sort.ts';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();

/** Every way to pick `size` of the names (in order). */
function choose(names: string[], size: number): string[][] {
  if (size === 0) return [[]];
  return names.flatMap((name, i) => choose(names.slice(i + 1), size - 1).map((rest) => [name, ...rest]));
}

/** The room of a build, scored with the engine directly (not through a search or a brute force). */
function roomOf(build: { weapon: string; mods: { name: string; rank?: number }[]; enemy?: string; level?: number }, mission: ReturnType<typeof missionOptions>, extra: object = {}) {
  const input = { weapon: build.weapon, mods: build.mods };
  const target = scaleEnemy(snapshot, defined(findEnemy(snapshot, build.enemy ?? 'Crewman').item), build.level ?? 40, {});
  return defined(hitEnemy(snapshot, resolveBuild(snapshot, input), target, { input, kills: 10, mission, ...extra }).mission);
}

void test('objectiveScore ranks by the mission score, not by kills per minute or time to kill', () => {
  const slowSingle = { totalDps: 1, timeToKill: 9, killsPerMinute: 100, missionScore: 5 };
  const room = { totalDps: 1, timeToKill: 9, killsPerMinute: 10, missionScore: 50 };
  assert.ok(objectiveScore(room, 'mission') > objectiveScore(slowSingle, 'mission'));
  assert.equal(objectiveScore(room, 'mission'), 50);
  // The others still read their own fields.
  assert.equal(objectiveScore(slowSingle, 'kpm'), 100);
  assert.equal(objectiveScore(slowSingle, 'ttk'), -9);
  // No room (never kills, or none asked): the worst score.
  assert.equal(objectiveScore({ totalDps: 1, timeToKill: 1, killsPerMinute: 9, missionScore: null }, 'mission'), -Infinity);
  assert.equal(objectiveScore({ totalDps: 1, timeToKill: 1, killsPerMinute: 9 }, 'mission'), -Infinity);
  assert.equal(objectiveScore(undefined, 'mission'), -Infinity);
  assert.equal(buildScore({ missionScore: 7, killsPerMinute: 99 } as Parameters<typeof buildScore>[0], 'mission'), 7);
});

void test('a search for the mission returns the builds best room score first, and each score is the engine\'s own', () => {
  const mission = missionOptions({ count: 30, move: 'off' });
  const result = search(snapshot, { weapon: 'Hek', objective: 'mission', enemy: 'Corpus Tech', level: 150, simulate: false, limit: 4, budget: 1500, missionCount: 30, missionMove: 'off' });
  assert.equal(result.objective, 'mission');
  const scores = result.builds.map((build) => defined(build.missionScore));
  assert.deepEqual([...scores].sort((a, b) => b - a), scores);
  assert.ok(scores.length >= 2 && scores[0] > scores[scores.length - 1], 'the builds differ in their room score');
  for (const build of result.builds) {
    const row = defined(build.mission);
    const direct = roomOf({ weapon: 'Hek', mods: build.mods, enemy: 'Corpus Tech', level: 150 }, mission);
    assert.equal(build.missionScore, direct.score);
    assert.equal(row.killsPerMinute, direct.killsPerMinute);
    assert.equal(row.kills, direct.kills);
    assert.equal(row.cleared, direct.cleared);
    assert.equal(row.clearTime, direct.clearTime);
    assert.equal(row.spreadKills, direct.spreadKills);
    assert.equal(row.outOfReach, direct.outOfReach);
  }
});

void test('the mission is priced over at least 10 kills: asking for 1 changes nothing', () => {
  const request = { weapon: 'Soma Prime', objective: 'mission' as const, enemy: 'Bombard', level: 100, simulate: true, limit: 1, budget: 150, missionCount: 30 };
  const one = search(snapshot, { ...request, kills: 1 });
  const ten = search(snapshot, { ...request, kills: 10 });
  assert.equal(one.builds[0].missionScore, ten.builds[0].missionScore);
  assert.deepEqual(one.builds[0].mods, ten.builds[0].mods);
  // The premise: priced from a single fresh kill, the same build would score differently.
  const mods = ten.builds[0].mods;
  const priced = (kills: number): number => roomOf({ weapon: 'Soma Prime', mods, enemy: 'Bombard', level: 100 }, missionOptions({ count: 30 }), { simulate: true, kills }).score;
  assert.notEqual(priced(1), priced(10));
  // A longer run is honoured.
  const long = search(snapshot, { ...request, kills: 30 });
  assert.equal(long.builds[0].missionScore, roomOf({ weapon: 'Soma Prime', mods: long.builds[0].mods, enemy: 'Bombard', level: 100 }, missionOptions({ count: 30 }), { simulate: true, kills: 30 }).score);
});

const FIXED = ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Speed Trigger'];

/** The best room score over every combination of the pool, scored one by one (no tree walk, no pruning). */
function exhaustive(request: BruteForceRequest) {
  const plan = planBruteForce(snapshot, request);
  const everything = choose(plan.candidates, plan.freeSlots);
  assert.ok(everything.length > 50, 'the pool is big enough to prune');
  return { plan, all: scoreCombinations(snapshot, plan, everything, everything.length).top };
}

const exact: [string, Partial<BruteForceRequest>][] = [
  ['defaults (50 enemies, respawn after 3 s)', {}],
  ['10 enemies, one layout of each seed, respawn 2 s', { missionCount: 10, missionRespawn: 2, missionSeed: 7 }],
];
for (const [name, extra] of exact) {
  void test(`the brute force winner is the best room score over every combination: ${name}`, async () => {
    const request: BruteForceRequest = { weapon: 'Soma Prime', objective: 'mission', enemy: 'Crewman', level: 40, fixed: FIXED, pool: 12, limit: 3, workers: 1, simulate: false, ...extra };
    const { plan, all } = exhaustive(request);
    const result = await bruteForce(snapshot, request);
    const best = all[0];
    // The scorer applies a 1e-9 tie nudge per mod's drain; the row reports the room score itself.
    assert.ok(Math.abs(defined(result.builds[0].missionScore) / best.score - 1) < 1e-6);
    assert.deepEqual(result.builds.map((build) => build.mods.map((mod) => mod.name).toSorted(byCodeUnit)), all.slice(0, 3).map((build) => build.mods.map((mod) => mod.name).toSorted(byCodeUnit)));
    assert.equal(defined(plan.mission).count, extra.missionCount ?? 50);
  });
}

void test('without respawns the brute force winner clears the room fastest of every combination', async () => {
  const request: BruteForceRequest = { weapon: 'Soma Prime', objective: 'mission', enemy: 'Crewman', level: 40, fixed: FIXED, pool: 12, limit: 1, workers: 1, simulate: false, missionCount: 12, missionRespawn: null };
  const { all } = exhaustive(request);
  const mission = missionOptions({ count: 12, respawn: null });
  // As the ranking prices a build: the plain hit, without the build's own conditions (`input`).
  const timeOf = (mods: { name: string }[]): number | null => roomOf({ weapon: 'Soma Prime', mods }, mission, { input: undefined }).clearTime;
  const times = all.map((build) => timeOf(build.mods));
  assert.ok(times.every((time) => time !== null), 'every combination clears 12 Crewmen in a minute');
  assert.ok(new Set(times).size > 3, 'the combinations differ in their clear time');
  const result = await bruteForce(snapshot, request);
  const names = (mods: { name: string }[]): string => mods.map((mod) => mod.name).toSorted(byCodeUnit).join('|');
  const winner = defined(all.find((build) => names(build.mods) === names(result.builds[0].mods)));
  assert.equal(timeOf(winner.mods), Math.min(...times.map((time) => defined(time))));
  const row = defined(result.builds[0].mission);
  assert.equal(row.cleared, true);
  assert.ok(row.clearTime !== null && row.clearTime > 0);
});

void test('the objectives that are not the mission are not changed by mission options', async () => {
  const strip = <T extends { elapsedMs: number }>(result: T): T => ({ ...result, elapsedMs: 0 });
  for (const objective of ['ttk', 'dps', 'kpm', 'group'] as const) {
    const request = { weapon: 'Soma Prime', objective, enemy: 'Crewman', level: 40, simulate: false, limit: 2, budget: 300 };
    const plain = search(snapshot, request);
    const given = search(snapshot, { ...request, missionCount: 7, missionRespawn: null, missionSeed: 3 });
    assert.deepEqual(strip(given), strip(plain), objective);
    assert.ok(given.builds.every((build) => !('mission' in build) && !('missionScore' in build)), `${objective} rows carry no mission fields`);
  }
  const base: BruteForceRequest = { weapon: 'Soma Prime', objective: 'kpm', enemy: 'Crewman', level: 40, fixed: FIXED, pool: 10, limit: 2, workers: 1, simulate: false };
  const plain = await bruteForce(snapshot, base);
  const given = await bruteForce(snapshot, { ...base, missionCount: 7, missionRespawn: null });
  assert.deepEqual(strip(given), strip(plain));
  assert.ok(given.builds.every((build) => !('mission' in build) && !('missionScore' in build)));
});
