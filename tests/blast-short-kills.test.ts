import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { blastPendingOf, GROUP_SIZE, hitEnemy } from '../src/engine/damage.ts';
import { pullsBy, sustainedPulls } from '../src/engine/dot.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { simulateKill, type SimulationResult } from '../src/engine/simulate.ts';
import { close, defined } from './builders.ts';

const snapshot = loadSnapshot();
const scaledAt = (enemy: string, level: number) => scaleEnemy(snapshot, defined(findEnemy(snapshot, enemy).item), level, {});

// #244: each kill is one whole projectile, and a killing blow with at least one Blast proc sets off the full explosion
// (wiki, Blast Damage, Notes: "Killing blows that inflict at least 1 Blast proc will still activate the full 5 meter, 300%
// damage explosion, even if the enemy had no blast stacks on them before the killing blow"). The simulation fires fractions of
// a shot: a kill that straddles a reload had only the fraction of a shot's procs, and the reload had emptied the fuse.
// Ogris with enough damage to kill in under one rocket, against an Elite Lancer.
const ogris = resolveBuild(snapshot, { weapon: 'Ogris', mods: ['Blaze', 'Chilling Reload', 'Rifle Elementalist', 'Vile Acceleration', 'Hellfire', 'Cryo Rounds', 'Serration', 'Split Chamber', 'Point Strike', 'Vital Sense'] });

/** A run of kills, each started from the trigger state the last left, like the group objective's. */
function killRun(kills: number): SimulationResult[] {
  const on = scaledAt('Elite Lancer', 40);
  const results: SimulationResult[] = [];
  let trigger: SimulationResult['trigger'] | undefined;
  for (let i = 0; i < kills; i++) {
    const result = simulateKill(snapshot, ogris, on, { factionMultiplier: 1, debuffs: {}, trigger });
    results.push(result);
    trigger = result.trigger;
  }
  return results;
}

void test('every kill of a run spreads the same explosion, also the one that straddles a reload (#244)', () => {
  const run = killRun(10);
  const spread = run.map((result) => result.spreadDamage);
  const seconds = run.map((result) => defined(result.timeToKill));
  // The build kills in under a rocket, so the magazine runs out inside the run: one kill waits through the reload.
  assert.ok(run.every((result) => result.shots < 1), 'each kill takes less than a rocket');
  assert.ok(Math.max(...seconds) > 4 * Math.min(...seconds), 'a kill straddles a reload');
  // 0.707 vs 0.563 of the health before the fix (0.80); the floor makes the kills identical.
  assert.ok(Math.min(...spread) > 0.95 * Math.max(...spread), `spread per kill ${spread.map((value) => value.toFixed(0)).join(', ')}`);
});

// #245: blastPendingOf counted a whole fuse of procs even when the kill was shorter, and jumped where the mean stack count
// crossed 10. A fast, light weapon for the short kills (a trigger's procs are a small part of a fuse, so the kill time limits
// the pending stacks), Hek for the crossing.
const braton = resolveBuild(snapshot, { weapon: 'Braton Prime', mods: ['Hellfire', 'Cryo Rounds', 'Rifle Aptitude', 'Split Chamber'] });
const bratonDot = hitEnemy(snapshot, braton, scaledAt('Bombard', 100), { targets: GROUP_SIZE, steadyStatus: true }).dot;
const blastEntry = defined(bratonDot.find((entry) => entry.type === 'blast'));
/** The Blast procs of one whole trigger pull, and the rate they pile up at while the magazine fires. */
const procsPerPull = blastEntry.procsPerSecond / sustainedPulls(braton);
const firingRate = blastEntry.procsPerSecond * Math.max(1, braton.fireRate / sustainedPulls(braton));
/** The fuse in seconds that holds `stacks` stacks while the magazine fires, and the Status Duration bonus that gives it. */
const fuseOf = (stacks: number): number => stacks / firingRate;
const pendingBraton = (stacks: number, seconds: number): number => blastPendingOf({ ...braton, statusDurationBonus: fuseOf(stacks) / 1.5 - 1 }, bratonDot, seconds);

void test('a kill shorter than the fuse only has the Blast procs its own seconds fired (#245)', () => {
  // A fuse of 4 stacks (under 10, so no burst): a kill of a quarter of it fired a quarter of the stacks, not all four.
  assert.ok(procsPerPull < 1, `a pull's procs: ${procsPerPull.toFixed(2)}`);
  const ratio = pendingBraton(4, fuseOf(4) / 4) / pendingBraton(4, 5);
  assert.ok(Math.abs(ratio - 0.25) < 0.02, `short/full ${ratio.toFixed(3)}, expected 0.25`);
});

