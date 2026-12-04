#!/usr/bin/env node
/**
 * Checks the snapshot's Warframes against DE's Public Export (`ExportWarframes`): base health,
 * shield, armour, energy, sprint speed and the ability names. Reports, changes nothing; exits 1
 * if anything differs, so it can gate a data update the way tools/public-export.ts checks weapons.
 *
 *   node tools/check-warframes.ts          download the export file and compare
 *   node tools/check-warframes.ts <file>   compare with a saved ExportWarframes_en.json
 */
import { readFileSync } from 'node:fs';
import { decompressLzma } from './lib/lzma.ts';
import { loadSnapshot } from '../src/data.ts';
import type { WarframeData } from '../src/types.ts';

const INDEX_URL = 'https://origin.warframe.com/PublicExport/index_en.txt.lzma';
const MANIFEST_URL = 'https://content.warframe.com/PublicExport/Manifest';
/** Snapshot entries that are no Warframe in the export: the Helminth holds abilities only. */
const NOT_A_FRAME = new Set(['Helminth']);

export interface ExportWarframe {
  name: string;
  productCategory?: string;
  health?: number;
  shield?: number;
  armor?: number;
  power?: number;
  sprintSpeed?: number;
  abilities?: { abilityName: string }[];
}

/** Snapshot field and the export field that holds the same figure. */
const STATS: ['health' | 'shield' | 'armor' | 'energy' | 'sprintSpeed', 'health' | 'shield' | 'armor' | 'power' | 'sprintSpeed'][] = [['health', 'health'], ['shield', 'shield'], ['armor', 'armor'], ['energy', 'power'], ['sprintSpeed', 'sprintSpeed']];
const close = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-4 * Math.max(1, Math.abs(b));
const key = (name: string): string => name.toLowerCase();

/** What differs for one frame, as "health 270 (export 300)"; empty if nothing does. */
function differences(frame: WarframeData, exported: ExportWarframe): string[] {
  const stats = STATS.filter(([ours, theirs]) => !close(frame[ours], exported[theirs] ?? 0))
    .map(([ours, theirs]) => `${ours} ${String(frame[ours])} (export ${String(exported[theirs] ?? 0)})`);
  const abilities = (exported.abilities ?? []).map((ability) => ability.abilityName);
  const missing = abilities.filter((name) => !frame.abilities.some((own) => key(own) === key(name)));
  return missing.length ? [...stats, `abilities missing: ${missing.join(', ')}`] : stats;
}

export interface WarframeReport {
  /** Frames whose figures and abilities all agree. */
  same: number;
  /** "Rhino: health 270 (export 300)". */
  different: string[];
  /** Snapshot frames the export does not have, and export frames the snapshot lacks. */
  notInExport: string[];
  notInSnapshot: string[];
}

export function compareWarframes(frames: WarframeData[], exported: ExportWarframe[]): WarframeReport {
  const byName = new Map(exported.map((entry) => [key(entry.name), entry]));
  const report: WarframeReport = { same: 0, different: [], notInExport: [], notInSnapshot: [] };
  for (const frame of frames.filter((entry) => !NOT_A_FRAME.has(entry.name))) {
    const match = byName.get(key(frame.name));
    const found = match ? differences(frame, match) : null;
    if (!found) report.notInExport.push(frame.name);
    else if (found.length) report.different.push(`${frame.name}: ${found.join('; ')}`);
    else report.same += 1;
  }
  const known = new Set(frames.map((frame) => key(frame.name)));
  report.notInSnapshot = exported.filter((entry) => entry.productCategory === 'Suits' && !known.has(key(entry.name))).map((entry) => entry.name);
  return report;
}

async function download(url: string): Promise<Uint8Array> {
  const reply = await fetch(url, { headers: { 'user-agent': 'wfcalc/0.1 (data update)' } });
  if (!reply.ok) throw new Error(`${url}: HTTP ${String(reply.status)}`);
  return new Uint8Array(await reply.arrayBuffer());
}

async function exportText(file: string | undefined): Promise<string> {
  if (file) return readFileSync(file, 'utf8');
  const index = new TextDecoder().decode(decompressLzma(await download(INDEX_URL))).split(/\r?\n/);
  const line = index.find((entry) => entry.startsWith('ExportWarframes_en.json'));
  if (!line) throw new Error('ExportWarframes_en.json is missing from the Public Export index');
  return new TextDecoder().decode(await download(`${MANIFEST_URL}/${line.trim()}`));
}

if (import.meta.main) {
  const text = await exportText(process.argv.slice(2).find((arg) => !arg.startsWith('--')));
  // DE's files carry raw control characters inside strings; JSON does not allow them.
  const exported = (JSON.parse(text.replace(/\p{Cc}/gu, ' ')) as { ExportWarframes: ExportWarframe[] }).ExportWarframes;
  const report = compareWarframes(Object.values(loadSnapshot().warframes), exported);
  console.log(`Warframes against the Public Export: ${String(report.same)} agree, ${String(report.different.length)} differ`);
  for (const line of report.different) console.log(`  ${line}`);
  if (report.notInExport.length) console.log(`  not in the export: ${report.notInExport.join(', ')}`);
  if (report.notInSnapshot.length) console.log(`  in the export, not in the snapshot: ${report.notInSnapshot.join(', ')}`);
  if (report.different.length || report.notInExport.length || report.notInSnapshot.length) process.exitCode = 1;
}
