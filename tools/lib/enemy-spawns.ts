/**
 * Where an enemy spawns (#302), worked out from three public sources. None of them lists spawn nodes
 * per enemy (DE publishes no such table), so every location here is approximate and says which kind it is:
 *
 *   picks  the wiki enemy page's "Farming Locations" nodes, hand-picked by editors ("based on opinions").
 *          Also the nodes an enemy's module row names in `Missions` (Demolisher Heavy Gunner: Disruption).
 *   area   every node on the planets the wiki module row lists for the enemy (`Planets`), of the enemy's
 *          faction, narrowed to the row's mission types when it names any. The wiki says on which planet an
 *          enemy lives, not on which of its nodes.
 *
 * Nodes come from WFCD's warframe-worldstate-data (`solNodes`: name, planet, mission type, faction) with
 * the enemy level range of DE's Public Export (`ExportRegions`). An enemy none of this covers has no
 * entry; the UI says "spawn locations unknown" and never guesses.
 */
import { DROP_SECTIONS, unpackDrop, type DropData } from '../../src/drops/droptables.ts';
import type { EnemySpawnData, SpawnNode } from '../../src/drops/spawns.ts';
import type { LuaTable } from '../parse-lua.ts';

/** What the tools read: the three downloads and the wiki module rows by enemy name. */
export interface SpawnSources {
  solNodes: Record<string, { value: string; enemy?: string; type?: string }>;
  regions: { uniqueName: string; factionIndex?: number; minEnemyLevel?: number; maxEnemyLevel?: number }[];
  /** Module rows (`General` tables), by lower-case enemy name. */
  rows: Map<string, LuaTable>;
  /** "Farming Locations" wikitext by the title asked for, with the page it resolved to (a redirect lands on another enemy's page). */
  farming: Record<string, { page: string; section: string }>;
  /** When and from which export the downloads were made (data/raw/enemy-spawns/fetched.json). */
  meta?: { fetchedAt: string; regions: string };
}

export const SPAWN_SOURCES = {
  nodes: 'https://github.com/WFCD/warframe-worldstate-data/blob/master/data/solNodes.json',
  levels: 'https://content.warframe.com/PublicExport/Manifest (ExportRegions_en.json)',
  enemies: 'https://wiki.warframe.com/w/Module:Enemies/data',
  picks: 'https://wiki.warframe.com/ (each enemy page, "Farming Locations": {{MissionTable}})',
};

/** The wiki's faction names as the world state names the faction of a node. */
const NODE_FACTION: Record<string, string> = { Grineer: 'Grineer', 'Kuva Grineer': 'Grineer', Corpus: 'Corpus', Infested: 'Infested', Sentient: 'Sentient', Orokin: 'Orokin' };
/** Tile sets that star-chart nodes use. An enemy that also lives in an open world, on Railjack or in a bounty is not placed by planet. */
const NODE_TILESETS = new Set(['Grineer Settlement', 'Grineer Asteroid', 'Grineer Galleon', 'Grineer Shipyard', 'Grineer Forest', 'Grineer Sealab',
  'Grineer Asteroid Fortress', 'Kuva Fortress', 'Corpus Gas City', 'Corpus Outpost', 'Corpus Ship', 'Corpus Ice Planet', 'Orokin Moon', 'Orokin Tower',
  'Orokin Derelict', 'Infested Ship']);
/** Node types that are not places to farm: relays, PvP, and the world state's placeholder junction rows. */
const NOT_FARMABLE = new Set(['Relay', 'Conclave', 'Ancient Retribution']);
/** Open worlds: the wiki names them as a tile set, the world state as a "Free Roam" node of the same name. */
const OPEN_WORLDS = new Set(['Orb Vallis', 'Plains of Eidolon', 'Cambion Drift']);

const byText = (a: string, b: string): number => a.localeCompare(b);
function list(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return value && typeof value === 'object' ? Object.values(value as Record<string, unknown>).map(String) : [];
}
/** The row's tile sets. The modules spell the key TileSets, Tilesets (26 rows) and Tileset (7 rows). */
const tileSetsOf = (row: LuaTable): string[] => [...list(row.TileSets), ...list(row.Tilesets), ...list(row.Tileset)];
/** Node types that are not ground missions: an area list for a ground enemy leaves them out (picks the wiki names stay). */
const NOT_GROUND = /Skirmish|Volatile|Orphix|Archwing/;

/** DE's faction numbers of ExportRegions (checked against the world state: 0 Grineer, 1 Corpus, 2 Infested, 3 Orokin, 5 Sentient). */
const REGION_FACTION: Record<number, string> = { 0: 'Grineer', 1: 'Corpus', 2: 'Infested', 3: 'Orokin', 5: 'Sentient' };

