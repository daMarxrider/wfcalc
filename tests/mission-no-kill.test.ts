/**
 * Rooms where some or all layouts have no kill: a layout without one counts as what it achieved, a build without any kill
 * ranks by its progress below every build with a kill, and a search without a score says why (#331).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, type BruteForceRequest, type BruteForceResult } from '../src/engine/bruteforce.ts';
import { setRatio, setScore } from '../src/engine/enemy-set.ts';
import { missionRow, missionScoreOf, noKillLabel } from '../src/engine/mission.ts';
import { simulateUntilSafe } from '../src/engine/rerank.ts';
import { blendRoom, missionOptions, noKillBelow, roomRateScale, ROOM_PLAYER, runLayout, runRoom } from '../src/engine/room.ts';
import type { FightCurve, MissionResult, RoomSetup } from '../src/engine/room.ts';
import { buildScore } from '../src/engine/part-search.ts';
import { objectiveScore, search } from '../src/engine/search.ts';
import { bestSetResult } from '../src/web/all-rounder.js';
import { enemyRoomText, noKillLines, resultScore } from '../src/web/mission.js';
import { close } from './builders.ts';

const snapshot = loadSnapshot();
const LAYOUTS = 8;

/** A fight that takes `seconds` per enemy. */
const fight = (seconds: number): FightCurve => ({ phase: 0, timeFor: (x) => x * seconds, dealtBy: (s) => s / seconds, spreadAt: () => [] });
const harmless: FightCurve = { phase: 0, timeFor: () => null, dealtBy: () => 0, spreadAt: () => [] };

/** One enemy per layout (seeds 1 to 8), a standing player. */
const setupOf = (curve: FightCurve, reach = Infinity, respawn: number | null = null): RoomSetup => ({
  options: missionOptions({ count: 1, respawn, layouts: LAYOUTS, seed: 1, pack: 1, move: 'off' }),
  curves: [curve], cycle: Infinity, reloadTime: 0, minSeconds: 0.01, falloff: () => 1, reach, radii: [], health: 100,
});

/** How far the one enemy stands in each layout, nearest first. */
const distances = Array.from({ length: LAYOUTS }, (_, i) => {
  let distance = 0;
  runLayout({ ...setupOf(fight(1)), falloff: (d) => { distance = d; return 1; } }, i + 1);
  return distance;
}).sort((a, b) => a - b);
/** A reach that covers the enemy of exactly `layouts` layouts. */
const reachFor = (layouts: number): number => (distances[layouts - 1] + (distances[layouts] ?? distances[layouts - 1] + 2)) / 2;

/** One kill in one of 8 layouts, at the last second: the least a killing build can achieve. */
const slowestKiller = (): MissionResult => runRoom(setupOf(fight(60), reachFor(1), 3));
/** Dies a moment after the 60 s in every layout: the most a build without a kill can achieve. */
const nearlyKills = (): MissionResult => runRoom(setupOf(fight(60 + 1e-7)));
const scoreOf = (room: MissionResult): number => {
  const score = missionScoreOf(room);
  assert.ok(score !== null, 'a score');
  return score;
};

void test('a layout without anyone in reach adds 0 to the mean of the 8', () => {
  // Seven layouts clear their enemy in 1 s (60 a minute), one kills nobody: 7 x 60 / 8. Mutation: one such layout voids the score.
  const room = runRoom(setupOf(fight(1), reachFor(7)));
  assert.equal(room.kills, 7 / 8);
  close(scoreOf(room), 52.5);
  assert.equal(noKillLabel(room), undefined);
});

