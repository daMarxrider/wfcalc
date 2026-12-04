#!/usr/bin/env node
/**
 * Baro Ki'Teer's offering history, from the wiki's `Module:Baro/data`: for every item he has
 * sold, the dates of the visits that had it.
 *
 * Kept: the PC history (`PcOfferingDates`, until cross-platform inventories in 2022) joined with
 * the shared history since (`OfferingDates`). Left out: the console history before the merge
 * (about three visits behind PC, the module's own note) and the TennoCon relay visits
 * (`TennoConOfferingDates`), where everything he ever sold is on offer.
 *
 *   node tools/fetch-baro.ts            download the module, write data/baro.json
 *   node tools/fetch-baro.ts --check    download and report, write nothing
 *   node tools/fetch-baro.ts <file>     read the module from a file instead
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { luaList, parseLuaModule, type LuaTable, type LuaValue } from './parse-lua.ts';
import type { BaroData, BaroItem } from '../src/drops/baro.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = join(ROOT, 'data/baro.json');
const SOURCE = 'https://wiki.warframe.com/w/Module:Baro/data?action=raw';
/** Fewer than this and the download or the module's layout is broken (2026-12: 472 items, 319 visits). */
const MIN_ITEMS = 400;
const MIN_VISITS = 300;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const byText = (a: string, b: string): number => a.localeCompare(b);
const dates = (value: LuaValue | undefined): string[] => luaList(value ?? null).map(String).filter((date) => DATE.test(date));
const text = (value: LuaValue | undefined, fallback: string): string => (typeof value === 'string' ? value : fallback);
const amount = (value: LuaValue | undefined): number => (typeof value === 'number' ? value : 0);

/** The module's yes/no markers, only the ones that are set. */
function flags(raw: LuaTable): Pick<BaroItem, 'seasonal' | 'discontinued' | 'always'> {
  return {
    ...(raw.IsSeasonal === true ? { seasonal: true } : {}),
    ...(raw.IsDiscontinued === true ? { discontinued: true } : {}),
    ...(raw.IsAlways === true ? { always: true } : {}),
  };
}

/** One module entry as an offering history; null if it was never offered outside the relay. */
function itemFromModule(raw: LuaTable): BaroItem | null {
  const name = text(raw.Name, '');
  const relay = new Set(dates(raw.TennoConOfferingDates));
  const offered = [...new Set([...dates(raw.PcOfferingDates), ...dates(raw.OfferingDates)])].filter((date) => !relay.has(date)).sort(byText);
  if (!name || !offered.length) return null;
  return { name, type: text(raw.Type, 'Other'), link: text(raw.Link, name), ducats: amount(raw.DucatCost), credits: amount(raw.CreditCost), ...flags(raw), dates: offered };
}

/** The module's `Items` table as offering histories, TennoCon visits and console history left out. */
export function baroFromModule(module: LuaTable, fetchedAt: string): BaroData {
  const entries = Object.values((module.Items ?? {}) as LuaTable).filter((raw): raw is LuaTable => raw !== null && typeof raw === 'object');
  const items = entries.map(itemFromModule).filter((item): item is BaroItem => item !== null).sort((a, b) => byText(a.name, b.name));
  // A visit is any date at least one item was offered on outside the relay.
  const visits = [...new Set(items.flatMap((item) => item.dates))].sort(byText);
  const tennoCon = [...new Set(entries.flatMap((raw) => dates(raw.TennoConOfferingDates)))].sort(byText);
  return { source: SOURCE, fetchedAt, visits, tennoCon, items };
}

async function moduleText(file: string | undefined): Promise<string> {
  if (file) return readFileSync(file, 'utf8');
  const reply = await fetch(SOURCE, { headers: { 'user-agent': 'wfcalc/0.1 (data update)' } });
  if (!reply.ok) throw new Error(`${SOURCE}: HTTP ${String(reply.status)}`);
  return reply.text();
}

if (import.meta.main) {
  const file = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
  const data = baroFromModule(parseLuaModule(await moduleText(file)) as LuaTable, new Date().toISOString());
  const found = `${String(data.items.length)} items over ${String(data.visits.length)} visits`;
  // A broken download or a renamed field must not replace a good file with an empty one.
  if (data.items.length < MIN_ITEMS || data.visits.length < MIN_VISITS) {
    throw new Error(`Module:Baro/data gave ${found}; expected at least ${String(MIN_ITEMS)} and ${String(MIN_VISITS)}. Not written.`);
  }
  console.log(`Baro Ki'Teer: ${found}, ${data.visits[0]} to ${data.visits[data.visits.length - 1]}; ${String(data.tennoCon.length)} TennoCon relay visits left out`);
  if (!process.argv.includes('--check')) {
    writeFileSync(OUT, `${JSON.stringify(data)}\n`);
    console.log(`Wrote ${OUT}`);
  }
}
