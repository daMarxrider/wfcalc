/**
 * The reference tabs' endpoints: DE's drop tables, Baro Ki'Teer's history and forecast, the
 * Prime release history and forecast, and what Baro and Varzia offer right now (world state).
 *
 * The data files are read on first use, not at start-up: 1.2 MB of drop lines that only this
 * tab needs. See docs/api.md for the endpoints.
 */
import { readFileSync } from 'node:fs';
import { baroBacktest, baroForecast, baroHistory, nextVisitDate, type BaroBacktest, type BaroData } from './baro.ts';
import { primeBacktest, primeForecast, primeHistory, primePace, standalonePrimes, type PrimeData } from './primes.ts';
import { recipeOf, type RecipeData } from './recipes.ts';
import { DROP_SECTIONS, dropsAt, dropsOf, effectiveChance, searchDrops, unpackDrop, type Drop, type DropData } from './droptables.ts';
import { spawnHint, spawnsOf, type EnemySpawnData } from './spawns.ts';
import { BARO_PERIOD, readDeWorldState, traderView, type WorldState, type WorldStateData } from './worldstate.ts';

const DROPS_PATH = new URL('../../data/drops.json', import.meta.url).pathname;
const SPAWNS_PATH = new URL('../../data/enemy-spawns.json', import.meta.url).pathname;
const BARO_PATH = new URL('../../data/baro.json', import.meta.url).pathname;
const PRIMES_PATH = new URL('../../data/primes.json', import.meta.url).pathname;
const RECIPES_PATH = new URL('../../data/recipes.json', import.meta.url).pathname;
const WORLD_STATE_PATH = new URL('../../data/worldstate.json', import.meta.url).pathname;
/** Lines sent for one item or source; "Endo" alone has several hundred. */
const MAX_LINES = 300;

let drops: DropData | null = null;
let spawns: EnemySpawnData | null = null;
let baro: BaroData | null = null;
let backtest: BaroBacktest | null = null;
let primes: PrimeData | null = null;
let recipes: RecipeData | null = null;
let worldStateCopy: WorldStateData | null = null;

function dropData(): DropData {
  drops ??= JSON.parse(readFileSync(DROPS_PATH, 'utf8')) as DropData;
  return drops;
}

function baroData(): BaroData {
  baro ??= JSON.parse(readFileSync(BARO_PATH, 'utf8')) as BaroData;
  return baro;
}

/** Replays 60 visits; about a second, so it is its own request and kept afterwards. */
function backtestOnce(): BaroBacktest {
  backtest ??= baroBacktest(baroData());
  return backtest;
}

interface DropsReply {
  status: number;
  body: unknown;
}

/** A drop line as the UI shows it: the section's label and the chance per kill or roll. */
const shown = (drop: Drop): object => ({ ...drop, sectionLabel: DROP_SECTIONS[drop.section], effectiveChance: effectiveChance(drop) });

function spawnData(): EnemySpawnData {
  spawns ??= JSON.parse(readFileSync(SPAWNS_PATH, 'utf8')) as EnemySpawnData;
  return spawns;
}

const isEnemy = (drop: Drop): boolean => DROP_SECTIONS[drop.section].startsWith('Enemy');

/**
 * The extra a lookup carries about where enemies spawn (#302). An enemy lookup gets `spawns`, its locations or null
 * when the data has none ("spawn locations unknown"). An item lookup gets `hints`, one per enemy on its lines
 * (null for an enemy without locations). Lookups of other sources carry neither.
 */
function spawnFields(kind: 'item' | 'source', lines: Drop[]): object {
  const drops = dropData();
  if (kind === 'source') return isEnemy(lines[0]) ? { spawns: spawnsOf(spawnData(), drops, lines[0].source) } : {};
  const hints: Record<string, unknown> = {};
  for (const line of lines.filter(isEnemy)) hints[line.source] ??= spawnHint(spawnsOf(spawnData(), drops, line.source));
  return Object.keys(hints).length ? { hints } : {};
}

function linesReply(name: string, lines: Drop[], kind: 'item' | 'source'): DropsReply {
  if (!lines.length) return { status: 404, body: { error: `not in the drop tables: ${name}`, code: 'unknown_drop' } };
  const shownLines = lines.slice(0, MAX_LINES);
  return { status: 200, body: { name, total: lines.length, drops: shownLines.map(shown), updated: dropData().updated, ...spawnFields(kind, shownLines) } };
}

function baroReply(): DropsReply {
  const data = baroData();
  return {
    status: 200,
    body: {
      source: data.source, fetchedAt: data.fetchedAt, visits: data.visits.length, firstVisit: data.visits[0], lastVisit: data.visits[data.visits.length - 1],
      nextVisit: nextVisitDate(data), tennoConVisits: data.tennoCon.length, forecast: baroForecast(data), history: baroHistory(data),
    },
  };
}

function primesReply(): DropsReply {
  primes ??= JSON.parse(readFileSync(PRIMES_PATH, 'utf8')) as PrimeData;
  return {
    status: 200,
    body: {
      source: primes.source, fetchedAt: primes.fetchedAt, pace: primePace(primes), backtest: primeBacktest(primes),
      forecast: primeForecast(primes), history: primeHistory(primes), standalone: standalonePrimes(primes),
    },
  };
}

/** Where to get an item, in one line's worth: its best drop, or Baro's next visit; null if neither source lists it. */
export type ItemSource =
  | { kind: 'drop'; source: string; detail: string; sectionLabel: string; chance: number; places: number }
  | { kind: 'baro'; chance: number; medianWait: number; visitsAway: number; ducats: number; credits: number };

