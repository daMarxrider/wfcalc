/**
 * DE's drop table page: the reader, the packed file and the lookups.
 *
 * The page fragments below copy the real page's markup for each kind of table (mission with
 * rotations, relic, bounty with stages, enemy with a table chance, special rewards).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DROP_SECTIONS, dropsAt, dropsOf, effectiveChance, packDrops, parseDropTables, searchDrops, unpackDrop, type DropData } from '../src/drops/droptables.ts';

const BLANK = '<tr class="blank-row"><td class="blank-row" colspan="2"></td></tr>';
const PAGE = `<html><body><p><b>Last Update:</b>  22 October, 2026 <h3>Disclaimer:</h3>
<h3 id="missionRewards">Missions:</h3><table>
<tr><th colspan="2">Mercury/Apollodorus (Survival)</th></tr><tr><th colspan="2">Rotation A</th></tr>
<tr><td>100 Endo</td><td>Common (50.00%)</td></tr>
<tr><th colspan="2">Rotation B</th></tr><tr><td>Serration</td><td>Rare (7.69%)</td></tr>${BLANK}
<tr><th colspan="2">Venus/Tessera (Defense)</th></tr><tr><td>Pressure Point</td><td>Uncommon (12.50%)</td></tr>${BLANK}</table>
<h3 id="relicRewards">Relics:</h3><table>
<tr><th colspan="2">Axi A1 Relic (Intact)</th></tr><tr><td>Nikana Prime Blueprint</td><td>Rare (2.00%)</td></tr>${BLANK}
<tr><th colspan="2">Axi A1 Relic (Radiant)</th></tr><tr><td>Nikana Prime Blueprint</td><td>Rare (10.00%)</td></tr>${BLANK}</table>
<h3 id="transientRewards">Dynamic Location Rewards:</h3><table>
<tr id="arbitrations"><th colspan="2">Arbitrations</th></tr><tr><th>Rotation A</th><td></td></tr>
<tr><td>Arcane Tanker</td><td>Rare (5.00%)</td></tr>${BLANK}</table>
<h3 id="cetusRewards">Cetus Bounty Rewards:</h3><table>
<tr><th colspan="3">Level 5 - 15 Cetus Bounty</th></tr><tr><th colspan="3">Rotation A</th></tr>
<tr><td class="pad-cell"></td><th colspan="2">Stage 1</th></tr><tr><td></td><td>Redirection</td><td>Uncommon (20.00%)</td></tr>
<tr><td class="pad-cell"></td><th colspan="2">Final Stage</th></tr><tr><td></td><td>Gara Chassis Blueprint</td><td>Rare (4.00%)</td></tr>
<tr><th colspan="3">Rotation B</th></tr>
<tr><td class="pad-cell"></td><th colspan="2">Stage 1</th></tr><tr><td></td><td>Vitality</td><td>Uncommon (20.00%)</td></tr>
<tr class="blank-row"><td class="blank-row" colspan="3"></td></tr></table>
<h3 id="modByAvatar">Mod Drops by Source:</h3><table>
<tr><th>Scaldra Ti-92</th><th colspan="2">Mod Drop Chance: 3.00%</th></tr>
<tr><td></td><td>H&#246;llvanian Tonic &amp; Co.</td><td>Common (37.94%)</td></tr>
<tr class="blank-row"><td class="blank-row" colspan="3"></td></tr>
<tr><th>Tusk Thumper</th><th colspan="2">Mod Drop Chance: 400.00%</th></tr>
<tr><td></td><td>Vitality</td><td>Rare (40.00%)</td></tr>
<tr class="blank-row"><td class="blank-row" colspan="3"></td></tr></table>
<h3 id="modByDrop">Mod Drops by Mod:</h3><table>
<tr><th colspan="3">Vitality</th></tr><tr><th>Source</th><th>Mod Drop Chance</th><th>Chance</th></tr>
<tr><td>Tusk Thumper</td><td>400.00%</td><td>Rare (40.00%)</td></tr></table>
</body></html>`;

const parsed = parseDropTables(PAGE);
const data = packDrops(parsed.drops, { source: 'test', fetchedAt: '2026-01-01T00:00:00Z', updated: parsed.updated });
const line = (item: string, source: string) => parsed.drops.find((drop) => drop.item === item && drop.source === source);

void test('page: the "Last Update" line is read as written', () => {
  assert.equal(parsed.updated, '22 October, 2026');
});

void test('page: a mission\'s rotation is the detail, and it changes with the next rotation heading', () => {
  assert.equal(line('100 Endo', 'Mercury/Apollodorus (Survival)')?.detail, 'Rotation A');
  assert.equal(line('Serration', 'Mercury/Apollodorus (Survival)')?.detail, 'Rotation B');
});

void test('page: a blank row ends the block, so the next mission starts without the previous rotation', () => {
  const drop = line('Pressure Point', 'Venus/Tessera (Defense)');
  assert.equal(drop?.detail, '');
  assert.deepEqual([drop.rarity, drop.chance, drop.tableChance], ['Uncommon', 12.5, null]);
});

void test('page: a relic\'s refinement is taken out of its name into the detail', () => {
  const rows = parsed.drops.filter((drop) => drop.source === 'Axi A1 Relic');
  assert.deepEqual(rows.map((drop) => [drop.detail, drop.chance]), [['Intact', 2], ['Radiant', 10]]);
});

void test('page: a bounty line carries rotation and stage; a new rotation clears the stage', () => {
  assert.equal(line('Redirection', 'Level 5 - 15 Cetus Bounty')?.detail, 'Rotation A, Stage 1');
  assert.equal(line('Gara Chassis Blueprint', 'Level 5 - 15 Cetus Bounty')?.detail, 'Rotation A, Final Stage');
  assert.equal(line('Vitality', 'Level 5 - 15 Cetus Bounty')?.detail, 'Rotation B, Stage 1');
});

void test('page: a rotation heading beside an empty cell (special rewards) still counts', () => {
  assert.equal(line('Arcane Tanker', 'Arbitrations')?.detail, 'Rotation A');
});

void test('page: an enemy carries the chance that it rolls its table, and HTML entities are decoded', () => {
  const drop = line('Höllvanian Tonic & Co.', 'Scaldra Ti-92');
  assert.deepEqual([drop?.chance, drop?.tableChance, drop?.section], [37.94, 3, 'modByAvatar']);
});

void test('page: the "by Mod" section repeats the "by Source" one and is skipped', () => {
  assert.equal(parsed.drops.filter((drop) => drop.item === 'Vitality' && drop.source === 'Tusk Thumper').length, 1);
});

void test('chance: an enemy must roll its table first (3% x 37.94%); a mission line is its own chance', () => {
  const enemy = line('Höllvanian Tonic & Co.', 'Scaldra Ti-92');
  const mission = line('Serration', 'Mercury/Apollodorus (Survival)');
  assert.ok(enemy && mission);
  assert.ok(Math.abs(effectiveChance(enemy) - 1.1382) < 1e-9);
  assert.equal(effectiveChance(mission), 7.69);
});

void test('chance: a table chance above 100% (several rolls) is capped at certain', () => {
  const drop = line('Vitality', 'Tusk Thumper');
  assert.ok(drop);
  // 400% x 40% = 160 expected drops per 100 kills.
  assert.equal(effectiveChance(drop), 100);
});

void test('packed file: every line comes back unchanged, and each name is stored once', () => {
  assert.deepEqual(data.rows.map((row) => unpackDrop(data, row)), parsed.drops);
  assert.equal(data.items.filter((item) => item === 'Vitality').length, 1);
  assert.equal(data.sources.filter((source) => source === 'Axi A1 Relic').length, 1);
});

void test('lookup by item: best chance first, name in any case, nothing for an unknown item', () => {
  // Vitality: Tusk Thumper (capped at 100%) before the bounty's 20%.
  assert.deepEqual(dropsOf(data, 'vitality').map((drop) => drop.source), ['Tusk Thumper', 'Level 5 - 15 Cetus Bounty']);
  assert.deepEqual(dropsOf(data, 'Vital'), []);
});

void test('lookup by source: the lines in page order', () => {
  assert.deepEqual(dropsAt(data, 'mercury/apollodorus (survival)').map((drop) => drop.item), ['100 Endo', 'Serration']);
  assert.deepEqual(dropsAt(data, 'Nowhere'), []);
});

void test('search: every word must be in the name; names starting with the query come first; items and sources both', () => {
  assert.deepEqual(searchDrops(data, 'blueprint nikana'), [{ name: 'Nikana Prime Blueprint', kind: 'item' }]);
  assert.deepEqual(searchDrops(data, 'tes').map((match) => match.name), ['Venus/Tessera (Defense)']);
  assert.deepEqual(searchDrops(data, 'v', 2).map((match) => match.name), ['Vitality', 'Venus/Tessera (Defense)']);
  assert.deepEqual(searchDrops(data, '   '), []);
});

// ------------------------------------------------------------- the shipped tables

const shipped = JSON.parse(readFileSync(new URL('../data/drops.json', import.meta.url), 'utf8')) as DropData;

void test('shipped tables: every section has lines, and every row points at real names', () => {
  const sections = Object.keys(DROP_SECTIONS);
  for (const [index, section] of sections.entries()) assert.ok(shipped.rows.some((row) => row[2] === index), section);
  for (const row of shipped.rows) {
    assert.ok(row[0] < shipped.items.length && row[1] < shipped.sources.length && row[3] < shipped.details.length && row[4] < shipped.rarities.length);
    // DE lists a few lines at 0% ("Beyond Legendary (Under Review)"); they are kept as published.
    assert.ok(row[5] >= 0 && row[5] <= 100, `chance ${String(row[5])}`);
  }
});

void test('shipped tables: a relic refinement adds up to 100% (DE publishes Requiem Eterna short)', () => {
  const sums = new Map<string, number>();
  for (const drop of shipped.rows.map((row) => unpackDrop(shipped, row)).filter((entry) => entry.section === 'relicRewards')) {
    sums.set(`${drop.source} ${drop.detail}`, (sums.get(`${drop.source} ${drop.detail}`) ?? 0) + drop.chance);
  }
  assert.ok(sums.size > 1000);
  const short = [...sums].filter(([, sum]) => Math.abs(sum - 100) >= 0.1).map(([relic]) => relic);
  assert.ok(short.length <= 4 && short.every((relic) => relic.startsWith('Requiem')), short.join(', '));
});

void test('shipped tables: Serration drops from missions, and Hydron is a source', () => {
  assert.ok(dropsOf(shipped, 'Serration').some((drop) => drop.section === 'missionRewards'));
  assert.ok(dropsAt(shipped, 'Sedna/Hydron (Defense)').length > 0);
});
