/**
 * Normal enemies the older data source had wrong (#482). Expected values: the units' pages on
 * wiki.warframe.com, Damage/Corpus_Amalgam, Overguard and Enemy_Level_Scaling, read on 2026-12-28.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleApi, snapshot } from '../src/api.ts';
import { healthModifier } from '../src/engine/dot.ts';
import { scaleEnemy, type ScaleOptions } from '../src/engine/enemy.ts';
import type { EnemyData } from '../src/types.ts';
import { applyUnitStats, isCorpusAmalgam, UNIT_STATS } from '../tools/lib/unit-stats.ts';
import { defined } from './builders.ts';

const enemyNamed = (name: string): EnemyData => defined((snapshot.enemies as Partial<typeof snapshot.enemies>)[name], name);
const overguardOf = (name: string, level: number, options: ScaleOptions = {}): number => Math.round(scaleEnemy(snapshot, enemyNamed(name), level, options).overguard);

const AMALGAMS = [
  'Amalgam Alkonost', 'Amalgam Heqet', 'Amalgam Arca Heqet', 'Amalgam Kucumatz', 'Amalgam Arca Kucumatz', 'Amalgam Machinist', 'Amalgam Cinder Machinist',
  'Amalgam Moa', 'Amalgam Phase Moa', 'Amalgam Osprey', 'Amalgam Satyr', 'Amalgam Swarm Satyr',
];
const GAS_CITY = [
  'Machinist', 'Vapos Crewman', 'Vapos Detron Crewman', 'Vapos Elite Crewman', 'Vapos Elite Ranger', 'Vapos Nullifier', 'Vapos Prod Crewman',
  'Vapos Sniper Crewman', 'Vapos Tech', 'Vapos Anti Moa', 'Vapos Fusion Moa', 'Vapos Moa', 'Vapos Railgun Moa', 'Vapos Shockwave Moa',
  'Vapos Oxium Osprey', 'Vapos Sapping Osprey', 'Vapos Shield Osprey',
];
const PLAIN_CORPUS = ['Vapos Aquila', 'Vapos Condor Dropship', 'Vapos Condor Elite Dropship', 'Corpus Tech'];

void test('every Amalgam, the Machinist and the Vapos units are Corpus Amalgams; the Vapos vehicles are plain Corpus', () => {
  for (const name of [...AMALGAMS, ...GAS_CITY]) {
    const enemy = enemyNamed(name);
    assert.deepEqual([enemy.faction, enemy.healthClass, isCorpusAmalgam(name)], ['corpus', 'Corpus Amalgam', true], name);
  }
  for (const name of PLAIN_CORPUS) assert.deepEqual([enemyNamed(name).healthClass, isCorpusAmalgam(name)], ['Corpus', false], name);
  const inData = Object.values(snapshot.enemies).filter((enemy) => enemy.healthClass === 'Corpus Amalgam').map((enemy) => enemy.name);
  assert.deepEqual(new Set(inData), new Set([...AMALGAMS, ...GAS_CITY]));
});

void test('a Vapos Tech takes 150 from 100 Electricity, 50 from Blast and no more from Puncture', () => {
  const taken = (['electricity', 'magnetic', 'blast', 'puncture'] as const).map((type) => 100 * (1 + healthModifier(snapshot, type, enemyNamed('Vapos Tech').healthClass)));
  assert.deepEqual(taken, [150, 150, 50, 100]);
});

void test('an Amalgam grows as Corpus: Arca Heqet has 118,281 health at level 100, not the Sentient 75,456', () => {
  const at100 = scaleEnemy(snapshot, enemyNamed('Amalgam Arca Heqet'), 100);
  // Wiki: 700 x (1 + 13.4165 x 99^0.55), and shields 1,100 x (1 + 2 x 99^0.76).
  assert.equal(Math.round(at100.health), 118_281);
  assert.ok(Math.abs(at100.shield / (1100 * (1 + 2 * 99 ** 0.76)) - 1) < 1e-6);
});

for (const name of ['Shield Lancer', 'Kuva Shield Lancer', 'Nightwatch Brunt Lancer', 'Tusk Shield Lancer']) {
  void test(`${name} has 40 health and 5 armour, in its stats and its pools`, () => {
    const enemy = enemyNamed(name);
    assert.deepEqual([enemy.health, enemy.armor, enemy.shield], [40, 5, 0]);
    assert.deepEqual(enemy.pools.map((pool) => pool.amount), [5, 40]);
  });
}

void test('Nox has 500 armour (0.9 x sqrt(500 / 2700) = 38.73% less damage) and 350 health', () => {
  const nox = enemyNamed('Nox');
  assert.deepEqual([nox.health, nox.armor, nox.pools.map((pool) => pool.amount)], [350, 500, [500, 350]]);
});

void test('Nox (base 5) and Scaldra Dedicant (22) always have Overguard, scaled by level', () => {
  // Wiki: base x (1 + 260 x (level - 1)^0.9) from level 51 on; the base itself at level 1.
  const wiki = (base: number, level: number): number => base * (1 + 260 * (level - 1) ** 0.9);
  assert.deepEqual([overguardOf('Nox', 1), overguardOf('Scaldra Dedicant', 1)], [5, 22]);
  // Within 2: the game rounds in binary32.
  assert.ok(Math.abs(overguardOf('Scaldra Dedicant', 150) - wiki(22, 150)) < 2);
  assert.ok(Math.abs(overguardOf('Nox', 150) - wiki(5, 150)) < 2);
  assert.equal(overguardOf('Nox', 150), 117_444);
});

void test('as an Eximus the Dedicant has base 24 and a Nox the usual 12, not both amounts', () => {
  assert.deepEqual([overguardOf('Scaldra Dedicant', 1, { eximus: true }), overguardOf('Nox', 1, { eximus: true })], [24, 12]);
});

void test('Overguard 0 switches it off and another amount replaces it, with or without Eximus; other units have none', () => {
  for (const name of ['Nox', 'Scaldra Dedicant']) {
    assert.deepEqual([overguardOf(name, 150, { overguard: 0 }), overguardOf(name, 150, { overguard: 0, eximus: true }), overguardOf(name, 150, { overguard: 700 })], [0, 0, 700], name);
  }
  assert.deepEqual([overguardOf('Heavy Gunner', 150), overguardOf('Heavy Gunner', 1, { eximus: true })], [0, 12]);
  const always = Object.values(snapshot.enemies).filter((enemy) => enemy.overguard).map((enemy) => enemy.name);
  assert.deepEqual(new Set(always), new Set(['Nox', 'Scaldra Dedicant']));
});

void test('the switch reaches the engine through /api/calc and /api/ability', async () => {
  const answer = async (method: string, path: string, body: unknown): Promise<Record<string, unknown>> => {
    const reply = defined(await handleApi(method, new URL(`https://x${path}`), body), path);
    assert.equal(reply.status, 200, path);
    return reply.body as Record<string, unknown>;
  };
  const calc = async (extra: object) => ((await answer('POST', '/api/calc', { weapon: 'Braton', mods: ['Serration'], enemy: 'Nox', level: 150, ...extra })).target as { overguard: number }).overguard;
  assert.deepEqual([Math.round(await calc({})), await calc({ overguard: 0 }), await calc({ overguard: '0' })], [117_444, 0, 0]);
  const cast = async (query: string) => ((await answer('GET', `/api/ability?name=Miasma&enemy=Nox&level=150${query}`, null)).target as { overguard: number }).overguard;
  assert.deepEqual([Math.round(await cast('')), await cast('&overguard=0')], [117_444, 0]);
});

void test('the data build lays the values over the old stats, leaves other units alone and stops when one is gone', () => {
  const old = (name: string): EnemyData => ({
    ...enemyNamed('Lancer'), id: name, name, health: 350, armor: 250,
    pools: [{ type: 'Alloy Armor', category: 'armor', amount: 250 }, { type: 'Cloned Flesh', category: 'health', amount: 350 }],
  });
  const enemies = Object.fromEntries([...Object.keys(UNIT_STATS), 'Demolisher Nox'].map((name) => [name, old(name)]));
  applyUnitStats(enemies);
  assert.deepEqual([enemies.Nox.armor, enemies.Nox.overguard, enemies.Nox.pools.map((pool) => pool.amount)], [500, 5, [500, 350]]);
  assert.deepEqual([enemies['Shield Lancer'].health, enemies['Shield Lancer'].pools.map((pool) => pool.amount)], [40, [250, 40]]);
  assert.deepEqual(enemies['Demolisher Nox'], old('Demolisher Nox'));
  assert.throws(() => { applyUnitStats({}); }, /not in the enemy data/);
});
