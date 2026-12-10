/**
 * Prime releases: the wiki module readers, the history, the rotation, the forecast and its back-test.
 *
 * Synthetic histories: frames are released a month apart from 2020-01, and a Prime's date is given
 * by quarter, so every figure can be checked by hand.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  primeBacktest, primeForecast, primeHistory, primePace, primeRotation, sexDue, standalonePrimes, type PrimeData, type PrimeFrame, type PrimeItem,
} from '../src/drops/primes.ts';
import { framesFromModule, itemsFromModule, versionDates } from '../tools/fetch-primes.ts';
import { parseLuaModule, type LuaTable } from '../tools/parse-lua.ts';

const month = (index: number): string => new Date(Date.UTC(2020, index, 1)).toISOString().slice(0, 10);
/** The first day of quarter `index` after the base frames: 2030-01-01, 2030-04-01... */
const quarter = (index: number): string => new Date(Date.UTC(2030, 3 * index, 1)).toISOString().slice(0, 10);
/** Frame number `index`, released in month `index`, primed in `primed` (a quarter number) or not yet. */
const frame = (index: number, sex: string, primed?: number): PrimeFrame => ({
  name: `Frame ${String(index)}`, sex, version: `F${String(index)}`, date: month(index),
  ...(primed === undefined ? {} : { prime: { version: `P${String(primed)}`, date: quarter(primed), relics: 'available' as const } }),
});
const world = (frames: PrimeFrame[], items: PrimeItem[] = []): PrimeData => ({ source: 'test', fetchedAt: '2030-01-01T00:00:00Z', frames, items });
const M = 'Male';
const F = 'Female';

// ------------------------------------------------------------- the wiki modules

const VERSIONS = `local Versions = {
  { Name = "Vanilla", Aliases = { "0", "0.0" }, Date = "2012-10-25" },
  { Name = "Update 9", Aliases = { "9", "9.0" }, Date = "2013-07-13" },
  { Name = "TBA", Aliases = { "999" }, Date = "0000-00-00" },
  { Name = "Hotfix 9.1", Aliases = { "9.1" }, Date = "2013-07-20" },
}
-- Building additional indexes from data
local VersionData = { ["LatestVersion"] = Versions[#Versions] }
return VersionData`;
const dates = versionDates(VERSIONS);

void test('versions: a name and each alias give the date; the Lua code after the table is not read', () => {
  assert.equal(dates.get('Vanilla'), '2012-10-25');
  assert.equal(dates.get('9.0'), '2013-07-13');
  assert.equal(dates.get('9.1'), '2013-07-20');
});

void test('versions: a placeholder date (0000-00-00) is no date', () => {
  assert.equal(dates.get('999'), undefined);
});

const WARFRAMES = parseLuaModule(`return { Warframes = {
  ["Ash"] = { Name = "Ash", Sex = "Male", Introduced = "Vanilla" },
  ["Ash Prime"] = { Name = "Ash Prime", Sex = "Male", Introduced = "9.1", Vaulted = true },
  ["Nova"] = { Name = "Nova", Sex = "Female", Introduced = "9" },
  ["Mag"] = { Name = "Mag", Sex = "Female", Introduced = "9" },
  ["Mag Prime"] = { Name = "Mag Prime", Sex = "Female", Introduced = "9.1", Vaulted = false },
  ["Excalibur"] = { Name = "Excalibur", Sex = "Male", Introduced = "Vanilla" },
  ["Excalibur Prime"] = { Name = "Excalibur Prime", Sex = "Male", Introduced = "9", Vaulted = "N/A" },
  ["Excalibur Umbra"] = { Name = "Excalibur Umbra", Sex = "Male", Introduced = "9" },
  ["Ghost"] = { Name = "Ghost", Sex = "Male", Introduced = "not an update" },
  ["Dummy"] = { Name = "Dummy", Sex = "Male", Introduced = "9", _IgnoreEntry = true },
} }`) as LuaTable;
const frames = framesFromModule(WARFRAMES, dates);

