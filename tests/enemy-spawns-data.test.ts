/**
 * Enemy spawn data (#302): the derivation in tools/lib/enemy-spawns.ts on small sources, the shipped
 * data/enemy-spawns.json pinned for well-known enemies against the sources it cites, and
 * tools/patch-enemy-spawns.ts --check (exit 1 on stale data).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildEnemySpawns, missionTables, moduleRows, spawnNodes, type SpawnSources } from '../tools/lib/enemy-spawns.ts';
import { readSpawnSources, spawnFileText } from '../tools/patch-enemy-spawns.ts';
import { packDrops, type Drop, type DropData } from '../src/drops/droptables.ts';
import type { EnemySpawnData } from '../src/drops/spawns.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const RAW = join(ROOT, 'data/raw/enemy-spawns');

const array = (...values: string[]): Record<string, string> => Object.fromEntries(values.map((value, at) => [String(at + 1), value]));
const row = (general: Record<string, unknown>): { General: Record<string, unknown> } => ({ General: general });

/** A world in miniature: Mercury, Ceres, Mars, Venus and a relay, a Zariman node, two nodes called Lex. */
const SOURCES: SpawnSources = {
  solNodes: {
    SolNode1: { value: 'Elion (Mercury)', enemy: 'Grineer', type: 'Capture' },
    SolNode2: { value: 'Caloris (Mercury)', enemy: 'Grineer', type: 'Rescue' },
    SolNode3: { value: 'Lex (Ceres)', enemy: 'Grineer', type: 'Capture' },
    SolNode4: { value: 'Lex (Venus)', enemy: 'Corpus', type: 'Capture' },
    SolNode5: { value: 'Terminus (Mercury)', enemy: 'Crossfire', type: 'Sabotage' },
    SolNode6: { value: 'Ara (Mars)', enemy: 'Grineer', type: 'Capture' },
    SolNode7: { value: 'Olympus (Mars)', enemy: 'Grineer', type: 'Disruption' },
    SolNode8: { value: 'Orb Vallis (Venus)', enemy: 'Corpus', type: 'Free Roam' },
    SolNode9: { value: 'Larunda Relay (Venus)', enemy: 'Corpus', type: 'Relay' },
    SolNode10: { value: 'Everview Arc (Zariman)', enemy: 'Crossfire', type: 'Void Flood' },
    SolNode11: { value: 'Tessera (Venus)', enemy: 'Corpus', type: 'Defense' },
    SolNode12: { value: 'Kadesh (Mars)', enemy: 'Corpus', type: 'Capture' },
    SolNode13: { value: 'Crossroad (Mars)', enemy: 'Crossfire', type: 'Capture' },
    SolNode14: { value: 'Skirm (Venus)', enemy: 'Corpus', type: 'Skirmish' },
    SolNode15: { value: 'Wing (Mars)', enemy: 'Grineer', type: 'Extermination (Archwing)' },
    SolNode16: { value: 'Duvi (Mars)', enemy: 'Duviri', type: 'Capture' },
    SolNode17: { value: 'Tenno Spot (Mars)', enemy: 'Tenno', type: 'Capture' },
    SolNode18: { value: 'Orph (Mars)', enemy: 'Grineer', type: 'Orphix' },
    SolNode19: { value: 'Vola (Mars)', enemy: 'Grineer', type: 'Volatile' },
    // one name, one planet, two mission types: two nodes, not one
    SolNode20: { value: 'Twin (Jupiter)', enemy: 'Corpus', type: 'Capture' },
    SolNode21: { value: 'Twin (Jupiter)', enemy: 'Corpus', type: 'Survival' },
    // Ganymede is listed again as event nodes; the first copy has no levels
    EventNode30: { value: 'Ganymede (Jupiter)', enemy: 'Corpus', type: 'Disruption' },
    SolNode87: { value: 'Ganymede (Jupiter)', enemy: 'Corpus', type: 'Disruption' },
    EventNode31: { value: 'Ganymede (Jupiter)', enemy: 'Corpus', type: 'Disruption' },
  },
  regions: [
    { uniqueName: 'SolNode1', factionIndex: 0, minEnemyLevel: 7, maxEnemyLevel: 9 },
    { uniqueName: 'SolNode5', factionIndex: 2, minEnemyLevel: 8, maxEnemyLevel: 10 },
    { uniqueName: 'SolNode7', factionIndex: 0, minEnemyLevel: 15, maxEnemyLevel: 20 },
    { uniqueName: 'SolNode8', factionIndex: 1, minEnemyLevel: 0, maxEnemyLevel: 0 },
    // DE gives Zariman a faction; its enemies are nobody's, so the node stays out
    { uniqueName: 'SolNode10', factionIndex: 0, minEnemyLevel: 5, maxEnemyLevel: 9 },
    { uniqueName: 'SolNode87', factionIndex: 1, minEnemyLevel: 30, maxEnemyLevel: 35 },
  ],
  rows: moduleRows([{
    'Heavy Gunner': row({ Faction: 'Grineer', Link: 'Heavy Gunner' }),
    'Arid Heavy Gunner': row({ Faction: 'Grineer', Link: 'Heavy Gunner#Arid', Planets: array('Mars'), TileSets: array('Grineer Settlement') }),
    'Demolisher Heavy Gunner': row({ Faction: 'Grineer', Planets: array('Mars'), Missions: array('Disruption') }),
    'Vapos Crewman': row({ Faction: 'Corpus', Planets: array('Venus'), TileSets: array('Orb Vallis') }),
    'Mission Guest': row({ Faction: 'Grineer', Planets: array('Mars'), Missions: array('The Index') }),
    'Railjack Lancer': row({ Faction: 'Grineer', Planets: array('Mars'), TileSets: array('Free Space') }),
    'Drift Crewman': row({ Faction: 'Corpus', Planets: array('Venus'), TileSets: array('Orb Vallis', 'Corpus Gas City') }),
    'Tech Crewman': row({ Faction: 'Corpus', Planets: array('Venus'), TileSets: array('Corpus Gas City') }),
    Lurker: row({ Faction: 'Infested', Link: 'Lurker' }),
    'Kuva Lurker': row({ Faction: 'Infested', Link: 'Lurker#Kuva' }),
    'Detron Lurker': row({ Faction: 'Infested', Link: 'Detron Lurker' }),
    'Pick And Area': row({ Faction: 'Grineer', Planets: array('Mars') }),
    'Named Node Guest': row({ Faction: 'Grineer', Missions: array('Elion') }),
    'Deep Crewman': row({ Faction: 'Corpus', Planets: array('Venus'), Tilesets: array('Deepmines') }),
    'String Crewman': row({ Faction: 'Corpus', Planets: array('Venus'), Tileset: 'Deepmines' }),
    'Ganymede Guest': row({ Faction: 'Corpus' }),
  }]),
  farming: {
    'Heavy Gunner': { page: 'Heavy Gunner', section: ";Normal Heavy Gunner\n{{MissionTable|Elion|Caloris|Lex}}\n;Kuva Heavy Gunner\n{{MissionTable|Ara}}" },
    Lurker: { page: 'Lurker', section: '{{MissionTable|Terminus|Nowhere Node}}' },
    // a variant that redirects to another enemy's page: its title is the variant's, the page the base enemy's
    'Detron Lurker': { page: 'Lurker', section: '{{MissionTable|Terminus|Nowhere Node}}' },
    'Pick And Area': { page: 'Pick And Area', section: '{{MissionTable|Ara}}' },
    'Ganymede Guest': { page: 'Ganymede Guest', section: '{{MissionTable|Ganymede}}' },
  },
};