void test('a kill shorter than a pull still carries the whole pull\'s Blast procs (#244)', () => {
  // A killing blow with one Blast proc sets off the full explosion: the pull's procs, however little of it the kill needed.
  const whole = pendingBraton(4, 1e-6);
  close(whole, 10 * blastEntry.damagePerProc * procsPerPull, 1e-6);
  assert.equal(pendingBraton(4, 2e-6), whole);
});

void test('a kill longer than the fuse is not cut (#245)', () => {
  // A fuse of 1 stack is out of reach of a 10-stack burst, so only the window counts, however long the kill.
  // Both kills end inside the first magazine, so the last fuse fired the same pulls.
  assert.ok(Math.abs(pendingBraton(1, fuseOf(1) * 2) / pendingBraton(1, fuseOf(1) * 3) - 1) < 1e-4);
});

const ogrisDot = hitEnemy(snapshot, ogris, scaledAt('Bombard', 100), { targets: GROUP_SIZE, steadyStatus: true }).dot;

void test('a reload inside the last fuse leaves fewer pending stacks than fire through the whole fuse would (#245)', () => {
  // Ogris: a kill 0.3 s into the reload fired nothing in the last 0.3 s of its 1.5 s fuse.
  const entry = defined(ogrisDot.find((dotEntry) => dotEntry.type === 'blast'));
  const fireTime = ogris.magazineSize / ogris.ammo.cost / ogris.fireRate;
  const seconds = fireTime + 0.3;
  const share = pullsBy(ogris, seconds) / (seconds * sustainedPulls(ogris));
  const rate = entry.procsPerSecond * Math.max(1, ogris.fireRate / sustainedPulls(ogris));
  const continuous = 10 * entry.damagePerProc * rate * 1.5;
  const allProcs = 10 * entry.damagePerProc * entry.procsPerSecond * share * seconds;
  const pending = blastPendingOf(ogris, ogrisDot, seconds, share);
  assert.ok(seconds > 1.5 && pullsBy(ogris, seconds - 1.5) < pullsBy(ogris, seconds), 'fired inside the fuse');
  assert.ok(pending < 0.9 * continuous, `${pending.toFixed(0)} vs ${continuous.toFixed(0)} at the firing rate`);
  assert.ok(pending <= allProcs * (1 + 1e-9), `${pending.toFixed(0)} vs the kill's ${allProcs.toFixed(0)}`);
});

// The kill step's own procs never reach `advance`: at a coarse step a Blast kill lost them (main: 43.4 vs 51.9 at 0.05 s).
void test('the killing step\'s Blast procs count in the spread, at a coarse step as at a fine one (#244)', () => {
  const perShot = (step: number): number => {
    const result = simulateKill(snapshot, braton, scaledAt('Elite Lancer', 10), { factionMultiplier: 1, debuffs: {}, step });
    return result.spreadDamage / result.shots;
  };
  assert.ok(Math.abs(perShot(0.05) / perShot(0.001) - 1) < 0.01, `${perShot(0.05).toFixed(2)} vs ${perShot(0.001).toFixed(2)}`);
});

const exilus = { name: 'Vigilante Supplies', rank: 5 };
const hek = resolveBuild(snapshot, { weapon: 'Hek', mods: ['Toxic Barrage', 'Shell Shock', 'Primed Chilling Grasp', 'Blaze', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', "Hell's Chamber", exilus] });
const hekDot = hitEnemy(snapshot, hek, scaledAt('Bombard', 100), { targets: GROUP_SIZE, steadyStatus: true }).dot;

void test('the pending Blast moves smoothly where the stacks in the fuse cross 10 (#245)', () => {
  // Sweep Status Duration through the threshold (Hek's mean is 11.4 stacks at +0%): no step above a few percent.
  const seconds = 3;
  const pending = (bonus: number): number => blastPendingOf({ ...hek, statusDurationBonus: bonus }, hekDot, seconds);
  let worst = 0;
  let last = pending(-0.5);
  for (let bonus = -0.49; bonus <= 1.5; bonus += 0.01) {
    const next = pending(bonus);
    assert.ok(next >= last * (1 - 1e-9), `falls at +${(bonus * 100).toFixed(0)}% Status Duration`);
    worst = Math.max(worst, last > 0 ? next / last - 1 : 0);
    last = next;
  }
  assert.ok(worst < 0.1, `largest step ${(worst * 100).toFixed(1)}%`);
});
