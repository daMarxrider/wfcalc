import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import type { Build } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { movementOf, rangeOf, SHORT_REACH } from '../src/engine/room-fight.ts';
import { missionOptions, ROOM_PLAYER, runLayout } from '../src/engine/room.ts';
import type { FightCurve, MissionMove, MissionResult, RoomSetup } from '../src/engine/room.ts';
import { close, defined } from './builders.ts';

// #270 (part I of #261): the room with the player moving, from real weapons and frames. The hand-worked travel numbers are in the comments.

const snapshot = loadSnapshot();
const enemyAt = (name: string, level: number) => scaleEnemy(snapshot, defined(findEnemy(snapshot, name).item), level, {});
const skana = (frame?: string): Build => ({ weapon: 'Skana', mods: ['Pressure Point'], ...(frame ? { frame } : {}) });
const hek: Build = { weapon: 'Hek', mods: ['Toxic Barrage', 'Primed Chilling Grasp', 'Blaze', 'Scattered Justice', 'Primed Point Blank', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist'] };
const braton: Build = { weapon: 'Braton Prime', mods: ['Hellfire', 'Cryo Rounds', 'Rifle Aptitude', 'Split Chamber', 'Continuous Misery'] };

const movementFor = (build: Build, move: MissionMove) => movementOf({ options: missionOptions({ move }), build: resolveBuild(snapshot, build), snapshot });
const roomOf = (build: Build, move: MissionMove, level = 10): MissionResult => {
  const options = { steadyStatus: true, input: build, kills: 10, mission: missionOptions({ move }) };
  return defined(hitEnemy(snapshot, resolveBuild(snapshot, build), enemyAt('Crewman', level), options).mission);
};
const warningsOf = (build: Build, move: MissionMove): string[] =>
  hitEnemy(snapshot, resolveBuild(snapshot, build), enemyAt('Crewman', 40), { steadyStatus: true, input: build, kills: 10, mission: missionOptions({ move }) }).warnings;

/** One enemy, one kill takes 1 s, melee reach 2.5 m: the loop of the room with the real movement of a build. */
const fake = (seconds: number): FightCurve => ({ phase: 0, timeFor: (x) => x * seconds, dealtBy: (s) => s / seconds, spreadAt: () => [] });
const loopOf = (build: Build, spots: { x: number; y: number }[], respawn: number | null = null): MissionResult => {
  const { movement } = movementFor(build, 'on');
  const setup: RoomSetup = {
    options: missionOptions({ count: spots.length, respawn, layouts: 1, move: 'on' }), curves: [fake(1)], cycle: Infinity, reloadTime: 0, minSeconds: 0.01,
    falloff: () => 1, reach: rangeOf(resolveBuild(snapshot, build)).reach, radii: [], health: 100, spots, movement,
  };
  return runLayout(setup, 1);
};
const east = (metres: number) => ({ x: ROOM_PLAYER.x + metres, y: ROOM_PLAYER.y });

void test('auto moves with melee and short-reach weapons and stands with guns; on moves anything that has somewhere to go; off never moves', () => {
  // Skana: melee, reach 2.5 m. Hek: falloff starts at 10 m. Amprex reaches 18 m, Ignis Wraith 27 m (both inside SHORT_REACH 30 m). Braton Prime: unlimited reach,
  // no falloff: nothing to walk to, whatever the setting. Quanta: full damage to 50 m, past the threshold.
  // Mutations: auto moves everything or nothing; `on` ignored; `off` ignored; the reach threshold replaced by a melee-only test.
  assert.equal(SHORT_REACH, 30);
  const state = (build: Build, move: MissionMove) => movementFor(build, move).movement !== undefined;
  for (const [build, auto, on] of [
    [skana(), true, true], [hek, true, true], [{ weapon: 'Amprex', mods: ['Stormbringer'] }, true, true], [{ weapon: 'Ignis Wraith', mods: ['Serration'] }, true, true],
    [{ weapon: 'Quanta', mods: ['Serration'] }, false, true], [braton, false, false],
  ] as [Build, boolean, boolean][]) {
    assert.equal(state(build, 'auto'), auto, `${build.weapon} auto`);
    assert.equal(state(build, 'on'), on, `${build.weapon} on`);
    assert.equal(state(build, 'off'), false, `${build.weapon} off`);
  }
});

void test('the movement of a build reads the engage distance, the frame\'s sprint and its abilities', () => {
  // Skana engages at its 2.5 m reach. Excalibur: sprint 7.5 x 1.0, Slash Dash. Kullervo: sprint 7.5 x 1.1 = 8.25, Wrathful Advance. Hek engages at its 10 m falloff start.
  // Mutations: engage = 0, the sprint stat or the abilities not read.
  const excalibur = defined(movementFor(skana('Excalibur'), 'on').movement);
  assert.equal(excalibur.engage, 2.5);
  close(excalibur.stats.metersPerSecond, 7.5);
  assert.deepEqual(excalibur.abilities.map((ability) => ability.name), ['Slash Dash']);
  const kullervo = defined(movementFor(skana('Kullervo'), 'on').movement);
  close(kullervo.stats.metersPerSecond, 8.25);
  assert.deepEqual(kullervo.abilities.map((ability) => ability.name), ['Wrathful Advance']);
  assert.equal(defined(movementFor({ ...hek, frame: 'Volt' }, 'on').movement).engage, 10);
  assert.deepEqual(defined(movementFor({ ...hek, frame: 'Volt' }, 'on').movement).abilities, []);
});

void test('Excalibur locks Slash Dash onto a target 15 m away: the trip is 12.5 m at 75 m/s, one cast', () => {
  // Skana engages at 2.5 m, so 12.5 m remain, inside the 20 m lock (15 m to the enemy). The lock takes 12.5 / 75 = 0.166667 s (sprinting 12.5 m is 1.979 s).
  // Clear time 0.166667 + 1 s fight. Mutations: abilities not passed on (1.979 + 1), the lock range measured to the stop point, the cast not counted.
  const result = loopOf(skana('Excalibur'), [east(15)]);
  close(defined(result.clearTime), 12.5 / 75 + 1);
  assert.deepEqual(result.casts, { 'Slash Dash': 1 });
  close(result.travelSeconds, 12.5 / 75);
});

void test('Kullervo teleports 25 m, sprints one second, teleports again: a target 40 m away is reached in 1 s with two casts', () => {
  // Engage 2.5 m, 37.5 m to cover. Hop 25 m (0 s), sprint the 1 s cooldown (0.625 s run-up 2.34375 m + 0.375 s x 7.5 m/s... at Kullervo's 8.25 m/s the
  // distance is smaller than 12.5 m left), hop again to the stop point: the trip takes the 1 s cooldown. Casts 2, travel 1 s.
  // Mutations: one hop only (about 2 s), no cooldown (two hops at 0 s, which is not possible: 1 s), cooldowns not carried.
  const result = loopOf(skana('Kullervo'), [east(40)]);
  assert.deepEqual(result.casts, { 'Wrathful Advance': 2 });
  close(result.travelSeconds, 1);
  close(result.moved, 37.5);
  close(defined(result.clearTime), 2);
});

void test('without a frame the room walks at 7.5 m/s with no abilities, and says so; with a frame it does not warn', () => {
  // 12.5 m takes 0.625 + 10.15625 / 7.5 = 1.979167 s on foot. Mutations: no warning, a different default sprint, abilities of another frame.
  const bare = movementFor(skana(), 'on');
  assert.deepEqual(defined(bare.movement).abilities, []);
  close(defined(bare.movement).stats.metersPerSecond, 7.5);
  assert.equal(bare.warnings.length, 1);
  assert.match(bare.warnings[0], /no warframe/);
  close(defined(loopOf(skana(), [east(15)]).clearTime), 0.625 + (12.5 - 2.34375) / 7.5 + 1);
  assert.ok(warningsOf(skana(), 'on').some((warning) => warning.includes('no warframe')));
  assert.ok(!warningsOf(skana('Excalibur'), 'on').some((warning) => warning.includes('no warframe')));
  // Standing needs no frame, so no warning.
  assert.ok(!warningsOf(skana(), 'off').some((warning) => warning.includes('mission movement')));
  assert.ok(!warningsOf(braton, 'auto').some((warning) => warning.includes('mission movement')));
});

void test('melee gets kills once it moves: Skana in the room kills a few at the start standing and many moving', () => {
  // Standing in the centre with a 2.5 m reach almost no enemy is ever in reach. Measured (Crewman 10, 50 enemies, 3 s respawn, steady, bare Skana with Excalibur): 0 kills standing, 30.4 moving.
  // Mutation: movement left out of the hit (kills equal), or the reach ignored.
  const standing = roomOf(skana('Excalibur'), 'off');
  const moving = roomOf(skana('Excalibur'), 'on');
  assert.equal(standing.moving, false);
  assert.equal(moving.moving, true);
  assert.equal(standing.kills, 0);
  assert.ok(moving.kills > 20, `moving ${String(moving.kills)} kills against ${String(standing.kills)} standing`);
  assert.ok(moving.travelSeconds > 0 && moving.moved > 0);
  assert.ok((moving.casts['Slash Dash'] ?? 0) > 0);
});

void test('auto in the engine: a melee mission moves by default, a rifle mission does not', () => {
  assert.equal(roomOf(skana('Excalibur'), 'auto').moving, true);
  assert.equal(roomOf(braton, 'auto').moving, false);
  assert.equal(roomOf(braton, 'on').moving, false);
  // A gun that stands: auto is the standing room, number for number.
  assert.deepEqual(roomOf(braton, 'auto'), roomOf(braton, 'off'));
  assert.equal(roomOf(hek, 'auto').moving, true);
  assert.equal(roomOf(hek, 'off').moving, false);
  assert.deepEqual(roomOf(skana('Excalibur'), 'auto'), roomOf(skana('Excalibur'), 'on'));
});

void test('a faster frame kills more in the same room', () => {
  // Gauss sprints 7.5 x 1.4 = 10.5 m/s at 20 m/s^2, Excalibur 7.5 m/s with a dash: compared on Skana with no abilities (Volt 1.0 sprint vs Gauss).
  // Mutation: the frame's sprint ignored.
  const slow = roomOf(skana('Volt'), 'on');
  const fast = roomOf(skana('Gauss'), 'on');
  assert.ok(fast.kills > slow.kills, `Gauss ${String(fast.kills)} vs Volt ${String(slow.kills)}`);
  assert.ok(fast.moved >= slow.moved);
});
