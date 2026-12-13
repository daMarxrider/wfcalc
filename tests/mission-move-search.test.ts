import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { bruteForce } from '../src/engine/bruteforce.ts';
import type { BruteForceRequest } from '../src/engine/bruteforce.ts';
import { missionOptions } from '../src/engine/room.ts';
import type { MissionMove } from '../src/engine/room.ts';
import { search } from '../src/engine/search.ts';
import { defined } from './builders.ts';

// #270 review: the search and the brute force price the mission with the player moving. Skana with Excalibur reaches nobody standing (every room score is
// -Infinity, so no `missionScore`) and kills about 30 of 50 Crewman 10 moving. Mutation: `missionMove` forced to off (or dropped) in either search.
const snapshot = loadSnapshot();
const base = { frame: 'Excalibur' };
const crewman = scaleEnemy(snapshot, defined(findEnemy(snapshot, 'Crewman').item), 10, {});

/** The room of a build as the ranking prices it: the plain hit of the mods by name (the search scores them before it fits ranks to the capacity), with the build's frame and the combo a melee search assumes (220 hits). */
function engineScore(mods: { name: string }[], move: MissionMove): number | null {
  const input = { weapon: 'Skana', mods: mods.map(({ name }) => ({ name })), frame: 'Excalibur', comboHits: 220 };
  const hit = hitEnemy(snapshot, resolveBuild(snapshot, input), crewman, { input, kills: 10, mission: missionOptions({ move }) });
  const score = defined(hit.mission).score;
  return Number.isFinite(score) ? score : null;
}

void test('a search for the mission prices the moving player: each score is the engine\'s own with movement, and standing gives none', () => {
  const request = { weapon: 'Skana', objective: 'mission' as const, enemy: 'Crewman', level: 10, simulate: false, limit: 3, budget: 600, base };
  const moved = search(snapshot, request);
  assert.ok(moved.builds.length > 0);
  for (const build of moved.builds) {
    const row = defined(build.mission);
    assert.equal(row.moving, true);
    assert.equal(build.missionScore, engineScore(build.mods, 'auto'));
    assert.ok(defined(build.missionScore) > 0);
    assert.equal(engineScore(build.mods, 'off'), null, 'standing scores nothing for the same build');
  }
  const standing = search(snapshot, { ...request, missionMove: 'off' as const });
  assert.ok(standing.builds.every((build) => build.missionScore === null || build.missionScore < defined(moved.builds[0].missionScore)));
  assert.ok(standing.builds.every((build) => !defined(build.mission).moving));
});

void test('the brute force prices the moving player: its winner\'s score is the engine\'s own with movement', async () => {
  const request: BruteForceRequest = { weapon: 'Skana', objective: 'mission', enemy: 'Crewman', level: 10, pool: 8, limit: 2, workers: 1, simulate: false, base };
  const moved = await bruteForce(snapshot, request);
  assert.ok(moved.builds.length > 0);
  const first = moved.builds[0];
  assert.equal(defined(first.mission).moving, true);
  assert.equal(first.missionScore, engineScore(first.mods, 'auto'));
  assert.ok(defined(first.missionScore) > 0);
  const standing = await bruteForce(snapshot, { ...request, missionMove: 'off' });
  // Standing, Skana reaches nobody: no build scores, so none is reported (or none scores like the moving one).
  assert.ok(standing.builds.every((build) => !defined(build.mission).moving && build.missionScore !== first.missionScore));
});
