import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { armorDamageReduction, scaleEnemy } from '../src/engine/enemy.ts';
import { simulateKill } from '../src/engine/simulate.ts';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();
const base = ['Blaze', 'Chilling Reload', 'Rifle Elementalist', 'Vile Acceleration', 'Hellfire', 'Cryo Rounds'];
const ogris = (...extra: string[]) => resolveBuild(snapshot, { weapon: 'Ogris', mods: [...base, ...extra] });
const bombard = (level: number) => scaleEnemy(snapshot, defined(findEnemy(snapshot, 'Bombard').item), level, {});
/** A fine step: the kill lands inside the first volley, and the spread is per shot fired. */
const simulate = (build = ogris(), on = bombard(11), debuffs = {}) => simulateKill(snapshot, build, on, { factionMultiplier: 1, debuffs, step: 0.001 });
/** The 300% burst the neighbours take from the kill: one whole rocket's procs, the kill's own volley being a fraction of a shot (#244). */
const burstPerShot = (build = ogris(), on = bombard(11), debuffs = {}): number => {
  const result = simulate(build, on, debuffs);
  assert.ok(result.timeToKill !== null && result.shots > 0);
  return result.spreadDamage;
};

// #242: the 10-stack and on-death burst is Blast damage to the neighbours; Blast has no armour bypass, and the
// Electricity and Gas spread are counted after armour and Viral. Wiki, Damage Reduction: "Armor ... reduces damage
// taken to health"; Blast Damage: the radial damage is 3x the modded base damage times the usual multipliers.
// The neighbours share the primary's profile here, so they take the burst through its armour and Viral.
const level = 11;
const armor = bombard(level).armor;
const flat = { ...bombard(level), armor: 0 };
const unarmoured = (): number => burstPerShot(ogris(), flat);

void test('the Blast burst on the neighbours is cut by their armour (#242)', () => {
  assert.ok(armor > 500, `Bombard ${String(level)} has armour: ${String(armor)}`);
  const ratio = burstPerShot() / unarmoured();
  // The kill is too early for a strip to matter: the armour's plain damage reduction. Before the fix the burst ignored armour (ratio 1.00).
  const expected = 1 - armorDamageReduction(armor);
  assert.ok(Math.abs(ratio - expected) < 0.03, `burst ratio ${ratio.toFixed(3)}, expected ${expected.toFixed(3)}`);
});

void test('the Blast burst on the neighbours takes the target\'s Viral (#242)', () => {
  // 10 Viral stacks: +325% damage to health (x4.25).
  const ratio = burstPerShot(ogris(), flat, { viralStacks: 10 }) / unarmoured();
  assert.ok(Math.abs(ratio - 4.25) < 0.15, `burst ratio ${ratio.toFixed(3)}, expected 4.25`);
});

void test('armour and Viral multiply on the Blast burst (#242)', () => {
  const ratio = burstPerShot(ogris(), bombard(level), { viralStacks: 10 }) / unarmoured();
  const expected = 4.25 * (1 - armorDamageReduction(armor));
  assert.ok(Math.abs(ratio - expected) < 0.15, `burst ratio ${ratio.toFixed(3)}, expected ${expected.toFixed(3)}`);
});

// #243: the 1.5 s fuse scales with Status Duration (wiki, Blast Damage: "Each blast stack has its own 1.5s duration, or
// 'fuse,' which is affected by Status Duration"). With the raw fuse, a +100% Status Duration build kept half its stacks
// pending at the kill (Ogris outlier, simulated/estimate 0.569).
void test('a +100% Status Duration build keeps more Blast stacks pending at the kill (#243)', () => {
  const on = bombard(30);
  const plain = simulate(ogris(), on);
  const misery = simulate(ogris('Continuous Misery'), on);
  assert.equal(ogris('Continuous Misery').statusDurationBonus, 1);
  // The same kill: Continuous Misery adds no damage here, so the difference is the fuse alone.
  assert.ok(Math.abs(defined(misery.timeToKill) / defined(plain.timeToKill) - 1) < 0.05);
  // A doubled fuse holds up to twice the pending stacks; the 10-stack bursts cut that down (1.46 measured).
  assert.ok(misery.spreadDamage > 1.3 * plain.spreadDamage, `${misery.spreadDamage.toFixed(0)} vs ${plain.spreadDamage.toFixed(0)}`);
  assert.ok(misery.spreadDamage < 2.1 * plain.spreadDamage);
});

// Each Blast window is sized on its own: the line of damage due after the fuse (blastLine), the stacks counted for the
// 10-stack burst (blastStacks) and the pending stacks at the kill (blastFresh). One test per window.
void test('Blast damage lands after the scaled fuse: a +100% Status Duration build has dealt none after 2.5 s (#243)', () => {
  const on = bombard(150);
  const within = (build = ogris()) => simulateKill(snapshot, build, on, { factionMultiplier: 1, debuffs: {}, maxSeconds: 2.5, step: 0.01 });
  // The first proc lands 1.5 s later, or 3 s later with the doubled fuse.
  assert.ok(defined(within().damageBySource.blast) > 20, 'blast damage dealt by 2.5 s');
  assert.equal(within(ogris('Continuous Misery')).damageBySource.blast, undefined);
});

void test('a doubled fuse reaches the 10-stack burst: the neighbours take far more per kill (#243)', () => {
  // Braton Prime holds ~8.7 stacks in the plain fuse and ~17 in the doubled one: the share of fuse windows that reach 10 stacks (Poisson, #245) goes from about a third to nearly all (86x with a hard threshold on the mean, 1.7x measured now).
  const braton = (...extra: string[]) => resolveBuild(snapshot, { weapon: 'Braton Prime', mods: ['Hellfire', 'Cryo Rounds', 'Rifle Aptitude', 'Split Chamber', ...extra] });
  const spread = (build: ReturnType<typeof braton>) => simulateKill(snapshot, build, bombard(100), { factionMultiplier: 1, debuffs: {}, step: 0.01 }).spreadDamage;
  assert.ok(spread(braton('Continuous Misery')) > 1.5 * spread(braton()), `${spread(braton('Continuous Misery')).toFixed(0)} vs ${spread(braton()).toFixed(0)}`);
});
