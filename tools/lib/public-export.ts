/**
 * DE's Public Export: download and read.
 *
 * The export index (origin.warframe.com, LZMA-compressed) names each file with its content
 * hash; the files themselves come from content.warframe.com. fetch.ts saves the ones the
 * rebuild reads into data/raw, so build-data sees mods and arcanes that WFCD has not exported
 * yet (Update 45 landed in the export days before WFCD). public-export.ts downloads them again
 * for its weapon check, so `npm run patch` on its own stays current.
 */
import { existsSync, readFileSync } from 'node:fs';
import { decompressLzma } from './lzma.ts';

const INDEX_URL = 'https://origin.warframe.com/PublicExport/index_en.txt.lzma';
const MANIFEST_URL = 'https://content.warframe.com/PublicExport/Manifest';

/** The export files the snapshot is built from, saved as data/raw/<name>_en.json. */
export const PUBLIC_EXPORT_FILES = ['ExportWeapons', 'ExportUpgrades', 'ExportRelicArcane'];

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
  const entry = index.split(/\r?\n/).find((line) => line.startsWith(`${name}_en.json`))?.trim();
  if (!entry) throw new Error(`${name}_en.json is missing from the Public Export index`);
  return { entry, text: new TextDecoder().decode(await download(`${MANIFEST_URL}/${entry}`)) };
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

/** One list from a saved export file (`ExportUpgrades` from ExportUpgrades_en.json); empty when the file is absent. */
export function readExportList(path: string, key: string): ExportRow[] {
  if (!existsSync(path)) return [];
  const list = parseExport(readFileSync(path, 'utf8'))[key];
  return Array.isArray(list) ? (list as ExportRow[]) : [];
}
