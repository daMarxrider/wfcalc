import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import type { Build } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { missionOptions, ROOM_PLAYER, runLayout } from '../src/engine/room.ts';
import type { RoomSetup, Spot } from '../src/engine/room.ts';
import type { Snapshot } from '../src/types.ts';
import { defined } from './builders.ts';

// #265 (part D of #261): the reach the weapon data gives the room. The room loop's own reach rule is tested in room.test.ts with
// fake curves; here the reach comes from the real snapshot through a real hit. Each test names its mutation.

const snapshot = loadSnapshot();
const crewman = scaleEnemy(snapshot, defined(findEnemy(snapshot, 'Crewman').item), 40, {});
const ignis: Build = { weapon: 'Ignis Wraith', mods: ['Serration', 'Malignant Force'] };
const skana: Build = { weapon: 'Skana', mods: [] };
const hek: Build = { weapon: 'Hek', mods: [] };

/** The snapshot with the weapon's ranges taken off its modes (what the data was before this part). */
function withoutRange(name: string): Snapshot {
  const weapon = snapshot.weapons[name];
  return { ...snapshot, weapons: { ...snapshot.weapons, [name]: { ...weapon, modes: weapon.modes.map((mode) => ({ ...mode, range: undefined })) } } };
}

/** The setup the room of a hit is priced from. */
function setupOf(data: Snapshot, build: Build): { setup: RoomSetup; warnings: string[] } {
  let made = null as RoomSetup | null;
  const hit = hitEnemy(data, resolveBuild(data, build), crewman, { mission: missionOptions({ layouts: 1, move: 'off' }), missionHook: { setup: (setup) => { made = setup; } } });
  return { setup: defined(made), warnings: hit.warnings };
}

const east = (distance: number): Spot => ({ x: ROOM_PLAYER.x + distance, y: ROOM_PLAYER.y });
/** The same room with two hand-placed enemies at 20 m and 40 m and no respawn. */
const twoEnemies = (setup: RoomSetup): RoomSetup => ({ ...setup, options: missionOptions({ count: 2, respawn: null, layouts: 1, move: 'off' }), spots: [east(20), east(40)] });

void test('the reach of the weapon data reaches the room: Ignis Wraith 27 m, Skana 2.5 m, Hek none', () => {
  // Mutation: rangeOf ignores mode.range, or reads it from the wrong mode.
  assert.equal(setupOf(snapshot, ignis).setup.reach, 27);
  assert.equal(setupOf(snapshot, skana).setup.reach, 2.5);
  assert.equal(setupOf(snapshot, hek).setup.reach, Infinity);
});

void test('Ignis Wraith with enemies at 20 m and 40 m kills the near one and leaves the far one out of reach', () => {
  // Mutation: reach ignored by the room (both die), or the far enemy not counted as out of reach.
  const run = runLayout(twoEnemies(setupOf(snapshot, ignis).setup), 1);
  assert.equal(run.kills, 1);
  assert.equal(run.outOfReach, 1);
  assert.equal(run.cleared, false);
  assert.equal(run.clearTime, null);
});

void test('the same two enemies both die when the data has no range (the test copy of the weapon)', () => {
  // Mutation: the range removed from the mode is still found (a default of 27 somewhere).
  const run = runLayout(twoEnemies(setupOf(withoutRange('Ignis Wraith'), ignis).setup), 1);
  assert.equal(run.kills, 2);
  assert.equal(run.outOfReach, 0);
  assert.equal(run.cleared, true);
});

void test('a melee weapon standing in the room reaches only the enemies within its MeleeRange', () => {
  // Skana 2.5 m: an enemy at 2 m dies, one at 3 m does not. Mutation: the melee range read as a radius of 5, or not read.
  const { setup } = setupOf(snapshot, skana);
  const run = runLayout({ ...setup, options: missionOptions({ count: 2, respawn: null, layouts: 1, move: 'off' }), spots: [east(2), east(3)] }, 1);
  assert.equal(run.kills, 1);
  assert.equal(run.outOfReach, 1);
});

void test('the "reach is not modelled" warning goes away for a weapon with a range and stays for one without', () => {
  // Mutation: the warning dropped (the stripped Skana and its slam fail), or always given (Skana's swing fails).
  const says = (warnings: string[]): boolean => warnings.some((warning) => warning.startsWith('reach is not modelled'));
  assert.equal(says(setupOf(snapshot, ignis).warnings), false);
  assert.equal(says(setupOf(snapshot, skana).warnings), false);
  assert.equal(says(setupOf(withoutRange('Skana'), skana).warnings), true);
  // A beam without a range is unlimited too and says so: the weapon's trigger is Held (a mode's `trigger` holds the shot type, never Held).
  // Mutation: the Held test back on mode.trigger, or deleted.
  assert.equal(says(setupOf(withoutRange('Ignis Wraith'), ignis).warnings), true);
  assert.equal(says(setupOf(snapshot, { weapon: 'Verglas', mods: [] }).warnings), true);
  assert.equal(says(setupOf(snapshot, { weapon: 'Basmu', mods: [], mode: 'Held' }).warnings), true);
  assert.equal(says(setupOf(snapshot, hek).warnings), false);
  assert.equal(says(setupOf(snapshot, { ...skana, mode: 'Slam Attack' }).warnings), true);
});

void test('a range changes nothing outside the mission: the plain and the simulated hit are the same with and without it', () => {
  // The reach is read only for the mission (rangeOf). Mutation: any other part of the engine starts to read mode.range.
  const stripped = withoutRange('Ignis Wraith');
  for (const options of [{}, { steadyStatus: true, kills: 5 }, { simulate: true }, { targets: 5 }]) {
    const withRange = hitEnemy(snapshot, resolveBuild(snapshot, ignis), crewman, { ...options, input: ignis });
    const without = hitEnemy(stripped, resolveBuild(stripped, ignis), crewman, { ...options, input: ignis });
    assert.deepEqual(withRange, without, JSON.stringify(options));
  }
});
