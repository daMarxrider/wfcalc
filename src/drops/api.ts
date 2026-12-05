/**
 * The reference tabs' endpoints: DE's drop tables, Baro Ki'Teer's history and forecast, and the
 * Prime release history and forecast.
 *
 * The data files are read on first use, not at start-up: 1.2 MB of drop lines that only this
 * tab needs. See docs/api.md for the endpoints.
 */
import { readFileSync } from 'node:fs';
import { baroBacktest, baroForecast, baroHistory, nextVisitDate, type BaroBacktest, type BaroData } from './baro.ts';
import { primeBacktest, primeForecast, primeHistory, primePace, standalonePrimes, type PrimeData } from './primes.ts';
import { DROP_SECTIONS, dropsAt, dropsOf, effectiveChance, searchDrops, type Drop, type DropData } from './droptables.ts';

const DROPS_PATH = new URL('../../data/drops.json', import.meta.url).pathname;
const BARO_PATH = new URL('../../data/baro.json', import.meta.url).pathname;
const PRIMES_PATH = new URL('../../data/primes.json', import.meta.url).pathname;
/** Lines sent for one item or source; "Endo" alone has several hundred. */
const MAX_LINES = 300;

let drops: DropData | null = null;
let baro: BaroData | null = null;
let backtest: BaroBacktest | null = null;
let primes: PrimeData | null = null;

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

function linesReply(name: string, lines: Drop[]): DropsReply {
  if (!lines.length) return { status: 404, body: { error: `not in the drop tables: ${name}`, code: 'unknown_drop' } };
  return { status: 200, body: { name, total: lines.length, drops: lines.slice(0, MAX_LINES).map(shown), updated: dropData().updated } };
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

type Route = (query: URLSearchParams) => DropsReply;

const ROUTES: Record<string, Route> = {
  '/api/drops': () => {
    const data = dropData();
    return { status: 200, body: { source: data.source, fetchedAt: data.fetchedAt, updated: data.updated, lines: data.rows.length, items: data.items.length, sources: data.sources.length } };
  },
  '/api/drops/search': (query) => ({ status: 200, body: searchDrops(dropData(), query.get('q') ?? '') }),
  '/api/drops/item': (query) => linesReply(query.get('name') ?? '', dropsOf(dropData(), query.get('name') ?? '')),
  '/api/drops/source': (query) => linesReply(query.get('name') ?? '', dropsAt(dropData(), query.get('name') ?? '')),
  '/api/baro': baroReply,
  '/api/baro/backtest': () => ({ status: 200, body: backtestOnce() }),
  '/api/primes': primesReply,
};

/** Answers a Drops tab request; null when `url` is not one of its endpoints. */
export function handleDropsApi(url: URL): DropsReply | null {
  return Object.hasOwn(ROUTES, url.pathname) ? ROUTES[url.pathname](url.searchParams) : null;
}
