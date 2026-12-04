/**
 * DE's official drop tables (https://www.warframe.com/droptables): what drops where, at what rate.
 *
 * The page is one HTML file of plain tables, a section per `<h3 id>`. A table is a run of blocks
 * separated by blank rows; a block starts with a title row (the mission, relic, bounty or enemy)
 * and may have sub-headings (Rotation A, Stage 1) before its item rows.
 *
 * The "... by Mod / by Blueprint / by Resource" sections repeat the "by Source" ones the other
 * way round and are skipped; `dropsOf` and `dropsAt` look the rows up either way.
 */

/** Sections read from the page, by their `<h3 id>`. */
export const DROP_SECTIONS = {
  missionRewards: 'Mission', relicRewards: 'Relic', keyRewards: 'Key', transientRewards: 'Special reward', sortieRewards: 'Sortie',
  cetusRewards: 'Cetus bounty', solarisRewards: 'Orb Vallis bounty', deimosRewards: 'Cambion Drift bounty', zarimanRewards: 'Zariman bounty',
  entratiLabRewards: "Albrecht's Laboratories bounty", hexRewards: 'Hex bounty',
  modByAvatar: 'Enemy (mod)', blueprintByAvatar: 'Enemy (blueprint or item)', resourceByAvatar: 'Enemy (resource)',
  sigilByAvatar: 'Enemy (sigil)', additionalItemByAvatar: 'Enemy (additional item)', relicByAvatar: 'Enemy (relic)',
} as const;
export type DropSection = keyof typeof DROP_SECTIONS;

/** One line of a drop table. */
export interface Drop {
  item: string;
  /** The mission, relic, bounty or enemy. */
  source: string;
  section: DropSection;
  /** Rotation, bounty stage or relic refinement; '' if the source has none. */
  detail: string;
  /** DE's label: Common, Uncommon, Rare, Legendary... */
  rarity: string;
  /** Chance of this item when the table is rolled, in percent. */
  chance: number;
  /** For an enemy: chance that it rolls this table at all, in percent (can pass 100: several rolls). Null elsewhere. */
  tableChance: number | null;
}

/** The tables as shipped: names once, rows as indices into them. */
export interface DropData {
  source: string;
  fetchedAt: string;
  /** The page's own "Last Update" line. */
  updated: string;
  items: string[];
  sources: string[];
  details: string[];
  rarities: string[];
  /** [item, source, section, detail, rarity, chance, tableChance or -1], the first five as indices. */
  rows: [number, number, number, number, number, number, number][];
}

const SECTION_IDS = Object.keys(DROP_SECTIONS) as DropSection[];
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** A named or numeric character reference's text; the reference itself if it is unknown. */
function entity(whole: string, code: string): string {
  const lower = code.toLowerCase();
  if (lower.startsWith('#x')) return String.fromCodePoint(parseInt(lower.slice(2), 16));
  if (lower.startsWith('#')) return String.fromCodePoint(Number(lower.slice(1)));
  return ENTITIES[lower] ?? whole;
}

/** The text without its tags: after each "<", everything up to the next ">" is dropped. */
function stripTags(html: string): string {
  return html.split('<').map((part, index) => (index === 0 ? part : part.slice(part.indexOf('>') + 1))).join('');
}

