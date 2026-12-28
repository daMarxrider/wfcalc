import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { applyBossStats, BOSS_STATS } from '../tools/lib/boss-stats.ts';
import type { EnemyData } from '../src/types.ts';

// #471: Update 40's boss health and shields. Source: patch notes 40.0.0, "Standardizing Damage Attenuation"
// (https://www.warframe.com/en/patch-notes/pc/40-0-0); the wiki's enemy rows agree except for the Acolytes.

const snapshot = loadSnapshot();
const enemyNamed = (name: string): EnemyData => {
  const found = (snapshot.enemies as Partial<typeof snapshot.enemies>)[name];
  assert.ok(found, `enemy ${name} is missing from the snapshot`);
  return found;
};

const TABLE: [name: string, health: number, shield: number][] = [
  ['Angst', 5500, 2500], ['Malice', 5500, 2500], ['Mania', 5500, 2500],
  ['Misery', 5500, 2500], ['Torment', 5500, 2500], ['Violence', 5500, 2500],
  ['Eidolon Teralyst', 50_000, 50_000], ['Eidolon Gantulyst', 55_000, 60_000], ['Eidolon Hydrolyst', 65_000, 70_000],
  ['Hemocyte', 5000, 0], ['Lephantis', 3000, 0], ['Juggernaut', 900, 0], ['Juggernaut Behemoth', 1500, 0],
  ['Tusk Thumper', 9000, 0], ['Tusk Thumper Bull', 12_000, 0], ['Tusk Thumper Doma', 15_000, 0],
  ['Stalker', 750, 200], ['Shadow Stalker', 950, 200], ['Protector Stalker', 1100, 500],
];

for (const [name, health, shield] of TABLE) {
  void test(`${name} has ${String(health)} health and ${String(shield)} shields, in its stats and at level 1`, () => {
    const enemy = enemyNamed(name);
    const at1 = scaleEnemy(snapshot, enemy, 1);
    assert.deepEqual([enemy.health, enemy.shield, at1.health, at1.shield], [health, shield, health, shield]);
    // The pools are what a hit takes from: a health or shield pool left at the old amount fails here.
    const amounts = enemy.pools.map((pool) => pool.amount);
    assert.ok(amounts.includes(health), `${name} pools ${String(amounts)}`);
    if (shield) assert.deepEqual(enemy.pools.filter((pool) => pool.category === 'shield').map((pool) => pool.amount), [shield]);
  });
}

void test('the data build turns old stats into the table and leaves other enemies and the armour alone', () => {
  const old = (name: string, health: number, shield: number, armor: number): EnemyData => ({
    ...enemyNamed('Stalker'), id: name, name, health, shield, armor,
    pools: [
      { type: 'Shield', category: 'shield', amount: shield },
      { type: 'Alloy Armor', category: 'armor', amount: armor },
      { type: 'Flesh', category: 'health', amount: health },
    ],
  });
  const enemies = Object.fromEntries([...Object.keys(BOSS_STATS), 'Lancer'].map((name) => [name, old(name, 450, 210, 300)]));
  applyBossStats(enemies);
  assert.deepEqual([enemies.Violence.health, enemies.Violence.shield, enemies.Violence.armor], [5500, 2500, 300]);
  assert.deepEqual(enemies.Violence.pools.map((pool) => pool.amount), [2500, 300, 5500]);
  assert.deepEqual(enemies.Stalker.pools.map((pool) => pool.amount), [210, 300, 750]);
  assert.deepEqual(enemies['Protector Stalker'].pools.map((pool) => pool.amount), [500, 300, 1100]);
  assert.deepEqual(enemies.Lancer, old('Lancer', 450, 210, 300));
});

void test('a boss that is gone from the source data stops the build', () => {
  assert.throws(() => { applyBossStats({}); }, /not in the enemy data/);
});

void test('the Steel Path bonus joins the base health before the x2.5 and the level scaling', () => {
  const juggernaut = enemyNamed('Juggernaut');
  // (900 + 1,800) x 2.5; adding the bonus after the x2.5 gives 4,050.
  assert.equal(scaleEnemy(snapshot, juggernaut, 1, { steelPath: true }).health, 6750);
  // (900 + 1,800) / 900 = 3 times the health at every level, times 2.5.
  const [normal, steel] = [false, true].map((steelPath) => scaleEnemy(snapshot, juggernaut, 150, { steelPath }));
  assert.ok(Math.abs(steel.health / normal.health - 7.5) < 1e-9);
  const pool = steel.pools.find((candidate) => candidate.category === 'health');
  assert.ok(pool && Math.abs(pool.current / steel.health - 1) < 1e-9);
  assert.equal(steel.armor, normal.armor);
});

void test('an Eximus gets the bonus before its own health increase', () => {
  // Level 1, armoured: max(1.1 x 2,700, 0.25 x (2,700 + 900)) = 2,970, x2.5.
  assert.ok(Math.abs(scaleEnemy(snapshot, enemyNamed('Juggernaut'), 1, { steelPath: true, eximus: true }).health - 7425) < 1e-6);
});

void test('bosses built from a wiki row carry its bonus, other enemies only take the x2.5', () => {
  assert.equal(enemyNamed('Juggernaut Behemoth').steelPathHealthBonus, 3000);
  assert.equal(enemyNamed('Legacyte').steelPathHealthBonus, 7500);
  assert.equal(enemyNamed('The Fragmented').steelPathHealthBonus, 150_000);
  const teralyst = enemyNamed('Eidolon Teralyst');
  assert.equal(scaleEnemy(snapshot, teralyst, 1, { steelPath: true }).health, 125_000);
});