void test('frames: a Prime is joined to its Warframe with its own release and whether it is vaulted', () => {
  assert.deepEqual(frames.find((entry) => entry.name === 'Ash'), {
    name: 'Ash', sex: 'Male', version: 'Vanilla', date: '2012-10-25', prime: { version: '9.1', date: '2013-07-20', relics: 'vaulted' },
  });
  assert.equal(frames.find((entry) => entry.name === 'Nova')?.prime, undefined);
});

void test('frames: relics are vaulted, still dropping, or never existed (Excalibur Prime: "N/A")', () => {
  const relics = (name: string) => frames.find((entry) => entry.name === name)?.prime?.relics;
  assert.deepEqual([relics('Ash'), relics('Mag'), relics('Excalibur')], ['vaulted', 'available', 'never']);
});

void test('frames: Primes, Umbra, ignored entries and frames without a known update are no base frames; oldest first', () => {
  assert.deepEqual(frames.map((entry) => entry.name), ['Ash', 'Excalibur', 'Mag', 'Nova']);
});

const WEAPONS = parseLuaModule(`return {
  ["Braton"] = { Name = "Braton", Family = "Braton", Slot = "Primary", Introduced = "Vanilla" },
  ["Braton Prime"] = { Name = "Braton Prime", Family = "Braton", Slot = "Primary", Introduced = "9" },
  ["Braton Vandal"] = { Name = "Braton Vandal", Family = "Braton", Slot = "Primary", Introduced = "9" },
  ["Gotva Prime"] = { Name = "Gotva Prime", Family = "Gotva", Slot = "Primary", Introduced = "9.1" },
  ["Iron Staff"] = { Name = "Iron Staff", Class = "Exalted Weapon", Slot = "Melee", Introduced = "9" },
  ["Lex"] = { Name = "Lex", Introduced = "9" },
  ["Vitrica"] = { Name = "Vitrica", Family = "Vitrica", Slot = "Melee", Introduced = "Vanilla" },
  ["Vitrica Prime"] = { Name = "Vitrica", Family = "Vitrica", Slot = "Melee", Introduced = "9.1" },
}`) as LuaTable;
const items = itemsFromModule(WEAPONS, dates, 'Secondary');

void test('items: a weapon and its Prime are one entry; a Vandal variant is no entry of its own', () => {
  assert.deepEqual(items.find((entry) => entry.name === 'Braton'), { name: 'Braton', kind: 'Primary', version: 'Vanilla', date: '2012-10-25', prime: { version: '9', date: '2013-07-13' } });
  assert.equal(items.find((entry) => entry.name === 'Braton Vandal'), undefined);
});

void test('items: a Prime without a base weapon stands for both; an exalted weapon is left out', () => {
  assert.deepEqual(items.find((entry) => entry.name === 'Gotva'), { name: 'Gotva', kind: 'Primary', version: '9.1', date: '2013-07-20', prime: { version: '9.1', date: '2013-07-20' } });
  assert.equal(items.find((entry) => entry.name === 'Iron Staff'), undefined);
});

void test('items: entries go by their table key, so a Prime whose Name lacks " Prime" (Vitrica Prime) stays a Prime', () => {
  assert.deepEqual(items.find((entry) => entry.name === 'Vitrica'), { name: 'Vitrica', kind: 'Melee', version: 'Vanilla', date: '2012-10-25', prime: { version: '9.1', date: '2013-07-20' } });
});

void test('items: an entry without a slot takes the module\'s kind', () => {
  assert.equal(items.find((entry) => entry.name === 'Lex')?.kind, 'Secondary');
});

// ------------------------------------------------------------- history

void test('history: Primes in release order, with the wait in days and the rank among the frames waiting', () => {
  // Frame 1 is primed first although frame 0 is older: rank 2. Frame 0 follows as the oldest: rank 1.
  const history = primeHistory(world([frame(0, M, 1), frame(1, M, 0), frame(2, F)]));
  assert.deepEqual(history.map((row) => [row.frame, row.rank]), [['Frame 1', 2], ['Frame 0', 1]]);
  assert.equal(history[0].primed, quarter(0));
  assert.equal(history[0].waitDays, Math.round((Date.parse(quarter(0)) - Date.parse(month(1))) / 86_400_000));
});

