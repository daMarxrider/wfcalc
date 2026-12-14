/**
 * Where an enemy spawns on the Drops tab's API (#302): the lookup of an enemy carries its places (or null:
 * "spawn locations unknown"), the lookup of an item carries a hint per enemy, each place names its mission
 * table so the page can link it, and nothing is invented for an enemy without data.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleDropsApi } from '../src/drops/api.ts';
import { packDrops, type Drop } from '../src/drops/droptables.ts';
import { HINT_NODES, missionSource, spawnHint, spawnsOf, type EnemySpawnData, type EnemySpawns, type SpawnNode, type SpawnPlace } from '../src/drops/spawns.ts';

interface Body {
  total: number;
  drops: { source: string; sectionLabel: string }[];
  spawns?: EnemySpawns | null;
  hints?: Record<string, { kind: string; places: string[]; total: number } | null>;
}

/** The value, failing the test when it is missing. */
function must<T>(value: T | null | undefined, what: string): T {
  assert.ok(value !== null && value !== undefined, `${what} is missing`);
  return value;
}

function lookup(kind: 'item' | 'source', name: string): Body {
  const reply = handleDropsApi(new URL(`http://localhost/api/drops/${kind}?name=${encodeURIComponent(name)}`));
  assert.ok(reply && !(reply instanceof Promise));
  assert.equal(reply.status, 200, name);
  return reply.body as Body;
}

const place = (planet: string, node: string, missionType = 'Capture'): SpawnNode => ({ planet, node, missionType, faction: 'Grineer' });
const row = (source: string): Drop => ({ item: 'Vitality', source, section: 'missionRewards', detail: '', rarity: 'Common', chance: 1, tableChance: null });
const TABLES = packDrops([row('Mercury/Elion (Capture)'), row('Mercury/Caloris (Rescue)'), row('Mars/Ara (Capture)'), row('Mars/Ara (Survival)'), row('Arbitrations')], { source: '', fetchedAt: '', updated: '' });

void test('missionSource names the node\'s mission table: its own type first, the only table of the node otherwise, else none', () => {
  assert.equal(missionSource(TABLES, place('Mercury', 'Elion')), 'Mercury/Elion (Capture)');
  assert.equal(missionSource(TABLES, place('Mercury', 'Caloris', 'Dark Sector Rescue')), 'Mercury/Caloris (Rescue)', 'one table at the node');
  assert.equal(missionSource(TABLES, place('Mars', 'Ara', 'Survival')), 'Mars/Ara (Survival)');
  assert.equal(missionSource(TABLES, place('Mars', 'Ara', 'Spy')), null, 'two tables, neither of this type: not guessed');
  assert.equal(missionSource(TABLES, place('Venus', 'Nowhere')), null);
});

void test('spawnsOf: an enemy without an entry is null (unknown), the lookup ignores case', () => {
  const data: EnemySpawnData = { sources: {}, nodes: [place('Mercury', 'Elion'), place('Mars', 'Ara')], enemies: { 'Heavy Gunner': { picks: [0], area: [1] } } };
  const found = must(spawnsOf(data, TABLES, ' heavy gunner '), 'Heavy Gunner');
  assert.deepEqual(found.picks.map((node) => node.source), ['Mercury/Elion (Capture)']);
  assert.deepEqual(found.area.map((node) => node.node), ['Ara']);
  assert.equal(spawnsOf(data, TABLES, 'Lancer'), null);
});

void test('spawnHint: the first picks, else the planets of the area, with the total; none for an unknown enemy', () => {
  const many = ['A', 'B', 'C', 'D', 'E'].map((node) => ({ ...place('Mercury', node), source: null }));
  assert.deepEqual(spawnHint({ picks: many, area: [] }), { kind: 'picks', places: ['A (Mercury)', 'B (Mercury)', 'C (Mercury)'], total: 5 });
  assert.equal(HINT_NODES, 3);
  const area = [place('Mars', 'Ara'), place('Mars', 'Ares'), place('Earth', 'Cervantes')].map((node) => ({ ...node, source: null }));
  assert.deepEqual(spawnHint({ picks: [], area }), { kind: 'area', places: ['Mars', 'Earth'], total: 3 });
  assert.equal(spawnHint({ picks: [], area: [] }), null);
  assert.equal(spawnHint(null), null);
});

void test('spawnHint prefers the picks over the area, and names at most three planets of an area', () => {
  const at = (planet: string, node: string): SpawnPlace => ({ ...place(planet, node), source: null });
  const both = spawnHint({ picks: [at('Mercury', 'Elion')], area: [at('Mars', 'Ara'), at('Earth', 'Cervantes')] });
  assert.deepEqual(both, { kind: 'picks', places: ['Elion (Mercury)'], total: 1 });
  const planets = ['Mars', 'Earth', 'Venus', 'Ceres'].map((planet) => at(planet, `${planet} node`));
  assert.deepEqual(spawnHint({ picks: [], area: planets }), { kind: 'area', places: ['Mars', 'Earth', 'Venus'], total: 4 });
});

// DE's tables call Rusalka's Sabotage mission "Caches": the node has one table, so the link falls back to it.
void test('enemy lookup: Heavy Gunner lists the wiki\'s nodes, each with the mission table the page links to', () => {
  const spawns = must(lookup('source', 'Heavy Gunner').spawns, 'spawns');
  assert.deepEqual(spawns.picks.map((node) => node.source), ['Mercury/Elion (Capture)', 'Mercury/Caloris (Rescue)', 'Ceres/Lex (Capture)', 'Sedna/Rusalka (Caches)', 'Mars/Ara (Capture)']);
  assert.deepEqual(spawns.picks[0].levelRange, [7, 9]);
  // every linked source is a real lookup
  for (const node of [...spawns.picks, ...spawns.area]) {
    if (node.source) assert.ok(lookup('source', node.source).total > 0, node.source);
  }
});

void test('enemy lookup: an enemy no source places says null, not an empty or invented list', () => {
  const body = lookup('source', 'Lyon Allard');
  assert.equal(body.spawns, null);
  assert.ok(body.total > 0);
});

void test('a mission or relic lookup carries no spawns', () => {
  assert.equal('spawns' in lookup('source', 'Mercury/Elion (Capture)'), false);
  assert.equal('hints' in lookup('source', 'Mercury/Elion (Capture)'), false);
});

void test('item lookup: a hint per enemy line, null for an enemy without data, none for non-enemy sources', () => {
  const body = lookup('item', 'Blunderbuss');
  const hints = must(body.hints, 'hints');
  assert.deepEqual(hints['Heavy Gunner'], { kind: 'picks', places: ['Elion (Mercury)', 'Caloris (Mercury)', 'Lex (Ceres)'], total: 5 });
  assert.equal(hints['Narmer Butcher'], null);
  for (const line of body.drops.filter((drop) => drop.sectionLabel.startsWith('Enemy'))) assert.ok(line.source in hints, line.source);
  assert.equal(Object.keys(hints).length, new Set(body.drops.filter((drop) => drop.sectionLabel.startsWith('Enemy')).map((drop) => drop.source)).size);
  assert.equal('hints' in lookup('item', 'Nikana Prime Blueprint'), false, 'relic lines are no enemy lines');
});
