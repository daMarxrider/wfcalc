/**
 * Baro Ki'Teer: how often his items have come back, and what the next visit is likely to hold.
 *
 * The history is the wiki's `Module:Baro/data` (tools/fetch-baro.ts): for every item the dates of
 * the visits that offered it, TennoCon relay visits left out (everything is on offer there).
 *
 * Time is counted in visits, not days: he comes every two weeks, weekly during some events.
 *
 * The forecast: an item's chance of being in a visit depends mostly on how many visits it has been
 * away. In the last three years a Primed mod came back within 5 visits about 2% of the time per
 * visit, and after 10 to 16 visits away about 20%. So the model is a return rate per item group and
 * visits away, counted over the last `WINDOW` visits, times how much more or less often this one
 * item has returned than its group. Back-tested on the last 60 visits (each predicted from earlier
 * visits only), the items it ranked highest were in the visit about 22% of the time, against 10%
 * for ranking by plain frequency. It narrows the field; it does not call the inventory.
 */

export interface BaroItem {
  name: string;
  /** The wiki's type: "Primed Mod (Rifle)", "Cosmetic (Syandana)", "Weapon"... */
  type: string;
  /** Wiki page of the item. */
  link: string;
  ducats: number;
  credits: number;
  /** Only sold around a yearly event; its return follows the calendar, not the rotation. */
  seasonal?: boolean;
  /** No longer sold. */
  discontinued?: boolean;
  /** Sold at every visit. */
  always?: boolean;
  /** Visits that offered it, ISO dates, ascending. */
  dates: string[];
}

export interface BaroData {
  source: string;
  fetchedAt: string;
  /** Every visit on record, ISO dates, ascending. */
  visits: string[];
  /** TennoCon relay visits, left out of `visits` and of every item's `dates`. */
  tennoCon: string[];
  items: BaroItem[];
}

export type BaroGroup = 'primed' | 'mod' | 'weapon' | 'cosmetic' | 'decoration' | 'collectible' | 'other';

/** Visits the return rates are counted over: three years of fortnights. */
export const WINDOW = 78;
/** Visits away beyond this count as this many: too few cases past it to tell them apart. */
export const MAX_AWAY = 30;
/** Weight of "this item behaves like its group" against the item's own record, in expected returns. */
const ITEM_PRIOR = 6;
/** Weight of the all-items rate against a group's own, in visits observed. */
const GROUP_PRIOR = 8;
const MIN_CHANCE = 1e-4;
const MAX_CHANCE = 0.97;
const COLLECTIBLES = new Set(['Glyph', 'Somachord', 'Emote', 'Color Palette', 'Captura Scene']);
const GROUP_PREFIXES: [string, BaroGroup][] = [['Primed Mod', 'primed'], ['Mod', 'mod'], ['Weapon', 'weapon'], ['Cosmetic', 'cosmetic'], ['Decoration', 'decoration']];

/** The rotation group of a wiki item type. */
export function baroGroup(type: string): BaroGroup {
  if (COLLECTIBLES.has(type)) return 'collectible';
  return GROUP_PREFIXES.find(([prefix]) => type.startsWith(prefix))?.[1] ?? 'other';
}

/** One past visit an item could have been in: how many visits it had been away, and whether it came. */
interface Trial {
  away: number;
  came: boolean;
}

/** Positions in `visits` of the visits that offered the item, ascending; dates not on record are dropped. */
function visitIndices(item: BaroItem, position: Map<string, number>): number[] {
  return item.dates.map((date) => position.get(date)).filter((index): index is number => index !== undefined);
}

/** The item's trials at the visits in [from, to), from the visit after its first appearance. */
function trialsOf(offered: number[], from: number, to: number): Trial[] {
  const trials: Trial[] = [];
  const present = new Set(offered);
  let last = 0;
  for (let visit = Math.max(offered[0] + 1, from); visit < to; visit++) {
    while (last + 1 < offered.length && offered[last + 1] < visit) last++;
    trials.push({ away: Math.min(visit - 1 - offered[last], MAX_AWAY), came: present.has(visit) });
  }
  return trials;
}

type Counts = Map<string, { came: number; trials: number }>;

function count(counts: Counts, key: string, came: boolean): void {
  const entry = counts.get(key) ?? { came: 0, trials: 0 };
  entry.came += came ? 1 : 0;
  entry.trials += 1;
  counts.set(key, entry);
}