let bestDrops: Map<string, { best: Drop; places: number }> | null = null;

/** Each item's best line (highest chance per kill or roll) and how many lines it has; built once. */
function bestDropIndex(): Map<string, { best: Drop; places: number }> {
  if (bestDrops) return bestDrops;
  const data = dropData();
  bestDrops = new Map();
  for (const row of data.rows) {
    const drop = unpackDrop(data, row);
    const key = drop.item.toLowerCase();
    const known = bestDrops.get(key);
    if (!known) bestDrops.set(key, { best: drop, places: 1 });
    else bestDrops.set(key, { best: effectiveChance(drop) > effectiveChance(known.best) ? drop : known.best, places: known.places + 1 });
  }
  return bestDrops;
}

function baroSource(name: string): ItemSource | null {
  const data = baroData();
  const wanted = name.toLowerCase();
  const item = data.items.find((entry) => entry.name.toLowerCase() === wanted);
  const forecast = item ? baroForecast(data).find((entry) => entry.name === item.name) : undefined;
  return item && forecast
    ? { kind: 'baro', chance: forecast.chance, medianWait: forecast.medianWait, visitsAway: forecast.visitsAway, ducats: item.ducats, credits: item.credits }
    : null;
}

/** The drop tables first, then Baro; null for what neither lists (vendors, syndicates, quests, events). */
export function itemSource(name: string): ItemSource | null {
  const found = bestDropIndex().get(name.trim().toLowerCase());
  if (!found) return baroSource(name.trim());
  const { best, places } = found;
  return { kind: 'drop', source: best.source, detail: best.detail, sectionLabel: DROP_SECTIONS[best.section], chance: effectiveChance(best), places };
}

/** A weapon's Foundry recipe, each ingredient with where to get it. `recipe` is null for a weapon that is not built. */
function recipeReply(query: URLSearchParams): DropsReply {
  recipes ??= JSON.parse(readFileSync(RECIPES_PATH, 'utf8')) as RecipeData;
  const weapon = query.get('weapon') ?? '';
  const recipe = recipeOf(recipes, weapon);
  const ingredients = recipe?.ingredients.map((ingredient) => ({ ...ingredient, source: itemSource(ingredient.name) }));
  return { status: 200, body: { weapon, recipe: recipe ? { ...recipe, ingredients } : null } };
}

/** Reads the world state as it is now. The server reads DE's file; the Pages build sets WFCD's API (src/pages/api-worker.ts). */
export type LiveWorldState = (names: Record<string, string>) => Promise<WorldState>;
/** DE's file allows 25 seconds of caching; a minute is plenty for traders that stay days. */
const LIVE_TTL = 60_000;
let readLive: LiveWorldState = readDeWorldState;
let live: { at: number; state: Promise<WorldState> } | null = null;

export function setLiveWorldState(read: LiveWorldState): void {
  readLive = read;
  live = null;
}

/**
 * Baro and Varzia now: read live (once a minute at most), else from data/worldstate.json with the
 * reason the live read failed. Where each stands is worked out for this moment, also from an old copy.
 */
async function worldStateReply(): Promise<DropsReply> {
  worldStateCopy ??= JSON.parse(readFileSync(WORLD_STATE_PATH, 'utf8')) as WorldStateData;
  const now = Date.now();
  if (!live || now - live.at > LIVE_TTL) live = { at: now, state: readLive(worldStateCopy.names) };
  let state: WorldState = worldStateCopy;
  let error: string | null = null;
  try {
    state = await live.state;
  } catch (failure) {
    error = failure instanceof Error ? failure.message : String(failure);
  }
  return {
    status: 200,
    body: {
      source: state.source, fetchedAt: state.fetchedAt, live: error === null, error, now,
      baro: state.baro && traderView(state.baro, now, BARO_PERIOD), resurgence: state.resurgence && traderView(state.resurgence, now),
    },
  };
}

type Route = (query: URLSearchParams) => DropsReply | Promise<DropsReply>;

const ROUTES: Record<string, Route> = {
  '/api/drops': () => {
    const data = dropData();
    return { status: 200, body: { source: data.source, fetchedAt: data.fetchedAt, updated: data.updated, lines: data.rows.length, items: data.items.length, sources: data.sources.length } };
  },
  '/api/drops/search': (query) => ({ status: 200, body: searchDrops(dropData(), query.get('q') ?? '') }),
  '/api/drops/item': (query) => linesReply(query.get('name') ?? '', dropsOf(dropData(), query.get('name') ?? ''), 'item'),
  '/api/drops/best': (query) => ({ status: 200, body: { name: query.get('name') ?? '', source: itemSource(query.get('name') ?? '') } }),
  '/api/drops/source': (query) => linesReply(query.get('name') ?? '', dropsAt(dropData(), query.get('name') ?? ''), 'source'),
  '/api/baro': baroReply,
  '/api/baro/backtest': () => ({ status: 200, body: backtestOnce() }),
  '/api/primes': primesReply,
  '/api/recipe': recipeReply,
  '/api/worldstate': worldStateReply,
};

/** Answers a Drops tab request; null when `url` is not one of its endpoints. */
export function handleDropsApi(url: URL): DropsReply | Promise<DropsReply> | null {
  return Object.hasOwn(ROUTES, url.pathname) ? ROUTES[url.pathname](url.searchParams) : null;
}
