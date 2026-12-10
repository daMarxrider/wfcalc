/**
 * DE's Public Export: download and read.
 *
 * The export index (origin.warframe.com, LZMA-compressed) names each file with its content
 * hash; the files themselves come from content.warframe.com. fetch.ts saves the ones the
 * rebuild reads into data/raw, so build-data sees mods and arcanes that WFCD has not exported
 * yet (Update 45 landed in the export days before WFCD), and public-export.ts reads the same
 * copies, so one rebuild never mixes two export versions. `node tools/fetch.ts --export`
 * downloads them again.
 */
import { existsSync, readFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { decompressLzma } from './lzma.ts';

const INDEX_URL = 'https://origin.warframe.com/PublicExport/index_en.txt.lzma';
const MANIFEST_URL = 'https://content.warframe.com/PublicExport/Manifest';

/** The export files the snapshot is built from, saved as data/raw/<name>_en.json. */
export const PUBLIC_EXPORT_FILES = ['ExportWeapons', 'ExportUpgrades', 'ExportRelicArcane'];
/** The index those files were downloaded with, saved next to them: it names each file's version. */
export const PUBLIC_EXPORT_INDEX = 'PublicExport-index_en.txt';

/** A saved file's index entry (`ExportWeapons_en.json!<hash>`), or null when the index names none. */
export function indexEntry(index: string, name: string): string | null {
  return index.split(/\r?\n/).find((line) => line.startsWith(`${name}_en.json`))?.trim() ?? null;
}

async function download(url: string): Promise<Uint8Array> {
  const res = await fetch(url, {
    headers: { 'user-agent': 'wfcalc/0.1 (personal offline damage calculator)' },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`${String(res.status)} ${res.statusText} for ${url}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** The export index: one `<file>_en.json!<hash>` line per file. */
export async function exportIndex(): Promise<string> {
  return new TextDecoder().decode(decompressLzma(await download(INDEX_URL)));
}

/** One export file's text and its index entry (`ExportWeapons_en.json!<hash>`). */
export async function downloadExport(index: string, name: string): Promise<{ entry: string; text: string }> {
  const entry = indexEntry(index, name);
  if (!entry) throw new Error(`${name}_en.json is missing from the Public Export index`);
  return { entry, text: new TextDecoder().decode(await download(`${MANIFEST_URL}/${entry}`)) };
}

/** Writes a file whole or not at all: a crash mid-write leaves the old copy, not a truncated one. */
async function replaceFile(path: string, text: string): Promise<void> {
  await writeFile(`${path}.part`, text);
  await rename(`${path}.part`, path);
}

/**
 * Downloads every export file of one index and saves them in `dir`, the index last: all three are
 * fetched before anything is written, so a failed download leaves the old copies and the old index,
 * and the next run sees the version as changed and tries again. Returns each file's size.
 */
export async function saveExportFiles(dir: string, index: string,
  fetchText: (name: string) => Promise<string> = async (name) => (await downloadExport(index, name)).text): Promise<Map<string, number>> {
  const texts = await Promise.all(PUBLIC_EXPORT_FILES.map(fetchText));
  for (const [i, name] of PUBLIC_EXPORT_FILES.entries()) await replaceFile(join(dir, `${name}_en.json`), texts[i]);
  await replaceFile(join(dir, PUBLIC_EXPORT_INDEX), index);
  return new Map(PUBLIC_EXPORT_FILES.map((name, i) => [name, texts[i].length]));
}

/** C0 control characters, built from char codes so the source holds none. */
const CONTROL = new RegExp(`[${String.fromCharCode(0)}-${String.fromCharCode(31)}]`, 'g');

/** DE's JSON occasionally carries raw control characters inside strings; JSON.parse rejects them. */
export function parseExport(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return JSON.parse(text.replace(CONTROL, (char) => (char === '\n' || char === '\r' || char === '\t' ? ' ' : ''))) as Record<string, unknown>;
  }
}

/** An export row: `uniqueName`, `name` and whatever fields the file carries. */
export type ExportRow = Record<string, unknown> & { uniqueName: string; name: string };

/**
 * One list from a saved export file (`ExportUpgrades` from ExportUpgrades_en.json). A missing file
 * throws: without it a rebuild would quietly drop every mod, arcane and riven value only DE has.
 */
export function readExportList(path: string, key: string): ExportRow[] {
  if (!existsSync(path)) throw new Error(`${path} is missing: run node tools/fetch.ts (DE's Public Export)`);
  const list = parseExport(readFileSync(path, 'utf8'))[key];
  if (!Array.isArray(list)) throw new Error(`${path} has no ${key} list`);
  return list as ExportRow[];
}

/**
 * Mod rows by lower-case name, for wiki entries that come without an InternalName (Update 45's
 * Sensate mods). WFCD and export rows alike, so the match survives WFCD adding the mod; a name
 * two cards share maps to null, and Conclave (PvP) cards are left out.
 */
export function rowsByName<T extends { name: unknown; uniqueName: string }>(rows: Iterable<T>): Map<string, T | null> {
  const out = new Map<string, T | null>();
  for (const row of rows) {
    if (row.uniqueName.includes('/PvPMods/')) continue;
    const key = String(row.name).toLowerCase();
    out.set(key, out.has(key) ? null : row);
  }
  return out;
}
