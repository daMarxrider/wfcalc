import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import type { Build } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import type { ScaledEnemy } from '../src/engine/enemy.ts';
import { missionOptions } from '../src/engine/room.ts';
import type { FightCurve, MissionResult, RoomSetup } from '../src/engine/room.ts';
import { defined } from './builders.ts';

// #389: area effects of real builds in the mission room, against the wiki's numbers worked out by hand.

const snapshot = loadSnapshot();
/** A Charger has no armour and no shields, and takes neutral damage from everything but Heat and Slash. */
const enemyAt = (name: string, level: number): ScaledEnemy => scaleEnemy(snapshot, defined(findEnemy(snapshot, name).item), level);

interface Room { mission: MissionResult; setup: RoomSetup; curve: FightCurve; seconds: number }

function room(build: Build, enemy: ScaledEnemy, over: { count?: number; pack?: number; simulate?: boolean } = {}): Room {
  const { count, pack, simulate = false } = over;
  let setup = null as RoomSetup | null;
  const hit = hitEnemy(snapshot, resolveBuild(snapshot, build), enemy, {
    steadyStatus: !simulate, simulate, kills: 10, input: build,
    mission: missionOptions({ count, pack, layouts: 4 }), missionHook: { setup: (made) => { setup = made; } },
  });
  const made = defined(setup);
  return { mission: defined(hit.mission), setup: made, curve: made.curves[0], seconds: defined(hit.timeToKill) };
}

const bratonGas: Build = { weapon: 'Braton Prime', mods: ['Infected Clip', 'Hellfire'] };

void test('one Gas stack ticks for half the base damage, and Status Duration keeps the cloud longer (#389)', () => {
  // Braton Prime: 35 base damage, 12% critical chance at 2x. Wiki: 35 x 0.5 x (1 + 0.12) = 19.6 a tick and stack, and one +1 x 0.5 shared by the stacks.
  const { curve, seconds, setup } = room(bratonGas, enemyAt('Charger', 30));
  const { gasTick } = defined(curve.pullAt?.(seconds));
  assert.ok(gasTick >= 19.6 && gasTick <= 20.2, String(gasTick));
  assert.equal(defined(setup.gas).ticks, 6);
  // Continuous Misery: +100% Status Duration.
  const longer = defined(room({ ...bratonGas, mods: ['Infected Clip', 'Hellfire', 'Continuous Misery'] }, enemyAt('Charger', 30)).setup.gas);
  assert.equal(longer.seconds, 12);
  assert.equal(longer.ticks, 12);
});

void test('the lingering cloud kills more in a pack, the same alone, and in the simulation too (#389)', () => {
  const gas: Build = { weapon: 'Braton Prime', mods: ['Infected Clip', 'Hellfire', 'Serration', 'Split Chamber', 'Rifle Aptitude', 'Malignant Force', 'Thermite Rounds', 'Vital Sense'] };
  for (const simulate of [false, true]) {
    const lancer = enemyAt('Lancer', 60);
    const [alone, pack, apart] = [{ count: 1 }, { count: 50 }, { count: 50, pack: 1 }].map((over) => room(gas, lancer, { ...over, simulate }).mission);
    assert.equal(alone.spreadKills, 0);
    // main: 32.1 steady and 36.5 simulated in a pack (8 layouts), without the lingering cloud.
    assert.ok(pack.killsPerMinute > 1.05 * apart.killsPerMinute, `${String(pack.killsPerMinute)} in packs, ${String(apart.killsPerMinute)} apart`);
  }
});