/**
 * Farmable nodes of the world state, with levels and, where DE names one, the faction from the Public Export.
 * The world state calls Terminus and M Prime "Crossfire"; DE's own table says Infested, as the wiki's charger table does.
 */
export function spawnNodes(sources: Pick<SpawnSources, 'solNodes' | 'regions'>): SpawnNode[] {
  const levels = new Map(sources.regions.map((region) => [region.uniqueName, region]));
  const nodes: SpawnNode[] = [];
  for (const [id, entry] of Object.entries(sources.solNodes)) {
    const open = entry.value.lastIndexOf(' (');
    if (open < 0 || !entry.value.endsWith(')') || !entry.type || NOT_FARMABLE.has(entry.type)) continue;
    const region = levels.get(id);
    const planet = entry.value.slice(open + 2, -1);
    const faction = (region?.factionIndex === undefined ? undefined : REGION_FACTION[region.factionIndex]) ?? entry.enemy;
    // Zariman and Duviri enemies are not one faction's, and the Tenno hold only relays and PvP.
    if (!faction || ['Tenno', 'Crossfire', 'Duviri'].includes(faction) || planet === 'Zariman') continue;
    const range: [number, number] | undefined = region?.minEnemyLevel !== undefined && region.maxEnemyLevel !== undefined ? [region.minEnemyLevel, region.maxEnemyLevel] : undefined;
    nodes.push({ planet, node: entry.value.slice(0, open), missionType: entry.type, faction, ...(range && range[1] > 0 ? { levelRange: range } : {}) });
  }
  return uniqueNodes(nodes).sort((x, y) => x.planet.localeCompare(y.planet) || x.node.localeCompare(y.node));
}

/**
 * One node per planet, name and mission type. The world state lists some nodes again as event nodes
 * (Ganymede is SolNode87 and EventNode30 to 33); the copy with a level range wins.
 */
function uniqueNodes(nodes: SpawnNode[]): SpawnNode[] {
  const unique = new Map<string, SpawnNode>();
  for (const node of nodes) {
    const key = `${node.planet}/${node.node} (${node.missionType})`;
    const known = unique.get(key);
    if (!known || (!known.levelRange && node.levelRange)) unique.set(key, node);
  }
  return [...unique.values()];
}

/** Tables of a "Farming Locations" section: the heading above each ({{MissionTable|Elion|Caloris}}) and its node names. */
export function missionTables(section: string): { heading: string; nodes: string[] }[] {
  const tables: { heading: string; nodes: string[] }[] = [];
  let heading = '';
  for (const line of section.split('\n')) {
    if (line.startsWith(';')) heading = line.slice(1).replaceAll("'", '').trim();
    const table = /\{\{\s*MissionTable\s*\|([^}]*)\}\}/i.exec(line);
    if (table) tables.push({ heading, nodes: table[1].split('|').map((name) => name.trim().replace(/ \(Node\)$/i, '')).filter(Boolean) });
  }
  return tables;
}

/** Heading of a farming table as an enemy name: "Normal Heavy Gunner" is the plain enemy. */
const headingName = (heading: string): string => heading.replace(/^normal\s+/i, '').trim().toLowerCase();

/** The wiki page an enemy's farming section is on: its module row's link without the "#Variant" anchor, else its name. */
export function pageOf(name: string, row: LuaTable | undefined): string {
  const link = typeof row?.Link === 'string' ? row.Link : '';
  return (link.split('#')[0] || name).trim();
}

/** Page titles to download: every enemy in the drop tables. */
export function enemyPages(drops: DropData, modules: Record<string, unknown>[]): string[] {
  const rows = moduleRows(modules);
  return [...new Set(dropEnemies(drops).map((name) => pageOf(name, rows.get(name.toLowerCase()))))].sort(byText);
}

/** The module `General` tables by lower-case enemy name; the first row wins when two factions share a name. */
export function moduleRows(modules: Record<string, unknown>[]): Map<string, LuaTable> {
  const rows = new Map<string, LuaTable>();
  for (const module of modules) {
    for (const [name, entry] of Object.entries(module)) {
      const general = (entry as { General?: LuaTable }).General;
      if (general && !rows.has(name.toLowerCase())) rows.set(name.toLowerCase(), general);
    }
  }
  return rows;
}

/** The enemies of the drop tables, by the name the tables give them. */
export function dropEnemies(drops: DropData): string[] {
  const names = new Set<string>();
  for (const row of drops.rows) {
    const drop = unpackDrop(drops, row);
    if (DROP_SECTIONS[drop.section].startsWith('Enemy')) names.add(drop.source);
  }
  return [...names].sort(byText);
}

