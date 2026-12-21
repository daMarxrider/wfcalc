#!/usr/bin/env node
/**
 * Release history of Warframes, weapons and their Primes as data/primes.json, from the wiki:
 * `Module:Warframes/data` and `Module:Weapons/data/*` say which update introduced each one,
 * `Module:Version/data` gives each update's date.
 *
 *   node tools/fetch-primes.ts            download the modules, write data/primes.json
 *   node tools/fetch-primes.ts --check    download and report, write nothing
 *   node tools/fetch-primes.ts <dir>      read the modules from files in a folder instead
 *                                         (named like the page with / and : as _: Module_Version_data.lua)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { luaList, parseLua, parseLuaModule, type LuaTable, type LuaValue } from './parse-lua.ts';
import type { PrimeData, PrimeFrame, PrimeItem, PrimeRelease, PrimeRelics } from '../src/drops/primes.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = join(ROOT, 'data/primes.json');
const WIKI = 'https://wiki.warframe.com/w/';
const VERSIONS = 'Module:Version/data';
const WARFRAMES = 'Module:Warframes/data';
/** Weapon modules and what their entries are called when the entry itself does not say. */
const WEAPONS: [string, string][] = [
  ['Module:Weapons/data/primary', 'Primary'], ['Module:Weapons/data/secondary', 'Secondary'], ['Module:Weapons/data/melee', 'Melee'],
  ['Module:Weapons/data/archwing', 'Arch-weapon'],
];
/** Fewer than this and a download or a module's layout is broken (2026-12: 66 frames, 52 with a Prime). */
const MIN_FRAMES = 60;
const MIN_PRIMES = 50;
const PRIME = ' Prime';

const text = (value: LuaValue | undefined): string => (typeof value === 'string' || typeof value === 'number' ? String(value) : '');
/** A module's entries with their table keys, the page titles. */
const entries = (value: LuaValue | undefined): [string, LuaTable][] =>
  Object.entries((value ?? {}) as LuaTable).filter((pair): pair is [string, LuaTable] => pair[1] !== null && typeof pair[1] === 'object');

/** Update name or alias ("44.0", "Vanilla") to its date. The module ends in Lua code; only its `Versions` table is read. */
export function versionDates(module: string): Map<string, string> {
  const table = module.slice(module.indexOf('{', module.indexOf('local Versions')), module.indexOf('-- Building additional indexes'));
  const dates = new Map<string, string>();
  for (const version of luaList<LuaTable>(parseLua(table))) {
    const date = text(version.Date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) continue;
    for (const name of [text(version.Name), ...luaList(version.Aliases ?? null).map(text)]) if (name && !dates.has(name)) dates.set(name, date);
  }
  return dates;
}

/** The update an entry was introduced in, with its date; null if either is unknown. */
function releaseOf(entry: LuaTable, dates: Map<string, string>): PrimeRelease | null {
  const version = text(entry.Introduced);
  const date = dates.get(version);
  return version && date ? { version, date } : null;
}

/**
 * Entries by their table key (the page title), without the ones the wiki marks as not real items.
 * Not by Name: Vitrica Prime's entry is named "Vitrica" and took the base weapon's place.
 */
function named(list: [string, LuaTable][]): Map<string, LuaTable> {
  // An exalted weapon belongs to its Warframe's abilities; its "Prime" comes with the Prime Warframe and is no release of its own.
  const real = (entry: LuaTable): boolean => entry._IgnoreEntry !== true && text(entry.Class) !== 'Exalted Weapon' && text(entry.Name) !== '';
  return new Map(list.filter(([, entry]) => real(entry)));
}

/** The wiki's `Vaulted`: true, false, or "N/A" for a Prime that never came from relics (Excalibur Prime: Founders only). */
function relicsOf(vaulted: LuaValue | undefined): PrimeRelics {
  if (vaulted === true) return 'vaulted';
  return typeof vaulted === 'string' ? 'never' : 'available';
}

