import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, planBruteForce, runShard, scaleTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build, type ResolvedBuild } from '../src/engine/build.ts';
import { hitEnemy, mostSteadyRoom } from '../src/engine/damage.ts';
import { roomBelow } from '../src/engine/pruning.ts';
import { missionOptions, type MissionOptions } from '../src/engine/room.ts';
import { mostRoomScore, type RoomCeiling } from '../src/engine/room-bound.ts';
import { mostPerPull, type PullCeiling } from '../src/engine/run-bound.ts';

const snapshot = loadSnapshot();
const named = (names: string[]): { name: string }[] => names.map((name) => ({ name }));

/** The proven most and the room's real score. */
function claimed(input: Build, enemy: string, level: number, mission: MissionOptions, change: Partial<ResolvedBuild> = {}): { most: number; score: number } {
  const resolved = { ...resolveBuild(snapshot, input), ...change };
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies[enemy], level);
  const options = { steadyStatus: true, kills: 10, input, mission };
  const { mission: room } = hitEnemy(snapshot, resolved, scaled, options);
  assert.ok(room);
  return { most: mostSteadyRoom(snapshot, resolved, scaled, options), score: Math.max(0, room.score) };
}

/** Ten pulls a second without a reload, one enemy at the player's feet a pack of its own, nothing spread. */
const plain: RoomCeiling = {
  options: missionOptions({ layouts: 1, pack: 1 }), trigger: { fireRate: 10, sustained: 10, idle: 0 }, perPull: () => 0.01, spreads: [], chain: null, reach: Infinity,
};
const about = (value: number, expected: number): void => { assert.ok(Math.abs(value / expected - 1) < 2e-3, `${String(value)} is not about ${String(expected)}`); };

void test('a room without spread: the pulls of 60 s over the pulls of a kill', () => {
  about(mostRoomScore(plain), 6);
  // 8 s of fire, then 2 of reload: 48 s of fire, and each of the fights may start with a full magazine.
  const reloading = mostRoomScore({ ...plain, trigger: { fireRate: 10, sustained: 8, idle: 2 } });
  assert.ok(reloading > 4.8 && reloading < 6, String(reloading));
});

void test('range falloff: a far enemy takes more pulls, one out of reach takes none', () => {
  assert.ok(mostRoomScore({ ...plain, falloff: () => 0.5 }) < 0.51 * mostRoomScore(plain));
  about(mostRoomScore({ ...plain, falloff: () => 1, reach: 0 }), 1);
});

void test('spread counts once for every enemy in its radius, a chaining beam once for every link', () => {
  const pack = { ...plain, options: missionOptions({ layouts: 1, pack: 6, packRadius: 0 }) };
  // Every pull at a target also takes 0.001 off each of the five others of its pack.
  about(mostRoomScore({ ...pack, spreads: [{ radius: 3, perPull: 0.001 }] }), 9);
  about(mostRoomScore({ ...plain, chain: { links: 2, falloff: 0.5, range: 10, sphere: 0, edge: 0 } }), 6 * 1.75);
});

void test('an emptied room is scored by its own clock: nothing is said once it can be emptied', () => {
  assert.equal(mostRoomScore({ ...plain, options: missionOptions({ layouts: 1, pack: 1, count: 5, respawn: null }) }), Infinity);
  about(mostRoomScore({ ...plain, options: missionOptions({ layouts: 1, pack: 1, count: 7, respawn: null }) }), 6);
});

void test('with a floor the answer below it is the same, and one out of reach is not worked out', () => {
  const pack = { ...plain, options: missionOptions({ layouts: 3, pack: 6 }), spreads: [{ radius: 3, perPull: 0.002 }] };
  for (const perPull of [0.004, 0.02, 0.07]) {
    const ceiling = { ...pack, perPull: () => perPull };
    const most = mostRoomScore(ceiling);
    for (const share of [0.1, 0.5, 0.99, 1.02, 2, 10]) {
      const answer = mostRoomScore(ceiling, share * most);
      if (share > 1) assert.ok(Math.abs(answer / most - 1) < 0.01, `${String(answer)} is not ${String(most)} at ${String(share)} times it`);
      else assert.equal(answer, Infinity, `at ${String(share)} times ${String(most)}`);
    }
  }
  // Each spot asks for its falloff once: a floor of one kill looks at one layout, for one number of kills.
  let asked = 0;
  const easy = { ...pack, options: missionOptions({ layouts: 10, count: 10 }), perPull: () => 0.5, falloff: () => { asked++; return 1; } };
  assert.equal(mostRoomScore(easy, 1), Infinity);
  assert.ok(asked > 0 && asked <= 50, `${String(asked)} spots looked at`);
});

