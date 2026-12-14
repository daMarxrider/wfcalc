/**
 * Writes data/enemy-spawns.json (#302): where each enemy of the drop tables spawns, for the Drops tab's
 * "Spawns at" section. Built from the downloads of tools/fetch-enemy-spawns.ts in data/raw/enemy-spawns
 * (the wiki's enemy modules and "Farming Locations" tables, WFCD's solNodes, DE's ExportRegions) and the
 * enemies of data/drops.json. The rules and their limits are in tools/lib/enemy-spawns.ts.
 *
 * A rebuild does not touch this file, but a new drops.json brings enemies it does not know, and a new
 * wiki download changes what is known: run this after `npm run drops` and the fetch tool.
 *
 *   node tools/fetch-enemy-spawns.ts          # download the sources
 *   node tools/patch-enemy-spawns.ts          # write
 *   node tools/patch-enemy-spawns.ts --check  # exit 1 when the file would change
 *   node tools/patch-enemy-spawns.ts --raw=DIR  # a data/raw/enemy-spawns folder of another checkout (worktrees have none)
 *   --drops=FILE and --out=FILE read and write other files than data/drops.json and data/enemy-spawns.json (the tests)
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildEnemySpawns, moduleRows, type SpawnSources } from './lib/enemy-spawns.ts';
import { parseLuaModule } from './parse-lua.ts';
import type { DropData } from '../src/drops/droptables.ts';
import type { EnemySpawnData } from '../src/drops/spawns.ts';

const ROOT = new URL('..', import.meta.url).pathname;

/** The downloads in `raw`; throws when one is missing, so a stale folder never writes a half-empty file. */
export function readSpawnSources(raw: string): SpawnSources {
  const modulesDir = join(raw, 'modules');
  if (!existsSync(modulesDir)) throw new Error(`${raw} has no downloads: run node tools/fetch-enemy-spawns.ts`);
  const modules = readdirSync(modulesDir).filter((file) => file.endsWith('.lua')).sort((a, b) => a.localeCompare(b)).map((file) => parseLuaModule(readFileSync(join(modulesDir, file), 'utf8')) as Record<string, unknown>);
  const regions = (JSON.parse(readFileSync(join(raw, 'regions.json'), 'utf8')) as { ExportRegions: SpawnSources['regions'] }).ExportRegions;
  return {
    solNodes: JSON.parse(readFileSync(join(raw, 'solNodes.json'), 'utf8')) as SpawnSources['solNodes'],
    regions,
    rows: moduleRows(modules),
    farming: JSON.parse(readFileSync(join(raw, 'farming.json'), 'utf8')) as SpawnSources['farming'],
    meta: existsSync(join(raw, 'fetched.json')) ? JSON.parse(readFileSync(join(raw, 'fetched.json'), 'utf8')) as SpawnSources['meta'] : undefined,
  };
}

/** The file's text for these sources. */
export function spawnFileText(drops: DropData, sources: SpawnSources): string {
  return `${JSON.stringify(buildEnemySpawns(drops, sources))}\n`;
}

/** The value of `--name=value`, or the fallback. */
const option = (name: string, fallback: string): string => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;

function main(): void {
  const check = process.argv.includes('--check');
  const raw = option('raw', join(ROOT, 'data/raw/enemy-spawns'));
  const out = option('out', join(ROOT, 'data/enemy-spawns.json'));
  const drops = JSON.parse(readFileSync(option('drops', join(ROOT, 'data/drops.json')), 'utf8')) as DropData;
  const text = spawnFileText(drops, readSpawnSources(raw));
  const data = JSON.parse(text) as EnemySpawnData;
  const now = existsSync(out) ? readFileSync(out, 'utf8') : '';
  console.log(`${String(Object.keys(data.enemies).length)} enemies with locations, ${String(data.nodes.length)} nodes`);
  if (check) {
    console.log(text === now ? 'data/enemy-spawns.json is up to date' : 'data/enemy-spawns.json is stale: run node tools/patch-enemy-spawns.ts');
    process.exitCode = text === now ? 0 : 1;
  } else if (text !== now) {
    writeFileSync(out, text);
    console.log(`Wrote ${out}`);
  }
}

if (process.argv[1] === new URL(import.meta.url).pathname) main();
