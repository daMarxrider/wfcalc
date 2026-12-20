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
  // is won by plain too, as the Blast build kills slower. Bombard 30 goes to Blast since #244: Hek kills it in one shell, and
  // a killing blow with a Blast proc sets off the whole explosion, where the fractional last shot gave it a fraction of the
  // procs. Bombard 200 is left out: the estimate and the simulation disagree there on its own (#249). Crewman 150 is the case Blast wins, in the simulation and the estimate.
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
  // The first kill is the quick one (a full magazine), but the whole-shell floor (#244) evens the kills out: the run is only just over the first kill's spread.
  assert.ok(defined(hit.groupTimeToKill) > 1.005 * defined(hit.timeToKill) * workOf(first), `${String(hit.groupTimeToKill)} vs ${String(defined(hit.timeToKill) * workOf(first))}`);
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

// Builds whose Blast stacks stay under 10 per fuse (Braton Prime: 8.7), where the estimate and the simulation must agree on
// the share of windows that reach 10 (#245).
const bratonBlast = { weapon: 'Braton Prime', mods: ['Hellfire', 'Cryo Rounds', 'Rifle Aptitude', 'Split Chamber'] };

void test('a Blast build under 10 stacks per fuse: the estimate and the simulation split the bursts alike (#245)', () => {
  // Crewman 150 sits at 1.13: the simulation's windows empty during reloads, and the share reaching 10 is steep around 8.7 stacks.
  // With the blend in the estimate only, simulated/estimate was 1.82 (Crewman 150), 1.33 (Corpus Tech 100), 1.24 (Bombard 30).
  within(agreement(bratonBlast, scaledAt('Crewman', 150)), 0.9, 1.15, 'Crewman 150');
  within(agreement(bratonBlast, scaledAt('Corpus Tech', 100)), 0.9, 1.1, 'Corpus Tech 100');
  within(agreement(bratonBlast, scaledAt('Bombard', 30)), 0.9, 1.1, 'Bombard 30');
});

void test('Hek Blast against Corpus Tech 100: the pending stacks are the pulls fired in the last fuse (#245)', () => {
  // 1.153 on main, 1.210 when the pending stacks assumed fire through a reload.
  within(agreement(blast, scaledAt('Corpus Tech', 100)), 0.9, 1.16, 'Corpus Tech 100');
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
  // 85.2 s before (no burst spread, 5 x 17.4 s), 65.5 s with the 10-stack branch priced at the whole fight's procs: the value
  // is 77.0 s, the estimate with the pulls fired in the last fuse and the Poisson share of windows that reach 10 stacks (#245).
  within(defined(plainHit('Bombard', 150).groupTimeToKill), 74, 80, 'Bombard 150');
  // A one-shot Lancer: the kill's shell carries its Blast procs whole (#244), so its burst takes most of the others' health at
  // once: the group takes 1.38 kills, far under 5 kills (no spread) and more than one.
  const lancer = plainHit('Elite Lancer', 40);
  within(defined(lancer.groupTimeToKill) / defined(lancer.timeToKill), 1.25, 1.5, 'Lancer group / kill');
});

// #352: an Electricity tick hits every enemy within 3 m whatever the target's shields (wiki:
// Electricity Damage). The simulation counted the spread only once the shields were gone, so against
// a shielded Crewman half the Amprex fight spread nothing: simulated group clear 19.6 s against 14.1 s
// steady. Counted from the first tick, the two agree.
void test('the simulated Electricity spread counts the ticks that land while the target still has shields', () => {
  const amprex = { weapon: 'Amprex', mods: ['Stormbringer', 'High Voltage', 'Speed Trigger', 'Vile Acceleration', exilus] };
  const crewman = scaledAt('Crewman', 150);
  const fight = defined(simulated(amprex, crewman, 1).simulation);
  assert.ok(crewman.shield > 0 && fight.spreadDamage > defined(fight.damageBySource.electricity), `spread ${String(fight.spreadDamage)} against ${String(fight.damageBySource.electricity)} on health`);
  close(agreement(amprex, crewman), 1, 0.1);
});
