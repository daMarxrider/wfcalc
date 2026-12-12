import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { GROUP_SIZE, hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { close, defined } from './builders.ts';

const snapshot = loadSnapshot();

// #240: the steady group clear time was priced at the settled state's kill (every status up, no
// first magazine) and its Electricity/Gas spread at the settled rate, 2-4x off the simulation, so
// the group objective ranked builds wrongly (simulated/estimate 0.24-1.24, median 0.43).
const scaled = scaleEnemy(snapshot, defined(findEnemy(snapshot, 'Bombard').item), 150, {});
// The brute force's own settings: ten kills, and the exilus slot's Vigilante Supplies.
const group = { targets: GROUP_SIZE, kills: 10 };
const exilus = { name: 'Vigilante Supplies', rank: 5 };

// Nothing spreads (no Electricity, Gas or Blast): the clear is one kill per enemy.
const plain = { weapon: 'Hek', mods: ['Contagious Spread', 'Primed Chilling Grasp', 'Chilling Reload', 'Blaze', 'Primed Point Blank', 'Scattered Justice', 'Semi-Shotgun Cannonade', "Hell's Chamber", exilus] };
// Blast spreads to the others: the simulated winner of the issue.
const blast = { weapon: 'Hek', mods: ['Toxic Barrage', 'Shell Shock', 'Primed Chilling Grasp', 'Blaze', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', "Hell's Chamber", exilus] };
// Electricity chains in a slow fight, where the statuses build up and the settled rate is far above the fight's own.
const chain = { weapon: 'Hek', mods: ['Toxic Barrage', 'Chilling Reload', 'Primed Charged Shell', 'Shell Shock', 'Hunter Track', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', exilus] };

const steady = (build: typeof plain) => hitEnemy(snapshot, resolveBuild(snapshot, build), scaled, { ...group, steadyStatus: true });
const simulated = (build: typeof plain) => hitEnemy(snapshot, resolveBuild(snapshot, build), scaled, { ...group, simulate: true, input: build });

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

void test('the steady group clear ranks the spreading build ahead of the plain one, as the simulation does (#240)', () => {
  assert.ok(defined(simulated(blast).groupTimeToKill) < defined(simulated(plain).groupTimeToKill));
  assert.ok(defined(steady(blast).groupTimeToKill) < defined(steady(plain).groupTimeToKill));
});
