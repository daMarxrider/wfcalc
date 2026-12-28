/**
 * Crits that deal less than a plain hit (a crit multiplier under 1x, from a riven's negative): the run bound and the room
 * bound read the multiplier as 1x (docs/performance_research.md, appendix B, section 6). They then say something for such a
 * build, never too much, and still nothing where a multiplier of 1x would not be a ceiling.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build, type ResolvedBuild } from '../src/engine/build.ts';
import { fewestRunSeconds, hitEnemy, mostSteadyRoom, type EnemyHit } from '../src/engine/damage.ts';
import { killsAtAnyStacks, roomBelow } from '../src/engine/pruning.ts';
import { missionOptions } from '../src/engine/room.ts';
import { defined } from './builders.ts';
import { countedEnemy } from './counted-enemy.ts';

const snapshot = loadSnapshot();
const named = (names: string[]): { name: string }[] => names.map((name) => ({ name }));
/** A riven with this much negative Critical Damage (percent). */
const riven = (critDamage: number, stats = ['damage', 'multishot']): Build['riven'] => ({ stats, malus: 'crit-damage', values: { 'crit-damage': critDamage } });

interface Target { enemy: string; level: number; kills: number; overguard?: number }
interface Run {
  label: string; input: Build; build: ResolvedBuild; scaled: ReturnType<typeof scaleTarget>;
  /** The run's real seconds; null when it never kills. */
  seconds: number | null;
  /** The fewest seconds proven for it, asked up to `limit`: 0 when nothing is. */
  least: (limit: number) => number;
  at: (limit: number) => EnemyHit;
  workAt: (limit: number) => number;
}

/** A run of kills of a build, `change` set by hand on top of what the mods give. */
function runOf(input: Build, { enemy, level, kills, overguard }: Target, change: Partial<ResolvedBuild> = {}): Run {
  const build = { ...resolveBuild(snapshot, input), ...change };
  const counted = countedEnemy(snapshot.enemies[enemy]);
  const plain = scaleTarget(snapshot, {}, counted.enemy, level);
  const scaled = overguard === undefined ? plain : { ...plain, overguard: plain.health * overguard };
  const options = { steadyStatus: true, kills, input };
  const at = (limit: number): EnemyHit => hitEnemy(snapshot, build, scaled, { ...options, giveUpSeconds: limit });
  const { timeToKill } = hitEnemy(snapshot, build, scaled, options);
  const workAt = (limit: number): number => {
    const before = counted.work();
    at(limit);
    return counted.work() - before;
  };
  const mods = input.mods.map((mod) => (typeof mod === 'string' ? mod : mod.name)).join('+');
  const changed = Object.keys(change).length ? ` ${JSON.stringify(change)}` : '';
  return {
    label: `${input.weapon}: ${mods}${input.riven ? ' + riven' : ''}${changed} vs ${enemy} ${String(level)}, ${String(kills)} kills`,
    input, build, scaled, seconds: timeToKill === null ? null : kills * timeToKill,
    least: (limit) => fewestRunSeconds(snapshot, build, scaled, { ...options, limit }), at, workAt,
  };
}

