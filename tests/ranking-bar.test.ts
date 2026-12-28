/**
 * The candidates and the Exilus mod are valued by their best build, with the best so far as the floor (#515): the
 * maximum must be the same float as with every build priced in full.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bestScore, planContext, planningScorer, type BruteForceRequest, type ScoreFloor } from '../src/engine/bruteforce.ts';

const snapshot = loadSnapshot();
const POOL = ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Hellfire', 'Cryo Rounds', 'Infected Clip', 'Stormbringer', 'Hunter Munitions', 'Speed Trigger', 'Malignant Force', 'Hammer Shot'];

/** 48 builds of eight mods, every window and stride of the pool. */
const builds = Array.from({ length: 48 }, (_, i) => {
  const from = POOL.map((_name, k) => POOL[(k * [1, 5, 7, 11][i >> 2 & 3] + i) % POOL.length]);
  return from.slice(0, i % 3 ? 8 : 6).map((name) => ({ name }));
});

const soma: BruteForceRequest = { weapon: 'Soma Prime', enemy: 'Bombard', level: 120, objective: 'ttk', kills: 10, pool: 12 };
const SET = ['Bombard', 'Corpus Tech', 'Charger'].map((enemy) => ({ enemy, best: { ranking: 1, final: 1 } }));
const SEARCHES: Record<string, BruteForceRequest> = {
  'time to kill': soma,
  'kills per minute': { ...soma, objective: 'kpm' },
  'damage per second': { ...soma, objective: 'dps' },
  'one kill, no status build-up': { ...soma, kills: 1, simulate: false },
  'an all-rounder set, its mean': { ...soma, enemy: undefined, enemies: SET },
  'an all-rounder set, its worst enemy': { ...soma, enemy: undefined, enemies: SET, aggregate: 'max' },
  mission: { ...soma, objective: 'mission', missionCount: 20 },
  'a mission on a set, with rooms no build kills in': { ...soma, enemy: undefined, enemies: SET.slice(0, 2), level: 2000, steelPath: true, objective: 'mission', missionCount: 10 },
};

for (const [name, request] of Object.entries(SEARCHES)) {
  void test(`the best score with a running floor is the maximum of all scores: ${name}`, () => {
    const scoreOf = planningScorer(planContext(snapshot, request));
    for (const list of [builds, builds.toReversed()]) {
      const inFull = Math.max(...list.map((mods) => scoreOf(mods, null)));
      assert.ok(inFull > 0);
      assert.equal(bestScore(scoreOf, list, null), inFull);
      // A bar above every score stays; one below them changes nothing.
      assert.equal(bestScore(scoreOf, list, null, inFull * 2), inFull * 2);
      assert.equal(bestScore(scoreOf, list, null, inFull / 2), inFull);
    }
  });
}

void test('the floor is the best score so far, and builds under it are given up', () => {
  const floors: number[] = [];
  let given = 0;
  const scores = [3, 1, 5, 4];
  const best = bestScore((mods, _exilus, floor) => {
    floors.push(floor?.score ?? NaN);
    return scores[Number(mods[0].name)];
  }, scores.map((_, i) => [{ name: String(i) }]), null);
  assert.equal(best, 5);
  assert.deepEqual(floors, [-Infinity, 3, 3, 5]);
  const scoreOf = planningScorer(planContext(snapshot, soma));
  const counted = (mods: Parameters<typeof scoreOf>[0], exilus: Parameters<typeof scoreOf>[1], floor?: ScoreFloor): number => {
    const before = floor?.givenUp ?? 0;
    const score = scoreOf(mods, exilus, floor);
    given += (floor?.givenUp ?? 0) - before;
    return score;
  };
  bestScore(counted, builds, null);
  assert.ok(given > builds.length / 2, `${String(given)} of ${String(builds.length)} builds were given up`);
});

void test('without a build that fits the best score is the bar, or none at all', () => {
  assert.equal(bestScore(() => 1, [], null), -Infinity);
  assert.equal(bestScore(() => 1, [], null, 7), 7);
});