void test('a layout answers the same after a room with more spawns was worked out in it', () => {
  const small = { ...plain, options: missionOptions({ layouts: 1, seed: 4242, pack: 6 }), spreads: [{ radius: 5, perPull: 0.002 }], perPull: () => 0.005 };
  const before = mostRoomScore(small);
  mostRoomScore({ ...small, perPull: () => 0.4 });
  assert.equal(mostRoomScore(small), before);
});

const target: PullCeiling = {
  pools: { overguard: 0, shield: 0, health: 1000 }, direct: { overguard: 0, shield: 0, health: 10, bypass: 0 }, dot: { shield: 0, health: 0 }, heatPerSecond: { shield: 0, health: 0 }, heatSeconds: 6,
};

void test('a share of an enemy costs what its cheapest layer costs', () => {
  about(mostPerPull(target, 1), 0.01);
  // 100 pulls take the first half (the shields), 1000 the second: a fight that ends after the shields took half an enemy in 100.
  const layered = { ...target, pools: { overguard: 0, shield: 1000, health: 1000 }, direct: { overguard: 0, shield: 10, health: 1, bypass: 0 } };
  assert.ok(mostPerPull(layered, 1) >= 0.5 / 100);
  // Toxin past the shields kills with all of them left: a hundredth of the kill a pull, whatever the shields hold.
  const toxin = { ...target, pools: { overguard: 0, shield: 9000, health: 1000 }, direct: { overguard: 0, shield: 0, health: 10, bypass: 10 } };
  assert.ok(mostPerPull(toxin, 1) >= 0.01);
  assert.ok(mostPerPull(toxin, 1) < 0.011);
});

void test('Heat makes a pull of a long fight worth more', () => {
  const hot = { ...target, heatPerSecond: { shield: 0, health: 1 } };
  assert.ok(mostPerPull(hot, 40) > 3 * mostPerPull(hot, 1));
});

const HEK = ['Galvanized Hell', 'Primed Point Blank', "Hell's Chamber", 'Primed Ravage', 'Toxic Barrage', 'Primed Charged Shell', 'Scattering Inferno', 'Frigid Blast'];
const RIFLE = ['Serration', 'Split Chamber', 'Vital Sense', 'Point Strike', 'Stormbringer', 'Hellfire', 'Infected Clip', 'Cryo Rounds'];

void test('no real room beats the bound: weapons, enemies, spreads, chains and rooms', () => {
  const rooms = [missionOptions({ layouts: 2 }), missionOptions({ layouts: 2, pack: 20, packRadius: 2, move: 'off' }), missionOptions({ layouts: 2, count: 8, respawn: null }), missionOptions({ layouts: 2, respawn: 0, move: 'on' })];
  let said = 0;
  for (const [weapon, mods] of [['Hek', HEK], ['Soma Prime', RIFLE], ['Lanka', RIFLE], ['Amprex', RIFLE]] as const) {
    for (const enemy of ['Corrupted Heavy Gunner', 'Corpus Tech', 'Charger']) {
      for (const [level, count] of [[5, 0], [40, 2], [80, 4], [150, 8]]) {
        for (const mission of rooms) {
          // Two mods at a time from another place each: other elements, so other spreads.
          const input: Build = { weapon, mods: named([...mods].slice(level % 3).concat(mods.slice(0, level % 3)).slice(0, count)) };
          const { most, score } = claimed(input, enemy, level, mission);
          assert.ok(score <= most, `${weapon} with ${String(count)} mods vs ${enemy} ${String(level)}: ${String(score)} over ${String(most)}`);
          if (most < Infinity) said++;
        }
      }
    }
  }
  assert.ok(said > 100, `only ${String(said)} rooms had a bound`);
});