const ENEMIES = ['Heavy Gunner', 'Arid Heavy Gunner', 'Demolisher Heavy Gunner', 'Vapos Crewman', 'Mission Guest', 'Railjack Lancer', 'Tech Crewman', 'Drift Crewman', 'Lurker', 'Kuva Lurker',
  'Detron Lurker', 'Pick And Area', 'Named Node Guest', 'Deep Crewman', 'String Crewman', 'Ganymede Guest', 'Unknown Eximus'];
const drop = (source: string): Drop => ({ item: 'Vitality', source, section: 'modByAvatar', detail: '', rarity: 'Common', chance: 1, tableChance: 1 });
const DROPS: DropData = packDrops(ENEMIES.map(drop), { source: 'test', fetchedAt: '', updated: '' });

const built = buildEnemySpawns(DROPS, SOURCES);
/** Node names of an enemy's `picks` or `area`, in file order. */
const names = (enemy: string, kind: 'picks' | 'area'): string[] | undefined => (built.enemies as Partial<EnemySpawnData['enemies']>)[enemy]?.[kind].map((at) => built.nodes[at].node);

void test('picks come from the wiki farming table under the enemy\'s own heading, "Normal" dropped', () => {
  // Lex is two nodes (Ceres, Venus): the table does not say which, so neither is claimed. The Kuva table is another enemy's.
  assert.deepEqual(names('Heavy Gunner', 'picks'), ['Elion', 'Caloris']);
  assert.deepEqual(names('Heavy Gunner', 'area'), []);
});

