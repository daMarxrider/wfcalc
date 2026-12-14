#!/usr/bin/env node
/**
 * Downloads what tools/patch-enemy-spawns.ts (#302) turns into data/enemy-spawns.json, into
 * data/raw/enemy-spawns/:
 *
 *   regions.json    DE's Public Export ExportRegions: each star-chart node's enemy level range
 *   solNodes.json   WFCD warframe-worldstate-data: each node's name, planet, mission type and faction
 *   modules/*.lua   the wiki's Module:Enemies/data/<faction>: each enemy's Faction, Planets, Missions
 *   farming.json    the wiki enemy pages' "Farming Locations" sections ({{MissionTable|node|...}}) by the title asked for,
 *                   with the page it resolved to (a redirect lands on another enemy's page) and its revision id
 *   fetched.json    when it was all downloaded, and the Public Export file's version
 *
 * No source lists spawn nodes per enemy. DE publishes none; the wiki gives planets and mission types
 * per enemy (the modules) and, for common enemies, a few hand-picked nodes (the farming sections,
 * "based on opinions").
 *
 *   node tools/fetch-enemy-spawns.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { downloadExport, exportIndex } from './lib/public-export.ts';
import { parseLuaModule } from './parse-lua.ts';
import { enemyPages } from './lib/enemy-spawns.ts';
import type { DropData } from '../src/drops/droptables.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = join(ROOT, 'data/raw/enemy-spawns');
const WIKI = 'https://wiki.warframe.com';
const SOL_NODES = 'https://raw.githubusercontent.com/WFCD/warframe-worldstate-data/master/data/solNodes.json';
const MODULE_FACTIONS = ['grineer', 'corpus', 'infestation', 'orokin', 'sentient', 'stalker', 'narmer', 'themurmur', 'techrot', 'scaldra', 'anarchs', 'sumpdazannah', 'fornaxdrowners', 'unaffiliated'];
const HEADERS = { 'user-agent': 'wfcalc/0.1 (data update)' };

async function text(url: string): Promise<string> {
  const reply = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(60_000) });
  if (!reply.ok) throw new Error(`${url}: HTTP ${String(reply.status)}`);
  return reply.text();
}

/** One downloaded page: where the title led, which revision, and its Farming Locations section. */
interface FarmingPage { page: string; revision: number; section: string }

/** The part of a page's wikitext from "Farming Locations" to the next section; '' if it has none. */
function farmingSection(wikitext: string): string {
  const start = wikitext.search(/^==\s*Farming Locations\s*==/m);
  if (start < 0) return '';
  const rest = wikitext.slice(start).replace(/^==[^\n]*\n/, '');
  const end = rest.search(/^==[^=]/m);
  return (end < 0 ? rest : rest.slice(0, end)).trim();
}

/** Wikitext of up to 40 pages in one request, by the title the page answers to (redirects followed). */
async function pageTexts(titles: string[]): Promise<Record<string, FarmingPage>> {
  const url = `${WIKI}/api.php?action=query&prop=revisions&rvprop=ids|content&rvslots=main&redirects=1&format=json&formatversion=2&titles=${encodeURIComponent(titles.join('|'))}`;
  const reply = JSON.parse(await text(url)) as { query: { redirects?: { from: string; to: string }[]; normalized?: { from: string; to: string }[]; pages: { title: string; missing?: boolean; revisions?: { revid: number; slots: { main: { content: string } } }[] }[] } };
  const byTitle = new Map(reply.query.pages.filter((page) => !page.missing).map((page) => [page.title, page]));
  const result: Record<string, FarmingPage> = {};
  for (const title of titles) {
    let at = title;
    for (const hop of [reply.query.normalized, reply.query.redirects]) at = hop?.find((step) => step.from === at)?.to ?? at;
    const found = byTitle.get(at);
    if (found) result[title] = { page: found.title, revision: found.revisions?.[0].revid ?? 0, section: farmingSection(found.revisions?.[0].slots.main.content ?? '') };
  }
  return result;
}

async function main(): Promise<void> {
  mkdirSync(join(OUT, 'modules'), { recursive: true });
  const index = await exportIndex();
  const regions = await downloadExport(index, 'ExportRegions');
  writeFileSync(join(OUT, 'regions.json'), regions.text);
  writeFileSync(join(OUT, 'fetched.json'), `${JSON.stringify({ fetchedAt: new Date().toISOString().slice(0, 10), regions: regions.entry })}\n`);
  writeFileSync(join(OUT, 'solNodes.json'), await text(SOL_NODES));
  const modules: Record<string, unknown>[] = [];
  for (const faction of MODULE_FACTIONS) {
    const source = await text(`${WIKI}/w/Module:Enemies/data/${faction}?action=raw`);
    writeFileSync(join(OUT, 'modules', `${faction}.lua`), source);
    modules.push(parseLuaModule(source) as Record<string, unknown>);
    console.log(`Module:Enemies/data/${faction}: ${String(Object.keys(modules[modules.length - 1]).length)} enemies`);
  }
  const drops = JSON.parse(readFileSync(join(ROOT, 'data/drops.json'), 'utf8')) as DropData;
  const titles = enemyPages(drops, modules);
  const farming: Record<string, FarmingPage> = {};
  for (let at = 0; at < titles.length; at += 40) Object.assign(farming, await pageTexts(titles.slice(at, at + 40)));
  writeFileSync(join(OUT, 'farming.json'), `${JSON.stringify(farming, null, 1)}\n`);
  const withTable = Object.values(farming).filter((found) => found.section.includes('MissionTable')).length;
  console.log(`${String(titles.length)} enemy pages read, ${String(withTable)} with a MissionTable. Saved in ${OUT}`);
}

if (import.meta.main) await main();
