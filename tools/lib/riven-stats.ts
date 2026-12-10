
import { lookup } from '../../src/lookup.ts';/**
 * Parser for the wiki's riven "Base Values" tabs (Riven_Mods page), shared by build-data.ts and
 * fetch-riven-stats.ts. See fetch-riven-stats.ts for what the stored numbers mean.
 */
export const RIVEN_CLASSES = ['rifle', 'shotgun', 'pistol', 'archgun', 'melee'] as const;
const POSITIVE = 1.2 * 0.9375 * 1.1;
const NEGATIVE = 1.2 * 0.75 * 1.1;

/** Wiki row label -> the snapshot labels it fills. The first Faction Damage row is the normal stat, the second the spliced one. */
const LABELS: Record<string, string[]> = {
  'Ammo Maximum': ['Ammo Maximum'],
  'Faction Damage': ['Damage vs. Corpus', 'Damage vs. Grineer', 'Damage vs. Infested', 'Damage vs. Murmur', 'Damage vs. Sentient'],
  'Faction Damage (spliced)': ['Damage vs. Orokin', 'Damage vs. Scaldra', 'Damage vs. Techrot'],
  'Elemental Damage': ['Cold Damage', 'Electricity Damage', 'Heat Damage', 'Toxin Damage'],
  'Combined Elemental Damage': ['Blast Damage', 'Corrosive Damage', 'Gas Damage', 'Magnetic Damage', 'Radiation Damage', 'Viral Damage'],
  'Physical Damage': ['Impact Damage', 'Puncture Damage', 'Slash Damage'],
  'Critical Chance': ['Critical Chance'],
  'Critical Damage': ['Critical Damage'],
  Damage: ['Damage'],
  'Melee Damage': ['Damage'],
  'Rate of Fire': ['Fire Rate'],
  'Attack Speed': ['Fire Rate'],
  'Projectile Speed': ['Projectile Speed'],
  'Magazine Capacity': ['Magazine Capacity'],
  Multishot: ['Multishot'],
  'Punch Through': ['Punch Through'],
  'Reload Speed': ['Reload Speed'],
  'Status Chance': ['Status Chance'],
  'Status Duration': ['Status Duration'],
  Recoil: ['Recoil'],
  Zoom: ['Zoom'],
  'Ammo Efficiency': ['Ammo Efficiency'],
  'Status Damage': ['Status Damage'],
  'Weakpoint Damage': ['Weakpoint Damage'],
  'Weakpoint Critical Chance': ['Weakpoint Critical Chance'],
  'Additional Combo Count Chance': ['Additional Combo Count Chance'],
  'Chance to Gain Combo Count': ['Chance to Gain Combo Count'],
  'Combo Duration': ['Combo Duration'],
  'Critical Chance for Slide Attack': ['Critical Chance for Slide Attack'],
  'Finisher Damage': ['Finisher Damage'],
  'Initial Combo': ['Initial Combo'],
  'Heavy Attack Efficiency': ['Heavy Attack Efficiency'],
  Range: ['Range'],
};

/**
 * The upper bound of a range cell ("151.86% — 185.61%", "x1.46 — x1.56", "8.2s — 10.02s"), or null for "—".
 * The dash is the entity `&#8212;` or, since the December 2026 page rewrite, a literal "—".
 */
function upper(cell: string): number | null {
  const parts = cell.replace(/&#x2007;/g, '').split(/&#8212;|—/).map((part) => part.trim()).filter(Boolean);
  const text = parts[parts.length - 1];
  if (!text) return null;
  const number = Math.abs(Number(text.replace(/[^\d.-]/g, '')));
  if (!Number.isFinite(number)) return null;
  if (/^-?x/i.test(text)) return number - 1;
  if (text.endsWith("%")) return number / 100;
  return number; // seconds, metres, flat counts
}

/** Damage-type icons in a label ("Elemental Damage{{D|Cold|ㅤ}}", since 2026-12-10). */
const ICON = /\{\{D\|([A-Za-z]+)(?:\|[^}]*)?\}\}/g;