void test('area is the planet and faction of the module row, narrowed to the row\'s mission types', () => {
  assert.deepEqual(names('Arid Heavy Gunner', 'area'), ['Ara', 'Olympus']);
  assert.deepEqual(names('Demolisher Heavy Gunner', 'area'), ['Olympus']);
  assert.deepEqual(names('Arid Heavy Gunner', 'picks'), []);
});

void test('an open-world enemy gets the open world, not every node of its planet', () => {
  assert.deepEqual(names('Vapos Crewman', 'area'), ['Orb Vallis']);
  assert.deepEqual(names('Tech Crewman', 'area'), ['Lex', 'Tessera']);
  // both: the open world and the star-chart nodes of its planet
  assert.deepEqual(names('Drift Crewman', 'area'), ['Orb Vallis', 'Lex', 'Tessera']);
});

void test('an enemy no source can place has no entry: quests, Railjack tile sets, and names without a row', () => {
  for (const enemy of ['Mission Guest', 'Railjack Lancer', 'Unknown Eximus']) assert.equal(built.enemies[enemy], undefined, enemy);
});

void test('a table node the world state does not have is left out, not invented', () => {
  assert.deepEqual(names('Lurker', 'picks'), ['Terminus']);
});

void test('nodes: relays and Zariman are not farmable, DE\'s faction beats the world state\'s "Crossfire", levels come from the export', () => {
  const nodes = spawnNodes(SOURCES);
  assert.equal(nodes.some((node) => node.node.includes('Relay') || node.planet === 'Zariman'), false);
  assert.equal(nodes.find((node) => node.node === 'Terminus')?.faction, 'Infested');
  assert.deepEqual(nodes.find((node) => node.node === 'Elion')?.levelRange, [7, 9]);
  assert.equal(nodes.find((node) => node.node === 'Orb Vallis')?.levelRange, undefined, 'level 0-0 is no range');
  assert.equal(nodes.find((node) => node.node === 'Caloris')?.levelRange, undefined, 'no region, no range');
});

void test('missionTables reads each {{MissionTable}} with the heading above it', () => {
  const tables = missionTables(";Charger\n{{MissionTable|Tikal|Terminus|M Prime}}\n\n;'''Carrion Charger'''\nThey spawn on dead ones.\n{{MissionTable|Memphis|Lex (Node)}}");
  assert.deepEqual(tables, [{ heading: 'Charger', nodes: ['Tikal', 'Terminus', 'M Prime'] }, { heading: 'Carrion Charger', nodes: ['Memphis', 'Lex'] }]);
  assert.deepEqual(missionTables('no tables here'), []);
});

