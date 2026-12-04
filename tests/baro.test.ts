/**
 * Baro Ki'Teer: the wiki module reader, each item's record, the forecast and its back-test.
 *
 * Synthetic histories, so every figure can be checked by hand: visits are numbered, a fortnight
 * apart from 2020-01-03, and an item's history is the list of visit numbers that offered it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { baroBacktest, baroForecast, baroGroup, baroHistory, nextVisitDate, WINDOW, type BaroData, type BaroItem } from '../src/drops/baro.ts';
import { baroFromModule } from '../tools/fetch-baro.ts';
import { parseLuaModule, type LuaTable } from '../tools/parse-lua.ts';

const dateOf = (visit: number): string => new Date(Date.UTC(2020, 0, 3 + 14 * visit)).toISOString().slice(0, 10);
const item = (name: string, visits: number[], more: Partial<BaroItem> = {}): BaroItem =>
  ({ name, type: 'Primed Mod (Rifle)', link: name, ducats: 350, credits: 100_000, dates: visits.map(dateOf), ...more });
const world = (count: number, items: BaroItem[]): BaroData =>
  ({ source: 'test', fetchedAt: '2026-01-01T00:00:00Z', visits: Array.from({ length: count }, (_, visit) => dateOf(visit)), tennoCon: [], items });
const every = (step: number, from: number, to: number): number[] => Array.from({ length: Math.ceil((to - from) / step) }, (_, i) => from + i * step);

// ------------------------------------------------------------- the wiki module

const MODULE = `return {
  Items = {
    ["Primed Flow"] = {
      Name = "Primed Flow", Type = "Primed Mod (Warframe)", Link = "Primed Flow", DucatCost = 350, CreditCost = 110000,
      PcOfferingDates = { "2015-01-09", "2015-06-12" },
      OfferingDates = { "2015-06-12", "2023-02-10" },
      ConsoleOfferingDates = { "2015-02-20" },
      TennoConOfferingDates = { "2023-08-26" },
    },
    ["Relay Only Poster"] = { Name = "Relay Only Poster", Type = "Decoration", Link = "Poster", CreditCost = 1, TennoConOfferingDates = { "2023-08-26" } },
    ["Winter Glyph"] = { Name = "Winter Glyph", Type = "Glyph", Link = "Glyph", CreditCost = 1, IsSeasonal = true, OfferingDates = { "2023-12-22", "2023-08-26" }, TennoConOfferingDates = { "2023-08-26" } },
  },
}`;
const fromModule = baroFromModule(parseLuaModule(MODULE) as LuaTable, '2026-01-01T00:00:00Z');

void test('wiki module: the PC and shared histories are joined, a date in both counts once', () => {
  assert.deepEqual(fromModule.items.find((entry) => entry.name === 'Primed Flow')?.dates, ['2015-01-09', '2015-06-12', '2023-02-10']);
});

void test('wiki module: console history is left out, so its date is no visit', () => {
  assert.ok(!fromModule.visits.includes('2015-02-20'));
});

void test('wiki module: a TennoCon relay date is no visit, even when the shared history repeats it', () => {
  assert.deepEqual(fromModule.tennoCon, ['2023-08-26']);
  assert.ok(!fromModule.visits.includes('2023-08-26'));
  assert.deepEqual(fromModule.items.find((entry) => entry.name === 'Winter Glyph')?.dates, ['2023-12-22']);
});

void test('wiki module: an item only ever sold at the relay is dropped', () => {
  assert.equal(fromModule.items.find((entry) => entry.name === 'Relay Only Poster'), undefined);
});

void test('wiki module: visits are every regular offering date, ascending; the seasonal marker is kept', () => {
  assert.deepEqual(fromModule.visits, ['2015-01-09', '2015-06-12', '2023-02-10', '2023-12-22']);
  assert.equal(fromModule.items.find((entry) => entry.name === 'Winter Glyph')?.seasonal, true);
  assert.equal(fromModule.items.find((entry) => entry.name === 'Primed Flow')?.seasonal, undefined);
});

// ------------------------------------------------------------- groups

void test('groups: Primed mods are not plain mods; glyphs and Somachord tones are collectibles', () => {
  assert.equal(baroGroup('Primed Mod (Rifle)'), 'primed');
  assert.equal(baroGroup('Mod (Stance)'), 'mod');
  assert.equal(baroGroup('Weapon (Archwing)'), 'weapon');
  assert.equal(baroGroup('Cosmetic (Syandana)'), 'cosmetic');
  assert.equal(baroGroup('Somachord'), 'collectible');
  assert.equal(baroGroup('Void Relic'), 'other');
});

// ------------------------------------------------------------- each item's record

void test('record: gaps are counted in visits between one offering and the next', () => {
  const [record] = baroHistory(world(20, [item('Primed Reach', [2, 3, 10, 15])]));
  assert.deepEqual(record.gaps, [1, 7, 5]);
  assert.equal(record.medianGap, 5);
  assert.equal(record.longestGap, 7);
});

void test('record: visits away counts from the latest visit, 0 if it was in it', () => {
  assert.equal(baroHistory(world(20, [item('Primed Reach', [2, 15])]))[0].visitsAway, 4);
  assert.equal(baroHistory(world(20, [item('Primed Reach', [2, 19])]))[0].visitsAway, 0);
});

void test('record: share is the offerings among the visits since its first, the first included', () => {
  // First offered at visit 10 of 20: 10 visits it could have been in, 2 it was.
  assert.equal(baroHistory(world(20, [item('Primed Reach', [10, 14])]))[0].share, 0.2);
});

void test('record: offered once has no gaps, and an even number of gaps takes the middle of the two', () => {
  assert.equal(baroHistory(world(20, [item('Primed Reach', [4])]))[0].medianGap, null);
  assert.equal(baroHistory(world(20, [item('Primed Reach', [0, 2, 8])]))[0].medianGap, 4);
});

void test('record: first and last offering dates are the visit dates', () => {
  const [record] = baroHistory(world(20, [item('Primed Reach', [1, 6])]));
  assert.deepEqual([record.firstOffered, record.lastOffered], [dateOf(1), dateOf(6)]);
});

// ------------------------------------------------------------- the forecast

/** Twelve items that each return every 12th visit, one starting at each offset: a strict rotation. */
const rotation = (count: number): BaroItem[] => Array.from({ length: 12 }, (_, offset) => item(`Rotating ${String(offset)}`, every(12, offset, count)));

