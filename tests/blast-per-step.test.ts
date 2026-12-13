import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { beamShare, blastFightOf, blastStretchOf, blendBlast, fightBlast, GROUP_SIZE, hitEnemy } from '../src/engine/damage.ts';
import { pullsBy, sustainedPulls } from '../src/engine/dot.ts';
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

const hekBlast = { weapon: 'Hek', mods: ['Toxic Barrage', 'Shell Shock', 'Primed Chilling Grasp', 'Blaze', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', "Hell's Chamber", exilus] };
const bratonBlast = { weapon: 'Braton Prime', mods: ['Hellfire', 'Cryo Rounds', 'Rifle Aptitude', 'Split Chamber'] };
const amprexBlast = { weapon: 'Amprex', mods: ['Hellfire', 'Cryo Rounds', 'Rifle Aptitude', 'Speed Trigger', 'Vile Acceleration', 'Serration', exilus] };
const options = { targets: GROUP_SIZE, steadyStatus: true };

/** Simulated over steady group clear time, ten kills. */
const agreement = (build: typeof hekBlast, enemy: string, level: number): number => {
  const resolved = resolveBuild(snapshot, build);
  const on = scaledAt(enemy, level);
  const steady = defined(hitEnemy(snapshot, resolved, on, { ...options, kills: 10 }).groupTimeToKill);
  const simulated = defined(hitEnemy(snapshot, resolved, on, { targets: GROUP_SIZE, kills: 10, simulate: true, input: build }).groupTimeToKill);
  return simulated / steady;
};
/** Every case out of its band, so one failure does not hide the others. */
const outside = (cases: [typeof hekBlast, string, number][], low: number, high: number): string[] => cases
  .map(([build, enemy, level]) => ({ name: `${build.weapon} vs ${enemy} ${String(level)}`, ratio: agreement(build, enemy, level) }))
  .filter(({ ratio }) => !(ratio > low && ratio < high))
  .map(({ name, ratio }) => `${name}: simulated/steady ${ratio.toFixed(3)}`);

// Main measured Hek Blast vs Bombard at 0.927, 0.917, 0.908 for levels 160, 170, 180 (0.87-0.94 over levels 100-250), where the
// estimate priced the whole fight's bursts at its midpoint state (#249 item 2).
void test('the steady group clear of a Blast build follows the simulation (#249)', () => {
  const cases: [typeof hekBlast, string, number][] = [160, 170, 180].map((level) => [hekBlast, 'Bombard', level]);
  assert.deepEqual(outside(cases, 0.94, 1.08), []);
});

void test('the steady group clear of a Blast build follows the simulation from Bombard 100 to 150, where the pending stacks burst at the kill\'s state (#249)', () => {
  // Pending stacks priced at a mid-fight state instead of the kill's: 0.933, 0.946, 0.940 (now 0.987-1.010).
  const cases: [typeof hekBlast, string, number][] = [100, 120, 150].map((level) => [hekBlast, 'Bombard', level]);
  assert.deepEqual(outside(cases, 0.96, 1.08), []);
});

void test('a Blast build with reloads inside the fuse follows the simulation: pending stacks are the pulls fired (#249)', () => {
  // Step-averaged firing put the fuse's stacks at the sustained mean through the reload: Braton Prime vs Corpus Tech 100 0.913, Crewman 150 0.953.
  const cases: [typeof hekBlast, string, number][] = [['Corpus Tech', 100], ['Bombard', 100], ['Charger', 120], ['Crewman', 150]].map(([enemy, level]) => [bratonBlast, enemy as string, level as number]);
  assert.deepEqual(outside(cases, 0.94, 1.15), []);
});

void test('the fuse\'s pending stacks are the procs of the pulls fired in its last 1.5 s (#249)', () => {
  const resolved = resolveBuild(snapshot, bratonBlast);
  const fight = defined(fightBlast(snapshot, resolved, scaledAt('Corpus Tech', 100), options));
  const entry = defined(hitEnemy(snapshot, resolved, scaledAt('Corpus Tech', 100), options).dot.find((dot) => dot.type === 'blast'));
  const fuse = 1.5 * (1 + resolved.statusDurationBonus);
  const pulls = pullsBy(resolved, fight.seconds) - pullsBy(resolved, fight.seconds - fuse);
  const expected = (entry.procsPerSecond / sustainedPulls(resolved)) * Math.max(1, pulls);
  // The kill straddles a reload: the sustained mean over the fuse would be 20% or more off.
  assert.ok(pulls < fuse * sustainedPulls(resolved) * 0.8, `${pulls.toFixed(2)} pulls in the fuse against ${(fuse * sustainedPulls(resolved)).toFixed(2)} at the sustained rate`);
  assert.ok(Math.abs(fight.blast.stacks / expected - 1) < 1e-6, `${fight.blast.stacks.toFixed(3)} vs ${expected.toFixed(3)}`);
});

void test('every Blast proc bursts at the armour and Viral of the step that fired it (#249)', () => {
  // Bombard 250's armour strips over the fight: a proc is worth 3.8 times as much at the end as at the start. The reference
  // is the sum over 400 fine steps of procs x burst at each step's own midpoint state.
  const resolved = resolveBuild(snapshot, hekBlast);
  const on = scaledAt('Bombard', 250);
  const fight = defined(fightBlast(snapshot, resolved, on, options));
  let reference = 0;
  let first = 0;
  let last = 0;
  const steps = 400;
  for (let i = 0; i < steps; i++) {
    const [from, to] = [(fight.seconds * i) / steps, (fight.seconds * (i + 1)) / steps];
    const firing = (pullsBy(resolved, to) - pullsBy(resolved, from)) / ((to - from) * sustainedPulls(resolved));
    const entry = defined(hitEnemy(snapshot, resolved, on, { ...options, at: (from + to) / 2, firing }).dot.find((dot) => dot.type === 'blast'));
    reference += 10 * entry.damagePerProc * entry.procsPerSecond * firing * (to - from);
    if (i === 0) first = entry.damagePerProc;
    if (i === steps - 1) last = entry.damagePerProc;
  }
  assert.ok(last / first > 3, `a proc is worth ${(last / first).toFixed(1)} times as much at the end`);
  assert.ok(Math.abs(fight.blast.bursting / reference - 1) < 0.01, `${fight.blast.bursting.toFixed(0)} vs ${reference.toFixed(0)}`);
});

void test('the pending Blast stacks burst through the state of the kill step, not the fight\'s middle (#249)', () => {
  // Bombard 150: a proc is worth 1.8 times as much at the kill as halfway through (the armour strips over the fight).
  const resolved = resolveBuild(snapshot, hekBlast);
  const on = scaledAt('Bombard', 150);
  const fight = defined(fightBlast(snapshot, resolved, on, options));
  const perProc = fight.blast.pending / fight.blast.stacks;
  const atKill = 10 * defined(hitEnemy(snapshot, resolved, on, { ...options, at: fight.seconds - 0.05, firing: 1 }).dot.find((dot) => dot.type === 'blast')).damagePerProc;
  const atMiddle = 10 * defined(hitEnemy(snapshot, resolved, on, { ...options, at: fight.seconds / 2, firing: 1 }).dot.find((dot) => dot.type === 'blast')).damagePerProc;
  assert.ok(atKill / atMiddle > 1.5, `kill ${atKill.toFixed(0)} vs middle ${atMiddle.toFixed(0)} per proc`);
  assert.ok(Math.abs(perProc / atKill - 1) < 0.1, `pending burst per proc ${perProc.toFixed(0)}, the kill's state ${atKill.toFixed(0)}`);
});

void test('a beam\'s ramp share scales the Blast burst, not its procs, as the simulation does (#249)', () => {
  // Pure: a step at half the trigger rate and 40% of full beam damage.
  const stretch = blastStretchOf({ procsPerSecond: 6, damagePerProc: 100 }, 0.5, 0.4, 3);
  assert.deepEqual(stretch, { procs: 3, burst: 400, perPull: 2 });
  // Amprex vs Crewman 50: the fight is short, so the ramp is a large share of it. Reference: each fine step's procs x burst x the ramp's share there.
  const resolved = resolveBuild(snapshot, amprexBlast);
  const on = scaledAt('Crewman', 50);
  const fight = defined(fightBlast(snapshot, resolved, on, options));
  let reference = 0;
  const steps = 400;
  for (let i = 0; i < steps; i++) {
    const [from, to] = [(fight.seconds * i) / steps, (fight.seconds * (i + 1)) / steps];
    const firing = (pullsBy(resolved, to) - pullsBy(resolved, from)) / ((to - from) * sustainedPulls(resolved));
    const entry = defined(hitEnemy(snapshot, resolved, on, { ...options, at: (from + to) / 2, firing, beam: beamShare(resolved, from, to) }).dot.find((dot) => dot.type === 'blast'));
    reference += 10 * entry.damagePerProc * entry.procsPerSecond * firing * beamShare(resolved, from, to) * (to - from);
  }
  assert.ok(beamShare(resolved, 0, fight.seconds) < 0.95, 'the ramp matters in this fight');
  assert.ok(Math.abs(fight.blast.bursting / reference - 1) < 0.02, `${fight.blast.bursting.toFixed(0)} vs ${reference.toFixed(0)}`);
  assert.deepEqual(outside([[amprexBlast, 'Crewman', 80]], 0.9, 1.1), []);
});

void test('blastFightOf prices each stretch at its own burst and the pending stacks at the kill\'s (#249)', () => {
  const stretches = [{ from: 0, to: 1, procs: 2, burst: 100 }, { from: 1, to: 2, procs: 4, burst: 300 }, { from: 2, to: 3, procs: 9, burst: 999 }];
  // The kill at 2 s: the stretch after it does not count.
  const whole = blastFightOf(stretches, 2, { perPull: 1.5, pulls: 3, killBurst: 500 });
  assert.deepEqual(whole, { stacks: 4.5, pending: 2250, bursting: 2 * 100 + 4 * 300 });
  // Under one pull fired: the whole pull's procs.
  assert.deepEqual(blastFightOf(stretches, 2, { perPull: 1.5, pulls: 0.2, killBurst: 500 }).stacks, 1.5);
  // A kill part way through a stretch counts that part.
  assert.equal(blastFightOf(stretches, 1.5, { perPull: 1, pulls: 1, killBurst: 1 }).bursting, 200 + 0.5 * 4 * 300);
});

void test('the Blast blend never bursts less than the stacks pending (#249)', () => {
  // 12 stacks reach a 10-stack burst about 75% of the time. The fight's own procs (50) are fewer than the pending ones (100): a kill shorter than a pull.
  const blended = blendBlast({ stacks: 12, pending: 100, bursting: 50 });
  assert.equal(blended, 100);
  // Plenty of stacks: every proc bursts.
  assert.ok(Math.abs(blendBlast({ stacks: 60, pending: 100, bursting: 900 }) - 900) < 1);
  // Few stacks: only the pending ones.
  assert.ok(Math.abs(blendBlast({ stacks: 0.5, pending: 100, bursting: 900 }) - 100) < 1);
});
