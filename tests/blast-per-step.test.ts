import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { GROUP_SIZE, hitEnemy } from '../src/engine/damage.ts';
import { armorDamageReduction, scaleEnemy } from '../src/engine/enemy.ts';
import { simulateKill } from '../src/engine/simulate.ts';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();
const scaledAt = (enemy: string, level: number) => scaleEnemy(snapshot, defined(findEnemy(snapshot, enemy).item), level, {});
const exilus = { name: 'Vigilante Supplies', rank: 5 };

// #249: Blast priced step by step in the steady estimate; two simulation checks from the #248 and #251 reviews.

void test('the 10-stack burst of advanceBlast goes through the neighbours\' armour (#248 review)', () => {
  // Braton Prime with Continuous Misery stacks 10 Blast in the fuse, so the burst branch of advanceBlast carries the spread.
  const braton = resolveBuild(snapshot, { weapon: 'Braton Prime', mods: ['Hellfire', 'Cryo Rounds', 'Rifle Aptitude', 'Split Chamber', 'Continuous Misery'] });
  const bombard = scaledAt('Bombard', 100);
  const perShot = (on: typeof bombard): number => {
    const result = simulateKill(snapshot, braton, on, { factionMultiplier: 1, debuffs: {}, step: 0.01 });
    return result.spreadDamage / result.shots;
  };
  const ratio = perShot(bombard) / perShot({ ...bombard, armor: 0 });
  const expected = 1 - armorDamageReduction(bombard.armor);
  // Measured 0.098 against 0.100 (the strip over the fight). Without the armour factor in advanceBlast the ratio is 0.975.
  assert.ok(expected < 0.2, `Bombard 100's armour leaves ${expected.toFixed(3)} of the damage`);
  assert.ok(Math.abs(ratio - expected) < 0.01, `burst ratio ${ratio.toFixed(3)}, expected ${expected.toFixed(3)}`);
});

void test('a shotgun that kills in under one shell spreads one pull\'s Blast procs, not more (#251 review)', () => {
  // One step ends the kill with 0.76 of a shell fired, so the whole-pull floor applies. The spread is linear in the procs
  // of a pull: with the killing step's procs also counted as an immediate burst, a build at 10+ procs per pull took up to 64% more.
  const mods = ['Primed Chilling Grasp', 'Blaze', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', "Hell's Chamber", 'Primed Point Blank', exilus];
  const base = resolveBuild(snapshot, { weapon: 'Hek', mods });
  const target = { ...scaledAt('Bombard', 1), armor: 0 };
  target.health *= 100;
  const spread = (statusChance: number): { spread: number; shots: number } => {
    const result = simulateKill(snapshot, { ...base, statusChance }, target, { factionMultiplier: 1, debuffs: {}, step: 0.35 });
    return { spread: result.spreadDamage, shots: result.shots };
  };
  const few = spread(base.statusChance);
  const many = spread(base.statusChance * 8);
  assert.ok(few.shots < 1 && many.shots < 1, `a kill in under one shell: ${few.shots.toFixed(2)}, ${many.shots.toFixed(2)}`);
  // 8 times the status chance, 8 times the procs of a pull, 8 times the explosion.
  assert.ok(Math.abs(many.spread / few.spread - 8) < 1e-6, `${(many.spread / few.spread).toFixed(4)} times, expected 8`);
});

// Hek with Blast against Bombard: the simulated/estimate group clear dipped to 0.91, 0.87, 0.82 at levels 160, 170, 180 when
// the estimate priced the whole fight's bursts at its midpoint state (#249 item 2).
const hekBlast = { weapon: 'Hek', mods: ['Toxic Barrage', 'Shell Shock', 'Primed Chilling Grasp', 'Blaze', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', "Hell's Chamber", exilus] };

void test('the steady group clear of a Blast build follows the simulation through Bombard levels 160-180 (#249)', () => {
  const resolved = resolveBuild(snapshot, hekBlast);
  for (const level of [160, 170, 180]) {
    const on = scaledAt('Bombard', level);
    const options = { targets: GROUP_SIZE, kills: 10 };
    const steady = defined(hitEnemy(snapshot, resolved, on, { ...options, steadyStatus: true }).groupTimeToKill);
    const simulated = defined(hitEnemy(snapshot, resolved, on, { ...options, simulate: true, input: hekBlast }).groupTimeToKill);
    const ratio = simulated / steady;
    assert.ok(ratio > 0.94 && ratio < 1.08, `Bombard ${String(level)}: simulated/steady ${ratio.toFixed(3)}`);
  }
});