/** Builds whose crits deal less than a plain hit: rivens as the picker tries them, and numbers set by hand down to no crit damage at all. */
const UNDER: Run[] = [
  runOf({ weapon: 'Hek', mods: named(['Primed Point Blank', 'Toxic Barrage', 'Scattering Inferno']), riven: riven(-80) }, { enemy: 'Bombard', level: 100, kills: 10 }),
  runOf({ weapon: 'Soma Prime', mods: named(['Serration', 'Point Strike', 'Piercing Hit']), riven: riven(-90, ['damage', 'crit-chance']) }, { enemy: 'Heavy Gunner', level: 60, kills: 5 }),
  // No crit damage at all, and Puncture and Cold on the way: more crits mean less damage, down to none.
  runOf({ weapon: 'Tenora', mods: named(['Malignant Force', 'Primed Bane of Grineer', 'Point Strike', 'Primed Cryo Rounds']), riven: riven(-150, ['multishot', 'fire-rate']) }, { enemy: 'Lancer', level: 50, kills: 2 }),
  runOf({ weapon: 'Nikana Prime', mods: named(['Primed Pressure Point', 'True Steel', 'Auger Strike']), riven: riven(-99, ['damage', 'crit-chance']) }, { enemy: 'Corpus Tech', level: 40, kills: 3 }),
  runOf({ weapon: 'Paris Prime', mods: named(['Serration', 'Hunter Munitions', 'Point Strike']), riven: riven(-70, ['damage', 'crit-chance']) }, { enemy: 'Charger', level: 60, kills: 5 }),
  // Gas, whose cloud carries the crit of its procs, and Overguard, which is hit at the build's own crit.
  runOf({ weapon: 'Soma Prime', mods: named(['Serration', 'Hellfire', 'Infected Clip']) }, { enemy: 'Ancient Disruptor', level: 30, kills: 3 }, { critMultiplier: 0.3, statusChance: 1 }),
  runOf({ weapon: 'Strun Prime', mods: named(['Primed Point Blank', 'Flechette', 'Blunderbuss']) }, { enemy: 'Lancer', level: 80, kills: 3, overguard: 0.5 }, { critMultiplier: 0, critChance: 0.6 }),
  runOf({ weapon: 'Gorgon', mods: named(['Serration', 'Split Chamber']), hit: 'head' }, { enemy: 'Bombard', level: 40, kills: 10 }, { critMultiplier: 0.75, critChance: 1.4 }),
  // Never a crit: the ceiling is nearly the run itself, so a multiplier read as anything under 1x proves too much.
  runOf({ weapon: 'Boltor Prime', mods: [] }, { enemy: 'Charger', level: 30, kills: 3 }, { critMultiplier: 0.85, critChance: 0, statusChance: 0.02 }),
];

void test('the builds here crit for less than a plain hit, and kill', () => {
  for (const run of UNDER) {
    assert.ok(run.build.critMultiplier < 1, `${run.label}: ${String(run.build.critMultiplier)}`);
    assert.ok(run.seconds !== null && run.seconds > 0, run.label);
  }
});

void test('a run whose crits deal less than a plain hit has a least time, and it is not above its real seconds', () => {
  for (const run of UNDER) {
    const seconds = defined(run.seconds);
    const least = run.least(2 * seconds);
    assert.ok(least > 0, `${run.label}: nothing proven`);
    assert.ok(least <= seconds * (1 + 1e-9), `${run.label}: ${String(least)} s proven, and it takes ${String(seconds)}`);
  }
});

void test('such a run is never given up at a limit it fits, and keeps its score', () => {
  for (const run of UNDER) {
    const seconds = defined(run.seconds);
    for (const share of [1 + 1e-9, 1.02, 1.1, 1.5]) {
      const hit = run.at(share * seconds);
      assert.ok(!hit.gaveUp, `${run.label}: given up at ${String(share)} times its seconds`);
      assert.equal(hit.timeToKill, run.at(Infinity).timeToKill, run.label);
    }
  }
});

void test('such a run is given up before its first fight where its least time is past the limit', () => {
  // Crits that are rare or nearly 1x leave the ceiling close: these four are proven to take over half their seconds.
  const close = UNDER.filter((run) => run.least(2 * defined(run.seconds)) > 0.55 * defined(run.seconds));
  assert.deepEqual(close.map(({ input }) => input.weapon), ['Hek', 'Soma Prime', 'Gorgon', 'Boltor Prime']);
  for (const run of close) {
    const seconds = defined(run.seconds);
    assert.ok(run.at(0.5 * seconds).gaveUp, run.label);
    // The ceiling's hit and no step of a fight: the whole run is 87 to 1,022 reads of the enemy.
    assert.ok(run.workAt(0.5 * seconds) <= 3, `${run.label}: ${String(run.workAt(0.5 * seconds))}`);
  }
});

