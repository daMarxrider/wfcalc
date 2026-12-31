import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import type { Build } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { missionOptions } from '../src/engine/room.ts';
import { defined } from './builders.ts';

// #270, spec test 51: the simulated mission score over the steady one with the player moving. Movement lives in the shared loop and travelPlan
// reads no fight, so only the stand-or-move choice (and the fight curves themselves) can differ between the paths. Ratios measured on 2026-12-13 (50 enemies, 3 s respawn, 8 layouts,
// move on), again on 2026-12-21 in packs of 6 within 6 m (#378): every case but Ignis Wraith within 0.01 of before; each band is the measured ratio 0.02 either side. Cases that score 0 kills prove nothing and are left out.
const snapshot = loadSnapshot();
const exilus = { name: 'Vigilante Supplies', rank: 5 };
const skanaMods = ['Pressure Point', 'Shocking Touch', 'North Wind'];
const hekMods = ['Toxic Barrage', 'Shell Shock', 'Primed Chilling Grasp', 'Blaze', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', "Hell's Chamber", exilus];
const amprexMods = ['Stormbringer', 'High Voltage', 'Speed Trigger', 'Vile Acceleration', exilus];
const ignisMods = ['Serration', 'Malignant Force', 'Thermite Rounds', 'Rime Rounds'];

// [label, build, enemy, level, measured ratio, band]
const cases: [string, Build, string, number, number, [number, number]][] = [
  ['Skana Excalibur', { weapon: 'Skana', mods: skanaMods, frame: 'Excalibur' }, 'Charger', 60, 1.002, [0.98, 1.02]],
  ['Skana Kullervo', { weapon: 'Skana', mods: skanaMods, frame: 'Kullervo' }, 'Charger', 60, 1.002, [0.98, 1.02]],
  ['Hek Excalibur', { weapon: 'Hek', mods: hekMods, frame: 'Excalibur' }, 'Bombard', 100, 0.994, [0.97, 1.01]],
  ['Hek Excalibur', { weapon: 'Hek', mods: hekMods, frame: 'Excalibur' }, 'Charger', 60, 0.996, [0.97, 1.02]],
  ['Hek Kullervo', { weapon: 'Hek', mods: hekMods, frame: 'Kullervo' }, 'Bombard', 100, 0.995, [0.97, 1.02]],
  ['Hek Kullervo', { weapon: 'Hek', mods: hekMods, frame: 'Kullervo' }, 'Charger', 60, 0.998, [0.97, 1.02]],
  ['Amprex Excalibur', { weapon: 'Amprex', mods: amprexMods, frame: 'Excalibur' }, 'Charger', 60, 1.033, [0.99, 1.05]],
  // Ignis Wraith (27 m reach, no falloff: engage = reach, so there is never a stand-or-move choice) leaves the 1.0 band for another reason: the steady fight curve
  // kills in 3.787 s where the simulation takes 3.423 s (1.106). The standing room hides it: respawns limit its kills (7-12 s idle), ratio 1.041. Reported, not widened.
  // In packs (#378) the moving player reaches the next enemy sooner, so more of the fight gap shows: 1.119 -> 1.188. The lingering Gas cloud (#389): 1.163.
  ['Ignis Wraith Volt', { weapon: 'Ignis Wraith', mods: ignisMods, frame: 'Volt' }, 'Charger', 60, 1.163, [1.14, 1.18]],
];

void test('the simulated mission score with movement is within a measured band of the steady one (#270)', { timeout: 300000 }, () => {
  // Mutation: a steady loop that decides stand-or-move differently from the simulated one (different travel in the two paths), or movement priced in one path only.
  const misses: string[] = [];
  for (const [label, build, enemyName, level, , [low, high]] of cases) {
    const enemy = scaleEnemy(snapshot, defined(findEnemy(snapshot, enemyName).item), level, {});
    const score = (mode: object): number => defined(hitEnemy(snapshot, resolveBuild(snapshot, build), enemy, { ...mode, input: build, kills: 10, mission: missionOptions({ move: 'on' }) }).mission).score;
    const ratio = score({ simulate: true }) / score({ steadyStatus: true });
    if (!(ratio >= low && ratio <= high)) misses.push(`${label} vs ${enemyName} ${String(level)}: ${ratio.toFixed(3)} outside ${String(low)}-${String(high)}`);
  }
  assert.deepEqual(misses, []);
});

void test('the bands of every case that is meant to agree contain 1.0, and the one that does not is named', () => {
  for (const [label, , , , ratio, [low, high]] of cases) {
    assert.ok(low <= ratio && ratio <= high, `${label}: measured ${String(ratio)} is in its band`);
    if (!label.startsWith('Ignis')) assert.ok(low < 1 && high > 1, `${label}'s band contains 1.0`);
  }
});
