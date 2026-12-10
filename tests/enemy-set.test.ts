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
import { close, defined, mod, snapshot as testSnapshot, weapon } from './builders.ts';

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

/** Update 45 units by name: real data may arrive under another faction or health class than the proxies'. */
const UPDATE_45_UNIT = /^(Drowner|Fornax|Sump|Hokra)|^(Raspos|Jeldrin|Zoff|Ancient Thumper|Kigah)\b/;

void test('an all-rounder proxy is replaced once its health class, or any Update 45 unit, has real data', () => {
  const proxies = ALL_ROUNDER_ENEMIES.map((name) => defined(snapshot.enemies[name], name)).filter((enemy) => enemy.proxyOf);
  assert.deepEqual(proxies.map((enemy) => enemy.healthClass).sort((a, b) => a.localeCompare(b)), ['Fornax Drowners', 'Sump Dazannah']);
  for (const proxy of proxies) {
    const real = enemies.filter((enemy) => enemy.healthClass === proxy.healthClass && !enemy.proxyOf).map((enemy) => enemy.name);
    assert.deepEqual(real, [], `${proxy.healthClass} has units now: put a common heavy in place of ${proxy.name} (tools/lib/new-factions.ts)`);
  }
  const arrived = enemies.filter((enemy) => !enemy.proxyOf && UPDATE_45_UNIT.test(enemy.name)).map((enemy) => `${enemy.name} (${enemy.healthClass})`);
  assert.deepEqual(arrived, [], 'Update 45 units are in the data: check their health class and replace the proxies (tools/lib/new-factions.ts)');
});

void test('the Update 45 tripwire catches the names real units would have', () => {
  for (const name of ['Drowner Stevidact', 'Fornax Vulchie', 'Sump Marauder', 'Hokra-Zef', 'Raspos', 'Jeldrin & Zoff', 'Zoff & Jeldrin', 'Ancient Thumper', 'Kigah']) {
    assert.ok(UPDATE_45_UNIT.test(name), name);
  }
  // Existing units that only look alike stay out.
  for (const name of ['Tusk Thumper', 'Battalyst', 'Anarch Libritor']) assert.ok(!UPDATE_45_UNIT.test(name), name);
});

const DROWNER = 'Fornax Drowner (proxy: Battalyst stats)';
const SUMP_CLASS = 'Sump Dazannah';
const SUMP = 'Sump Dazannah (proxy: Anarch Libritor stats)';

/** Health-hit damage of a weapon with only this damage type, on a proxy and on the unit it borrows from. */
function proxyRatio(proxyName: string, stats: Partial<WeaponStats>): number {
  const proxy = defined(snapshot.enemies[proxyName], proxyName);
  const source: EnemyData = defined(snapshot.enemies[defined(proxy.proxyOf)], proxy.proxyOf);
  const snap = { ...testSnapshot([weapon(stats)], [], [proxy, source]), modifiers: snapshot.modifiers };
  const build = resolveBuild(snap, { weapon: 'Test Weapon', mods: [] });
  const damage = (enemy: EnemyData) => hitEnemy(snap, build, scaleEnemy(snap, enemy, 100)).damagePerShotHealth;
  return damage(proxy) / damage(source);
}

/** Health-hit damage with Kinbound's text (+220% Damage, x1.33 vs Sentients) over the same +220% without the faction line. */
function kinboundRatio(enemyName: string): number {
  const enemy = defined(snapshot.enemies[enemyName], enemyName);
  const kinbound = mod('Kinbound Test', 5, ['+220% Damage', 'x1.33 Damage to Sentients']);
  const plain = mod('Plain Test', 5, ['+220% Damage']);
  const snap = { ...testSnapshot([weapon({ impact: 100 })], [kinbound, plain], [enemy]), modifiers: snapshot.modifiers };
  const damage = (name: string) => hitEnemy(snap, resolveBuild(snap, { weapon: 'Test Weapon', mods: [name] }), scaleEnemy(snap, enemy, 100)).damagePerShotHealth;
  return damage('Kinbound Test') / damage('Plain Test');
}

void test('Fornax Drowners: parent faction Sentient, Electricity x1.5 and Toxin x0.5 over a Battalyst (assumed)', () => {
  const drowner = DROWNER;
  assert.equal(snapshot.enemies[drowner].faction, 'sentient');
  close(proxyRatio(drowner, { electricity: 100 }), 1.5);
  close(proxyRatio(drowner, { toxin: 100 }), 0.5);
  close(proxyRatio(drowner, { cold: 100 }), 1);
});

void test('Sump Dazannah: parent faction Anarchs, Tau x1.5 over an Anarch Libritor (assumed)', () => {
  const sump = SUMP;
  assert.equal(snapshot.enemies[sump].faction, 'anarchs');
  close(proxyRatio(sump, { tau: 100 }), 1.5);
  close(proxyRatio(sump, { electricity: 100 }), 2 / 3);
  close(proxyRatio(sump, { impact: 100 }), 1);
  // Radiation -50 on both: the Anarchs already resist it.
  close(proxyRatio(sump, { radiation: 100 }), 1);
  assert.equal(snapshot.modifiers.radiation[SUMP_CLASS], -50);
});

void test('Kinbound\'s x1.33 vs Sentients reaches the Drowner proxy, not the Sump proxy', () => {
  close(kinboundRatio(DROWNER), 1.33);
  close(kinboundRatio(SUMP), 1);
});