function decode(html: string): string {
  return stripTags(html).replace(/&([#\w]+);/g, entity).split(/\s/).filter(Boolean).join(' ');
}

interface Cell {
  heading: boolean;
  text: string;
}

function cellsOf(row: string): Cell[] {
  return [...row.matchAll(/<(t[hd])\b[^>]*>(.*?)<\/\1>/gs)].map((match) => ({ heading: match[1] === 'th', text: decode(match[2]) }));
}

/** "Rare (7.69%)" as its label and percentage; null if the text is not a chance. */
function chanceOf(text: string): { rarity: string; chance: number } | null {
  const open = text.lastIndexOf('(');
  if (open < 0 || !text.endsWith('%)')) return null;
  const chance = Number(text.slice(open + 1, -2));
  return Number.isFinite(chance) ? { rarity: text.slice(0, open).trim(), chance } : null;
}

/** Where the walk through a table stands: the block's title and its current sub-headings. */
interface Position {
  source: string;
  refinement: string;
  rotation: string;
  stage: string;
  tableChance: number | null;
}

const START: Position = { source: '', refinement: '', rotation: '', stage: '', tableChance: null };

/** A block's first heading: "Axi A1 Relic (Intact)" names the relic and its refinement, an enemy carries its table's chance. */
function titled(section: DropSection, headings: string[]): Position {
  const relic = section === 'relicRewards' ? /^(.*) \((Intact|Exceptional|Flawless|Radiant)\)$/.exec(headings[0]) : null;
  const rolled = /Drop Chance:\s*([\d.]+)%/.exec(headings[1] ?? '');
  return { ...START, source: relic ? relic[1] : headings[0], refinement: relic ? relic[2] : '', tableChance: rolled ? Number(rolled[1]) : null };
}

/** The position after a heading row: the block's title first, then rotations, then stages inside a rotation. */
function headed(section: DropSection, at: Position, headings: string[]): Position {
  if (!at.source) return titled(section, headings);
  const text = headings[0];
  return text.startsWith('Rotation') ? { ...at, rotation: text, stage: '' } : { ...at, stage: text };
}

function dropAt(section: DropSection, at: Position, cells: Cell[]): Drop | null {
  const texts = cells.map((cell) => cell.text).filter(Boolean);
  const rolled = chanceOf(texts[texts.length - 1] ?? '');
  if (!rolled || texts.length < 2 || !at.source) return null;
  const detail = [at.refinement, at.rotation, at.stage].filter(Boolean).join(', ');
  return { item: texts[texts.length - 2], source: at.source, section, detail, rarity: rolled.rarity, chance: rolled.chance, tableChance: at.tableChance };
}

function dropsOfSection(section: DropSection, table: string): Drop[] {
  const drops: Drop[] = [];
  let at = START;
  for (const [, attributes, row] of table.matchAll(/<tr\b([^>]*)>(.*?)<\/tr>/gs)) {
    if (attributes.includes('blank-row')) {
      at = START;
      continue;
    }
    const cells = cellsOf(row);
    const headings = cells.filter((cell) => cell.heading && cell.text).map((cell) => cell.text);
    if (headings.length) {
      // "Source | Mod Drop Chance | Chance" column captions carry no position.
      if (headings[0] !== 'Source') at = headed(section, at, headings);
      continue;
    }
    const drop = dropAt(section, at, cells);
    if (drop) drops.push(drop);
  }
  return drops;
}

/** Every drop line of the sections in `DROP_SECTIONS`, in page order. */
export function parseDropTables(html: string): { updated: string; drops: Drop[] } {
  const updated = decode(/<b>Last Update:<\/b>([^<]*)/.exec(html)?.[1] ?? '');
  const drops: Drop[] = [];
  for (const [, id, table] of html.matchAll(/<h3 id="([^"]+)">[^<]*<\/h3>\s*<table>(.*?)<\/table>/gs)) {
    if ((SECTION_IDS as string[]).includes(id)) drops.push(...dropsOfSection(id as DropSection, table));
  }
  return { updated, drops };
}

/** The drop lines as the shipped file holds them: each name stored once. */
export function packDrops(drops: Drop[], meta: Pick<DropData, 'source' | 'fetchedAt' | 'updated'>): DropData {
  const tables = { items: new Map<string, number>(), sources: new Map<string, number>(), details: new Map<string, number>(), rarities: new Map<string, number>() };
  const index = (table: Map<string, number>, text: string): number => table.get(text) ?? table.set(text, table.size).size - 1;
  const rows = drops.map((drop): DropData['rows'][number] => [
    index(tables.items, drop.item), index(tables.sources, drop.source), SECTION_IDS.indexOf(drop.section),
    index(tables.details, drop.detail), index(tables.rarities, drop.rarity), drop.chance, drop.tableChance ?? -1,
  ]);
  return { ...meta, items: [...tables.items.keys()], sources: [...tables.sources.keys()], details: [...tables.details.keys()], rarities: [...tables.rarities.keys()], rows };
}

/** One shipped row as a drop line. */
export function unpackDrop(data: DropData, row: DropData['rows'][number]): Drop {
  return {
    item: data.items[row[0]], source: data.sources[row[1]], section: SECTION_IDS[row[2]], detail: data.details[row[3]],
    rarity: data.rarities[row[4]], chance: row[5], tableChance: row[6] < 0 ? null : row[6],
  };
}

/**
 * Chance per kill or per roll of the table, in percent: an enemy has to roll its table first.
 * A table chance above 100% means several rolls; the figure is then the expected drops, capped at certain.
 */
export function effectiveChance(drop: Drop): number {
  return drop.tableChance === null ? drop.chance : Math.min(100, (drop.tableChance * drop.chance) / 100);
}

const normal = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim();

/** Where an item drops, best chance first. `name` must be the whole item name, in any case. */
export function dropsOf(data: DropData, name: string): Drop[] {
  const wanted = normal(name);
  const item = data.items.findIndex((entry) => normal(entry) === wanted);
  if (item < 0) return [];
  return data.rows.filter((row) => row[0] === item).map((row) => unpackDrop(data, row)).sort((a, b) => effectiveChance(b) - effectiveChance(a));
}

/** What a mission, relic, bounty or enemy drops, in the page's order. `name` must be the whole source name, in any case. */
export function dropsAt(data: DropData, name: string): Drop[] {
  const wanted = normal(name);
  const source = data.sources.findIndex((entry) => normal(entry) === wanted);
  return source < 0 ? [] : data.rows.filter((row) => row[1] === source).map((row) => unpackDrop(data, row));
}

export interface DropMatch {
  name: string;
  kind: 'item' | 'source';
}

/** Items and sources whose name contains every word of the query, names that start with it first, at most `limit`. */
export function searchDrops(data: DropData, query: string, limit = 30): DropMatch[] {
  const words = normal(query).split(' ').filter(Boolean);
  if (!words.length) return [];
  const first = words[0];
  const found = (names: string[], kind: DropMatch['kind']): DropMatch[] =>
    names.filter((name) => words.every((word) => normal(name).includes(word))).map((name) => ({ name, kind }));
  const rank = (match: DropMatch): number => (normal(match.name).startsWith(first) ? 0 : 1);
  return [...found(data.items, 'item'), ...found(data.sources, 'source')]
    .sort((a, b) => rank(a) - rank(b) || a.name.length - b.name.length || a.name.localeCompare(b.name)).slice(0, limit);
}