/** Rooms in which one part of the bound does nearly all the work: without it the claim is broken. */
void test('spread by Electricity, Gas and Blast, and kills short of a magazine, each stay under the bound', () => {
  const mission = missionOptions({ layouts: 1, pack: 20, packRadius: 2, move: 'off' });
  const { damage } = resolveBuild(snapshot, { weapon: 'Soma Prime', mods: [] });
  for (const type of ['electricity', 'gas', 'blast'] as const) {
    const { most, score } = claimed({ weapon: 'Soma Prime', mods: [], stackMode: 'none' }, 'Charger', 60, mission, {
      damage: { ...damage, perProjectile: { [type]: damage.projectileTotal } }, statusChance: 3, dotSeed: 300,
    });
    assert.ok(score > 0 && score <= most, `${type}: ${String(score)} over ${String(most)}`);
  }
});

void test('nothing is said of swings, explosions or a bonus for not critting', () => {
  const mission = missionOptions({ layouts: 1 });
  const most = (input: Build, enemy = 'Corrupted Heavy Gunner', change: Partial<ResolvedBuild> = {}): number => claimed(input, enemy, 100, mission, change).most;
  assert.equal(most({ weapon: 'Nikana Prime', mods: [] }), Infinity);
  assert.equal(most({ weapon: 'Kuva Bramma', mods: [] }), Infinity);
  assert.equal(most({ weapon: 'Soma Prime', mods: [] }, 'Corrupted Heavy Gunner', { critMultiplier: 0.5, nonCritBonus: 1 }), Infinity);
  // Crits under 1x are read as 1x (tests/crit-clamp.test.ts).
  assert.ok(most({ weapon: 'Soma Prime', mods: [] }, 'Corrupted Heavy Gunner', { critMultiplier: 0.5 }) < Infinity);
  assert.ok(most({ weapon: 'Soma Prime', mods: [] }) < Infinity);
});

void test('roomBelow: only under the bound, and never without a floor', () => {
  const input: Build = { weapon: 'Hek', mods: named(HEK) };
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies['Corrupted Heavy Gunner'], 150);
  const resolved = resolveBuild(snapshot, input);
  const mission = missionOptions({ layouts: 2 });
  const most = mostSteadyRoom(snapshot, resolved, scaled, { kills: 10, input, mission });
  const below = (floor: number): boolean => roomBelow(snapshot, input, resolved, { scaled, floor, kills: 10, mission });
  assert.deepEqual([below(0), below(most * 0.999), below(most * 1.02)], [false, false, true]);
});

// Five mods pinned: 220 combinations instead of 24,310, so both walks take seconds (the whole tree is measured in
// docs/performance_research.md, appendix D).
const PINNED = ['Serration', 'Split Chamber', 'Vital Sense', 'Point Strike', 'Hellfire'];

void test('a mission walk gives builds up and keeps the same ones', () => {
  const plan = planBruteForce(snapshot, { weapon: 'Soma Prime', enemy: 'Corrupted Heavy Gunner', level: 150, pool: 11, objective: 'mission', fixed: PINNED });
  const pruned = runShard(snapshot, plan, { limit: 5 });
  const full = runShard(snapshot, plan, { limit: 5, prune: false });
  assert.deepEqual(pruned.top, full.top);
  assert.ok(pruned.givenUp > 0.25 * pruned.evaluated, `${String(pruned.givenUp)} of ${String(pruned.evaluated)} given up`);
});

void test('verifyPruning passes on a mission search over several enemies', async () => {
  const enemies = [{ enemy: 'Corrupted Heavy Gunner', level: 100 }, { enemy: 'Corpus Tech', level: 100 }];
  const result = await bruteForce(snapshot, { weapon: 'Soma Prime', objective: 'mission', pool: 10, limit: 2, simulate: true, rerank: 3, workers: 1, verifyPruning: true, enemies, fixed: PINNED });
  assert.ok(result.builds.length > 0);
});