/** One table row's label and cells, or null for any other line. Icons are dropped from the label. */
function readRow(row: string): { label: string; cells: string[] } | null {
  const icons = [...row.matchAll(ICON)].map((icon) => icon[1]);
  const match = /^\| style="text-align: left \| ([^|]+?)\s*\|\|(.*)$/.exec(row.replace(ICON, ''));
  if (!match) return null;
  const label = match[1].replace(/\s*\(.*\)$/, '').trim();
  // The Impact/Puncture/Slash icons mark the physical row, whatever the label says.
  return { label: label === 'Elemental Damage' && icons.includes('Impact') ? 'Physical Damage' : label, cells: match[2].split('||') };
}

export function parseRivenStats(wikitext: string): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  const tabs = wikitext.split(/^\|-\|(\w+) Attribute Ranges=$/m);
  for (let i = 1; i < tabs.length; i += 2) {
    const klass = tabs[i].toLowerCase();
    if (!(RIVEN_CLASSES as readonly string[]).includes(klass)) continue;
    const table: Record<string, number> = {};
    let factionRows = 0;
    for (const line of tabs[i + 1].split('\n')) {
      const row = readRow(line);
      if (!row) continue;
      let label = row.label;
      if (label === 'Faction Damage' && factionRows++ > 0) label = 'Faction Damage (spliced)';
      const positive = upper(row.cells[0] ?? '');
      const malus = upper(row.cells[4] ?? '');
      const value = positive !== null ? positive / POSITIVE : malus !== null ? malus / NEGATIVE : null;
      if (value === null) continue;
      for (const key of LABELS[label] ?? []) table[key] ??= Math.round(value * 1e6) / 1e6;
    }
    out[klass] = table;
  }
  // Every class carries every attribute; one it cannot roll is 0.
  const keys = new Set(Object.values(out).flatMap((table) => Object.keys(table)));
  for (const klass of RIVEN_CLASSES) for (const key of keys) out[klass] = { ...out[klass], [key]: lookup(out, klass)?.[key] ?? 0 };
  return out;
}


/** DE's riven card per class in ExportUpgrades (data/raw/ExportUpgrades_en.json). */
const EXPORT_RIVENS: Record<(typeof RIVEN_CLASSES)[number], string> = {
  rifle: '/Lotus/Upgrades/Mods/Randomized/LotusRifleRandomModRare',
  shotgun: '/Lotus/Upgrades/Mods/Randomized/LotusShotgunRandomModRare',
  pistol: '/Lotus/Upgrades/Mods/Randomized/LotusPistolRandomModRare',
  archgun: '/Lotus/Upgrades/Mods/Randomized/LotusArchgunRandomModRare',
  melee: '/Lotus/Upgrades/Mods/Randomized/PlayerMeleeWeaponRandomModRare',
};

