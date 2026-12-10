/**
 * The default all-rounder set covers every faction in the data (#191), and the Update 45
 * sub-faction proxies carry their assumed multipliers.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { ALL_ROUNDER_ENEMIES } from '../src/engine/enemy-set.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import type { EnemyData, WeaponStats } from '../src/types.ts';
import { close, defined, snapshot as testSnapshot, weapon } from './builders.ts';

const snapshot = loadSnapshot();
const enemies = Object.values(snapshot.enemies);

/** Health classes the set leaves out on purpose, and why. A new class must be added to the set or here. */
const EXCLUDED: Record<string, string> = {
  'Kuva Grineer': 'Grineer sub-faction met mostly in Kuva Lich missions',
  'Corpus Amalgam': 'a handful of Corpus sub-faction units',
  Sentient: 'Sentients proper are mission-specific (Eidolons, Murex); the Fornax Drowners stand for the Sentient side',
  Anarchs: 'Anarch units are confined to a few missions; Sump Dazannah stands for the Anarch side',
  Tenno: 'Stalker, Acolytes and specters',
  Object: 'no faction table (animals, destructibles)',
};

void test('every health class in the data has an all-rounder enemy or a reason to be left out', () => {
  const covered = new Set(ALL_ROUNDER_ENEMIES.map((name) => defined(snapshot.enemies[name], name).healthClass));
  for (const healthClass of new Set(enemies.map((enemy) => enemy.healthClass))) {
    assert.ok(covered.has(healthClass) || healthClass in EXCLUDED, `${healthClass}: add a common heavy to ALL_ROUNDER_ENEMIES or a reason to EXCLUDED`);
  }
  for (const healthClass of Object.keys(EXCLUDED)) assert.ok(!covered.has(healthClass), `${healthClass} is in the set and excluded`);
});

void test('an all-rounder proxy is replaced once its health class has a real unit', () => {
  const proxies = ALL_ROUNDER_ENEMIES.map((name) => defined(snapshot.enemies[name], name)).filter((enemy) => enemy.proxyOf);
  assert.deepEqual(proxies.map((enemy) => enemy.healthClass).sort((a, b) => a.localeCompare(b)), ['Fornax Drowners', 'Sump Dazannah']);
  for (const proxy of proxies) {
    const real = enemies.filter((enemy) => enemy.healthClass === proxy.healthClass && !enemy.proxyOf).map((enemy) => enemy.name);
    assert.deepEqual(real, [], `${proxy.healthClass} has units now: put a common heavy in place of ${proxy.name} (tools/lib/new-factions.ts)`);
  }
});

/** Health-hit damage of a weapon with only this damage type, on a proxy and on the unit it borrows from. */
function proxyRatio(proxyName: string, stats: Partial<WeaponStats>): number {
  const proxy = defined(snapshot.enemies[proxyName], proxyName);
  const source: EnemyData = defined(snapshot.enemies[defined(proxy.proxyOf)], proxy.proxyOf);
  const snap = { ...testSnapshot([weapon(stats)], [], [proxy, source]), modifiers: snapshot.modifiers };
  const build = resolveBuild(snap, { weapon: 'Test Weapon', mods: [] });
  const damage = (enemy: EnemyData) => hitEnemy(snap, build, scaleEnemy(snap, enemy, 100)).damagePerShotHealth;
  return damage(proxy) / damage(source);
}

void test('Fornax Drowners: parent faction Sentient, Electricity x1.5 and Toxin x0.5 over a Battalyst (assumed)', () => {
  const drowner = 'Fornax Drowner (proxy: Battalyst stats)';
  assert.equal(snapshot.enemies[drowner].faction, 'sentient');
  close(proxyRatio(drowner, { electricity: 100 }), 1.5);
  close(proxyRatio(drowner, { toxin: 100 }), 0.5);
  close(proxyRatio(drowner, { cold: 100 }), 1);
});

void test('Sump Dazannah: parent faction Anarchs, Tau x1.5 over an Anarch Libritor (assumed)', () => {
  const sump = 'Sump Dazannah (proxy: Anarch Libritor stats)';
  assert.equal(snapshot.enemies[sump].faction, 'anarchs');
  close(proxyRatio(sump, { tau: 100 }), 1.5);
  close(proxyRatio(sump, { electricity: 100 }), 2 / 3);
  close(proxyRatio(sump, { impact: 100 }), 1);
});
