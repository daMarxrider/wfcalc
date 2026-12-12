import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSnapshot } from '../src/data.ts';
import { mergeRivenStats, parseRivenStats, rivenStatsFromExport } from '../tools/lib/riven-stats.ts';
import { PUBLIC_EXPORT_FILES, PUBLIC_EXPORT_INDEX, readExportList, rowsByName, saveExportFiles } from '../tools/lib/public-export.ts';
import { attackFactsFrom, wikiMagazines } from '../tools/lib/attack-facts.ts';
import { compareSnapshots } from '../tools/guard-snapshot.ts';
import { addAssumedModifiers } from '../tools/lib/new-factions.ts';
import { lookup } from '../src/lookup.ts';

const RAW = new URL('../data/raw/wiki-riven-mods.wiki', import.meta.url).pathname;
const EXPORT_UPGRADES = new URL('../data/raw/ExportUpgrades_en.json', import.meta.url).pathname;

// A rebuild (tools/build-data.ts) parses the riven tables with this parser and lays DE's export
// over them: it has to give back exactly what the snapshot holds, or `npm run update` silently
// changes every riven.
void test('the riven parser reproduces the snapshot\'s riven tables', { skip: !(existsSync(RAW) && existsSync(EXPORT_UPGRADES)) && 'data/raw is not downloaded' }, () => {
  const parsed = mergeRivenStats(parseRivenStats(readFileSync(RAW, 'utf8')), rivenStatsFromExport(readExportList(EXPORT_UPGRADES, 'ExportUpgrades')));
  const stored = loadSnapshot().rivenStats;
  for (const klass of Object.keys(stored)) {
    for (const [label, value] of Object.entries(stored[klass])) {
      assert.ok(Math.abs((lookup(parsed, klass)?.[label] ?? NaN) - value) <= 2e-3 * Math.max(1, Math.abs(value)), `${klass} ${label}: ${String(lookup(parsed, klass)?.[label])} vs ${String(value)}`);
    }
  }
});

// tools/guard-snapshot.ts restores the previous snapshot when compareSnapshots says bad.
void test('the snapshot guard blocks empty or shrunk sections and allows small changes', () => {
  const previous = { version: 1, weapons: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`w${String(i)}`, {}])), mods: { a: { effects: [1] }, b: { effects: [1] } }, rivenStats: { rifle: { x: 1, y: 2 } } };
  const ok = compareSnapshots(previous, { ...previous, weapons: Object.fromEntries(Object.entries(previous.weapons).slice(1)) });
  assert.equal(ok.bad, false);
  assert.deepEqual(ok.lines, ['   weapons: 100 -> 99 (-1)']);
  assert.equal(compareSnapshots(previous, { ...previous, weapons: Object.fromEntries(Object.entries(previous.weapons).slice(5)) }).bad, true);
  assert.equal(compareSnapshots(previous, { ...previous, mods: { a: { effects: [] }, b: { effects: [1] } } }).bad, true);
  assert.equal(compareSnapshots(previous, { ...previous, rivenStats: { rifle: { x: 1 } } }).bad, true);
  assert.equal(compareSnapshots(previous, { ...previous, enemies: {} }).bad, false);
});

// The 2026-12-10 page edit put damage-type icons into two labels; the Impact/Puncture/Slash one is Physical Damage.
void test('riven table labels with damage-type icons parse like plain ones', () => {
  const row = (label: string, high: string): string => `| style="text-align: left | ${label}|| 1% — ${high} || x || x || x || -1% — -1% || x || `;
  const page = ['|-|Rifle Attribute Ranges=',
    row('Elemental Damage{{D|Cold|ㅤ}}{{D|Heat|ㅤ}}', '111.4%'),
    row('Elemental Damage {{D|Impact|ㅤ}} {{D|Puncture|ㅤ}} {{D|Slash|ㅤ}}', '148.5%')].join('\n');
  const rifle = parseRivenStats(page).rifle;
  assert.equal(rifle['Cold Damage'], 0.900202);
  assert.equal(rifle['Impact Damage'], 1.2);
});

