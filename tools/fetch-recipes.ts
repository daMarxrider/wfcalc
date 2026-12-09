#!/usr/bin/env node
/**
 * What it costs to build each weapon, as data/recipes.json, from DE's Public Export:
 * `ExportRecipes` (credits, build time, ingredients) with the names from the other export files.
 *
 *   node tools/fetch-recipes.ts            download the export files, write data/recipes.json
 *   node tools/fetch-recipes.ts --check    download and report, write nothing
 *   node tools/fetch-recipes.ts <dir>      read ExportRecipes_en.json etc. from a folder instead
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decompressLzma } from './lib/lzma.ts';
import type { Recipe, RecipeData } from '../src/drops/recipes.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = join(ROOT, 'data/recipes.json');
export const INDEX_URL = 'https://origin.warframe.com/PublicExport/index_en.txt.lzma';
export const MANIFEST_URL = 'https://content.warframe.com/PublicExport/Manifest';
/** The export files whose entries can be a recipe's result or ingredient; each holds one list under its own name. */
const NAMED = ['ExportWeapons', 'ExportResources', 'ExportGear', 'ExportWarframes', 'ExportSentinels'];
/** Fewer than this and a download or the export's layout is broken (2026-12: about 500 weapon recipes). */
const MIN_RECIPES = 300;

interface ExportEntry {
  uniqueName: string;
  name?: string;
}
interface ExportRecipe {
  uniqueName: string;
  resultType: string;
  buildPrice: number;
  buildTime: number;
  skipBuildTimePrice: number;
  num: number;
  ingredients: { ItemType: string; ItemCount: number }[];
}

/** DE's files carry raw control characters inside strings; JSON does not allow them. */
function parseExport<T>(text: string, key: string): T[] {
  return (JSON.parse(text.replace(/\p{Cc}/gu, ' ')) as Record<string, T[]>)[key];
}

/** Arch-weapons are exported as "<ARCHWING> Velocitus". */
const plainName = (name: string): string => name.replace('<ARCHWING> ', '').trim();

/**
 * Each weapon's recipe by weapon name. An ingredient that is itself a blueprint or an unnamed
 * part is named after its internal path's last segment, so nothing is dropped silently.
 */
export function recipesFromExport(recipes: ExportRecipe[], named: ExportEntry[], weapons: ExportEntry[]): Record<string, Recipe> {
  const names = new Map(named.filter((entry) => entry.name).map((entry) => [entry.uniqueName, plainName(entry.name ?? '')]));
  const weaponNames = new Map(weapons.filter((entry) => entry.name).map((entry) => [entry.uniqueName, plainName(entry.name ?? '')]));
  const nameOf = (path: string): string => names.get(path) ?? path.slice(path.lastIndexOf('/') + 1);
  const out: Record<string, Recipe> = {};
  for (const recipe of recipes) {
    const weapon = weaponNames.get(recipe.resultType);
    // A recipe without ingredients is no Foundry build: a Lich weapon's claim, or a starter weapon bought for credits.
    if (!weapon || Object.hasOwn(out, weapon) || !recipe.ingredients.length) continue;
    out[weapon] = {
      credits: recipe.buildPrice, seconds: recipe.buildTime, rushPlatinum: recipe.skipBuildTimePrice, makes: recipe.num,
      ingredients: recipe.ingredients.map((ingredient) => ({ name: nameOf(ingredient.ItemType), count: ingredient.ItemCount })),
    };
  }
  return out;
}

/** A stalled download fails instead of hanging the data update; the largest export file is a few MB. */
const DOWNLOAD_TIMEOUT = 120_000;

export async function download(url: string): Promise<Uint8Array> {
  const reply = await fetch(url, { headers: { 'user-agent': 'wfcalc/0.1 (data update)' }, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT) });
  if (!reply.ok) throw new Error(`${url}: HTTP ${String(reply.status)}`);
  return new Uint8Array(await reply.arrayBuffer());
}

/** Reads one export file's list, from a folder or from DE's servers through the index. */
async function exportList<T>(name: string, index: string[], folder: string | undefined): Promise<T[]> {
  if (folder) return parseExport<T>(readFileSync(join(folder, `${name}_en.json`), 'utf8'), name);
  const line = index.find((entry) => entry.startsWith(`${name}_en.json`));
  if (!line) throw new Error(`${name}_en.json is missing from the Public Export index`);
  return parseExport<T>(new TextDecoder().decode(await download(`${MANIFEST_URL}/${line.trim()}`)), name);
}

if (import.meta.main) {
  const folder = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
  const index = folder ? [] : new TextDecoder().decode(decompressLzma(await download(INDEX_URL))).split(/\r?\n/);
  const named = (await Promise.all(NAMED.map((name) => exportList<ExportEntry>(name, index, folder)))).flat();
  const weapons = await exportList<ExportEntry>('ExportWeapons', index, folder);
  const recipes = recipesFromExport(await exportList<ExportRecipe>('ExportRecipes', index, folder), named, weapons);
  const count = Object.keys(recipes).length;
  // A broken download or a renamed field must not replace a good file with a thin one.
  if (count < MIN_RECIPES) throw new Error(`Public Export gave ${String(count)} weapon recipes; expected at least ${String(MIN_RECIPES)}. Not written.`);
  console.log(`Weapon recipes: ${String(count)}`);
  const data: RecipeData = { source: INDEX_URL, fetchedAt: new Date().toISOString(), recipes };
  if (!process.argv.includes('--check')) {
    writeFileSync(OUT, `${JSON.stringify(data)}\n`);
    console.log(`Wrote ${OUT}`);
  }
}