void test('a build without a kill in any layout is scored by its progress and labelled with it', () => {
  const [half, quarter] = [120, 240].map((seconds) => runRoom(setupOf(fight(seconds))));
  assert.ok(scoreOf(half) > scoreOf(quarter));
  assert.match(String(missionRow(half)?.noKill), /doesn't finish a kill in 60 s: 50% of the first kill/);
  assert.match(String(missionRow(quarter)?.noKill), /25% of the first kill/);
});

void test('progress counts 0 in a layout that reaches nobody', () => {
  // 120 s per kill, reached in seven of eight layouts: 7 x 0.5 / 8 of the first kill.
  const room = runRoom(setupOf(fight(120), reachFor(7)));
  assert.deepEqual([room.kills, missionRow(room)?.progress], [0, 0.4375]);
  close(scoreOf(room), 0.4375 * noKillBelow(LAYOUTS));
});

void test('every reader of the score puts one kill in one layout before half a kill in all eight', () => {
  const rowOf = (room: MissionResult) => ({ totalDps: 1, timeToKill: 1, killsPerMinute: 1, mission: missionRow(room), missionScore: missionScoreOf(room) });
  const [killer, half] = [rowOf(slowestKiller()), rowOf(runRoom(setupOf(fight(120))))];
  assert.ok((killer.mission?.killsPerMinute ?? 0) < (half.mission?.killsPerMinute ?? 0), 'the rates alone say the opposite');
  assert.ok(objectiveScore(killer, 'mission') > objectiveScore(half, 'mission'), 'search, bestMode, arcane sets');
  assert.ok(buildScore(killer as never, 'mission') > buildScore(half as never, 'mission'), 'part search');
  assert.ok(resultScore({ objective: 'mission', builds: [killer] }) > resultScore({ objective: 'mission', builds: [half] }), 'Find tab');
});

void test('the best build without a kill ranks below the worst one with a kill, by more than any tie-break', () => {
  // The mod tie-break takes at most about 1e-5 of a score, the idle nudge adds at most 1e-4 of it. Mutation: progress / layouts, which is a tie.
  const [killer, nearly] = [slowestKiller(), nearlyKills()];
  assert.deepEqual([killer.kills, nearly.kills], [1 / 8, 0]);
  assert.ok(nearly.killsPerMinute > 0.999);
  assert.ok(scoreOf(killer) * 0.99 > scoreOf(nearly) * 1.01, `${String(scoreOf(killer))} vs ${String(scoreOf(nearly))}`);
  assert.ok(scoreOf(nearly) < noKillBelow(LAYOUTS) && scoreOf(killer) > noKillBelow(LAYOUTS));
});

void test('a buff blend keeps the order however short the buff, and adds the plain fight\'s progress', () => {
  const nothing = runRoom(setupOf(harmless));
  for (const uptime of [1e-9, 0.01, 0.5, 1]) {
    const blended = blendRoom(slowestKiller(), nothing, uptime);
    assert.ok(scoreOf(blended) * 0.99 > scoreOf(nearlyKills()) * 1.01, `uptime ${String(uptime)}`);
  }
  // Both without a kill: 50% and 25% done, half the time each: 37.5%.
  const [half, quarter] = [120, 240].map((seconds) => runRoom(setupOf(fight(seconds))));
  assert.match(String(noKillLabel(blendRoom(half, quarter, 0.5))), /37\.5%/);
  assert.ok(scoreOf(blendRoom(half, quarter, 0.5)) < scoreOf(half) && scoreOf(blendRoom(half, quarter, 0.5)) > scoreOf(quarter));
  // A buffed fight that clears every layout and a plain one that is 50% done: the plain mean of the two rates.
  close(scoreOf(blendRoom(runRoom(setupOf(fight(1))), half, 0.5)), 30.25);
  assert.equal(missionScoreOf(blendRoom(nothing, nothing, 0.5)), null);
});

void test('nobody in reach and no damage both keep a null score, each with its own reason', () => {
  const away = runRoom(setupOf(fight(1), distances[0] / 2));
  const useless = runRoom(setupOf(harmless));
  assert.deepEqual([missionScoreOf(away), missionScoreOf(useless)], [null, null]);
  assert.match(String(noKillLabel(away)), /no enemy .*reach/);
  assert.match(String(noKillLabel(useless)), /no damage/);
});

// --- All-rounder sets ---

const BELOW = noKillBelow(LAYOUTS);
const targets = [{ best: 400, weight: 1 }, { best: 40, weight: 1e-6 }].map((entry) => ({ ...entry, scaled: undefined as never }));

void test('an all-rounder build without a kill on one enemy ranks below one that barely kills on all, and stays finite', () => {
  // The second enemy weighs almost nothing, so the ratios alone would put the build that does not kill it first. Mutation: no NO_KILL_RATIO.
  const barely = [1 / LAYOUTS, 1 / LAYOUTS];
  const [near, far] = [[400, BELOW * 0.9], [400, BELOW * 0.1]];
  for (const aggregate of ['mean', 'max'] as const) {
    const [all, nearScore, farScore] = [barely, near, far].map((values) => setScore(values, targets, aggregate, BELOW));
    assert.ok(all > nearScore && nearScore > farScore && farScore > 0, `${aggregate}: ${String([all, nearScore, farScore])}`);
    assert.ok(Number.isFinite(setRatio(near, targets, aggregate, BELOW)));
  }
});

void test('the arcane sets of an all-rounder are compared with the same rule', () => {
  const resultOf = (arcane: string, ratio: number, noKill?: string): BruteForceResult => ({
    set: { aggregate: 'mean', enemies: [{ weight: 1, best: { final: 40, ranking: 40 } }] },
    builds: [{ arcanes: [{ name: arcane }], aggregateRatio: ratio, enemies: [{ ratio, mission: { noKill } }] }],
    notes: [], combinations: 1, evaluated: 1,
  } as unknown as BruteForceResult);
  const picked = bestSetResult([resultOf('No kill', 1, 'x'), resultOf('Kills', 300)], 0);
  assert.equal(picked.builds[0].arcanes[0].name, 'Kills');
});

// --- The simulated re-rank ---

void test('the re-rank compares rates, so an estimate just short of a kill does not widen the margin', async () => {
  // Estimates 99% into the first kill, simulated at exactly one kill per layout: scores 16 times apart, rates 1% apart.
  const estimates = Array.from({ length: 40 }, (_, i) => ({ mods: [{ name: `b${String(i)}` }], score: (0.99 * 0.9 ** i * BELOW) }));
  const simulated: string[] = [];
  const result = await simulateUntilSafe({
    chunk: 2, limit: 1, scale: roomRateScale(LAYOUTS),
    walk: (keep) => Promise.resolve({ top: estimates.slice(0, keep), complete: estimates.length < keep }),
    simulate: (slice) => {
      simulated.push(...slice.map((build) => build.mods[0].name));
      return Promise.resolve(slice.map((build) => ({ ...build, score: build.mods[0].name === 'b0' ? 1 : build.score })));
    },
  });
  assert.equal(result.proven, true);
  assert.ok(simulated.length <= 4, `simulated ${String(simulated.length)}`);
});

void test('the re-rank simulates a build whose estimate has no kill when the simulation may give it one', async () => {
  // Two builds with one estimated kill in 8 layouts fill the first chunk; the third is 90% into every first kill and kills
  // in all 8 when simulated. Mutation: the margin on the scores (0.9 / 16 x 1.2 is below 1 / 8).
  const estimates = [['a', 1 / LAYOUTS], ['b', 1 / LAYOUTS], ['c', 0.9 * BELOW], ['d', 0.01 * BELOW]].map(([name, score]) => ({ mods: [{ name: String(name) }], score: Number(score) }));
  const result = await simulateUntilSafe({
    chunk: 2, limit: 1, scale: roomRateScale(LAYOUTS),
    walk: () => Promise.resolve({ top: estimates, complete: true }),
    simulate: (slice) => Promise.resolve(slice.map((build) => ({ ...build, score: build.mods[0].name === 'c' ? 1 : build.score }))),
  });
  assert.equal(result.ordered.toSorted((x, y) => y.score - x.score)[0].mods[0].name, 'c');
});

void test('the re-rank goes on while a build left out could still make the one kill that beats a progress-only bar', () => {
  const scale = roomRateScale(LAYOUTS);
  // A bar 90% into the first kill is beaten by one kill in one layout, a rate of 1/8.
  close(scale.least(0.9 * BELOW), 1 / LAYOUTS);
  close(scale.least(0.05 * BELOW), 0.05);
  // Behind a build with one kill in 8 layouts may stand one 99% into every first kill.
  assert.deepEqual([scale.most(1 / LAYOUTS), scale.most(30)], [1, 30]);
});

// --- Real searches ---

const RIFLE = ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Speed Trigger', 'Vile Acceleration'];
const BRUTE = { objective: 'mission', enemy: 'Butcher', level: 30, simulate: false, workers: 1, limit: 1, pool: 6 } satisfies Partial<BruteForceRequest>;
const CAPACITY = /capacity and Forma/;

void test('Enkaus and a standing Amprex, which reach nobody in some layouts, get their builds', async () => {
  const requests: BruteForceRequest[] = [
    { ...BRUTE, weapon: 'Enkaus', fixed: RIFLE, missionCount: 10 },
    { ...BRUTE, weapon: 'Amprex', fixed: RIFLE, missionMove: 'off' },
  ];
  for (const request of requests) {
    const result = await bruteForce(snapshot, request);
    assert.equal(result.builds.length, 1, `${request.weapon}: ${result.notes.join(' ')}`);
    const [{ mission, missionScore }] = result.builds;
    assert.ok(mission && missionScore);
    close(missionScore, mission.killsPerMinute, 1e-2);
    assert.equal(mission.noKill, undefined);
  }
});

const SKANA: BruteForceRequest = { ...BRUTE, weapon: 'Skana', enemy: 'Charger', pool: 4, missionCount: 1, missionPack: 1, missionRespawn: null };

void test('when nobody is in reach the note names the room, not the capacity', async () => {
  const standing = await bruteForce(snapshot, { ...SKANA, missionMove: 'off' });
  assert.deepEqual(standing.builds, []);
  assert.match(String(standing.noScore), /no enemy .*reach/);
  assert.ok(standing.notes.includes(String(standing.noScore)));
  assert.ok(!standing.notes.some((note) => CAPACITY.test(note)));
  const walking = await bruteForce(snapshot, { ...SKANA, missionMove: 'auto' });
  assert.equal(walking.builds.length, 1);
  assert.equal(walking.noScore, undefined);
});

void test('when the enemy is in reach but no combination qualifies, the note keeps its limits', async () => {
  const cramped = await bruteForce(snapshot, { ...SKANA, missionMove: 'on', requireStatus: ['radiation'], capacity: 1, maxForma: 0 });
  assert.deepEqual(cramped.builds, []);
  assert.ok(cramped.notes.some((note) => CAPACITY.test(note)));
  assert.equal(cramped.noScore, undefined);
});

void test('when the best build kills nobody, its row and a note say so', async () => {
  const result = await bruteForce(snapshot, { ...BRUTE, weapon: 'Karak', enemy: 'Bombard', level: 9999, fixed: RIFLE });
  assert.match(String(result.builds[0].mission?.noKill), /doesn't finish a kill in 60 s/);
  assert.ok(result.notes.some((note) => /No build finishes a kill/.test(note)));
});

void test('a quick search says why no build has a score', () => {
  const result = search(snapshot, { ...SKANA, missionMove: 'off' });
  assert.ok(result.builds.every((build) => build.missionScore === null));
  assert.ok(result.notes.some((note) => /no enemy .*reach/.test(note)));
});

void test('the Find tab shows the label as lines and no rate for such a room', () => {
  const room = missionRow(runRoom(setupOf(fight(120))));
  assert.ok(room);
  assert.deepEqual(noKillLines({ mission: room }), [String(room.noKill)]);
  assert.deepEqual(noKillLines({ mission: room, enemies: [{ enemy: 'Butcher', mission: { ...room, noKill: undefined } }, { enemy: 'Bombard', mission: room }] }), [`Bombard: ${String(room.noKill)}`]);
  assert.equal(enemyRoomText({ mission: room }), 'no room kill');
});