// DE's riven cards hold a per-level value; x90 is the wiki's base value (Rifle Critical Chance 150%).
void test('riven base values from the Public Export override the wiki where DE lists them', () => {
  const card = (uniqueName: string, tag: string, value: number) => ({ uniqueName, upgradeEntries: [{ tag, upgradeValues: [{ value }] }] });
  const de = rivenStatsFromExport([
    card('/Lotus/Upgrades/Mods/Randomized/LotusRifleRandomModRare', 'WeaponCritChanceMod', 0.016666),
    card('/Lotus/Upgrades/Mods/Randomized/PlayerMeleeWeaponRandomModRare', 'WeaponMeleeComboPointsOnHitMod', -0.01165),
  ]);
  assert.deepEqual(de, { rifle: { 'Critical Chance': 1.49994 }, melee: { 'Chance to Gain Combo Count': 1.0485 } });
  const merged = mergeRivenStats({ rifle: { 'Critical Chance': 1.5, 'Damage vs. Murmur': 0.45 } }, de);
  assert.deepEqual(merged, { rifle: { 'Critical Chance': 1.49994, 'Damage vs. Murmur': 0.45 } });
});

void test('attack facts: ammo per shot and the parent attack from the wiki module (#188)', () => {
  const module = { Weapons: { Stahlta: { Attacks: {
    1: { AttackIndex: 1, AttackName: 'Auto', AmmoCost: 1 },
    2: { AttackIndex: 2, AttackName: 'Alt-Fire', AmmoCost: 20 },
    3: { AttackIndex: 3, AttackParentIndex: 2, AttackName: 'Alt-Fire AoE' },
  } } } };
  const facts = attackFactsFrom([module]).get('Stahlta');
  assert.deepEqual(facts && Object.fromEntries(facts), { 'Alt-Fire': { ammoCost: 20 }, 'Alt-Fire AoE': { parent: 'Alt-Fire' } });
});

void test('attack facts: charge time and bursts from the wiki module (#196)', () => {
  const module = { Weapons: {
    Tenora: { Attacks: [{ AttackIndex: 1, AttackName: 'Charged Attack', ChargeTime: 0.8, FireRate: 10 }] },
    Burston: { Attacks: [{ AttackIndex: 1, AttackName: 'Normal Attack', BurstCount: 3, BurstDelay: 0.061, FireRate: 5 }] },
    // A magazine burst fires every round the magazine holds.
    Cyanex: { Magazine: 11, Attacks: [{ AttackIndex: 1, AttackName: 'Burst Mode', BurstDelay: 0.08, Trigger: 'Mag Burst', FireRate: 4.67 }] },
    // No shot delay after the charge (the wiki module's shape): WFCD's 1/s already is one charge a second.
    Lanka: { CalcIgnoresFireRate: true, Magazine: 10, Attacks: [
      { AttackIndex: 1, AttackName: 'Partially Charged Shot', ChargeTime: 0.33, FireRate: 1 },
      { AttackIndex: 2, AttackName: 'Charged Shot', ChargeTime: 1, FireRate: 1 },
    ] },
  } };
  const facts = attackFactsFrom([module]);
  assert.deepEqual(facts.get('Tenora')?.get('Charged Attack'), { chargeTime: 0.8 });
  assert.deepEqual(facts.get('Burston')?.get('Normal Attack'), { burstCount: 3, burstDelay: 0.061 });
  assert.deepEqual(facts.get('Cyanex')?.get('Burst Mode'), { burstCount: 11, burstDelay: 0.08 });
  assert.equal(facts.get('Lanka'), undefined);
});

void test('wiki magazines are in rounds, for the attacks to divide by their own ammo cost (#196)', () => {
  const module = { Weapons: { 'Ballistica Prime': { Magazine: 32, Attacks: [] }, Staticor: { Magazine: 48 }, Glaive: { Attacks: [] } } };
  assert.deepEqual(Object.fromEntries(wikiMagazines([module])), { 'Ballistica Prime': 32, Staticor: 48 });
});