/** What the forecast learned from the visits before `upTo`. */
interface Model {
  /** Chance that an item of this group, away for this many visits, is in a visit. */
  rate: (group: BaroGroup, away: number) => number;
  /** Each forecastable item: its visits before `upTo` and its trials inside the window. */
  records: Map<string, { item: BaroItem; offered: number[]; trials: Trial[] }>;
}

const forecastable = (item: BaroItem): boolean => !item.always && !item.discontinued;

/** Return rates by group and visits away, from the `WINDOW` visits before visit index `upTo`. */
function learn(data: BaroData, upTo: number): Model {
  const position = new Map(data.visits.map((date, index) => [date, index]));
  const byGroup: Counts = new Map();
  const overall: Counts = new Map();
  const records: Model['records'] = new Map();
  for (const item of data.items.filter(forecastable)) {
    const offered = visitIndices(item, position).filter((index) => index < upTo);
    if (!offered.length) continue;
    const trials = trialsOf(offered, Math.max(0, upTo - WINDOW), upTo);
    records.set(item.name, { item, offered, trials });
    for (const trial of trials) {
      count(byGroup, `${baroGroup(item.type)}:${String(trial.away)}`, trial.came);
      count(overall, String(trial.away), trial.came);
    }
  }
  const rate = (group: BaroGroup, away: number): number => {
    const all = overall.get(String(away)) ?? { came: 0, trials: 0 };
    const base = (all.came + 0.5) / (all.trials + 5);
    const own = byGroup.get(`${group}:${String(away)}`) ?? { came: 0, trials: 0 };
    return (own.came + GROUP_PRIOR * base) / (own.trials + GROUP_PRIOR);
  };
  return { rate, records };
}

/** How much more or less often the item returned in the window than its group's rates expect. */
function itemFactor(model: Model, group: BaroGroup, trials: Trial[]): number {
  const expected = trials.reduce((sum, trial) => sum + model.rate(group, trial.away), 0);
  const came = trials.filter((trial) => trial.came).length;
  return (came + ITEM_PRIOR) / (expected + ITEM_PRIOR);
}

const clamp = (chance: number): number => Math.min(MAX_CHANCE, Math.max(MIN_CHANCE, chance));

/** The smallest number of visits by which the item has returned with at least this probability. */
function visitsUntil(chanceAt: (visitsAhead: number) => number, probability: number): number {
  let missed = 1;
  for (let ahead = 1; ahead < 400; ahead++) {
    missed *= 1 - chanceAt(ahead);
    if (1 - missed >= probability) return ahead;
  }
  return 400;
}

export interface BaroForecast {
  name: string;
  type: string;
  group: BaroGroup;
  /** Chance of being offered at the next visit, 0..1. */
  chance: number;
  /** Visits since it was last offered; 0 = it was in the latest visit. */
  visitsAway: number;
  /** Half of such items are back within this many visits. */
  medianWait: number;
  /** Four in five are back within this many visits. */
  longWait: number;
  /** Its return follows a yearly event, so the figures above are unreliable. */
  seasonal: boolean;
}

/** The forecast for the visit with index `upTo`, from the visits before it. */
function forecastAt(data: BaroData, upTo: number): BaroForecast[] {
  const model = learn(data, upTo);
  return [...model.records.values()].map(({ item, offered, trials }) => {
    const group = baroGroup(item.type);
    const factor = itemFactor(model, group, trials);
    const visitsAway = upTo - 1 - offered[offered.length - 1];
    const chanceAt = (ahead: number): number => clamp(model.rate(group, Math.min(visitsAway + ahead - 1, MAX_AWAY)) * factor);
    return {
      name: item.name, type: item.type, group, chance: chanceAt(1), visitsAway,
      medianWait: visitsUntil(chanceAt, 0.5), longWait: visitsUntil(chanceAt, 0.8), seasonal: item.seasonal === true,
    };
  });
}

/** What the next visit is likely to hold: every item still sold, most likely first. */
export function baroForecast(data: BaroData): BaroForecast[] {
  return forecastAt(data, data.visits.length).sort((a, b) => b.chance - a.chance || a.name.localeCompare(b.name));
}

export interface BaroHistory {
  name: string;
  type: string;
  group: BaroGroup;
  ducats: number;
  credits: number;
  /** Times offered outside TennoCon. */
  appearances: number;
  firstOffered: string;
  lastOffered: string;
  /** Visits since it was last offered; 0 = it was in the latest visit. */
  visitsAway: number;
  /** Visits between one offering and the next (1 = two visits in a row), oldest first. */
  gaps: number[];
  /** Middle value of `gaps`; null if it has been offered once. */
  medianGap: number | null;
  longestGap: number | null;
  /** Share of the visits since its first that offered it, 0..1. */
  share: number;
  seasonal: boolean;
  discontinued: boolean;
  always: boolean;
}

