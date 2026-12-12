import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { beamShare, GROUP_SIZE, hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { close, defined } from './builders.ts';

const snapshot = loadSnapshot();

// #240: the steady group clear time was priced at the settled state's kill (every status up, no
// first magazine) and its Electricity/Gas spread at the settled rate, 2-4x off the simulation, so
// the group objective ranked builds wrongly (simulated/estimate 0.24-1.24, median 0.43).
const scaledAt = (enemy: string, level: number) => scaleEnemy(snapshot, defined(findEnemy(snapshot, enemy).item), level, {});
const scaled = scaledAt('Bombard', 150);
// The brute force's own settings: ten kills, and the exilus slot's Vigilante Supplies.
const group = { targets: GROUP_SIZE, kills: 10 };
const exilus = { name: 'Vigilante Supplies', rank: 5 };

// Nothing spreads (no Electricity, Gas or Blast): the clear is one kill per enemy.
const plain = { weapon: 'Hek', mods: ['Contagious Spread', 'Primed Chilling Grasp', 'Chilling Reload', 'Blaze', 'Primed Point Blank', 'Scattered Justice', 'Semi-Shotgun Cannonade', "Hell's Chamber", exilus] };
// Blast spreads to the others: the simulated winner of the issue.
const blast = { weapon: 'Hek', mods: ['Toxic Barrage', 'Shell Shock', 'Primed Chilling Grasp', 'Blaze', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', "Hell's Chamber", exilus] };
// Electricity chains in a slow fight, where the statuses build up and the settled rate is far above the fight's own.
const chain = { weapon: 'Hek', mods: ['Toxic Barrage', 'Chilling Reload', 'Primed Charged Shell', 'Shell Shock', 'Hunter Track', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', exilus] };

const steady = (build: typeof plain, on = scaled, kills = group.kills) => hitEnemy(snapshot, resolveBuild(snapshot, build), on, { targets: GROUP_SIZE, kills, steadyStatus: true });
const simulated = (build: typeof plain, on = scaled, kills = group.kills) => hitEnemy(snapshot, resolveBuild(snapshot, build), on, { targets: GROUP_SIZE, kills, simulate: true, input: build });
/** Simulated over steady group clear time. */
const agreement = (build: typeof plain, on = scaled, kills = group.kills): number => defined(simulated(build, on, kills).groupTimeToKill) / defined(steady(build, on, kills).groupTimeToKill);
const within = (value: number, low: number, high: number, what: string): void => assert.ok(value >= low && value <= high, `${what}: ${value.toFixed(3)} not in ${String(low)}-${String(high)}`);
/** The group work of the enemies when each kill leaves the next one `share` of its health short. */
const workOf = (share: number): number => Array.from({ length: GROUP_SIZE }, (_, enemy) => Math.max(0, 1 - enemy * share)).reduce((a, b) => a + b, 0);

// Further builds, each chosen so one part of the estimate shows in its ratio.
const modsOf = (...names: string[]) => ({ weapon: 'Hek', mods: [...names, exilus] });
/** Gas (Toxin then Heat) over an 11 s fight. */
const gas = modsOf('Toxic Barrage', 'Blaze', 'Primed Chilling Grasp', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', "Hell's Chamber", 'Primed Point Blank');
/** A 65 s Electricity fight with no Heat: the statuses settle (8 s) long before the kill. */
const settled = modsOf('Shell Shock', 'Scattered Justice', 'Semi-Shotgun Cannonade');
/** A beam with Electricity, in a fight of ~540 s where the statuses are long settled. */
const beam = { weapon: 'Amprex', mods: ['Stormbringer', 'High Voltage', 'Speed Trigger', 'Vile Acceleration', exilus] };

void test('steady group clear of a build that spreads nothing is the fight-length kill times the group size (#240)', () => {
  const hit = steady(plain);
  close(defined(hit.groupTimeToKill), GROUP_SIZE * defined(hit.timeToKill), 1e-9);
});

void test('steady group clear follows the simulated one, whatever spreads (#240)', () => {
  for (const [name, build] of Object.entries({ plain, blast, chain })) {
    // The other objectives stay within 0.79-1.17.
    const ratio = defined(simulated(build).groupTimeToKill) / defined(steady(build).groupTimeToKill);
    assert.ok(ratio > 0.8 && ratio < 1.25, `${name}: simulated/steady ${ratio.toFixed(3)}`);
  }
});

void test('the steady group clear orders the spreading build against the plain one as the simulation does (#240, #242)', () => {
  // Against Bombard's armour the Blast burst is cut by it (#242), so the plain build wins there; the unarmoured Corpus Tech
  // is won by plain too, as the Blast build kills slower. Bombard 30 goes to Blast since #244: Hek kills it in one shell, and a
  // killing blow with a Blast proc sets off the whole explosion, where the fractional last shot gave it a fraction of the procs. Bombard 200 is left out: the estimate and the simulation
  // disagree there on its own (#249). Crewman 150 is the case Blast wins, in the simulation and the estimate.
  const cases = [['Bombard', 30], ['Bombard', 80], ['Bombard', 150], ['Corpus Tech', 100], ['Crewman', 150]] as const;
  const winners = cases.map(([enemy, level]) => {
    const on = scaledAt(enemy, level);
    const bySimulation = defined(simulated(blast, on).groupTimeToKill) - defined(simulated(plain, on).groupTimeToKill);
    const bySteady = defined(steady(blast, on).groupTimeToKill) - defined(steady(plain, on).groupTimeToKill);
    assert.ok(bySimulation * bySteady > 0, `${enemy} ${String(level)}: simulated gap ${bySimulation.toFixed(2)} s, steady gap ${bySteady.toFixed(2)} s`);
    return bySimulation < 0;
  });
  // Plain wins three of the five, Blast the two one-shot or Blast-friendly ones: the check is not one-sided.
  assert.deepEqual(winners, [true, false, false, false, true]);
});

void test('Corecracker\'s overspheres and the other non-Blast spreads follow the simulation in the group clear (#242)', () => {
  // groupAt prices the whole group clear at the fight's midpoint, not only the Blast stacks: 1.23 on main, 1.01 here.
  const corecracker = { weapon: 'Corecracker', mods: ['Heated Charge', 'Hornet Strike'] };
  within(agreement(corecracker, scaledAt('Bombard', 30)), 0.9, 1.12, 'Corecracker vs Bombard 30');
});

void test('a run of kills clears the group with each kill\'s own spread, not the first kill\'s over the mean time (#240)', () => {
  const hit = simulated(blast);
  const first = defined(hit.simulation).spreadDamage / scaled.health;
  // The first kill is the quick one (a full magazine): its 17% spread over ten kills would give 14.3 s, the later kills spread less.
  assert.ok(defined(hit.groupTimeToKill) > 1.08 * defined(hit.timeToKill) * workOf(first), `${String(hit.groupTimeToKill)} vs ${String(defined(hit.timeToKill) * workOf(first))}`);
  // One kill alone has nothing else to average.
  const alone = simulated(blast, scaled, 1);
  close(defined(alone.groupTimeToKill), defined(alone.timeToKill) * workOf(defined(alone.simulation).spreadDamage / scaled.health), 1e-9);
});

void test('a beam spreads its Electricity at the ramp\'s average share of full damage (#240)', () => {
  const resolved = resolveBuild(snapshot, beam);
  const hit = steady(beam, scaled, 1);
  // groupTimeToKill = kill x work(c) for the share c of a neighbour's health each kill spreads: invert it (work falls as c rises).
  const work = defined(hit.groupTimeToKill) / defined(hit.timeToKill);
  let [low, high] = [0, 1];
  for (let i = 0; i < 60; i++) {
    const mid = (low + high) / 2;
    if (workOf(mid) > work) low = mid; else high = mid;
  }
  const share = (low + high) / 2;
  assert.ok(share > 0.05 && share < 0.95, `share ${String(share)}`);
  const chainDps = hit.dot.filter((entry) => entry.type === 'electricity' || entry.type === 'gas').reduce((sum, entry) => sum + entry.dps, 0);
  // Independent of the simulation: the DoT's rate over the fight, times the ramp's share.
  close((share * hit.health) / defined(hit.timeToKill) / (chainDps * beamShare(resolved, Infinity)), 1, 0.01);
});

void test('Gas spreads in the steady estimate (#240)', () => {
  // Without Gas in the chain the estimate was 10% slow (0.90).
  within(agreement(gas), 0.96, 1.02, 'gas');
});

void test('Electricity damage past the settled point counts in the steady estimate (#240)', () => {
  // The skipped whole magazine cycles dealt damage too: without them the clear was 26% slow (0.79).
  within(agreement(settled, scaled, 1), 0.97, 1.03, 'settled fight');
});

void test('Blast: the first magazine fires faster than the sustained rate, and the stacks pile up at that rate (#240)', () => {
  // Kills inside the first magazine, in the 10-stack burst branch. Without the pulls' share the estimate was 38-41% slow (0.62, 0.52).
  within(agreement(blast, scaledAt('Bombard', 30), 1), 0.80, 1.15, 'Bombard 30');
  within(agreement(blast, scaledAt('Bombard', 80), 1), 0.8, 1.15, 'Bombard 80');
  // The sustained mean rate (under the burst's 10 stacks in 1.5 s) lost the bursts: 0.61 over ten kills.
  within(agreement(blast), 0.85, 1.15, 'Bombard 150, ten kills');
});

void test('the plain group clear counts the Blast bursts at the in-magazine stack rate (#240)', () => {
  const build = { weapon: 'Hek', mods: ['Toxic Barrage', 'Shell Shock', 'Primed Chilling Grasp', 'Blaze', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', "Hell's Chamber"] };
  const plainHit = (enemy: string, level: number) => hitEnemy(snapshot, resolveBuild(snapshot, build), scaledAt(enemy, level), { targets: GROUP_SIZE });
  // 85.2 s before: the 1.5 s of procs at the mean rate stayed under 10 stacks, so no burst spread: no faster than a kill each, GROUP_SIZE x 17.4 s = 87 s.
  const bombard = plainHit('Bombard', 150);
  assert.ok(defined(bombard.groupTimeToKill) < 0.9 * GROUP_SIZE * defined(bombard.timeToKill), `${String(bombard.groupTimeToKill)} vs ${String(GROUP_SIZE * defined(bombard.timeToKill))}`);
  // A one-shot Lancer: the kill's shell carries its Blast procs whole (#244), so its burst takes most of the others' health at once:
  // the group is far under one kill each (5 x 0.17 s) but still more than the one kill (the burst is not all of the health).
  const lancer = plainHit('Elite Lancer', 40);
  const kill = defined(lancer.timeToKill);
  assert.ok(defined(lancer.groupTimeToKill) > 1.1 * kill && defined(lancer.groupTimeToKill) < 0.5 * GROUP_SIZE * kill, `${String(lancer.groupTimeToKill)} vs ${String(kill)}`);
});
