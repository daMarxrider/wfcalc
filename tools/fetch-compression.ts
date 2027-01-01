/**
 * Primary Compression data from the wiki's effectiveness table (Primary_Compression page).
 *
 * The arcane converts explosion radius into damage (+100% per metre lost at rank 5, 80% of the
 * radius is lost while aiming), so it needs each attack's base radius. The table also records
 * where the game reads the radius differently (effectiveness) and whether the bonus multiplies
 * or adds to Serration-type bonuses. Rows the arcane does not work on are dropped, except the ones marked "Bugged": they
 * lost the damage bonus and keep the Ammo Efficiency (wiki: "always granted based on radius lost"). The table no longer gives
 * their radius, so it stays the one the snapshot has.
 *
 *   node tools/fetch-compression.ts            fetch, parse and write into data/snapshot.json
 *   node tools/fetch-compression.ts --check    report only
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CompressionEntry, Snapshot } from '../src/types.ts';
import { lookup } from '../src/lookup.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const SNAPSHOT = join(ROOT, 'data/snapshot.json');
const URL_RAW = 'https://wiki.warframe.com/w/Primary_Compression?action=raw';
const check = process.argv.includes('--check');

/** Splits a wiki table row into cells, across `||` and line-start `|`. */
const cells = (row: string): string[] =>
  row.split(/\n\||\|\|/).map((cell) => cell.replace(/data-sort="[^"]*"\s*\|/g, '').trim()).filter(Boolean);

const namesIn = (weaponCell: string): string[] => [...weaponCell.matchAll(/\{\{Weapon\|([^|}]+)/g)].map((match) => match[1].trim());

/** The radius of one of a row's weapons. */
function radiusOf(weaponCell: string, name: string, index: number, radii: number[]): number {
  // "A/B" with "20.0m/12.0m": one each.
  if (weaponCell.includes('}}/{{')) return lookup(radii, index) ?? radii[0];
  // A name inside the parentheses takes the parenthesised radius when there is one.
  const variantStart = weaponCell.indexOf('(');
  const inParens = variantStart >= 0 && weaponCell.indexOf(`{{Weapon|${name}`) > variantStart;
  return inParens && radii.length > 1 ? radii[1] : radii[0];
}

/** "Alt Fire" in some rows, "Alt-Fire" in others. */
const sameAttack = (a: string, b: string): boolean => a.replace(/\W/g, '').toLowerCase() === b.replace(/\W/g, '').toLowerCase();

/** A row marked "Bugged": no damage bonus, and the radius known before. */
const buggedRow = (weaponCell: string, attack: string, before: Record<string, CompressionEntry[]>): [string, CompressionEntry][] => namesIn(weaponCell).flatMap((name) => {
  const known = lookup(before, name)?.find((entry) => sameAttack(entry.attack, attack));
  if (!known) console.warn(`${name}, ${attack}: bugged, and no radius known`);
  return known ? [[name, { ...known, effectiveness: 0 }]] : [];
});

export function parseCompressionTable(wikitext: string, before: Record<string, CompressionEntry[]> = {}): Record<string, CompressionEntry[]> {
  const start = wikitext.indexOf('Primary Compression Effectiveness');
  if (start < 0) throw new Error('Primary Compression table not found');
  const table = wikitext.slice(start, wikitext.indexOf('\n|}', start));
  const out: Record<string, CompressionEntry[]> = {};
  const add = (name: string, entry: CompressionEntry): void => { (out[name] ??= []).push(entry); };
  for (const row of table.split('\n|-').slice(1)) {
    const [weaponCell, attack, effectivenessCell, stackingCell, , radiusCell] = cells(row);
    if (!weaponCell || !radiusCell) continue;
    if (/bugged/i.test(stackingCell)) {
      buggedRow(weaponCell, attack, before).forEach(([name, entry]) => { add(name, entry); });
      continue;
    }
    const effectiveness = /(\d+(?:\.\d+)?)%/.exec(effectivenessCell ?? '');
    const stacking = /multipl|both/i.test(stackingCell ?? '') ? 'multiplies' : /adds|additive/i.test(stackingCell ?? '') ? 'adds' : null;
    if (!effectiveness || !stacking || Number(effectiveness[1]) <= 0) continue;
    // "{{Weapon|Lenz}} ({{Weapon|Prisma Lenz|Prisma}})" with "7.2 m" or "3.0 m (5.5 m)".
    const names = namesIn(weaponCell);
    const radii = [...radiusCell.matchAll(/(\d+(?:\.\d+)?)\s*m/g)].map((match) => Number(match[1]));
    if (!names.length || !radii.length) continue;
    names.forEach((name, index) => {
      add(name, { attack: attack ?? '', effectiveness: Number(effectiveness[1]) / 100, stacking, radius: radiusOf(weaponCell, name, index, radii) });
    });
  }
  return out;
}

async function main(): Promise<void> {
  const res = await fetch(URL_RAW, { headers: { 'user-agent': 'wfcalc/0.1 (personal offline damage calculator)' }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${String(res.status)} for ${URL_RAW}`);
  const text = await res.text();
  mkdirSync(join(ROOT, 'data/raw'), { recursive: true });
  writeFileSync(join(ROOT, 'data/raw/wiki-primary-compression.wiki'), text);
  const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as Snapshot;
  const table = parseCompressionTable(text, snapshot.compression);
  const unknown = Object.keys(table).filter((name) => !lookup(snapshot.weapons, name));
  console.log(`Primary Compression: ${String(Object.keys(table).length)} weapons, ${String(Object.values(table).flat().length)} attacks`);
  if (unknown.length) console.log(`not in the snapshot under that name: ${unknown.join(', ')}`);
  if (check) return;
  snapshot.compression = table;
  writeFileSync(SNAPSHOT, JSON.stringify(snapshot));
  console.log('snapshot updated');
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
