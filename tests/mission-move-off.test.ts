import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import type { Build } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { missionOptions } from '../src/engine/room.ts';
import { defined } from './builders.ts';

// #270: with `missionMove: off` (and with `auto` for a gun that stands) the mission numbers are those of main before movement existed.
// The values below were produced by main at b2ebec3 (Charger 60, 50 enemies, 3 s respawn, 8 layouts, kills 10) and are compared with assert.equal:
// they change only if the standing room's game logic changes. Mutation: any movement leaking into the standing loop (a position, an order, a falloff).
// The two steady pins were moved by #352 (the steady estimate's fixed time grid, Cold timeline and kill
// root), not by movement: the simulated pins, which #352 does not touch, still hold.
// #364 moved them again by float noise (Hek 4e-11, Braton 2e-16 relative): a later kill inside one magazine
// reuses the first fight, and the room now shares that shortcut with the hit.
const snapshot = loadSnapshot();
const exilus = { name: 'Vigilante Supplies', rank: 5 };
const hek: Build = { weapon: 'Hek', mods: ['Toxic Barrage', 'Shell Shock', 'Primed Chilling Grasp', 'Blaze', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', "Hell's Chamber", exilus] };
const braton: Build = { weapon: 'Braton Prime', mods: ['Hellfire', 'Cryo Rounds', 'Rifle Aptitude', 'Split Chamber', 'Continuous Misery'] };
const charger = scaleEnemy(snapshot, defined(findEnemy(snapshot, 'Charger').item), 60, {});

const room = (build: Build, move: 'auto' | 'on' | 'off', mode: object) =>
  defined(hitEnemy(snapshot, resolveBuild(snapshot, build), charger, { ...mode, input: build, kills: 10, mission: missionOptions({ move, count: 50, pack: 1 }) }).mission);
// pack 1: the evenly spread room these numbers were pinned in (before #378's packs).

const pinned: [string, Build, 'steady' | 'sim', number, number][] = [
  ['Hek steady', hek, 'steady', 71.7419151916283, 71.5],
  ['Hek simulated', hek, 'sim', 71.71502049497582, 71.5],
  ['Braton Prime steady', braton, 'steady', 12.247153711020072, 11.5],
  ['Braton Prime simulated', braton, 'sim', 12.149260734037615, 11.625],
];

for (const [label, build, mode, score, kills] of pinned) {
  void test(`${label}: missionMove off gives the numbers main gave`, { timeout: 120000 }, () => {
    const result = room(build, 'off', mode === 'steady' ? { steadyStatus: true } : { simulate: true });
    assert.equal(result.score, score);
    assert.equal(result.kills, kills);
    assert.deepEqual([result.moving, result.moved, result.travelSeconds, result.casts], [false, 0, 0, {}]);
  });
}

void test('auto with a gun that stands is the off result, field for field', { timeout: 120000 }, () => {
  for (const mode of [{ steadyStatus: true }, { simulate: true }]) {
    assert.deepEqual(room(braton, 'auto', mode), room(braton, 'off', mode));
    // `on` too: Braton Prime has unlimited reach and no falloff, so there is nowhere to walk.
    assert.deepEqual(room(braton, 'on', mode), room(braton, 'off', mode));
  }
});

void test('Hek with movement differs from standing (the premise of the pins above)', () => {
  assert.notEqual(room(hek, 'on', { steadyStatus: true }).score, room(hek, 'off', { steadyStatus: true }).score);
});