void test('a variant on a shared or redirected page does not inherit the base enemy\'s unlabelled table', () => {
  assert.deepEqual(names('Lurker', 'picks'), ['Terminus']);
  // Kuva Lurker links to Lurker#Kuva, Detron Lurker redirects to Lurker: the table is the Lurker's
  for (const variant of ['Kuva Lurker', 'Detron Lurker']) assert.equal(built.enemies[variant], undefined, variant);
  // an unlabelled table on the enemy's own page is its own
  assert.deepEqual(names('Pick And Area', 'picks'), ['Ara']);
});

void test('area leaves out the picks, and picks come from the row\'s Missions when it names a node', () => {
  assert.deepEqual(names('Pick And Area', 'area'), ['Olympus']);
  assert.deepEqual(names('Named Node Guest', 'picks'), ['Elion']);
  assert.deepEqual(names('Named Node Guest', 'area'), []);
});

void test('a node listed twice (event nodes) is one node, the copy with levels', () => {
  const ganymede = built.nodes.filter((node) => node.node === 'Ganymede');
  assert.equal(ganymede.length, 1);
  assert.deepEqual(ganymede[0].levelRange, [30, 35]);
  // so a table can pick it: a name two copies shared used to be ambiguous
  assert.deepEqual(names('Ganymede Guest', 'picks'), ['Ganymede']);
});

void test('nodes that share a planet and a name but not a mission type are both kept', () => {
  assert.deepEqual(built.nodes.filter((node) => node.node === 'Twin').map((node) => node.missionType).sort((a, b) => a.localeCompare(b)), ['Capture', 'Survival']);
});

void test('Orphix and Volatile nodes exist, but no area holds them', () => {
  assert.deepEqual(built.nodes.filter((node) => ['Orph', 'Vola', 'Skirm', 'Wing'].includes(node.node)).length, 4);
  for (const found of Object.values(built.enemies)) {
    for (const at of found.area) assert.doesNotMatch(built.nodes[at].missionType, /Skirmish|Volatile|Orphix|Archwing/);
  }
  assert.deepEqual(names('Arid Heavy Gunner', 'area'), ['Ara', 'Olympus']);
});

void test('area keeps ground nodes of the enemy\'s faction: no Skirmish, Archwing, other factions or unplaceable factions', () => {
  assert.deepEqual(names('Arid Heavy Gunner', 'area'), ['Ara', 'Olympus']);
  assert.deepEqual(names('Tech Crewman', 'area'), ['Lex', 'Tessera']);
  assert.equal(built.nodes.some((node) => ['Crossfire', 'Tenno', 'Duviri'].includes(node.faction)), false);
  assert.equal(built.nodes.some((node) => node.planet === 'Zariman'), false);
});

void test('a tile set of a special place (Deepmines), spelled TileSets, Tilesets or Tileset, keeps the enemy off the planet\'s nodes', () => {
  for (const enemy of ['Deep Crewman', 'String Crewman']) assert.equal(built.enemies[enemy], undefined, enemy);
});

// --- the shipped data, pinned against the sources it cites -------------------------------------

const shipped = JSON.parse(readFileSync(join(ROOT, 'data/enemy-spawns.json'), 'utf8')) as EnemySpawnData;
const shippedPlaces = (enemy: string, kind: 'picks' | 'area'): string[] =>
  ((shipped.enemies as Partial<EnemySpawnData['enemies']>)[enemy]?.[kind] ?? []).map((at) => `${shipped.nodes[at].node} (${shipped.nodes[at].planet}, ${shipped.nodes[at].missionType})`);

void test('pin: Heavy Gunner = the nodes of the wiki page\'s Farming Locations table (https://wiki.warframe.com/w/Heavy_Gunner)', () => {
  // {{MissionTable|Elion|Caloris|Lex|Rusalka|Ara}}
  assert.deepEqual(shippedPlaces('Heavy Gunner', 'picks'), [
    'Elion (Mercury, Capture)', 'Caloris (Mercury, Rescue)', 'Lex (Ceres, Capture)', 'Rusalka (Sedna, Sabotage)', 'Ara (Mars, Capture)',
  ]);
});