void test('forecast: in a strict 12-visit rotation the item due next is far likelier than the one just sold', () => {
  const count = 120;
  const forecast = baroForecast(world(count, rotation(count)));
  // Visit 120 is due to bring offset 0 (last at 108, 11 visits away); offset 11 was sold at visit 119.
  const due = forecast.find((entry) => entry.name === 'Rotating 0');
  const justSold = forecast.find((entry) => entry.name === 'Rotating 11');
  assert.equal(due?.visitsAway, 11);
  assert.equal(justSold?.visitsAway, 0);
  assert.ok(due.chance > 0.8, `due item: ${String(due.chance)}`);
  assert.ok(justSold.chance < 0.05, `just sold: ${String(justSold.chance)}`);
  assert.equal(forecast[0].name, 'Rotating 0');
});

void test('forecast: the wait is the visits until the rotation brings it back', () => {
  const count = 120;
  const forecast = baroForecast(world(count, rotation(count)));
  // Offset 6 was last sold at visit 114 and is due at 126: the 7th visit from now.
  assert.equal(forecast.find((entry) => entry.name === 'Rotating 6')?.medianWait, 7);
  assert.equal(forecast.find((entry) => entry.name === 'Rotating 0')?.medianWait, 1);
});

void test('forecast: an item that returned more often than its group gets a higher chance at the same time away', () => {
  const count = 200;
  // Both were last sold at visit 199; one comes every 8th visit, the other every 24th.
  const often = item('Often', every(8, 7, count));
  const rarely = item('Rarely', every(24, 7, count));
  const forecast = baroForecast(world(count, [often, rarely, ...rotation(count)]));
  const chanceOf = (name: string): number => forecast.find((entry) => entry.name === name)?.chance ?? 0;
  assert.equal(forecast.find((entry) => entry.name === 'Often')?.visitsAway, forecast.find((entry) => entry.name === 'Rarely')?.visitsAway);
  assert.ok(chanceOf('Often') > chanceOf('Rarely'), `${String(chanceOf('Often'))} vs ${String(chanceOf('Rarely'))}`);
});