/** DE's upgrade tag -> the snapshot label. Tags without one (Parry Angle, Slam Attack Damage...) are not modelled. */
const EXPORT_TAGS: Record<string, string> = {
  WeaponImpactDamageMod: 'Impact Damage', WeaponArmorPiercingDamageMod: 'Puncture Damage', WeaponSlashDamageMod: 'Slash Damage',
  WeaponFreezeDamageMod: 'Cold Damage', WeaponElectricityDamageMod: 'Electricity Damage', WeaponFireDamageMod: 'Heat Damage', WeaponToxinDamageMod: 'Toxin Damage',
  WeaponBlastDamageMod: 'Blast Damage', WeaponCorrosiveDamageMod: 'Corrosive Damage', WeaponGasDamageMod: 'Gas Damage',
  WeaponMagneticDamageMod: 'Magnetic Damage', WeaponRadiationDamageMod: 'Radiation Damage', WeaponViralDamageMod: 'Viral Damage',
  WeaponCritChanceMod: 'Critical Chance', WeaponCritDamageMod: 'Critical Damage', WeaponDamageAmountMod: 'Damage', WeaponMeleeDamageMod: 'Damage',
  WeaponFireRateMod: 'Fire Rate', WeaponFireIterationsMod: 'Multishot', WeaponStunChanceMod: 'Status Chance', WeaponProcTimeMod: 'Status Duration',
  WeaponAmmoMaxMod: 'Ammo Maximum', WeaponClipMaxMod: 'Magazine Capacity', WeaponReloadSpeedMod: 'Reload Speed', WeaponProjectileSpeedMod: 'Projectile Speed',
  WeaponPunctureDepthMod: 'Punch Through', WeaponRecoilReductionMod: 'Recoil', WeaponZoomFovMod: 'Zoom', WeaponAmmoEfficiency: 'Ammo Efficiency',
  WeaponStatusDamage: 'Status Damage', WeaponWeakpointDamage: 'Weakpoint Damage', WeaponWeakpointCriticalChance: 'Weakpoint Critical Chance',
  ComboDurationMod: 'Combo Duration', SlideAttackCritChanceMod: 'Critical Chance for Slide Attack', WeaponMeleeRangeIncMod: 'Range',
  WeaponMeleeFinisherDamageMod: 'Finisher Damage', WeaponMeleeComboEfficiencyMod: 'Heavy Attack Efficiency', WeaponMeleeComboInitialBonusMod: 'Initial Combo',
  WeaponMeleeComboPointsOnHitMod: 'Chance to Gain Combo Count', WeaponMeleeComboBonusOnHitMod: 'Additional Combo Count Chance',
  WeaponFactionDamageCorpus: 'Damage vs. Corpus', WeaponFactionDamageGrineer: 'Damage vs. Grineer', WeaponFactionDamageInfested: 'Damage vs. Infested',
  WeaponFactionDamageOrokin: 'Damage vs. Orokin', WeaponFactionDamageScaldra: 'Damage vs. Scaldra', WeaponFactionDamageTechrot: 'Damage vs. Techrot',
  WeaponMeleeFactionDamageCorpus: 'Damage vs. Corpus', WeaponMeleeFactionDamageGrineer: 'Damage vs. Grineer', WeaponMeleeFactionDamageInfested: 'Damage vs. Infested',
};

/**
 * DE's per-level value times this is the wiki's base value. Checked on the 2026-12-10 export: it
 * gives back every rifle, shotgun, pistol and melee base value the wiki table had before Update 45
 * (within the table's rounding), so the two describe the same thing.
 */
const EXPORT_SCALE = 90;

interface ExportRiven { uniqueName: string; upgradeEntries?: { tag: string; upgradeValues?: { value: number }[] }[] }

/**
 * Riven base values from DE's Public Export, in parseRivenStats' shape (only what the export
 * lists: no Murmur or Sentient faction stat). Signs are dropped like the wiki table's: a stat
 * that only rolls negative is stored as its size.
 */
export function rivenStatsFromExport(upgrades: ExportRiven[]): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const klass of RIVEN_CLASSES) {
    const card = upgrades.find((upgrade) => upgrade.uniqueName === EXPORT_RIVENS[klass]);
    const table: Record<string, number> = {};
    for (const entry of card?.upgradeEntries ?? []) {
      const label = lookup(EXPORT_TAGS, entry.tag);
      const value = entry.upgradeValues?.[0]?.value;
      if (label && typeof value === 'number') table[label] ??= Math.round(Math.abs(value) * EXPORT_SCALE * 1e6) / 1e6;
    }
    if (Object.keys(table).length) out[klass] = table;
  }
  return out;
}

/**
 * The wiki table with DE's values laid over it: the export is the game's own data and was current
 * on Update 45's patch day (Impact/Puncture/Slash x1.5, the archgun table), the wiki page was not.
 * Stats only the wiki has stay.
 */
export function mergeRivenStats(wiki: Record<string, Record<string, number>>, de: Record<string, Record<string, number>>): Record<string, Record<string, number>> {
  return Object.fromEntries(Object.entries(wiki).map(([klass, table]) => {
    const fresh = lookup(de, klass) ?? {};
    return [klass, Object.fromEntries(Object.entries(table).map(([label, value]) => [label, lookup(fresh, label) ?? value]))];
  }));
}
