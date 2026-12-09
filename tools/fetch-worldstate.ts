#!/usr/bin/env node
/**
 * A copy of DE's world state (Baro Ki'Teer, Prime Resurgence) as data/worldstate.json, with the
 * item names the live readers in src/drops/worldstate.ts need. The local server reads the world
 * state live and falls back to this copy; the GitHub Pages build ships it as its fallback.
 *
 * Names come from DE's Public Export: every item Baro has ever sold (matched by name against
 * data/baro.json, so run tools/fetch-baro.ts first) and every item in the current world state.
 *
 *   node tools/fetch-worldstate.ts            download, write data/worldstate.json
 *   node tools/fetch-worldstate.ts --check    download and report, write nothing
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decompressLzma } from './lib/lzma.ts';
import { download, INDEX_URL, MANIFEST_URL } from './fetch-recipes.ts';
import { checked, exportPath, fromDeWorldState, WORLD_STATE_URL, type DeWorldState, type Trader, type WorldStateData } from '../src/drops/worldstate.ts';
import type { BaroData } from '../src/drops/baro.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = join(ROOT, 'data/worldstate.json');
/** The export files that hold what Baro and Varzia sell. */
const FILES = ['ExportCustoms', 'ExportFlavour', 'ExportGear', 'ExportKeys', 'ExportRelicArcane', 'ExportResources', 'ExportSentinels', 'ExportUpgrades', 'ExportWarframes', 'ExportWeapons', 'ExportRecipes'];
/** Fewer names than this and the export or data/baro.json is broken (2026-12: 486 for 472 Baro items). */
const MIN_NAMES = 400;

interface ExportEntry { uniqueName: string; name?: string; resultType?: string }

/**
 * The names worth keeping: entries whose name Baro has sold (`wanted`, lower case) and the
 * entries at `paths`. A blueprint is named after what it builds.
 */
export function namesFor(entries: ExportEntry[], wanted: Set<string>, paths: string[]): Record<string, string> {
  const all = new Map(entries.filter((entry) => entry.name).map((entry) => [entry.uniqueName, (entry.name ?? '').replace('<ARCHWING> ', '').trim()]));
  for (const entry of entries) {
    const built = entry.resultType ? all.get(entry.resultType) : undefined;
    if (built && !all.has(entry.uniqueName)) all.set(entry.uniqueName, `${built} Blueprint`);
  }
  const keep = new Set(paths);
  return Object.fromEntries([...all].filter(([path, name]) => keep.has(path) || wanted.has(name.toLowerCase())).sort(([a], [b]) => a.localeCompare(b)));
}

/** Every item type the world state lists for Baro and Varzia, as Public Export paths. */
const pathsIn = (raw: DeWorldState): string[] =>
  [...(raw.VoidTraders ?? []), ...(raw.PrimeVaultTraders ?? [])].flatMap((trader) => trader.Manifest ?? []).map((item) => exportPath(item.ItemType));

/** Each export file's lists (a file can hold several, ExportUpgrades does), flattened. */
async function exportEntries(index: string[]): Promise<ExportEntry[]> {
  const files = await Promise.all(FILES.map(async (name) => {
    const line = index.find((entry) => entry.startsWith(`${name}_en.json`));
    if (!line) throw new Error(`${name}_en.json is missing from the Public Export index`);
    // DE's files carry raw control characters inside strings; JSON does not allow them.
    const text = new TextDecoder().decode(await download(`${MANIFEST_URL}/${line.trim()}`)).replace(/\p{Cc}/gu, ' ');
    return Object.values(JSON.parse(text) as Record<string, unknown>).filter(Array.isArray).flat() as ExportEntry[];
  }));
  return files.flat();
}

async function refresh(): Promise<void> {
  const reply = await fetch(WORLD_STATE_URL, { headers: { 'user-agent': 'wfcalc/0.1 (data update)' }, signal: AbortSignal.timeout(30_000) });
  if (!reply.ok) throw new Error(`${WORLD_STATE_URL}: HTTP ${String(reply.status)}`);
  const raw = await reply.json() as DeWorldState;
  const baro = JSON.parse(readFileSync(join(ROOT, 'data/baro.json'), 'utf8')) as BaroData;
  const index = new TextDecoder().decode(decompressLzma(await download(INDEX_URL))).split(/\r?\n/);
  const names = namesFor(await exportEntries(index), new Set(baro.items.map((item) => item.name.toLowerCase())), pathsIn(raw));
  const count = Object.keys(names).length;
  // A broken download must not replace a good file with one that names nothing.
  if (count < MIN_NAMES) throw new Error(`Public Export gave ${String(count)} names; expected at least ${String(MIN_NAMES)}. Not written.`);
  const data: WorldStateData = { ...checked(fromDeWorldState(raw, names, WORLD_STATE_URL, new Date().toISOString())), names };
  const describe = (trader: Trader | null): string => (trader
    ? [new Date(trader.activation).toISOString(), 'to', new Date(trader.expiry).toISOString(), trader.items ? `with ${String(trader.items.length)} items` : 'no stock listed'].join(' ')
    : 'absent');
  console.log(`World state: Baro ${describe(data.baro)}; Prime Resurgence ${describe(data.resurgence)}; ${String(count)} names`);
  if (!process.argv.includes('--check')) {
    writeFileSync(OUT, `${JSON.stringify(data)}\n`);
    console.log(`Wrote ${OUT}`);
  }
}

if (import.meta.main) {
  // The copy is only a fallback: a DE outage must not fail `npm run drops` after the rest succeeded.
  try {
    await refresh();
  } catch (error) {
    const warning = `World state not refreshed, data/worldstate.json kept: ${error instanceof Error ? error.message : String(error)}`;
    console.warn(process.env.GITHUB_ACTIONS ? `::warning::${warning}` : warning);
  }
}