void test('forecast: items no longer sold or sold every visit are left out; seasonal ones are marked', () => {
  const count = 120;
  const forecast = baroForecast(world(count, [
    ...rotation(count), item('Gone', [3, 20], { discontinued: true }), item('Always', every(1, 0, count), { always: true }), item('Festive', [10, 36, 62, 88, 114], { seasonal: true }),
  ]));
  assert.equal(forecast.find((entry) => entry.name === 'Gone'), undefined);
  assert.equal(forecast.find((entry) => entry.name === 'Always'), undefined);
  assert.equal(forecast.find((entry) => entry.name === 'Festive')?.seasonal, true);
});

void test('forecast: most likely first, and every chance is a probability', () => {
  const count = 120;
  const forecast = baroForecast(world(count, rotation(count)));
  assert.deepEqual(forecast.map((entry) => entry.chance), [...forecast.map((entry) => entry.chance)].sort((a, b) => b - a));
  assert.ok(forecast.every((entry) => entry.chance > 0 && entry.chance < 1 && entry.longWait >= entry.medianWait));
});

void test('next visit: two weeks after the latest on record', () => {
  assert.equal(nextVisitDate(world(20, [item('Primed Reach', [1])])), dateOf(20));
});

// ------------------------------------------------------------- the back-test

void test('back-test: a strict rotation is called almost every time, far better than ranking by frequency', () => {
  const count = WINDOW + 60;
  const result = baroBacktest(world(count, rotation(count)), 40);
  assert.equal(result.visits, 40);
  assert.ok(result.hitRate > 0.95, `hit rate ${String(result.hitRate)}`);
  // Every item has the same frequency, so that ranking finds the one in twelve by luck.
  assert.ok(result.frequencyHitRate < 0.3, `frequency hit rate ${String(result.frequencyHitRate)}`);
});

void test('back-test: never predicts from fewer visits than the forecast learns from', () => {
  assert.equal(baroBacktest(world(WINDOW + 10, rotation(WINDOW + 10)), 60).visits, 10);
});

// ------------------------------------------------------------- the shipped history

const shipped = JSON.parse(readFileSync(new URL('../data/baro.json', import.meta.url), 'utf8')) as BaroData;

void test('shipped history: starts at his first visit, 2014-12-12, and holds no TennoCon relay date', () => {
  assert.equal(shipped.visits[0], '2014-12-12');
  assert.ok(shipped.tennoCon.includes('2019-07-06'));
  assert.ok(!shipped.visits.includes('2019-07-06'));
});

void test('shipped history: every item date is a visit on record, ascending and without repeats', () => {
  const visits = new Set(shipped.visits);
  for (const entry of shipped.items) {
    assert.ok(entry.dates.every((date) => visits.has(date)), entry.name);
    assert.deepEqual(entry.dates, [...new Set(entry.dates)].sort((a, b) => a.localeCompare(b)), entry.name);
  }
});

void test('shipped history: Primed Continuity was in his first visit and has returned at least 30 times', () => {
  const record = baroHistory(shipped).find((entry) => entry.name === 'Primed Continuity');
  assert.equal(record?.firstOffered, '2014-12-12');
  assert.ok(record.appearances >= 30);
});

void test('shipped history: on his real visits the forecast beats ranking by frequency', () => {
  const result = baroBacktest(shipped, 30);
  assert.ok(result.hitRate > 1.5 * result.frequencyHitRate, `${String(result.hitRate)} vs ${String(result.frequencyHitRate)}`);
});