void test('pin: Charger = the wiki page\'s table, with Terminus and M Prime Infested as DE\'s ExportRegions has them (https://wiki.warframe.com/w/Charger)', () => {
  // {{MissionTable|Tikal|Terminus|M Prime|Isos|Horend}}
  assert.deepEqual(shippedPlaces('Charger', 'picks').sort((a, b) => a.localeCompare(b)), [
    'Horend (Deimos, Capture)', 'Isos (Eris, Capture)', 'M Prime (Mercury, Extermination)', 'Terminus (Mercury, Sabotage)', 'Tikal (Earth, Dark Sector Excavation)',
  ]);
  for (const at of shipped.enemies.Charger.picks) assert.ok(['Infested'].includes(shipped.nodes[at].faction), shipped.nodes[at].node);
});

void test('pin: Demolisher Heavy Gunner = Disruption on its module row\'s planets Mars, Sedna and Kuva Fortress (https://wiki.warframe.com/w/Module:Enemies/data/grineer)', () => {
  assert.deepEqual(shippedPlaces('Demolisher Heavy Gunner', 'area').sort((a, b) => a.localeCompare(b)), [
    'Kappa (Sedna, Disruption)', 'Olympus (Mars, Disruption)', 'Tamu (Kuva Fortress, Disruption)',
  ]);
});

void test('pin: Corpus Tech has no table, so it is its module row\'s planets only: Corpus nodes of Venus, Mars, Jupiter, Neptune, Pluto and Europa', () => {
  assert.deepEqual(shipped.enemies['Corpus Tech'].picks, []);
  const planets = new Set(shipped.enemies['Corpus Tech'].area.map((at) => shipped.nodes[at].planet));
  // The row also lists Earth and Eris, where DE has no Corpus node.
  assert.deepEqual([...planets].sort((a, b) => a.localeCompare(b)), ['Europa', 'Jupiter', 'Mars', 'Neptune', 'Pluto', 'Venus']);
  for (const at of shipped.enemies['Corpus Tech'].area) assert.equal(shipped.nodes[at].faction, 'Corpus');
});

void test('shipped nodes are unique by planet, name and mission type, and not Zariman, Crossfire, Tenno or Duviri (runs in CI)', () => {
  const keys = shipped.nodes.map((node) => `${node.planet}/${node.node} (${node.missionType})`);
  assert.equal(new Set(keys).size, keys.length, 'a node is listed twice');
  assert.equal(shipped.nodes.filter((node) => node.node === 'Ganymede').length, 1);
  for (const node of shipped.nodes) {
    assert.ok(!['Crossfire', 'Tenno', 'Duviri'].includes(node.faction), `${node.node}: ${node.faction}`);
    assert.notEqual(node.planet, 'Zariman', node.node);
  }
});

void test('shipped enemies index real nodes, once each, picks and area apart, and no area holds a Skirmish, Volatile, Orphix or Archwing node (runs in CI)', () => {
  for (const [enemy, found] of Object.entries(shipped.enemies)) {
    const all = [...found.picks, ...found.area];
    assert.equal(new Set(all).size, all.length, `${enemy}: a node twice or in both lists`);
    for (const at of all) assert.ok(Number.isInteger(at) && at >= 0 && at < shipped.nodes.length, `${enemy}: index ${String(at)}`);
    for (const at of found.area) assert.doesNotMatch(shipped.nodes[at].missionType, /Skirmish|Volatile|Orphix|Archwing/, enemy);
  }
});

void test('pin: variants on a base enemy\'s page get no table of their own (Kuva Drahk Master, Deimos Leaper, Detron Crewman)', () => {
  assert.equal(shipped.enemies['Kuva Drahk Master'], undefined);
  assert.deepEqual(shippedPlaces('Deimos Leaper', 'picks'), []);
  // the base enemy keeps its table: Detron Crewman is the page's own
  assert.deepEqual(shippedPlaces('Detron Crewman', 'picks'), ['Tessera (Venus, Defense)', 'Copernicus (Lua, Capture)', 'Tycho (Lua, Survival)']);
});

