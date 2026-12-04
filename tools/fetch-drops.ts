#!/usr/bin/env node
/**
 * DE's official drop tables as data/drops.json (src/drops/droptables.ts reads the page).
 *
 *   node tools/fetch-drops.ts            download https://www.warframe.com/droptables, write data/drops.json
 *   node tools/fetch-drops.ts --check    download and report, write nothing
 *   node tools/fetch-drops.ts <file>     read the page from a file instead
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DROP_SECTIONS, packDrops, parseDropTables, type DropSection } from '../src/drops/droptables.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = join(ROOT, 'data/drops.json');
const SOURCE = 'https://www.warframe.com/droptables';
/** Fewer than this and the download or the page's layout is broken (2026-10-22: 43,272 lines). */
const MIN_DROPS = 30_000;

async function pageText(file: string | undefined): Promise<string> {
  if (file) return readFileSync(file, 'utf8');
  const reply = await fetch(SOURCE, { headers: { 'user-agent': 'wfcalc/0.1 (data update)' } });
  if (!reply.ok) throw new Error(`${SOURCE}: HTTP ${String(reply.status)}`);
  return reply.text();
}

const file = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
const { updated, drops } = parseDropTables(await pageText(file));
const sections = Object.keys(DROP_SECTIONS) as DropSection[];
const empty = sections.filter((section) => !drops.some((drop) => drop.section === section));
// A broken download or a changed layout must not replace a good file with a thin one.
if (drops.length < MIN_DROPS || empty.length || !updated) {
  throw new Error(`Drop tables: ${String(drops.length)} lines (expected at least ${String(MIN_DROPS)}), empty sections: ${empty.join(', ') || 'none'}, last update "${updated}". Not written.`);
}
const data = packDrops(drops, { source: SOURCE, fetchedAt: new Date().toISOString(), updated });
console.log(`Drop tables of ${updated}: ${String(drops.length)} lines, ${String(data.items.length)} items, ${String(data.sources.length)} sources`);
if (!process.argv.includes('--check')) {
  writeFileSync(OUT, `${JSON.stringify(data)}\n`);
  console.log(`Wrote ${OUT}`);
}