export function framesFromModule(module: LuaTable, dates: Map<string, string>): PrimeFrame[] {
  const all = named(entries(module.Warframes));
  const frames: PrimeFrame[] = [];
  for (const [name, entry] of all) {
    const release = releaseOf(entry, dates);
    if (!release || name.endsWith(PRIME) || name.endsWith(' Umbra')) continue;
    const primeEntry = all.get(name + PRIME);
    const prime = primeEntry ? releaseOf(primeEntry, dates) : null;
    frames.push({ name, sex: text(entry.Sex), ...release, ...(prime ? { prime: { ...prime, relics: relicsOf(primeEntry?.Vaulted) } } : {}) });
  }
  return frames.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}

/** A family's base item and its Prime; a Prime without a base item (Gotva Prime) stands for both. */
function itemOf(name: string, all: Map<string, LuaTable>, dates: Map<string, string>, kind: string): PrimeItem | null {
  const entry = all.get(name);
  const primeEntry = all.get(name + PRIME);
  const prime = primeEntry ? releaseOf(primeEntry, dates) : null;
  const release = entry ? releaseOf(entry, dates) : prime;
  if (!release) return null;
  return { name, kind: text((entry ?? primeEntry)?.Slot) || kind, ...release, ...(prime ? { prime } : {}) };
}

/** Base items of a module: an entry that is its own family (no Kuva, Prisma or Wraith variant), and every Prime's family. */
export function itemsFromModule(module: LuaTable, dates: Map<string, string>, kind: string): PrimeItem[] {
  const all = named(entries(module));
  const names = new Set<string>();
  for (const [name, entry] of all) {
    if (name.endsWith(PRIME)) names.add(name.slice(0, -PRIME.length));
    else if (!text(entry.Family) || text(entry.Family) === name) names.add(name);
  }
  return [...names].map((name) => itemOf(name, all, dates, kind)).filter((item): item is PrimeItem => item !== null);
}

async function page(title: string, folder: string | undefined): Promise<string> {
  if (folder) return readFileSync(join(folder, `${title.replace(/[/:]/g, '_')}.lua`), 'utf8');
  const reply = await fetch(`${WIKI}${title}?action=raw`, { headers: { 'user-agent': 'wfcalc/0.1 (data update)' } });
  if (!reply.ok) throw new Error(`${title}: HTTP ${String(reply.status)}`);
  return reply.text();
}

if (import.meta.main) {
  const folder = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
  const dates = versionDates(await page(VERSIONS, folder));
  const warframes = parseLuaModule(await page(WARFRAMES, folder)) as LuaTable;
  const frames = framesFromModule(warframes, dates);
  const items: PrimeItem[] = itemsFromModule(warframes.Archwings as LuaTable, dates, 'Archwing');
  for (const [title, kind] of WEAPONS) items.push(...itemsFromModule(parseLuaModule(await page(title, folder)) as LuaTable, dates, kind));
  items.sort((a, b) => a.name.localeCompare(b.name));
  const primed = frames.filter((frame) => frame.prime).length;
  const found = `${String(frames.length)} Warframes, ${String(primed)} with a Prime; ${String(items.length)} weapons and gear, ${String(items.filter((item) => item.prime).length)} with a Prime`;
  // A broken download or a renamed field must not replace a good file with a thin one.
  if (frames.length < MIN_FRAMES || primed < MIN_PRIMES) throw new Error(`Prime history: ${found}; expected at least ${String(MIN_FRAMES)} and ${String(MIN_PRIMES)}. Not written.`);
  console.log(`Prime history: ${found}`);
  const data: PrimeData = { source: `${WIKI}${WARFRAMES}`, fetchedAt: new Date().toISOString(), frames, items };
  if (!process.argv.includes('--check')) {
    writeFileSync(OUT, `${JSON.stringify(data)}\n`);
    console.log(`Wrote ${OUT}`);
  }
}