void test('every shipped enemy is a drop-table enemy with at least one place, and every index points at a node', () => {
  const drops = JSON.parse(readFileSync(join(ROOT, 'data/drops.json'), 'utf8')) as DropData;
  for (const [enemy, found] of Object.entries(shipped.enemies)) {
    assert.ok(drops.sources.includes(enemy), `${enemy} is not in the drop tables`);
    assert.ok(found.picks.length + found.area.length > 0, `${enemy} has no place`);
    for (const at of [...found.picks, ...found.area]) assert.ok(shipped.nodes[at], `${enemy}: node ${String(at)}`);
  }
  assert.ok(Object.keys(shipped.enemies).length >= 250, 'coverage fell below the 284 of 1086 of 2026-12-14');
});

// --- the tool's --check --------------------------------------------------------------------------

void test('the shipped file is what the cached downloads give (skipped without data/raw/enemy-spawns)', { skip: !existsSync(join(RAW, 'farming.json')) }, () => {
  const drops = JSON.parse(readFileSync(join(ROOT, 'data/drops.json'), 'utf8')) as DropData;
  assert.equal(spawnFileText(drops, readSpawnSources(RAW)), readFileSync(join(ROOT, 'data/enemy-spawns.json'), 'utf8'));
});

/** Runs the tool; `cwd` is the checkout, the folders it reads are in the arguments. */
function runTool(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [join(ROOT, 'tools/patch-enemy-spawns.ts'), ...args], { encoding: 'utf8', cwd: ROOT });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** The miniature world as the files the tool reads, in a temp folder, with the arguments that point the tool at it. */
function miniature(): { dir: string; args: string[]; out: string } {
  const dir = mkdtempSync(join(tmpdir(), 'wfcalc-spawns-'));
  const raw = join(dir, 'raw');
  mkdirSync(join(raw, 'modules'), { recursive: true });
  writeFileSync(join(raw, 'modules/grineer.lua'), 'return { ["Heavy Gunner"] = { General = { Faction = "Grineer", Link = "Heavy Gunner" } } }');
  writeFileSync(join(raw, 'solNodes.json'), JSON.stringify(SOURCES.solNodes));
  writeFileSync(join(raw, 'regions.json'), JSON.stringify({ ExportRegions: SOURCES.regions }));
  writeFileSync(join(raw, 'farming.json'), JSON.stringify(SOURCES.farming));
  writeFileSync(join(dir, 'drops.json'), JSON.stringify(DROPS));
  const out = join(dir, 'enemy-spawns.json');
  return { dir, args: [`--raw=${raw}`, `--drops=${join(dir, 'drops.json')}`, `--out=${out}`], out };
}

const picksOf = (file: string): number => (JSON.parse(readFileSync(file, 'utf8')) as EnemySpawnData).enemies['Heavy Gunner'].picks.length;

void test('--check exits 1 when the file is missing or stale, 0 once the tool has written it, 1 again after a source changes', () => {
  const { dir, args, out } = miniature();
  try {
    assert.equal(runTool([...args, '--check']).status, 1, 'no file yet');
    assert.equal(runTool(args).status, 0);
    assert.equal(picksOf(out), 2);
    const fresh = runTool([...args, '--check']);
    assert.equal(fresh.status, 0);
    assert.match(fresh.stdout, /up to date/);
    // The wiki table grows a node: the written file is now stale.
    writeFileSync(join(dir, 'raw/farming.json'), JSON.stringify({ ...SOURCES.farming, 'Heavy Gunner': { page: 'Heavy Gunner', section: ';Heavy Gunner\n{{MissionTable|Elion|Caloris|Ara}}' } }));
    const stale = runTool([...args, '--check']);
    assert.equal(stale.status, 1);
    assert.match(stale.stdout, /stale/);
    // --check writes nothing
    assert.equal(picksOf(out), 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test('the tool refuses a raw folder without downloads instead of writing an empty file', () => {
  const { dir, out } = miniature();
  try {
    const result = runTool([`--raw=${join(dir, 'nothing')}`, `--out=${out}`]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /fetch-enemy-spawns/);
    assert.equal(existsSync(out), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