// Without the saved export a rebuild would drop every mod, arcane and riven value only DE has.
void test('a missing Public Export file stops the rebuild instead of reading as empty', () => {
  assert.throws(() => readExportList('/nonexistent/ExportUpgrades_en.json', 'ExportUpgrades'), /tools\/fetch\.ts/);
});

void test('wiki mods without an InternalName find their card by name, WFCD rows included', () => {
  const rows = [
    { uniqueName: '/Lotus/Upgrades/Mods/Rifle/SensateRounds', name: 'Sensate Rounds' },
    { uniqueName: '/Lotus/Upgrades/Mods/PvPMods/Rifle/SensateRounds', name: 'Sensate Rounds' },
    { uniqueName: '/Lotus/Upgrades/Mods/A/Twin', name: 'Twin' },
    { uniqueName: '/Lotus/Upgrades/Mods/B/Twin', name: 'Twin', fromExport: true },
  ];
  const byName = rowsByName(rows);
  // A WFCD row (no fromExport) still matches, and the Conclave card does not make the name ambiguous.
  assert.equal(byName.get('sensate rounds'), rows[0]);
  assert.equal(byName.get('twin'), null);
});

// fetch.ts saves the index last: a failed download must leave the old copies and the old index,
// or the next run would take the half-written set as current.
void test('a failed export download keeps the old copies and the old index', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wfcalc-export-'));
  try {
    for (const name of PUBLIC_EXPORT_FILES) writeFileSync(join(dir, `${name}_en.json`), 'old');
    writeFileSync(join(dir, PUBLIC_EXPORT_INDEX), 'old index');
    const failing = (name: string): Promise<string> => (name === 'ExportRelicArcane' ? Promise.reject(new Error('503')) : Promise.resolve('new'));
    await assert.rejects(saveExportFiles(dir, 'new index', failing), /503/);
    assert.equal(readFileSync(join(dir, PUBLIC_EXPORT_INDEX), 'utf8'), 'old index');
    for (const name of PUBLIC_EXPORT_FILES) assert.equal(readFileSync(join(dir, `${name}_en.json`), 'utf8'), 'old');
    await saveExportFiles(dir, 'new index', () => Promise.resolve('new'));
    assert.equal(readFileSync(join(dir, PUBLIC_EXPORT_INDEX), 'utf8'), 'new index');
    assert.deepEqual(readdirSync(dir).filter((file) => file.endsWith('.part')), []);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

// Update 45's sub-factions (#191): assumed ±50 values only while the wiki names neither class.
void test('assumed sub-faction multipliers fill an empty table and give way per class to the wiki', () => {
  const empty: Record<string, Record<string, number>> = {};
  assert.deepEqual(addAssumedModifiers(empty), { assumed: ['Fornax Drowners', 'Sump Dazannah'], dropped: [] });
  assert.deepEqual(empty, {
    cold: { 'Fornax Drowners': 50 }, electricity: { 'Fornax Drowners': 50 }, toxin: { 'Fornax Drowners': -50 },
    impact: { 'Sump Dazannah': 50 }, tau: { 'Sump Dazannah': 50 }, radiation: { 'Sump Dazannah': -50 },
  });

  // The wiki names the Drowners in one row: their other assumed cells go, Sump Dazannah's stay.
  const wiki: Record<string, Record<string, number>> = { cold: { 'Fornax Drowners': 50 } };
  assert.deepEqual(addAssumedModifiers(wiki), { assumed: ['Sump Dazannah'], dropped: ['Fornax Drowners'] });
  assert.deepEqual(wiki, {
    cold: { 'Fornax Drowners': 50 },
    impact: { 'Sump Dazannah': 50 }, tau: { 'Sump Dazannah': 50 }, radiation: { 'Sump Dazannah': -50 },
  });
});