void test('nothing is said where 1x would be no ceiling: a bonus for not critting, a Gas proc only a crit causes, damage attenuation', () => {
  const input: Build = { weapon: 'Soma Prime', mods: named(['Serration']) };
  const target = { enemy: 'Bombard', level: 150, kills: 10 };
  assert.equal(runOf(input, target, { critMultiplier: 0.5 }).least(1), 1);
  assert.equal(runOf(input, target, { critMultiplier: 0.5, nonCritBonus: 1 }).least(1), 0);
  assert.equal(runOf(input, target, { critMultiplier: 0.5, forcedProcs: [{ type: 'gas', chance: 1, requiresCrit: true }] }).least(1), 0);
  const { build, scaled } = runOf(input, target, { critMultiplier: 0.5 });
  assert.equal(fewestRunSeconds(snapshot, build, scaled, { steadyStatus: true, kills: 10, input, limit: 1, attenuation: 'archon' }), 0);
});

void test('nothing is said of on-kill stacks on top of crits under 1x: with them a build that kills at first may never kill again', () => {
  // More status chance from the stacks, so more Puncture, so every hit a crit that deals nothing.
  const input: Build = { weapon: 'Prisma Obex', mods: named(['Fury', 'Galvanized Elementalist', 'Melee Vortex']), riven: riven(-150, ['crit-chance', 'fire-rate']) };
  const run = runOf(input, { enemy: 'Kuva Guardian', level: 139, kills: 10 });
  assert.ok(killsAtAnyStacks(snapshot, input, run.build, run.scaled), 'kills without its stacks');
  assert.equal(run.seconds, null, 'and not with them');
  assert.equal(run.least(1e4), 0);
  // Nor when the run starts with every stack.
  const full = runOf({ ...input, stackMode: 'max' }, { enemy: 'Kuva Guardian', level: 139, kills: 10 });
  assert.equal(full.seconds, null);
  assert.equal(full.least(1e4), 0);
  // Nor of a gun's room, which has a bound without the stacks (a swing never has one).
  const mission = missionOptions({ layouts: 1 });
  const most = (mods: string[]): number => {
    const gun: Build = { weapon: 'Soma Prime', mods: named(mods), riven: riven(-90, ['damage', 'crit-chance']) };
    const { build, scaled } = runOf(gun, { enemy: 'Bombard', level: 100, kills: 10 });
    assert.ok(build.critMultiplier < 1);
    return mostSteadyRoom(snapshot, build, scaled, { steadyStatus: true, kills: 10, input: gun, mission });
  };
  assert.ok(most(['Serration']) < Infinity);
  assert.equal(most(['Serration', 'Galvanized Chamber']), Infinity);
  // The same for stacks that lift the crits over 1x on the way.
  const lifted: Build = { weapon: 'Dark Split-Sword', mods: named(['Galvanized Steel']), riven: riven(-90, ['damage', 'crit-chance']) };
  assert.equal(runOf(lifted, { enemy: 'Bombard', level: 150, kills: 10 }).least(1), 0);
});

void test('a room of a build whose crits deal less than a plain hit has a bound, and scores under it', () => {
  const mission = missionOptions({ layouts: 1, pack: 6, packRadius: 2, move: 'off' });
  for (const run of UNDER.filter(({ input }) => input.weapon !== 'Nikana Prime')) {
    const options = { steadyStatus: true, kills: 10, input: run.input, mission };
    const room = defined(hitEnemy(snapshot, run.build, run.scaled, options).mission);
    const most = mostSteadyRoom(snapshot, run.build, run.scaled, options);
    assert.ok(most < Infinity, run.label);
    assert.ok(room.score > 0 && room.score <= most * (1 + 1e-6), `${run.label}: ${String(room.score)} over ${String(most)}`);
    assert.ok(!roomBelow(snapshot, run.input, run.build, { scaled: run.scaled, floor: room.score * (1 - 1e-6), kills: 10, mission }), run.label);
  }
});