void test('history: gear primed in the same update is listed, marked when it came out with the frame itself', () => {
  const gear: PrimeItem[] = [
    { name: 'Own Blade', kind: 'Melee', version: 'F0', date: month(0), prime: { version: 'P0', date: quarter(0) } },
    { name: 'Old Rifle', kind: 'Primary', version: 'X', date: '2019-05-05', prime: { version: 'P0', date: quarter(0) } },
    { name: 'Later Pistol', kind: 'Secondary', version: 'Y', date: '2019-06-06', prime: { version: 'H1', date: '2031-02-02' } },
  ];
  const data = world([frame(0, M, 0)], gear);
  assert.deepEqual(primeHistory(data)[0].with, [{ name: 'Own Blade', kind: 'Melee', signature: true }, { name: 'Old Rifle', kind: 'Primary', signature: false }]);
  assert.deepEqual(standalonePrimes(data).map((item) => item.name), ['Later Pistol']);
});

void test('pace: the middle gap between the latest releases, with the shortest and longest', () => {
  // Quarters 0, 1, 2 and 4: gaps of one, one and two quarters.
  const pace = primePace(world([frame(0, M, 0), frame(1, M, 1), frame(2, F, 2), frame(3, F, 4)]));
  const days = (from: number, to: number): number => Math.round((Date.parse(quarter(to)) - Date.parse(quarter(from))) / 86_400_000);
  assert.deepEqual(pace, { days: days(1, 2), shortest: Math.min(days(0, 1), days(1, 2)), longest: days(2, 4) });
});

// ------------------------------------------------------------- rotation

void test('rotation: one and one when at least four of the last five steps change sex', () => {
  assert.equal(primeRotation([F, M, F, M, F, M]), 'alternating');
  // One repeat among the last six (Gyre, Voruna in 2026) still reads as alternating.
  assert.equal(primeRotation([F, M, F, F, M, F]), 'alternating');
});

void test('rotation: two and two is seen from either half of a pair', () => {
  assert.equal(primeRotation([M, M, F, F, M, M]), 'pairs');
  assert.equal(primeRotation([M, F, F, M, M, F]), 'pairs');
});

void test('rotation: none when the last six show neither, or there are fewer than six', () => {
  assert.equal(primeRotation([M, M, M, F, F, F]), 'none');
  assert.equal(primeRotation([F, M, F, M, F]), 'none');
});

void test('rotation: a frame that is neither male nor female is skipped when reading the rhythm', () => {
  assert.equal(primeRotation([F, M, 'Non-binary', F, M, F, M]), 'alternating');
});

void test('whose turn: the other sex when alternating; in pairs the same again, then the other', () => {
  assert.equal(sexDue([M, F], 'alternating'), M);
  assert.equal(sexDue([M, F, 'Non-binary'], 'alternating'), M);
  assert.equal(sexDue([F, M], 'pairs'), M);
  assert.equal(sexDue([F, M, M], 'pairs'), F);
  assert.equal(sexDue([M, F], 'none'), '');
});

// ------------------------------------------------------------- forecast

/** Six alternating Primes, ending on a female one, then these frames waiting (index 6 onward). */
const alternatingWorld = (waiting: string[]): PrimeData =>
  world([...[M, F, M, F, M, F].map((sex, index) => frame(index, sex, index)), ...waiting.map((sex, index) => frame(6 + index, sex))]);

void test('forecast: with an alternating rhythm the oldest frame of the sex due goes first, not the oldest frame', () => {
  // The last Prime was female, so a male frame is due: frame 8, although frames 6 and 7 are older.
  const forecast = primeForecast(alternatingWorld([F, F, M, M]));
  assert.deepEqual(forecast.map((row) => row.frame), ['Frame 8', 'Frame 6', 'Frame 9', 'Frame 7']);
  assert.deepEqual(forecast.map((row) => row.ageRank), [3, 1, 4, 2]);
  assert.deepEqual(forecast.map((row) => row.position), [1, 2, 3, 4]);
});

void test('forecast: when nobody of the sex due is waiting, the oldest frame goes', () => {
  assert.deepEqual(primeForecast(alternatingWorld([F, F])).map((row) => row.frame), ['Frame 6', 'Frame 7']);
});