const median = (sorted: number[]): number => (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;

/** Each item's record: how often it came, the gaps between its visits, how long it has been away. */
export function baroHistory(data: BaroData): BaroHistory[] {
  const position = new Map(data.visits.map((date, index) => [date, index]));
  const latest = data.visits.length - 1;
  return data.items.flatMap((item) => {
    const offered = visitIndices(item, position);
    if (!offered.length) return [];
    const gaps = offered.slice(1).map((index, i) => index - offered[i]);
    const ascending = [...gaps].sort((a, b) => a - b);
    return [{
      name: item.name, type: item.type, group: baroGroup(item.type), ducats: item.ducats, credits: item.credits,
      appearances: offered.length, firstOffered: data.visits[offered[0]], lastOffered: data.visits[offered[offered.length - 1]],
      visitsAway: latest - offered[offered.length - 1], gaps,
      medianGap: gaps.length ? median(ascending) : null, longestGap: gaps.length ? ascending[ascending.length - 1] : null,
      share: offered.length / (latest - offered[0] + 1),
      seasonal: item.seasonal === true, discontinued: item.discontinued === true, always: item.always === true,
    }];
  });
}

export interface BaroBacktest {
  /** Visits predicted, each from the visits before it only. */
  visits: number;
  /** Of the items the forecast ranked highest (as many as the visit really held), the share that was there. */
  hitRate: number;
  /** The same for ranking by how often each item had been offered so far. */
  frequencyHitRate: number;
  /** Predicted chance against what happened, in steps of 10%: [mean predicted, share that came, cases]. */
  calibration: [number, number, number][];
}

interface Score {
  name: string;
  score: number;
}

/** How many of the highest-ranked names, as many as `actual` holds, are in `actual`. */
function hits(ranked: Score[], actual: Set<string>): number {
  return [...ranked].sort((a, b) => b.score - a.score).slice(0, actual.size).filter((entry) => actual.has(entry.name)).length;
}

/** Items offered so far per visit they could have been in: the plain-frequency ranking. */
function frequencyScores(data: BaroData, upTo: number): Score[] {
  const position = new Map(data.visits.map((date, index) => [date, index]));
  return data.items.filter(forecastable).flatMap((item) => {
    const offered = visitIndices(item, position).filter((index) => index < upTo);
    return offered.length ? [{ name: item.name, score: (offered.length - 0.5) / (upTo - offered[0] + 5) }] : [];
  });
}

/** Replays the last `visits` visits: each is forecast from the visits before it and compared with what he brought. */
export function baroBacktest(data: BaroData, visits = 60): BaroBacktest {
  const buckets = Array.from({ length: 10 }, () => ({ predicted: 0, came: 0, cases: 0 }));
  let slots = 0;
  let found = 0;
  let foundByFrequency = 0;
  const from = Math.max(WINDOW, data.visits.length - visits);
  for (let visit = from; visit < data.visits.length; visit++) {
    const date = data.visits[visit];
    const forecast = forecastAt(data, visit);
    const actual = new Set(data.items.filter((item) => item.dates.includes(date)).map((item) => item.name).filter((name) => forecast.some((entry) => entry.name === name)));
    for (const entry of forecast) {
      const bucket = buckets[Math.min(9, Math.floor(entry.chance * 10))];
      bucket.predicted += entry.chance;
      bucket.came += actual.has(entry.name) ? 1 : 0;
      bucket.cases += 1;
    }
    slots += actual.size;
    found += hits(forecast.map((entry) => ({ name: entry.name, score: entry.chance })), actual);
    foundByFrequency += hits(frequencyScores(data, visit), actual);
  }
  return {
    visits: data.visits.length - from,
    hitRate: slots ? found / slots : 0,
    frequencyHitRate: slots ? foundByFrequency / slots : 0,
    calibration: buckets.filter((bucket) => bucket.cases > 0).map((bucket) => [bucket.predicted / bucket.cases, bucket.came / bucket.cases, bucket.cases]),
  };
}

/** An estimate of the visit after the latest on record: two weeks on, his usual gap (weekly during some events). */
export function nextVisitDate(data: BaroData): string {
  const latest = new Date(`${data.visits[data.visits.length - 1]}T00:00:00Z`);
  latest.setUTCDate(latest.getUTCDate() + 14);
  return latest.toISOString().slice(0, 10);
}
