/**
 * Where an enemy spawns (#302): data/enemy-spawns.json, written by tools/patch-enemy-spawns.ts from the
 * wiki's enemy pages and modules, WFCD's node list and DE's Public Export. The sources do not list spawn
 * nodes per enemy, so every location is approximate and carries its kind (see tools/lib/enemy-spawns.ts):
 *
 *   picks  nodes the wiki's editors name for the enemy ("based on opinions")
 *   area   nodes of the planets and faction the wiki gives the enemy, a planet-wide guess
 *
 * An enemy the data does not cover has no entry: callers say "spawn locations unknown".
 */
import type { DropData } from './droptables.ts';

/** One star-chart node. */
export interface SpawnNode {
  planet: string;
  node: string;
  missionType: string;
  faction: string;
  /** Enemy levels of the node, [min, max]. */
  levelRange?: [number, number];
}

/** data/enemy-spawns.json: the nodes once, each enemy as indices into them. */
export interface EnemySpawnData {
  sources: Record<string, string>;
  nodes: SpawnNode[];
  /** By enemy name: `picks` are the wiki's hand-picked nodes, `area` the planet-and-faction matches (without the picks). */
  enemies: Record<string, { picks: number[]; area: number[] }>;
}

/** A node as the UI lists it: `source` names its mission table in the drop tables (for `showDrops`), null if the tables have none. */
export interface SpawnPlace extends SpawnNode {
  source: string | null;
}

export interface EnemySpawns {
  picks: SpawnPlace[];
  area: SpawnPlace[];
}

const missionNames = new WeakMap<DropData, Map<string, string[]>>();

/** The drop tables' mission sources by lower-case "planet/node", built once per table. */
function missionsByNode(drops: DropData): Map<string, string[]> {
  let index = missionNames.get(drops);
  if (!index) {
    index = new Map();
    for (const source of drops.sources) {
      const open = source.lastIndexOf(' (');
      if (open <= 0 || !source.includes('/')) continue;
      const key = source.slice(0, open).toLowerCase();
      index.set(key, [...(index.get(key) ?? []), source]);
    }
    missionNames.set(drops, index);
  }
  return index;
}

/** The drop tables' name of a node ("Mercury/Elion (Capture)"): the one of its type or, failing that, the node's only mission table. */
export function missionSource(drops: DropData, node: SpawnNode): string | null {
  const found = missionsByNode(drops).get(`${node.planet}/${node.node}`.toLowerCase()) ?? [];
  const own = found.filter((source) => source.toLowerCase().endsWith(`(${node.missionType.toLowerCase()})`));
  const pick = own.length ? own : found;
  return pick.length === 1 ? pick[0] : null;
}

/** One enemy's locations; null when the data has none: unknown, never guessed. */
export function spawnsOf(data: EnemySpawnData, drops: DropData, name: string): EnemySpawns | null {
  const wanted = name.trim().toLowerCase();
  const key = Object.keys(data.enemies).find((enemy) => enemy.toLowerCase() === wanted);
  if (!key) return null;
  const place = (at: number): SpawnPlace => ({ ...data.nodes[at], source: missionSource(drops, data.nodes[at]) });
  return { picks: data.enemies[key].picks.map(place), area: data.enemies[key].area.map(place) };
}

/** Longest list of nodes a hint on a drop line names. */
export const HINT_NODES = 3;

/** An item lookup's hint for one enemy: its first picks (or, with none, the planets of its area) and how many places there are. */
export interface SpawnHint {
  kind: 'picks' | 'area';
  /** "Elion (Mercury)" for a pick, the planet for an area. */
  places: string[];
  total: number;
}

export function spawnHint(spawns: EnemySpawns | null): SpawnHint | null {
  if (!spawns) return null;
  if (spawns.picks.length) return { kind: 'picks', places: spawns.picks.slice(0, HINT_NODES).map((node) => `${node.node} (${node.planet})`), total: spawns.picks.length };
  const planets = [...new Set(spawns.area.map((node) => node.planet))];
  return spawns.area.length ? { kind: 'area', places: planets.slice(0, HINT_NODES), total: spawns.area.length } : null;
}