interface Place {
  index: Map<string, number[]>;
  nodes: SpawnNode[];
}

/** Nodes by lower-case name; a name two planets share maps to both. */
function placeIndex(nodes: SpawnNode[]): Place {
  const index = new Map<string, number[]>();
  nodes.forEach((node, at) => index.set(node.node.toLowerCase(), [...(index.get(node.node.toLowerCase()) ?? []), at]));
  return { index, nodes };
}

/** Node names to node indices. A name that is no farmable node, or that two planets share, is left out: the wiki table does not say which. */
function pickNodes(place: Place, names: string[]): number[] {
  return names.flatMap((name) => {
    const found = place.index.get(name.toLowerCase());
    return found?.length === 1 ? found : [];
  });
}

/** Indices of nodes matching a module row's planets, mission types and faction; [] when the row cannot place the enemy. */
function areaNodes(place: Place, row: LuaTable, missions: string[]): number[] {
  const tileSets = tileSetsOf(row);
  const worlds = place.nodes.flatMap((node, at) => (node.missionType === 'Free Roam' && OPEN_WORLDS.has(node.node) && tileSets.includes(node.node) ? [at] : []));
  const rest = tileSets.filter((set) => !OPEN_WORLDS.has(set));
  const faction = NODE_FACTION[typeof row.Faction === 'string' ? row.Faction : ''];
  if (!list(row.Planets).length || !faction || rest.some((set) => !NODE_TILESETS.has(set)) || (worlds.length > 0 && rest.length === 0)) return worlds;
  return [...worlds, ...planetNodes(place, list(row.Planets), faction, missions)];
}

/** Star-chart nodes on `planets` held by `faction`, of the row's mission types when it names any. */
function planetNodes(place: Place, planets: string[], faction: string, missions: string[]): number[] {
  const types = new Set(place.nodes.map((node) => node.missionType));
  const wanted = missions.filter((mission) => types.has(mission));
  // A row that names missions the world state has no type for (a quest, a bounty) cannot be placed by planet.
  if (missions.length && !wanted.length && !missions.every((mission) => place.index.has(mission.toLowerCase()))) return [];
  return place.nodes.flatMap((node, at) => (node.missionType !== 'Free Roam' && !NOT_GROUND.test(node.missionType) && planets.includes(node.planet) && node.faction === faction && (!wanted.length || wanted.includes(node.missionType)) ? [at] : []));
}

/** The tables of the enemy's page that are about this enemy: its own heading, or the page's one unlabelled table when the page is the enemy's own. */
function ownTables(name: string, row: LuaTable | undefined, farming: SpawnSources['farming']): { heading: string; nodes: string[] }[] {
  const wanted = name.toLowerCase();
  const found = farming[pageOf(name, row)] as SpawnSources['farming'][string] | undefined;
  const tables = missionTables(found?.section ?? '');
  const own = tables.filter((table) => headingName(table.heading) === wanted);
  // A variant on a shared or redirected page (Kuva Drahk Master on Drahk Master) is not the page's enemy: the table is not its own.
  const isPage = found?.page.toLowerCase() === wanted;
  return own.length || tables.length !== 1 || tables[0].heading || !isPage ? own : tables;
}

/** One enemy's picks and area nodes. */
function placeEnemy(place: Place, name: string, row: LuaTable | undefined, farming: SpawnSources['farming']): { picks: number[]; area: number[] } {
  const missions = row ? list(row.Missions) : [];
  const picks = [...new Set([...ownTables(name, row, farming).flatMap((table) => pickNodes(place, table.nodes)), ...pickNodes(place, missions)])];
  const area = row ? areaNodes(place, row, missions).filter((at) => !picks.includes(at)) : [];
  return { picks, area };
}

/** The shipped data: an entry for every drop-table enemy that has at least one location. */
export function buildEnemySpawns(drops: DropData, sources: SpawnSources): EnemySpawnData {
  const place = placeIndex(spawnNodes(sources));
  const enemies: EnemySpawnData['enemies'] = {};
  for (const name of dropEnemies(drops)) {
    const found = placeEnemy(place, name, sources.rows.get(name.toLowerCase()), sources.farming);
    if (found.picks.length || found.area.length) enemies[name] = found;
  }
  return { sources: sources.meta ? { ...SPAWN_SOURCES, fetchedAt: sources.meta.fetchedAt, regionsExport: sources.meta.regions } : SPAWN_SOURCES, nodes: place.nodes, enemies };
}