void test('forecast: a frame that is neither male nor female goes by age and does not use up a turn', () => {
  // Male is due. The non-binary frame 6 is the oldest and goes first; male is still due after it.
  assert.deepEqual(primeForecast(alternatingWorld(['Non-binary', F, M])).map((row) => row.frame), ['Frame 6', 'Frame 8', 'Frame 7']);
});

void test('forecast: without a rhythm the frames go oldest first', () => {
  const data = world([...[M, M, M, F, F, F].map((sex, index) => frame(index, sex, index)), frame(6, F), frame(7, M)]);
  assert.deepEqual(primeForecast(data).map((row) => row.frame), ['Frame 6', 'Frame 7']);
});

void test('forecast: expected dates step from the latest Prime by the pace; earliest and latest by its extremes', () => {
  const data = alternatingWorld([M, F]);
  const pace = primePace(data);
  const [first, second] = primeForecast(data);
  const after = (days: number): string => new Date(Date.parse(quarter(5)) + days * 86_400_000).toISOString().slice(0, 10);
  assert.deepEqual([first.expected, first.earliest, first.latest], [after(Math.round(pace.days)), after(pace.shortest), after(pace.longest)]);
  assert.equal(second.expected, after(Math.round(pace.days * 2)));
});

void test('forecast: lists the unprimed gear from the frame\'s own update', () => {
  const gear: PrimeItem[] = [
    { name: 'Own Blade', kind: 'Melee', version: 'F6', date: month(6) },
    { name: 'Own Rifle, primed', kind: 'Primary', version: 'F6', date: month(6), prime: { version: 'P1', date: quarter(1) } },
    { name: 'Other Pistol', kind: 'Secondary', version: 'Z', date: '2019-01-01' },
  ];
  const data = world([...alternatingWorld([M]).frames], gear);
  assert.deepEqual(primeForecast(data)[0].releasedWith, [{ name: 'Own Blade', kind: 'Melee' }]);
});

void test('forecast: nothing to forecast without a single Prime', () => {
  assert.deepEqual(primeForecast(world([frame(0, M)])), []);
});

// ------------------------------------------------------------- back-test

void test('back-test: counts how often the primed frame was the oldest waiting, or among the oldest two or three', () => {
  // Order of priming: frame 1 (rank 2), frame 0 (rank 1), frame 2 (rank 1), frame 5 (rank 3 of 3, 4, 5).
  const result = primeBacktest(world([frame(0, M, 1), frame(1, M, 0), frame(2, F, 2), frame(3, F), frame(4, M), frame(5, F, 3)]));
  assert.equal(result.releases, 4);
  assert.deepEqual([result.oldest, result.topTwo, result.topThree, result.worstRank], [0.5, 0.75, 1, 3]);
});

void test('back-test: reports the rhythm of the latest releases and whose turn it is', () => {
  const result = primeBacktest(alternatingWorld([M]));
  assert.deepEqual([result.rhythm, result.due], ['alternating', M]);
});

// ------------------------------------------------------------- the shipped history

const shipped = JSON.parse(readFileSync(new URL('../data/primes.json', import.meta.url), 'utf8')) as PrimeData;

void test('shipped history: Excalibur Prime was the first Prime; every Prime came after its Warframe', () => {
  const history = primeHistory(shipped);
  assert.equal(history[0].frame, 'Excalibur');
  assert.ok(history.length >= 52);
  for (const row of history) assert.ok(row.waitDays > 0, row.frame);
});

void test('shipped history: over the last 30 Primes the frame was always among the three oldest waiting', () => {
  const result = primeBacktest(shipped);
  assert.equal(result.topThree, 1);
  assert.ok(result.oldest >= 0.6, `oldest: ${String(result.oldest)}`);
});

void test('shipped history: the rotation rule called at least as many releases as age alone', () => {
  const result = primeBacktest(shipped);
  assert.ok(result.rotation >= result.oldest, `${String(result.rotation)} vs ${String(result.oldest)}`);
});

void test('shipped history: no Warframe is forecast that already has a Prime, and each is forecast once', () => {
  const forecast = primeForecast(shipped);
  const primed = new Set(primeHistory(shipped).map((row) => row.frame));
  assert.ok(forecast.length > 0 && forecast.every((row) => !primed.has(row.frame)));
  assert.equal(new Set(forecast.map((row) => row.frame)).size, forecast.length);
});
