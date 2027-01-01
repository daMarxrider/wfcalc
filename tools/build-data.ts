/**
 * Builds data/snapshot.json from data/raw/.
 *
 * Master data sources, in order of authority:
 *  - WARFRAME Wiki Lua modules: mod list + descriptions + upgrade axes,
 *    damage-type modifier matrix, warframe stats.
 *  - WFCD/warframe-items JSON (game export): per-rank mod stats, weapon stat
 *    blocks, enemy health pools, arcanes.
 *  - DE's Public Export (data/raw/Export*_en.json, which WFCD is built from):
 *    per-rank mod and arcane stats where they differ from WFCD's copy, and the
 *    mods and arcanes WFCD has not exported yet. It lands on patch day, WFCD days later.
 *
 * The wiki is the master for anything that has an `InternalName`, because WFCD
 * contains duplicate entries (flawed/spectre variants share a name) and a few
 * misnamed rows. WFCD supplies the numbers the game actually uses.
 *
 * Run: node tools/build-data.ts
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseLuaModule } from './parse-lua.ts';
import { mergeRivenStats, parseRivenStats, rivenStatsFromExport } from './lib/riven-stats.ts';
import { heavyAttacksFrom } from './lib/heavy-attacks.ts';
import { PUBLIC_EXPORT_FILES, PUBLIC_EXPORT_INDEX, readExportList, rowsByName, type ExportRow } from './lib/public-export.ts';
import { addAssumedModifiers, proxyEnemies } from './lib/new-factions.ts';
import { applyBossStats } from './lib/boss-stats.ts';
import { applyUnitStats, isCorpusAmalgam } from './lib/unit-stats.ts';
import { onTheGround } from './lib/archgun-ground.ts';
import { weaponFromWiki } from './build-exalted.ts';
import { unfilledPerks } from './fetch-incarnon.ts';
import { attackFactsFrom, attackStatsFrom, byWikiName, wikiBuiltFacts, wikiMagazines, type AttackFacts, type AttackStats } from './lib/attack-facts.ts';
import { SPLIT_SWORD, SPLIT_SWORD_DUALS, withSplitSword } from './lib/split-sword.ts';
import { addWikiOnlyWarframes } from './lib/wiki-warframes.ts';
import { CARD_HEADER, cleanStatText, parseModEffects } from '../src/mods/parse.ts';
import {
  DAMAGE_TYPES,
  type AbilityData,
  type ArcaneData,
  type DamageAbilityData,
  type DamageType,
  type Effect,
  type EnemyData,
  type HealthPool,
  type ModData,
  type Snapshot,
  type WarframeData,
  type WeaponChain,
  type WeaponData,
  type WeaponMode,
  type WeaponStats,
} from '../src/types.ts';
import { lookup } from '../src/lookup.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const RAW = join(ROOT, 'data/raw');
const OUT = join(ROOT, 'data/snapshot.json');
const PREVIOUS = join(ROOT, 'data/snapshot.prev.json');

type Loose = Record<string, any>;

const readJson = (file: string): any[] => JSON.parse(readFileSync(join(RAW, file), 'utf8'));
const readJsonFile = (file: string): any => JSON.parse(readFileSync(join(RAW, file), 'utf8'));
const readLua = (file: string): any => parseLuaModule(readFileSync(join(RAW, file), 'utf8'));

/** Lua tables produce `{ "1": x, "2": y }`; turn that into a real array. */
function luaArray(value: Loose | undefined): any[] {
  if (!value || typeof value !== 'object') return [];
  return Object.keys(value)
    .filter((k) => /^\d+$/.test(k))
    .sort((a, b) => Number(a) - Number(b))
    .map((k) => value[k]);
}

// ---------------------------------------------------------------- modifiers

function buildDamageTypes(): { modifiers: Record<string, Record<string, number>>; healthTypes: Record<string, HealthPool['category']> } {
  const module = readLua('module-damagetypes.lua');
  const modifiers: Record<string, Record<string, number>> = {};
  const healthTypes: Record<string, HealthPool['category']> = {};

  // Pool categories only. The stat block still calls pools "Cloned Flesh" or "Alloy Armor",
  // so they need a category (health/armour/shield) for the shield phase and the armour DR.
  for (const [name, entry] of Object.entries<Loose>(module.Health ?? {})) {
    const category = String(entry.Type ?? 'Health').toLowerCase() as HealthPool['category'];
    healthTypes[name] = category === 'armor' ? 'armor' : category === 'shield' ? 'shield' : category === 'object' ? 'object' : 'health';
  }

  // Damage 3.0 (Update 36, 2024-06-18): "With the removal of Resistances/Vulnerabilities being
  // tied to Health Type, they will now be Faction-specific" (wiki: Damage). The matrix the
  // wiki still keeps under Health[...].Positives is the Damage 2.0 one, marked "Depreciated
  // health/armor types as of U36; keeping to preserve links and template calls". Use it and
  // every element recommendation is two years stale.
  //
  // `Types[damage].Positives/Negatives` lists health classes without a magnitude, which the
  // module's own patch code (the commented-out block at the end) reads as ±50%.
  for (const [name, entry] of Object.entries<Loose>(module.Types ?? {})) {
    const key = name.toLowerCase();
    for (const [field, sign] of [['Positives', 1], ['Negatives', -1]] as const) {
      for (const item of luaArray(entry[field])) {
        const pair = luaArray(item);
        const healthClass = String(typeof item === 'object' ? pair[0] : item).trim();
        const pct = typeof item === 'object' ? Number(pair[1] ?? 50) : 50;
        if (!healthClass || !Number.isFinite(pct)) continue;
        (modifiers[key] ??= {})[healthClass] = sign * pct;
      }
    }
  }
  // Update 45's sub-factions, until the wiki's table names them (#191).
  const { assumed, dropped } = addAssumedModifiers(modifiers);
  if (assumed.length) console.log(`assumed ±50 multipliers (the wiki names none yet): ${assumed.join(', ')}`);
  if (dropped.length) console.log(`the wiki names ${dropped.join(', ')} now: assumed multipliers dropped`);
  // Modifiers not mentioned are 0; keep the table sparse and default to 0 at runtime.
  return { modifiers, healthTypes };
}

// --------------------------------------------------------------------- mods

/** DE's Public Export rows by internal name; empty when fetch.ts has not saved the file. */
function exportRows(file: string, key: string): Map<string, ExportRow> {
  return new Map(readExportList(join(RAW, file), key).map((row) => [row.uniqueName, row]));
}

/** Rank lines as text with one kind of line break: WFCD writes a literal backslash + n, DE writes CRLF. */
const rankText = (levelStats: unknown): string => JSON.stringify(levelStats ?? null).replace(/\\\\n|\\r\\n|\\n/g, '|');

/**
 * WFCD rows by internal name, with DE's Public Export laid over them: DE's per-rank stats replace
 * WFCD's where they differ (Update 45's Impact/Puncture/Slash mod rework reached the export
 * first), and rows WFCD lacks are added in DE's shape (levelStats, fusionLimit).
 */
function withExport(wfcdRows: Loose[], de: Map<string, ExportRow>): Map<string, Loose> {
  const index = new Map<string, Loose>();
  // DE's CRLF as the plain line break WFCD-shaped text uses everywhere else.
  const ranks = (levelStats: unknown): unknown => (Array.isArray(levelStats)
    ? levelStats.map((rank: Loose) => ({ ...rank, stats: Array.isArray(rank.stats) ? rank.stats.map((line: unknown) => String(line).replace(/\r\n?/g, '\n')) : rank.stats }))
    : levelStats);
  for (const row of wfcdRows) {
    if (typeof row.uniqueName !== 'string') continue;
    const fresh = de.get(row.uniqueName)?.levelStats;
    if (Array.isArray(fresh) && fresh.length && rankText(fresh) !== rankText(row.levelStats)) {
      row.levelStats = ranks(fresh);
      row.statsFromExport = true;
    }
    index.set(row.uniqueName, row);
  }
  for (const [uniqueName, row] of de) if (!index.has(uniqueName)) index.set(uniqueName, { ...row, levelStats: ranks(row.levelStats), fromExport: true });
  return index;
}

/** WFCD mod rows indexed by their internal name, which is what the wiki stores too. */
function indexWfcdMods(de: Map<string, ExportRow>): Map<string, Loose> {
  const index = withExport(readJson('wfcd-Mods.json'), de);
  for (const mod of index.values()) {
    // Plexus mods carry extra lines past the last rank (wiki stat tables stop at fusionLimit).
    if (Array.isArray(mod.levelStats) && typeof mod.fusionLimit === 'number') mod.levelStats = mod.levelStats.slice(0, mod.fusionLimit + 1);
  }
  return index;
}

/**
 * The headline stat of one rank, e.g. "+165% Damage". Strips the colour tags the game data
 * embeds ("+165% <DT_FREEZE_COLOR>Cold") and picks the first line that carries a number: for
 * conditional mods the first line is a label ("On Weak Point Hit:") and the value comes after.
 */
function cleanRankLines(lines: string[]): string {
  const split = lines
    .flatMap((line) => line.split(/\n|\\n/))
    .map((line) => line.replace(/<[^>]*>/g, '').trim())
    .filter(Boolean);
  return split.find((line) => /[+-]?\d/.test(line)) ?? split[0] ?? '';
}

/**
 * Names from the wiki's "Exilus Weapon Mods" category. WFCD has no Exilus flag, so this is the
 * only thing that tells a mod like Aerial Ace apart from any other rifle mod.
 */
function exilusModNames(): Set<string> {
  try {
    const list = readJson('wiki-exilus-mods.json');
    return new Set(Array.isArray(list) ? list.map((name) => String(name)) : []);
  } catch {
    return new Set();
  }
}

/**
 * Weapon mods WFCD has but the wiki module lacks (Primed Blunderbuss, Primed Charged Chamber,
 * Soaring Truth as of 2026-11-04), turned into wiki-shaped entries so the loop below treats them
 * like any other. They inherit the incompatibilities of their base mod (same path without the
 * Beginner/Intermediate/Expert folder), and those mods get the reverse link.
 */
function addWfcdOnlyMods(mods: Record<string, Loose>, wfcd: Map<string, Loose>): void {
  const known = new Set(Object.keys(mods).map((name) => name.toLowerCase()));
  const family = (path: string) => path.replace(/\/(?:Beginner|Intermediate|Expert)\//, '/').replace(/(?:Beginner|Intermediate|Expert)$/, '');
  for (const source of wfcd.values()) {
    if (!/^(?:Primary|Secondary|Shotgun|Melee|Arch-Gun|Arch-Melee) Mod$/.test(String(source.type))) continue;
    if (/\/PvPMods\//.test(source.uniqueName) || known.has(String(source.name).toLowerCase())) continue;
    const incompatible = new Set<string>();
    for (const [name, entry] of Object.entries<Loose>(mods)) {
      if (typeof entry.InternalName !== 'string' || family(entry.InternalName) !== family(source.uniqueName)) continue;
      incompatible.add(name);
      for (const other of luaArray(entry.Incompatible)) if (typeof other === 'string') incompatible.add(other);
    }
    for (const name of incompatible) {
      if (lookup(mods, name)) mods[name].Incompatible = [...luaArray(mods[name].Incompatible), source.name];
    }
    const last = source.levelStats?.at(-1)?.stats ?? [];
    mods[source.name] = {
      Name: source.name,
      InternalName: source.uniqueName,
      Type: source.compatName,
      Polarity: source.polarity,
      Rarity: source.rarity,
      BaseDrain: source.baseDrain,
      MaxRank: source.fusionLimit,
      Description: last.join('\r\n'),
      Incompatible: [...incompatible],
    };
    console.log(`mods: ${String(source.name)} taken from WFCD (not in the wiki module)`);
  }
}

/** DE's polarity codes, as the wiki and WFCD name them. */
const EXPORT_POLARITY: Record<string, string> = {
  AP_ATTACK: 'Madurai', AP_DEFENSE: 'Vazarin', AP_TACTIC: 'Naramon', AP_POWER: 'Zenurik', AP_WARD: 'Unairu',
  AP_UMBRA: 'Umbra', AP_PRECEPT: 'Penjaga', AP_ANY: 'Any', AP_UNIVERSAL: 'Universal',
};

/** "RARE" -> "Rare", "WARFRAME" -> "Warframe"; mixed case ("Archgun", "Jade") stays. */
const exportWord = (word: unknown): string => {
  const text = typeof word === 'string' ? word : '';
  return text === text.toUpperCase() ? text.charAt(0) + text.slice(1).toLowerCase() : text;
};

/**
 * Mods only DE's Public Export has (neither the wiki module nor WFCD yet; Update 45's Kinbound,
 * mercy-kill and weak-point mods on patch day), turned into wiki-shaped entries. Their per-rank
 * stats are already in the index under their internal name.
 */
function addExportOnlyMods(mods: Record<string, Loose>, index: Map<string, Loose>): void {
  const known = new Set(Object.keys(mods).map((name) => name.toLowerCase()));
  const internals = new Set(Object.values<Loose>(mods).map((entry): unknown => entry.InternalName));
  const isNew = (row: Loose): boolean => Boolean(row.fromExport) && !internals.has(row.uniqueName) && !known.has(String(row.name).toLowerCase())
    && !/\/PvPMods\/|\/(?:Beginner|Intermediate|Expert)\//.test(String(row.uniqueName)) && Array.isArray(row.levelStats) && row.levelStats.length > 0;
  for (const row of index.values()) {
    if (!isNew(row)) continue;
    const name = String(row.name);
    const ranks = row.levelStats as { stats: string[] }[];
    known.add(name.toLowerCase());
    mods[name] = {
      Name: name,
      InternalName: row.uniqueName as string,
      Type: exportWord(row.compatName),
      Polarity: lookup(EXPORT_POLARITY, String(row.polarity)) ?? null,
      Rarity: exportWord(row.rarity),
      BaseDrain: row.baseDrain as number,
      MaxRank: row.fusionLimit as number,
      Description: ranks[ranks.length - 1].stats.join('\r\n'),
    };
    console.log(`mods: ${name} taken from the Public Export (not in the wiki module or WFCD)`);
  }
}

export function buildMods(unmatchedReport: string[]): Record<string, ModData> {
  const module = readLua('module-mods.lua');
  const setOf = new Map<string, string>();
  const wfcd = indexWfcdMods(exportRows('ExportUpgrades_en.json', 'ExportUpgrades'));
  const out: Record<string, ModData> = {};
  addWfcdOnlyMods((module.Mods ??= {}), wfcd);
  addExportOnlyMods(module.Mods, wfcd);

  // Set membership comes from each mod's own `Set` field; module.Sets holds the set cards.
  for (const [modName, entry] of Object.entries<Loose>(module.Mods ?? {})) {
    if (typeof entry.Set === 'string' && entry.Set) setOf.set(modName, entry.Set);
  }

  // New wiki entries can come without an InternalName (Update 45's Sensate mods): the row by name,
  // when exactly one card carries it.
  const exportNames = rowsByName(wfcd.values() as Iterable<Loose & { name: unknown; uniqueName: string }>);

  let partialCount = 0;
  const exilusNames = exilusModNames();
  for (const [name, entry] of Object.entries<Loose>(module.Mods ?? {})) {
    // In the game's files, but not released (Primed Electrified Barrel); the wiki gives the update once it is.
    if (entry.Introduced === 'TBA') continue;
    const internal = typeof entry.InternalName === 'string' ? entry.InternalName : '';
    const byName = internal ? undefined : exportNames.get(name.toLowerCase());
    if (byName === null) console.log(`mods: ${name} has no InternalName and its name fits several cards: no per-rank stats`);
    const source = internal ? wfcd.get(internal) : (byName ?? undefined);

    // Per-rank stat strings: WFCD if we have them, else the wiki's max-rank description.
    const wfcdRanks = Array.isArray(source?.levelStats) && source.levelStats.length > 0;
    // When DE's numbers replaced WFCD's, the wiki's card text is the old one too: DE's max rank is the card.
    const description = source?.statsFromExport
      ? (source.levelStats as { stats: string[] }[]).at(-1)?.stats.join('\n') ?? ''
      : String(entry.Description ?? '');
    // WFCD drops a card's leading condition header (Measured Burst: "When Aiming:"), which made the effects unconditional.
    const header = CARD_HEADER.exec(cleanStatText(description))?.[1];
    const ranks: string[][] = wfcdRanks
      ? source.levelStats.map((l: Loose) => {
        const stats: string[] = Array.isArray(l.stats) ? l.stats : [];
        return header && !stats.some((stat) => cleanStatText(stat).includes(':')) ? [header, ...stats] : stats;
      })
      : [[description].filter(Boolean)];

    const parsed = parseModEffects(ranks);
    // Cannonade mods carry a rule that no stat line expresses: "Fire Rate cannot be modified".
    if (/fire rate cannot be modified/i.test(description)) {
      parsed.effects.push({ target: 'fireRateLock', op: 'add', value: 1, raw: 'Fire Rate cannot be modified' });
    }
    // The same rule for multishot on the Acuity mods.
    if (/multishot cannot be modified/i.test(description)) {
      parsed.effects.push({ target: 'multishotLock', op: 'add', value: 1, raw: 'Multishot cannot be modified' });
    }
    if (/only compatible with semi-auto trigger/i.test(description)) {
      parsed.effects.push({ target: 'requiresSemiTrigger', op: 'add', value: 1, raw: 'Semi-Auto triggers only' });
    }
    const partial = parsed.unmatched.length > 0;
    if (partial) {
      partialCount++;
      for (const line of parsed.unmatched) unmatchedReport.push(`${name}\t${line}`);
    }

    const classes = [entry.Type, entry.Class].filter((c): c is string => typeof c === 'string');
    // The ammo mutations tagged LAUNCHER_AMMO (Sniper Ammo Mutation and its Primed version) also go
    // on launchers (#145): a creator build runs Primed Sniper Ammo Mutation on Kuva Ogris.
    if (luaArray(entry.CompatibilityTags as Loose | undefined).includes('LAUNCHER_AMMO')) classes.push(LAUNCHER_AMMO_CLASS);
    const mod: ModData = {
      id: name,
      name,
      category: typeof entry.Class === 'string' && ['Galvanized', 'Riven', 'Primed', 'Umbra'].includes(entry.Class) ? entry.Class : String(entry.Type ?? ''),
      classes,
      polarity: typeof entry.Polarity === 'string' ? entry.Polarity.toLowerCase() : null,
      rarity: typeof entry.Rarity === 'string' ? entry.Rarity : null,
      baseDrain: Number(entry.BaseDrain ?? 0),
      // With WFCD's per-rank table, its fusionLimit: the wiki module says 5 for some rank-3 mods (Charged Chamber, Reach; their pages say 3).
      maxRank: Number((wfcdRanks ? source.fusionLimit : undefined) ?? entry.MaxRank ?? 0),
      description: description.replace(/\r\n?/g, '\n').trim(),
      levels: ranks.map((rank) => cleanRankLines(rank.length ? rank : [String(entry.Description ?? '')])),
      effects: parsed.effects,
      cardImage: typeof entry.Image === 'string' ? entry.Image : null,
      image: typeof source?.imageName === 'string' ? source.imageName : null,
      partial,
      outOfScopeLines: parsed.outOfScope,
      incompatible: luaArray(entry.Incompatible).filter((x): x is string => typeof x === 'string'),
      set: setOf.get(name) ?? null,
      upgradeTypes: luaArray(entry.UpgradeTypes).filter((x): x is string => typeof x === 'string'),
      isAugment: Boolean(source?.isAugment) || /Augment/i.test(String(entry.Class ?? '')),
      isRiven: /Riven/i.test(name) || /Riven/i.test(String(source?.type ?? '')),
      // The wiki category misses some (Galvanized Acceleration); the export's isUtility is the game's own flag.
      isExilus: exilusNames.has(name) || (Boolean(source?.isUtility) && /^(Primary|Secondary|Shotgun|Melee) Mod$/.test(String(source?.type))),
      conclave: Boolean(entry.Conclave),
      ...tagField('compatibilityTags', entry.CompatibilityTags),
      ...tagField('incompatibilityTags', entry.IncompatibilityTags),
    };
    out[name] = mod;
  }

  console.log(`mods: ${String(Object.keys(out).length)} (${String(partialCount)} partial, ${((100 * partialCount) / Object.keys(out).length).toFixed(0)}%)`);
  return out;
}

// ------------------------------------------------------------------ weapons

const CATEGORY_FILES: [file: string, category: string][] = [
  ['wfcd-Primary.json', 'primary'],
  ['wfcd-Secondary.json', 'secondary'],
  ['wfcd-Melee.json', 'melee'],
  ['wfcd-Arch-Gun.json', 'archgun'],
  ['wfcd-Arch-Melee.json', 'archmelee'],
  ['wfcd-SentinelWeapons.json', 'sentinel'],
];

/** The mod class launchers take on top of Rifle: the ammo mutations the wiki tags LAUNCHER_AMMO. */
const LAUNCHER_AMMO_CLASS = 'Launcher Ammo';

/**
 * Which mod-compatibility classes a weapon accepts. The game has families
 * (Rifle covers rifles, launchers, sniper rifles and bows) and specialisations
 * (a Sniper mod only fits sniper rifles).
 */
function modClassesFor(category: string, type: string): string[] {
  switch (category) {
    case 'primary':
      if (type === 'Shotgun') return ['Shotgun'];
      if (type === 'Bow') return ['Rifle', 'Bow'];
      if (type === 'Sniper') return ['Rifle', 'Sniper'];
      if (type === 'Launcher') return ['Rifle', LAUNCHER_AMMO_CLASS];
      return ['Rifle'];
    case 'secondary':
      return ['Pistol'];
    case 'melee':
      return ['Melee'];
    case 'archgun':
      return ['Archgun'];
    case 'archmelee':
      return ['Archmelee'];
    case 'sentinel':
      return ['Companion', 'Robotic', 'Sentinel'];
    default:
      return [];
  }
}

function emptyStats(): WeaponStats {
  const stats = {} as WeaponStats;
  for (const t of DAMAGE_TYPES) stats[t] = 0;
  stats.critChance = 0;
  stats.critMultiplier = 1;
  stats.statusChance = 0;
  stats.fireRate = 1;
  stats.multishot = 1;
  stats.magazineSize = 0;
  stats.reloadTime = 0;
  return stats;
}

/** Reads a WFCD `damage` dictionary (arsenal damage per type). */
/** True when a damage dictionary carries no damage type at all. */
function isEmptyDamage(damage: Loose | undefined): boolean {
  if (!damage || typeof damage !== 'object') return true;
  return !Object.entries(damage).some(([key, value]) => key !== 'total' && typeof value === 'number' && value > 0);
}

function statsFromDamage(damage: Loose | undefined, base: WeaponStats, damagePerShot?: number[]): WeaponStats {
  const stats: WeaponStats = { ...base };
  for (const t of DAMAGE_TYPES) stats[t] = 0;
  if (damage) {
    for (const [key, value] of Object.entries(damage)) {
      // WFCD writes lower-case keys, the wiki's weapon database writes "Toxin"; both are the
      // same axis.
      const axis = key.toLowerCase();
      if (axis === 'total' || typeof value !== 'number') continue;
      if (axis in stats) stats[axis as DamageType] = value;
    }
  }
  // `damagePerShot` is the same data as a fixed-order array; use it only as a fallback.
  if (!damage && Array.isArray(damagePerShot)) {
    damagePerShot.slice(0, 12).forEach((value, i) => {
      const key = lookup(DAMAGE_TYPES, i);
      if (key && typeof value === 'number') stats[key] = value;
    });
  }
  return stats;
}

/** Builds the arsenal stat block for a weapon. */
function baseStats(weapon: Loose): WeaponStats {
  const stats = statsFromDamage(weapon.damage, emptyStats(), weapon.damagePerShot);
  stats.critChance = Number(weapon.criticalChance ?? 0);
  stats.critMultiplier = Number(weapon.criticalMultiplier ?? 1);
  stats.statusChance = Number(weapon.procChance ?? 0);
  // Charge weapons ship fireRate 0; the real rate is one shot per charge time.
  let fireRate = Number(weapon.fireRate ?? 0);
  if (!(fireRate > 0)) {
    const chargeTimes = (Array.isArray(weapon.attacks) ? weapon.attacks : [])
      .map((attack: Loose) => Number(attack.charge_time ?? 0))
      .filter((time: number) => time > 0);
    fireRate = chargeTimes.length ? 1 / Math.max(...chargeTimes) : 1;
  }
  stats.fireRate = fireRate;
  stats.multishot = Number(weapon.multishot ?? 1);
  stats.magazineSize = Number(weapon.magazineSize ?? 0);
  stats.reloadTime = Number(weapon.reloadTime ?? 0);
  return stats;
}

/**
 * Alternative fire modes from WFCD `attacks`. That array mixes two very different
 * things: parts of a single trigger pull (Kuva Bramma: impact direct + blast radial)
 * and genuinely different modes (Soma Prime: normal + Incarnon). We keep them as
 * separate, selectable modes and never add them up, because the arsenal total
 * already includes the parts of the main shot.
 */
function buildModes(weapon: Loose, base: WeaponStats, facts: Map<string, AttackFacts> | undefined, wikiStats: Map<string, AttackStats> | undefined): WeaponMode[] {
  const attacks: Loose[] = Array.isArray(weapon.attacks) ? weapon.attacks : [];
  const modes: WeaponMode[] = [];
  for (const attack of attacks) {
    // Some weapons (Haalvu) ship an empty damage dict per attack: the mode then shares the
    // weapon's damage distribution and only overrides crit/status/rate.
    const stats = isEmptyDamage(attack.damage) ? { ...base } : statsFromDamage(attack.damage, base);
    stats.critChance = Number(attack.crit_chance ?? 0) / 100;
    stats.critMultiplier = Number(attack.crit_mult ?? 1);
    stats.statusChance = Number(attack.status_chance ?? 0) / 100;
    stats.fireRate = Number(attack.speed ?? base.fireRate);
    const falloff = attack.falloff && typeof attack.falloff === 'object'
      ? {
          start: Number(attack.falloff.start ?? 0),
          end: Number(attack.falloff.end ?? 0),
          reduction: Number(attack.falloff.reduction ?? 0),
        }
      : undefined;
    const name = String(attack.name ?? 'Attack');
    Object.assign(stats, wikiStats?.get(name));
    modes.push({
      name,
      stats,
      trigger: typeof attack.shot_type === 'string' ? attack.shot_type : null,
      ...(falloff && falloff.end > 0 ? { falloff } : {}),
      // Ammo per shot and the parent attack, from the wiki module (#188).
      ...facts?.get(name),
    });
  }
  return modes;
}

/**
 * The Incarnon form's own stats, read from the wiki's weapon database.
 *
 * WFCD does not export the transformed weapon at all, so without this the calculator applied
 * the evolution perks on top of the base weapon's numbers, which is not what the game does:
 * a Torid Incarnon fires a 51 Toxin beam with 29% crit at 8/s, not a 100 Toxin grenade at 1.5/s.
 * The wiki lists it as one more attack, named "Incarnon Form"; melee weapons have no such
 * attack and instead name theirs "Spectral Axe", "Spectral Dagger", "Spectral Blade", each
 * with an "... Explosion" child that this single-profile model does not add.
 */
interface RawIncarnonForm {
  damage: Loose;
  critChance: number;
  critMultiplier: number;
  statusChance: number;
  fireRate: number;
  multishot: number;
  /** Rounds the form holds (wiki IncarnonCharges); 0 when the wiki gives none (Miter, Stug). */
  charges: number;
  extra: { name: string; damage: Partial<Record<DamageType, number>>; falloff?: { start: number; end: number; reduction: number } }[];
  directShare: number;
  /** The form's own trigger (wiki attack Trigger), when the wiki gives one. */
  trigger?: string;
  projectile: boolean;
  /** True when the attack is one of the melee "Spectral" projectiles, not a gun form. */
  spectral: boolean;
}

/**
 * Weapon types from the wiki's class where WFCD's type gives the wrong mod family (#145): Coda
 * Bubonico takes shotgun mods, Perigale Prime sniper mods, Mutalist Cernos bow mods. Only the
 * classes that decide which mods fit are taken; Speargun, Crossbow and Launcher stay as WFCD has them.
 */
const WIKI_CLASS_TYPES: Record<string, string> = { Shotgun: 'Shotgun', 'Sniper Rifle': 'Sniper', Bow: 'Bow' };

function readWikiPrimaryTypes(): Map<string, string> {
  const module = readLua('module-weapons-primary.lua') as Loose;
  const types = new Map<string, string>();
  for (const [name, entry] of Object.entries<Loose>((module.Weapons ?? module) as Record<string, Loose>)) {
    const type = WIKI_CLASS_TYPES[String(entry.Class ?? '')];
    if (type) types.set(name, type);
  }
  return types;
}

/** A tag list as an optional field: left out when the wiki gives none. */
function tagField(field: string, value: unknown): Record<string, string[]> {
  const tags = luaArray(value as Loose | undefined).filter((tag): tag is string => typeof tag === 'string');
  return tags.length ? { [field]: tags } : {};
}

/** Each wiki weapon's CompatibilityTags, which decide with the mods' tags what fits (#117). */
function readWeaponTags(): Map<string, string[]> {
  const tags = new Map<string, string[]>();
  for (const file of ['module-weapons-primary.lua', 'module-weapons-secondary.lua', 'module-weapons-melee.lua']) {
    const module = readLua(file) as Loose;
    for (const [name, entry] of Object.entries<Loose>(module.Weapons ?? module)) {
      // Lower case: WFCD writes "Ax-52", the wiki "AX-52".
      tags.set(name.toLowerCase(), luaArray(entry?.CompatibilityTags).filter((tag): tag is string => typeof tag === 'string'));
    }
  }
  return tags;
}

/** Secondaries the wiki tags SECONDARYSHOTGUN (Detron, Bronco...): their pellets are one hit. */
function readShotgunSidearms(): Set<string> {
  const module = readLua('module-weapons-secondary.lua') as Loose;
  return new Set(Object.entries<Loose>(module.Weapons ?? module)
    .filter(([, entry]) => luaArray(entry?.CompatibilityTags).includes('SECONDARYSHOTGUN'))
    .map(([name]) => name));
}

/**
 * Shots the form holds: IncarnonCharges is its own ammunition in rounds (Boar: 150, Phenmor: 408),
 * AmmoCost what one shot spends of it (1 on every form), not the magazine (#141). 0 when the wiki
 * gives no charges (Miter, Stug).
 */
function formCharges(form: Loose): number {
  const charges = Number(form.IncarnonCharges);
  return Number.isFinite(charges) ? charges / (Number(form.AmmoCost) || 1) : 0;
}

/** WeaponData.alsoFires: the semi-auto guns with another trigger, on the weapon or on one of its attacks (wiki modules, by lower-case name). */
function readAlsoFires(): Map<string, NonNullable<WeaponData['alsoFires']>> {
  const out = new Map<string, NonNullable<WeaponData['alsoFires']>>();
  for (const file of ['module-weapons-primary.lua', 'module-weapons-secondary.lua']) {
    for (const [name, entry] of Object.entries(readLua(file) as Record<string, Loose>)) {
      const attacks = Object.values((entry.Attacks ?? {}) as Record<string, Loose>);
      const others = (from: Loose[]): boolean => from.some(({ Trigger: trigger }) => typeof trigger === 'string' && !/^Semi(-Auto)?$/.test(trigger));
      const isForm = (attack: Loose): boolean => /incarnon form/i.test(String(attack.AttackName));
      // A form the weapon has without a Genesis is in the weapon's own trigger too ("Auto / Semi").
      if (others([entry, ...attacks.filter((attack) => !isForm(attack))])) out.set(name.toLowerCase(), 'attack');
      else if (others(attacks.filter(isForm))) out.set(name.toLowerCase(), 'genesis');
    }
  }
  return out;
}

function readIncarnonForms(): Record<string, RawIncarnonForm> {
  const out: Record<string, RawIncarnonForm> = {};
  const files = ['module-weapons-primary.lua', 'module-weapons-secondary.lua', 'module-weapons-melee.lua'];
  for (const file of files) {
    let root: Loose;
    try {
      const module = parseLuaModule(readFileSync(join(RAW, file), 'utf8')) as Loose;
      root = (module.Weapons ?? module) as Loose;
    } catch (error) {
      console.warn(`incarnon forms: cannot read ${file}: ${(error as Error).message}`);
      continue;
    }
    for (const [name, entry] of Object.entries<Loose>(root)) {
      // The wiki writes Attacks as a keyed table, not a list.
      const attacks: Loose[] = Array.isArray(entry?.Attacks)
        ? entry.Attacks
        : Object.values<Loose>(entry?.Attacks ?? {});
      const nameOf = (attack: Loose): string => String(attack?.AttackName ?? '');
      // The transformed shot is the direct hit; radial children ("... AoE", "... Explosion")
      // are separate attacks, not the form itself.
      const form = attacks.find((attack: Loose) => /incarnon form/i.test(nameOf(attack)) && !/aoe|radial|explosion/i.test(nameOf(attack)))
        ?? attacks.find((attack: Loose) => /spectral/i.test(nameOf(attack)) && !/explosion/i.test(nameOf(attack)));
      if (!form) continue;
      // The transformed shot is the direct hit; radial children ("... AoE", "... Explosion")
      // are separate attacks. Some weapon modules carry AttackParentIndex, others only the
      // shared name prefix (Braton's "Incarnon Form AoE" has no parent index).
      const extra = attacks
        .filter((attack: Loose) => attack !== form
          && /aoe|radial|explosion/i.test(nameOf(attack))
          && (String(attack?.AttackParentIndex) === String(form.AttackIndex)
            || nameOf(attack).startsWith(nameOf(form))))
        .map((attack: Loose) => ({
          name: nameOf(attack),
          damage: Object.fromEntries(
            Object.entries<number>(attack.Damage ?? {}).filter(([, value]) => typeof value === 'number' && value > 0),
          ),
          ...(attack.Falloff && typeof attack.Falloff === 'object'
            ? {
                falloff: {
                  start: Number(attack.Falloff.StartRange ?? 0),
                  end: Number(attack.Falloff.EndRange ?? 0),
                  reduction: Number(attack.Falloff.Reduction ?? 0),
                },
              }
            : {}),
        }));
      const damageSum = (damage: Loose): number =>
        Object.values<number>(damage ?? {}).reduce((sum, value) => sum + (typeof value === 'number' ? value : 0), 0);
      const directTotal = damageSum(form.Damage ?? {});
      const extraTotal = extra.reduce((sum, attack) => sum + Object.values(attack.damage).reduce((n, value) => n + (value ?? 0), 0), 0);
      out[name] = {
        damage: (form.Damage ?? {}) as Loose,
        critChance: Number(form.CritChance ?? 0),
        critMultiplier: Number(form.CritMultiplier ?? 1),
        statusChance: Number(form.StatusChance ?? 0),
        fireRate: Number(form.FireRate ?? 0),
        multishot: Number(form.Multishot ?? 1),
        charges: formCharges(form),
        extra,
        directShare: directTotal + extraTotal > 0 ? directTotal / (directTotal + extraTotal) : 1,
        spectral: /spectral/i.test(nameOf(form)),
        ...(typeof form.Trigger === 'string' ? { trigger: form.Trigger } : {}),
        projectile: form.ShotType === 'Projectile',
      };
    }
  }
  console.log(`incarnon forms: ${String(Object.keys(out).length)} weapon(s) with a transformed profile`);
  return out;
}

/** Numeric overrides for a transformed profile, from data/weapon-overrides.json. */
function applyFormOverrides(form: WeaponStats, overrides: unknown): WeaponStats {
  if (!overrides || typeof overrides !== 'object') return form;
  for (const [field, value] of Object.entries(overrides as Record<string, unknown>)) {
    if (typeof value === 'number' && field in form) (form as any)[field] = value;
  }
  return form;
}

/** Turns a raw Incarnon form into full stats, on top of the weapon's own damage-type keys. */
function incarnonFormStats(raw: RawIncarnonForm, base: WeaponStats): WeaponStats {
  const stats = statsFromDamage(raw.damage, base);
  stats.critChance = raw.critChance;
  stats.critMultiplier = raw.critMultiplier;
  stats.statusChance = raw.statusChance;
  stats.fireRate = raw.fireRate || base.fireRate;
  stats.multishot = raw.multishot;
  // The form fires its charges and then turns back into the normal weapon: it never reloads (wiki,
  // Boar and Phenmor: "Once all ammunition is expended, the weapon reverts to its normal form").
  if (raw.charges) {
    stats.magazineSize = raw.charges;
    stats.reloadTime = 0;
  }
  return stats;
}

/**
 * Weapons the wiki's weapon modules have and WFCD has not exported yet (Update 45's Rauta Prime
 * and Vitrica Prime on patch day). Matched by internal name, so WFCD's own copy takes over once
 * it has one. Left out: exalted and other ability weapons (/Powersuits/, Garuda Talons), and rows
 * that are a form of a weapon WFCD has (Link "Dark Split-Sword" for its Dual Swords and Heavy Blade
 * rows). Disposition is retired: every weapon is 1.2.
 */
function addWikiOnlyWeapons(out: Record<string, WeaponData>, wfcdInternals: Set<string>, heavyAttacks: ReturnType<typeof heavyAttacksFrom>,
  attackFacts: Map<string, Map<string, AttackFacts>>): void {
  const isNew = (name: string, entry: Loose): boolean => typeof entry.InternalName === 'string' && !wfcdInternals.has(entry.InternalName)
    && !entry.InternalName.includes('/Powersuits/') && !lookup(out, name) && (name === SPLIT_SWORD_DUALS || !(typeof entry.Link === 'string' && lookup(out, entry.Link)));
  const typeOf: Record<string, (entry: Loose) => string> = {
    primary: (entry) => lookup(WIKI_CLASS_TYPES, String(entry.Class)) ?? 'Rifle',
    secondary: () => 'Pistol',
    melee: () => 'Melee',
  };
  for (const [file, category] of [['module-weapons-primary.lua', 'primary'], ['module-weapons-secondary.lua', 'secondary'], ['module-weapons-melee.lua', 'melee']]) {
    const module = readLua(file) as Loose;
    for (const [name, entry] of Object.entries<Loose>(module.Weapons ?? module)) {
      const weapon = isNew(name, entry) ? weaponFromWiki(name, entry, category) : null;
      if (!weapon) continue;
      const type = typeOf[category](entry);
      out[name] = {
        ...weapon,
        modes: weapon.modes.map((mode) => ({ ...mode, ...wikiBuiltFacts(attackFacts.get(name)?.get(mode.name)) })),
        type,
        masteryRank: Number(entry.Mastery ?? 0),
        disposition: 4,
        dispositionMultiplier: 1.2,
        exilusPolarity: typeof entry.ExilusPolarity === 'string' ? entry.ExilusPolarity.toLowerCase() : null,
        modClasses: modClassesFor(category, type),
        hasRivenSlot: true,
        ...(category === 'melee' ? heavyAttacks.get(name.toLowerCase()) : {}),
        // The image server has no picture of the dual swords.
        ...(name === SPLIT_SWORD_DUALS ? { image: out[SPLIT_SWORD].image } : {}),
      };
      console.log(`weapons: ${name} taken from the wiki module (not in WFCD)`);
    }
  }
}

/** Each attack's magazine in rounds, from the wiki module (wikiMagazines); the export's stays where the wiki has none. */
function withWikiMagazine(modes: WeaponMode[], magazine: number | undefined): WeaponMode[] {
  return magazine ? modes.map((mode) => ({ ...mode, stats: { ...mode.stats, magazineSize: magazine } })) : modes;
}

function buildWeapons(): Record<string, WeaponData> {
  const out: Record<string, WeaponData> = {};
  const overrides = loadWeaponOverrides();
  // Built from a neutral base: the form replaces the weapon's damage and crit wholesale.
  // Raw form stats per weapon name; they are turned into full WeaponStats once the weapon's
  // own stats are known, because statsFromDamage only fills keys the base already has.
  const incarnonForms = readIncarnonForms();
  const shotgunSidearms = readShotgunSidearms();
  const weaponTags = readWeaponTags();
  const alsoFires = readAlsoFires();
  // Heavy attack totals, wind-ups and notes (#175), overrides applied.
  const melee = withSplitSword(readLua('module-weapons-melee.lua') as Record<string, Loose>);
  const heavyAttacks = heavyAttacksFrom(melee, overrides);
  const wikiModules = [...['module-weapons-primary.lua', 'module-weapons-secondary.lua', 'module-weapons-archwing.lua'].map((file) => readLua(file) as Record<string, unknown>), melee];
  const attackFacts = attackFactsFrom(wikiModules);
  // Not the archguns: theirs come from the ground rows (onTheGround), and Arbucep keeps its six rockets (#222).
  const attackStats = attackStatsFrom([readLua('module-weapons-primary.lua'), readLua('module-weapons-secondary.lua'), melee] as Record<string, unknown>[]);
  const magazines = wikiMagazines(wikiModules);
  const wikiPrimaryTypes = readWikiPrimaryTypes();
  for (const [file, category] of CATEGORY_FILES) {
    for (const weapon of readJson(file)) {
      const name = String(weapon.name ?? '').trim();
      const type = (category === 'primary' ? wikiPrimaryTypes.get(name) : undefined) ?? String(weapon.type ?? '');
      if (!name) continue;
      // Zaw/Kitgun components are crafting parts, not weapons.
      if (type.endsWith("Component") || name.endsWith("Component") || name.endsWith("Blueprint")) continue;
      // Skip the hidden duplicate rows WFCD emits for amp scaffolds etc.
      if (lookup(out, name)) continue;

      const stats = baseStats(weapon);
      // Hound claws (Akaten, Batoten, Lacerten): wiki "Class": "Melee", CompatibilityTags HOUND_WEAPON,
      // which blocks combo, heavy, slide, block and set mods. The wiki keeps them out of the modules read here.
      const hound = category === 'sentinel' && String(weapon.uniqueName ?? '').includes('/ZanukaPets/');
      // Apply curated corrections (documented in data/weapon-overrides.json).
      const override = lookup(overrides, name);
      if (override) {
        for (const [field, value] of Object.entries(override)) {
          if (field === 'note' || field === 'modes') continue;
          if (typeof value === 'number' && field in stats) (stats as any)[field] = value;
        }
      }
      const modes = withWikiMagazine(buildModes(weapon, stats, byWikiName(attackFacts, name), byWikiName(attackStats, name)), magazines.get(name));
      // Per-mode corrections: fire modes can differ in stats the top-level block does not
      // model, or that the wiki module has wrong or undecided (Kohm fully spooled).
      const modeOverrides = (override?.modes ?? {}) as Record<string, Record<string, number>>;
      for (const mode of modes) {
        const patch = lookup(modeOverrides, mode.name);
        if (!patch) continue;
        for (const [field, value] of Object.entries(patch)) {
          if (field in mode.stats) (mode.stats as any)[field] = value;
        }
      }
      const trigger = String(weapon.trigger ?? '');
      out[name] = {
        id: name,
        name,
        category,
        type,
        masteryRank: Number(weapon.masteryReq ?? 0),
        disposition: Number(weapon.disposition ?? 1),
        // omegaAttenuation is the exact disposition multiplier the game uses for rivens.
        dispositionMultiplier: Number(weapon.omegaAttenuation ?? 1),
        polarities: Array.isArray(weapon.polarities) ? weapon.polarities.map((p: unknown) => String(p).toLowerCase()) : [],
        exilusPolarity: typeof weapon.exilusPolarity === 'string' ? weapon.exilusPolarity.toLowerCase() : null,
        modClasses: hound ? ['Melee'] : modClassesFor(category, type),
        trigger,
        image: typeof weapon.imageName === 'string' ? weapon.imageName : null,
        stancePolarity: typeof weapon.stancePolarity === 'string' ? weapon.stancePolarity : null,
        description: String(weapon.description ?? '').replace(/\r\n?/g, ' ').replace(/\s+/g, ' ').trim(),
        stats,
        modes,
        // Robotic/companion weapons take Companion Weapon rivens (wiki Riven Mods); Stena-Zix is curated without.
        hasRivenSlot: true,
        ...(shotgunSidearms.has(name) ? { shotgunSidearm: true } : {}),
        ...(trigger.startsWith('Semi') && alsoFires.has(name.toLowerCase()) ? { alsoFires: alsoFires.get(name.toLowerCase()) } : {}),
        ...(weaponTags.has(name.toLowerCase()) ? { tags: weaponTags.get(name.toLowerCase()) } : {}),
        ...(hound ? { tags: ['HOUND_WEAPON'] } : {}),
        ...(lookup(BEAM_CHAIN, name) ? { chain: BEAM_CHAIN[name] } : {}),
        ...(category === 'melee' ? heavyAttacks.get(name.toLowerCase()) : {}),
        ...(lookup(incarnonForms, name)
          ? {
              // Curated form corrections (the Ceramic Dagger fires two spectral daggers, and the
              // melee attack table has no multishot to say so). See data/weapon-overrides.json.
              incarnonForm: applyFormOverrides(
                incarnonFormStats(incarnonForms[name], stats),
                override?.incarnonForm,
              ),
              ...(incarnonForms[name].extra.length ? { incarnonFormExtra: incarnonForms[name].extra } : {}),
              ...(incarnonForms[name].extra.length ? { incarnonFormDirectShare: incarnonForms[name].directShare } : {}),
              ...(incarnonForms[name].spectral ? { incarnonFormSpectral: true } : {}),
              ...(lookup(INCARNON_CHAIN, name) ? { incarnonFormChain: INCARNON_CHAIN[name] } : {}),
              ...(formTrigger(incarnonForms[name], trigger) ? { incarnonFormTrigger: formTrigger(incarnonForms[name], trigger) } : {}),
            }
          : {}),
      };
    }
  }
  for (const weapon of Object.values(out)) if (weapon.category === 'archgun') out[weapon.name] = onTheGround(weapon, readLua('module-weapons-archwing.lua') as Record<string, unknown>);
  const wfcdInternals = new Set(CATEGORY_FILES.flatMap(([file]) => readJson(file).map((weapon) => String(weapon.uniqueName))));
  addWikiOnlyWeapons(out, wfcdInternals, heavyAttacks, attackFacts);
  console.log(`weapons: ${String(Object.keys(out).length)}`);
  return out;
}

// ---------------------------------------------------------------- overrides

/**
 * Corrections for weapons whose export data is wrong or missing, verified against
 * Overframe's oracle. See data/weapon-overrides.json for the evidence per entry.
 */
function loadWeaponOverrides(): Record<string, { note?: string; [key: string]: unknown }> {
  const file = join(RAW, '..', 'weapon-overrides.json');
  let raw: Record<string, any>;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
  delete raw._comment;
  return raw;
}

// ------------------------------------------------------------------ enemies

const FACTION_NAMES: Record<string, string> = {
  corpus: 'corpus',
  grineer: 'grineer',
  infestation: 'infested',
  infested: 'infested',
  orokin: 'orokin',
  corrupted: 'orokin',
  sentient: 'sentient',
  stalker: 'stalker',
  neutral: 'neutral',
  tenno: 'tenno',
  predator: 'infested',
  prey: 'infested',
  warframe: 'tenno',
  orbiter: 'neutral',
};

/**
 * Damage 3.0 health class for each enemy faction.
 *
 * The simplified faction resistances made the class a property of the faction, not of the
 * pool: every pool of a Grineer takes the Grineer table, armour included. `Object` is the
 * wiki's catch-all for things with no table (conservation animals, destructibles).
 */
const HEALTH_CLASS: Record<string, string> = {
  grineer: 'Grineer',
  corpus: 'Corpus',
  infested: 'Infested',
  orokin: 'Orokin',
  sentient: 'Sentient',
  stalker: 'Tenno',
  tenno: 'Tenno',
  neutral: 'Object',
};

/**
 * Faction from the asset path, for rows whose `type` is not a faction.
 *
 * WFCD puts the weapon class in `type` for a handful of enemies ("Rifle", "Shotgun"), which
 * left Lancer, Trooper, Crewman and Corrupted Lancer with no faction and made them fall back
 * to the neutral health curve: a level 80 Lancer read 9,635 hp instead of 24,791.
 */
function factionFromPath(uniqueName: string): string | null {
  const segment = /\/Enemies\/([^/]+)\//.exec(uniqueName)?.[1] ?? '';
  if (segment.startsWith("Grineer")) return 'grineer';
  if (segment.startsWith("Corpus")) return 'corpus';
  if (segment.startsWith("Orokin")) return 'orokin';
  if (segment.startsWith("Infested")) return 'infested';
  if (segment.startsWith("Sentients")) return 'sentient';
  if (/^(Acolytes|Stalker)$/.test(segment)) return 'stalker';
  return null;
}

/** The Damage 3.0 class, including the sub-factions the wiki splits off by name. */
function healthClassFor(name: string, faction: string | null): string {
  if (faction === 'grineer' && name.startsWith("Kuva ")) return 'Kuva Grineer';
  if (isCorpusAmalgam(name)) return 'Corpus Amalgam';
  // Update 45 (#191): the Drowner units, should WFCD list them as plain Sentients.
  if (faction === 'sentient' && /^(Drowner|Fornax) /.test(name)) return 'Fornax Drowners';
  return HEALTH_CLASS[faction ?? ''] ?? 'Object';
}

/** Wiki boss pages whose enemies the data names differently (phases, pack members). */
const BOSS_ALIASES: Record<string, string[]> = {
  'Lieutenant Lech Kril': ['Lt Lech Kril'],
  'J3-Golem': ['J3 Jordas Golem'],
  'Hyena Pack': ['The Hyena Pack', 'Hyena Ln2', 'Hyena Ng', 'Hyena Pb', 'Hyena Th'],
  Raptors: ['The Raptor', 'Raptor Mt', 'Raptor Ns', 'Raptor Rv', 'Raptor Rx'],
  'Councilor Vay Hek': ['Vay Hek Terra Frame'],
  // Update 45 (#191): the wiki names the pair both ways round.
  'Hokra Brothers': ['Hokra-Ruuv', 'Hokra-Skoth', 'Hokra-Sten', 'Hokra-Vekk', 'Hokra-Zef'],
  'Jeldrin & Zoff': ['Zoff & Jeldrin'],
  'Zoff & Jeldrin': ['Jeldrin & Zoff'],
};

/** Enemy names that are bosses: the wiki's boss categories (subpages and "(Boss)" suffixes off) plus aliases. */
function bossNames(): Set<string> {
  const titles = ['wiki-bosses.json', 'wiki-boss-enemies.json'].flatMap((file) => readJson(file) as string[]);
  return new Set(titles.filter((title) => !title.includes('/')).flatMap((title) => {
    const name = title.replace(/ \((Boss|Enemy)\)$/, '');
    return [name, ...(BOSS_ALIASES[name] ?? [])];
  }));
}

/** Wiki enemy modules (Module:Enemies/data/<faction>) and the faction key and health class their enemies get. */
const WIKI_ENEMY_MODULES: [file: string, faction: string, healthClass: string][] = [
  ['module-enemies-scaldra.lua', 'scaldra', 'Scaldra'],
  ['module-enemies-techrot.lua', 'techrot', 'Techrot'],
  ['module-enemies-themurmur.lua', 'murmur', 'The Murmur'],
  ['module-enemies-anarchs.lua', 'anarchs', 'Anarchs'],
  ['module-enemies-corpus.lua', 'corpus', 'Corpus'],
  ['module-enemies-sentient.lua', 'sentient', 'Sentient'],
];
/**
 * Update 45's sub-factions (#191): a row whose `General.Faction` names one keeps the module's
 * faction key (level curves, weak points and faction bonuses follow the parent) and takes the
 * sub-faction as its health class, like Kuva Grineer.
 */
const SUB_FACTION_CLASSES = new Set(['Fornax Drowners', 'Sump Dazannah']);

/** A module row's health class, or null to skip it: from the Sentient module only the Drowners (WFCD has the Sentients). */
function rowHealthClass(row: Loose | undefined, faction: string, healthClass: string): string | null {
  const rowFaction = String(row?.General?.Faction ?? '');
  if (SUB_FACTION_CLASSES.has(rowFaction)) return rowFaction;
  return faction === 'sentient' ? null : healthClass;
}

/** From the Corpus module only these: the other wiki-only Corpus rows are mission copies of WFCD enemies. */
const WIKI_CORPUS_ENEMIES = new Set(['Treasurer']);

/**
 * Enemies from the wiki's enemy modules that WFCD does not export, keyed by the module's row name
 * (unique where two rows share a display name, "Techrot Babau (Temporal Archimedea Survival)").
 * Pools are generic (Flesh, Shield, Armor): since Damage 3.0 only the health class matters.
 */
function wikiEnemies(known: Set<string>): EnemyData[] {
  const out: EnemyData[] = [];
  for (const [file, faction, healthClass] of WIKI_ENEMY_MODULES) {
    if (!existsSync(join(RAW, file))) continue;
    const rows = parseLuaModule(readFileSync(join(RAW, file), 'utf8')) as Record<string, any>;
    for (const [key, row] of Object.entries(rows)) {
      const stats = row?.Stats ?? {};
      if (known.has(key.trim()) || known.has(String(row?.General?.Name ?? '')) || !(Number(stats.Health) > 0)) continue;
      if (faction === 'corpus' && !WIKI_CORPUS_ENEMIES.has(key.trim())) continue;
      const rowClass = rowHealthClass(row, faction, healthClass);
      if (!rowClass) continue;
      // The same unit in two factions (H-09 Apex: Scaldra and Techrot) keeps the second as "H-09 Apex (Techrot)".
      const name = out.some((enemy) => enemy.name === key.trim()) ? `${key.trim()} (${rowClass})` : key.trim();
      const amount = (value: unknown) => Math.max(0, Number(value ?? 0) || 0);
      const pools: HealthPool[] = [
        ...(amount(stats.Shield) > 0 ? [{ type: 'Shield', category: 'shield' as const, amount: amount(stats.Shield) }] : []),
        ...(amount(stats.Armor) > 0 ? [{ type: 'Armor', category: 'armor' as const, amount: amount(stats.Armor) }] : []),
        { type: 'Flesh', category: 'health', amount: amount(stats.Health) },
      ];
      out.push({
        id: name, name, faction, healthClass: rowClass, kind: String(row?.General?.Faction ?? '') || null,
        baseLevel: Math.max(1, Number(stats.BaseLevel) || 1),
        health: amount(stats.Health), shield: amount(stats.Shield), armor: amount(stats.Armor), pools,
        toxinBypassesShields: !/^(Treasurer|Hound)$/i.test(name),
        ...(amount(stats.SteelPathHealthBonus) > 0 ? { steelPathHealthBonus: amount(stats.SteelPathHealthBonus) } : {}),
        ...(amount(stats.Overguard) > 0 ? { overguard: amount(stats.Overguard) } : {}),
        ...(amount(stats.EximusOverguard) > 0 ? { eximusOverguard: amount(stats.EximusOverguard) } : {}),
      });
    }
  }
  return out;
}

function buildEnemies(healthTypes: Record<string, HealthPool['category']>): Record<string, EnemyData> {
  const out: Record<string, EnemyData> = {};
  const bosses = bossNames();
  for (const enemy of readJson('wfcd-Enemy.json')) {
    const name = String(enemy.name ?? '').trim();
    if (!name || lookup(out, name)) continue;

    const pools: HealthPool[] = [];
    for (const entry of enemy.resistances ?? []) {
      const type = String(entry.type ?? '');
      if (!type || type === 'None') continue;
      const amount = Number(entry.amount ?? 0);
      if (!(amount > 0)) continue;
      pools.push({ type, category: healthTypes[type] ?? 'health', amount });
    }

    // An Amalgam grows as Corpus, also where WFCD's type says Sentient.
    const faction = isCorpusAmalgam(name) ? 'corpus' : FACTION_NAMES[String(enemy.type ?? '').toLowerCase()]
      ?? factionFromPath(String(enemy.uniqueName ?? ''));

    out[name] = {
      id: name,
      name,
      faction,
      healthClass: healthClassFor(name, faction),
      kind: String(enemy.type ?? '') || null,
      baseLevel: 1,
      health: Number(enemy.health ?? 0),
      shield: Number(enemy.shield ?? 0),
      armor: Number(enemy.armor ?? 0),
      pools,
      // Treasurer and Hounds are documented exceptions to Toxin's shield bypass.
      toxinBypassesShields: !/^(Treasurer|Hound)$/i.test(name),
      ...(bosses.has(name) ? { boss: true } : {}),
    };
  }
  const fromWiki = wikiEnemies(new Set(Object.keys(out)));
  // Treasurer (wiki): shields with 99% damage reduction that Toxin and True damage neither hurt nor bypass.
  for (const enemy of fromWiki) {
    const boss = bosses.has(enemy.name.replace(/ \((Scaldra|Techrot|The Murmur|Anarchs|Corpus|Sentient|Fornax Drowners|Sump Dazannah)\)$/, ''));
    out[enemy.name] = { ...enemy, ...(boss ? { boss: true } : {}) };
  }
  // Stand-ins for the all-rounder set until the sub-factions have units of their own (#191).
  for (const proxy of proxyEnemies(out)) out[proxy.name] = proxy;
  if (out.Treasurer) Object.assign(out.Treasurer, { shieldDamageReduction: 0.99, shieldIgnores: ['toxin', 'true'] });
  applyBossStats(out);
  applyUnitStats(out);
  console.log(`enemies from the wiki modules: ${String(fromWiki.length)}`);
  console.log(`enemies: ${String(Object.keys(out).length)} (${String(Object.values(out).filter((enemy) => enemy.boss).length)} bosses)`);
  return out;
}

// ------------------------------------------------------- arcanes, warframes

/** Which equipment slot an arcane fits, from its wiki category. */
function arcaneSlot(category: string): string | null {
  const map: Record<string, string> = {
    'Primary Arcane': 'primary',
    'Secondary Arcane': 'secondary',
    'Melee Arcane': 'melee',
    'Bow Arcane': 'bow',
    'Shotgun Arcane': 'shotgun',
    'Kitgun Arcane': 'kitgun',
    'Zaw Arcane': 'zaw',
    'Warframe Arcane': 'warframe',
    'Amp Arcane': 'amp',
    'Operator Arcane': 'operator',
  };
  return map[category] ?? null;
}

/** Arcanes that add critical chance as a flat amount instead of scaling the base stat. */
const FLAT_CRIT_ARCANES = new Set(['Arcane Avenger']);

/**
 * An arcane's category for one only DE's Public Export has (it carries none): from the name's
 * prefix, the way the game names them (Primary Darkshot, Magus Phase, Arcane Thermodynamic).
 */
function exportArcaneType(name: string): string {
  const prefix = /^(Primary|Secondary|Melee|Shotgun|Bow|Kitgun|Zaw|Amp|Operator)\b/.exec(name)?.[1];
  if (prefix) return `${prefix} Arcane`;
  const family = /^(Magus|Virtuos|Exodia|Arcane)\b/.exec(name)?.[1];
  return ({ Magus: 'Operator Arcane', Virtuos: 'Amp Arcane', Exodia: 'Zaw Arcane', Arcane: 'Warframe Arcane' } as Record<string, string>)[family ?? ''] ?? 'Arcane';
}

/** WFCD's arcanes with DE's Public Export laid over them (see withExport), plus the ones only DE has. */
function arcaneRows(): Loose[] {
  const de = new Map([...exportRows('ExportRelicArcane_en.json', 'ExportRelicArcane')]
    .filter(([uniqueName, row]) => uniqueName.includes('/CosmeticEnhancers/') && Array.isArray(row.levelStats) && row.levelStats.length));
  return [...withExport(readJson('wfcd-Arcanes.json'), de).values()].map((row) => {
    if (!row.fromExport) return row;
    console.log(`arcanes: ${String(row.name)} taken from the Public Export (not in WFCD)`);
    return { ...row, type: exportArcaneType(String(row.name)), rarity: exportWord(row.rarity) };
  });
}

function buildArcanes(): Record<string, ArcaneData> {
  const out: Record<string, ArcaneData> = {};
  for (const arcane of arcaneRows()) {
    const name = String(arcane.name ?? '').trim();
    if (!name || lookup(out, name)) continue;
    const ranks: string[][] = Array.isArray(arcane.levelStats)
      ? arcane.levelStats.map((l: Loose) => (Array.isArray(l.stats) ? l.stats : []))
      : [];
    const parsed = ranks.length ? parseModEffects(ranks) : { effects: [] as Effect[], unmatched: [] };
    out[name] = {
      id: name,
      name,
      category: String(arcane.type ?? ''),
      rarity: typeof arcane.rarity === 'string' ? arcane.rarity : null,
      // WFCD ships one levelStats entry per rank, so max rank is length - 1.
      maxRank: Math.max(0, ranks.length - 1),
      description: ranks.length ? String(ranks[ranks.length - 1].join(' / ')) : '',
      levels: ranks.map((lines) => lines.join(' / ')),
      effects: FLAT_CRIT_ARCANES.has(name)
        ? parsed.effects.map((effect) => (effect.target === 'critChance' ? { ...effect, op: 'flat' as const } : effect))
        : parsed.effects,
      slot: arcaneSlot(String(arcane.type ?? '')),
    };
  }
  console.log(`arcanes: ${String(Object.keys(out).length)}`);
  return out;
}

function buildWarframes(): Record<string, WarframeData> {
  const out: Record<string, WarframeData> = {};
  for (const frame of readJson('wfcd-Warframes.json')) {
    const name = String(frame.name ?? '').trim();
    if (!name || lookup(out, name)) continue;
    out[name] = {
      id: name,
      name,
      health: Number(frame.health ?? 0),
      shield: Number(frame.shield ?? 0),
      armor: Number(frame.armor ?? 0),
      energy: Number(frame.power ?? 0),
      sprintSpeed: Number(frame.sprintSpeed ?? 0),
      abilities: Array.isArray(frame.abilities) ? frame.abilities.map((a: Loose) => String(a.name ?? '')) : [],
    };
  }
  const wfcdInternals = new Set(readJson('wfcd-Warframes.json').map((frame: Loose) => String(frame.uniqueName)));
  const module = readLua('module-warframes.lua') as Parameters<typeof addWikiOnlyWarframes>[1];
  for (const name of addWikiOnlyWarframes(out, module, wfcdInternals)) {
    console.log(`warframes: ${name} taken from the wiki module (not in WFCD)`);
  }
  console.log(`warframes: ${String(Object.keys(out).length)}`);
  return out;
}

// -------------------------------------------------------------------- rivens

/** Riven base values per weapon class: rifle, shotgun, pistol, archgun, melee. */
function buildRivenStats(): Record<string, Record<string, number>> {
  // The page's per-class "Attribute Ranges" tabs (tools/lib/riven-stats.ts); the same parser as
  // tools/fetch-riven-stats.ts, so a rebuild keeps the disposition-1.2 tables. DE's Public Export
  // values win where it has them (Update 45's Impact/Puncture/Slash x1.5 and archgun table).
  const table = mergeRivenStats(
    parseRivenStats(readFileSync(join(RAW, 'wiki-riven-mods.wiki'), 'utf8')),
    rivenStatsFromExport(readExportList(join(RAW, 'ExportUpgrades_en.json'), 'ExportUpgrades')),
  );
  if (!Object.keys(table.rifle ?? {}).length) throw new Error('riven stats: no attribute table parsed from wiki-riven-mods.wiki');
  console.log(`riven stats: ${String(Object.keys(table.rifle).length)} attributes x ${String(Object.keys(table).length)} classes`);
  return table;
}

// ---------------------------------------------------------------- incarnons

/**
 * An Incarnon Genesis installs on the base weapon *and* its variants, so a Prime/Wraith/
 * Vandal/Prisma weapon inherits the tree of its base version. This is why 44 of the 69
 * Incarnon-capable weapons have no page of their own.
 */
/**
 * The Incarnon form's trigger when it changes whether the shot is a held beam (Torid's form is a
 * beam, Atomos's fires projectiles). Onos's "Held Damage" form fires projectiles, not a beam: it
 * keeps the weapon's trigger, so it gets no beam ramp.
 */
function formTrigger(form: RawIncarnonForm, weaponTrigger: string): string | undefined {
  const { trigger } = form;
  if (!trigger || (trigger === 'Held') === (weaponTrigger === 'Held')) return undefined;
  if (trigger === 'Held' && form.projectile) return undefined;
  return trigger;
}

// Chaining Incarnon forms, from the weapon's own page: Torid's beam chains to up to five
// nearby enemies within 7 m of each other, each link doing 75% of the previous one, from
// every enemy in its 2.3 m damage radius at the impact point.
// Boar's form (Boar Incarnon Genesis): each beam chains up to two enemies within 10 m, each at 80% of the one before.
const INCARNON_CHAIN: Record<string, WeaponChain> = {
  Torid: { maxTargets: 5, falloff: 0.75, range: 7, sphere: 2.3 },
  Boar: { maxTargets: 2, falloff: 0.8, range: 10 },
  'Boar Prime': { maxTargets: 2, falloff: 0.8, range: 10 },
};

// Beams that chain in their normal attack (#380), from each weapon's wiki page (Category:Chaining Weapons, 2026-12-21).
// Hop to hop at `falloff` of the previous link, or `star`: each from the main target at `falloff` of it. Range mods don't
// lengthen the chains (Amprex, Atomos pages). Larkspur's 6 m is its atmospheric mode (30 m in Archwing). Basmu chains in its
// Held alternate fire only. Galvarc and Vermisplicer are not in the snapshot; the Gaze chamber is a kitgun part.
const BEAM_CHAIN: Record<string, WeaponChain> = {
  Amprex: { maxTargets: 3, falloff: 0.5, range: 10 },
  Atomos: { maxTargets: 3, falloff: 0.75, range: 7 },
  Larkspur: { maxTargets: 3, falloff: 0.8, range: 6 },
  'Larkspur Prime': { maxTargets: 3, falloff: 0.8, range: 6 },
  'Tenet Glaxion': { maxTargets: 3, falloff: 0.5, range: 8 },
  Basmu: { maxTargets: 5, falloff: 0.5, range: 7, mode: 'Held' },
  'Kuva Nukor': { maxTargets: 2, falloff: 0.5, range: 9, star: true },
  'Tenet Cycron': { maxTargets: 2, falloff: 0.6, range: 7, star: true },
};

const VARIANT_PREFIXES = [/^Mk1-/, /^Prisma /, /^Telos /, /^Rakta /, /^Synoid /, /^Dex /, /^Kuva /];
const VARIANT_SUFFIXES = [/ Prime$/, / Wraith$/, / Vandal$/, / Prisma$/, / Umbra$/];

function baseWeaponName(name: string): string | null {
  let base = name;
  for (const re of VARIANT_PREFIXES) base = base.replace(re, '');
  for (const re of VARIANT_SUFFIXES) base = base.replace(re, '');
  return base !== name ? base.trim() : null;
}

/**
 * Damage-dealing abilities, from the curated list in tools/fetch-damage-abilities.ts. Only the
 * frame, the ability, its damage type, its max-rank base damage and its radius are kept: how
 * each ability behaves beyond that is prose, not data.
 */
export function buildDamageAbilities(): Record<string, DamageAbilityData> {
  const out: Record<string, DamageAbilityData> = {};
  let entries: {
    frame: string; ability: string; damageType: string | null; baseDamage: number | null;
    radius: number | null; armorStrip?: { mode: 'percent' | 'flat'; value: number } | null;
    perSecond?: boolean; durationSeconds?: number | null;
    extraDot?: { perSecond: number; damageType: string | null; seconds: number } | null;
    statusProcs?: { type: string; stacks: number; seedFraction?: number; seed?: number }[] | null;
    damageComponents?: { type: string; amount: number }[] | null;
    modes?: Record<string, any> | null;
    statusRamp?: { type: string; procsPerSecond: number; maxStacks: number } | null;
    distanceFalloff?: { start: number; end: number; reduction: number } | null;
    prose?: Partial<DamageAbilityData>;
  }[];
  try {
    entries = readJson('damage-abilities.json');
  } catch {
    console.warn('damage abilities: data/raw/damage-abilities.json missing, run tools/fetch-damage-abilities.ts');
    return out;
  }
  for (const entry of entries) {
    // An ability with neither damage nor armour strip is not worth carrying.
    if ((!entry.damageType || !entry.baseDamage) && !entry.armorStrip) continue;
    out[entry.ability] = {
      frame: entry.frame,
      ability: entry.ability,
      damageType: (entry.damageType as DamageType) ?? null,
      baseDamage: entry.baseDamage ?? null,
      radius: entry.radius,
      armorStrip: entry.armorStrip ?? null,
      perSecond: Boolean(entry.perSecond),
      durationSeconds: entry.durationSeconds ?? null,
      extraDot: entry.extraDot ?? null,
      ...(entry.statusProcs?.length ? { statusProcs: entry.statusProcs as DamageAbilityData['statusProcs'] } : {}),
      ...(entry.damageComponents?.length ? { damageComponents: entry.damageComponents as DamageAbilityData['damageComponents'] } : {}),
      ...(entry.modes && Object.keys(entry.modes).length ? { modes: entry.modes as DamageAbilityData['modes'] } : {}),
      ...(entry.statusRamp ? { statusRamp: entry.statusRamp as DamageAbilityData['statusRamp'] } : {}),
      ...(entry.distanceFalloff ? { distanceFalloff: entry.distanceFalloff } : {}),
      ...entry.prose,
    };
  }
  console.log(`damage abilities: ${String(Object.keys(out).length)}`);
  return out;
}

function buildIncarnons(weapons: Record<string, WeaponData>): Record<string, any[]> {
  const raw: Record<string, any[]> = { ...readJsonFile('incarnon-stats.json') };
  let inherited = 0;
  for (const weapon of Object.values(weapons)) {
    if (lookup(raw, weapon.name)) continue;
    // Melee forms have no "Incarnon Form" mode, so the profile is the signal that a tree exists.
    if (!weapon.incarnonForm && !weapon.modes.some((mode) => /incarnon/i.test(mode.name))) continue;
    let candidate = baseWeaponName(weapon.name);
    while (candidate) {
      if (lookup(raw, candidate)) {
        raw[weapon.name] = raw[candidate].map((option: Loose) => ({ ...option, inheritedFrom: candidate }));
        inherited++;
        break;
      }
      const next = baseWeaponName(candidate);
      if (next === candidate) break;
      candidate = next;
    }
  }
  const unfilled = unfilledPerks(raw);
  if (unfilled.length) throw new Error(`incarnons: perk text without its value, read the wiki page and tools/fetch-incarnon.ts:\n${unfilled.join('\n')}`);
  console.log(`incarnons: ${String(Object.keys(raw).length)} weapon(s) (${String(inherited)} inherited from a base variant)`);
  return raw;
}

// --------------------------------------------------------------------- sets

function buildSetBonuses(): Record<string, any> {
  let raw: Record<string, any>;
  try {
    raw = readJsonFile('set-bonuses.json');
  } catch {
    return {};
  }
  const amplify = Object.values(raw).filter((entry) => entry.kind === 'amplify').length;
  console.log(`set bonuses: ${String(Object.keys(raw).length)} (${String(amplify)} amplify mod stats)`);
  return raw;
}

/**
 * Update 45's Kinbound Set, which Module:Mods/data does not list yet (its mods come from DE's
 * Public Export with no `Set` field). Wiki: Kinbound Set: with both equipped, the first stat of
 * each mod rises 25% (+275% Damage, +165% Fire Rate) and Faction Damage to Sentients becomes x1.70.
 * Assumption: x1.70 is the pair's total (0.35 each instead of 0.33), not x1.70 per card.
 * The wiki calls each one the Kinbound variant of Hornet Strike / Gunslinger: like Primed and
 * Flawed variants, it cannot be equipped beside its family (assumption, not stated in game text).
 */
const KINBOUND = {
  set: 'Kinbound Set',
  members: { 'Kinbound Hornet Strike': ['Hornet Strike', 'Flawed Hornet Strike'], 'Kinbound Gunslinger': ['Gunslinger', 'Flawed Gunslinger'] },
  bonus: {
    set: 'Kinbound Set', kind: 'amplify' as const,
    amplify: { '2': { '*': 0.25, 'target:factionDamage': 0.35 / 0.33 - 1 } },
    description: 'Kinbound Set (curated, wiki): both equipped: first stat +25%, Sentient Faction Damage x1.70 in all.',
  },
};

function addKinboundSet(mods: Record<string, ModData>, setBonuses: Snapshot['setBonuses']): void {
  for (const [name, family] of Object.entries(KINBOUND.members)) {
    const mod = lookup(mods, name);
    if (!mod) continue;
    mod.set ??= KINBOUND.set;
    for (const other of family) {
      const relative = lookup(mods, other);
      if (!relative) continue;
      if (!mod.incompatible.includes(other)) mod.incompatible.push(other);
      if (!relative.incompatible.includes(name)) relative.incompatible.push(name);
    }
  }
  setBonuses[KINBOUND.set] ??= KINBOUND.bonus;
}

/** Nira's Set, which Module:Mods/data gives no bonus for. Wiki: Nira's Set, "Increase damage from Slam Attack by X%" (patch 39: +150% a piece). */
const NIRA = { set: 'Nira Set', kind: 'table' as const, table: { 1: 1.5, 2: 3, 3: 4.5 }, description: 'Nira Set: +X% Slam Attack Damage, added to Seismic Wave (curated, wiki).' };

// ----------------------------------------------------------------- abilities

function buildAbilities(): Record<string, AbilityData> {
  const raw = readJsonFile('ability-stats.json');
  // Subsumable = the Helminth can put this ability on another frame.
  const subsumable = new Set<string>();
  try {
    const module = readLua('module-ability.lua');
    for (const entry of Object.values<Loose>(module.Ability ?? {})) {
      if (entry.Subsumable && typeof entry.Name === 'string') subsumable.add(entry.Name);
    }
  } catch {
    console.warn('could not read Module:Ability/data; Helminth flags from Module:Warframes/data only');
  }
  // Module:Warframes/data names each frame's Helminth ability (`Subsumed = "Roar"`): the same flag,
  // from a module that is always downloaded.
  for (const frame of Object.values<Loose>(readLua('module-warframes.lua').Warframes ?? {})) {
    if (typeof frame?.Subsumed === 'string') subsumable.add(frame.Subsumed);
  }
  const out: Record<string, AbilityData> = {};
  for (const entry of raw) {
    out[entry.ability] = {
      ability: entry.ability,
      frame: entry.frame,
      page: entry.page,
      kind: entry.kind,
      value: entry.value,
      segments: (entry.segments ?? []).map((segment: Loose) => ({ label: String(segment.label), max: segment.max })),
      duration: entry.duration ?? null,
      range: entry.range ?? null,
      subsumable: subsumable.has(entry.ability),
    };
  }
  console.log(`abilities: ${String(Object.keys(out).length)}`);
  return out;
}

// --------------------------------------------------------------------- main

function main(): void {
  // Checked before anything is built: public-export.ts in the patch step reads the same copies, and
  // failing there would come after this run has already replaced the snapshot.
  const exportCopies = [...PUBLIC_EXPORT_FILES.map((name) => `${name}_en.json`), PUBLIC_EXPORT_INDEX].filter((file) => !existsSync(join(RAW, file)));
  if (exportCopies.length) throw new Error(`data/raw is missing ${exportCopies.join(', ')}: run node tools/fetch.ts --export`);
  const unmatched: string[] = [];
  const { modifiers, healthTypes } = buildDamageTypes();

  const weapons = buildWeapons();
  const mods = buildMods(unmatched);
  const setBonuses = buildSetBonuses();
  addKinboundSet(mods, setBonuses);
  setBonuses[NIRA.set] ??= NIRA;
  const snapshot: Snapshot = {
    version: 1,
    generatedAt: new Date().toISOString(),
    gameVersion: '',
    weapons,
    mods,
    arcanes: buildArcanes(),
    warframes: buildWarframes(),
    abilities: buildAbilities(),
    rivenStats: buildRivenStats(),
    incarnons: buildIncarnons(weapons),
    damageAbilities: buildDamageAbilities(),
    setBonuses,
    enemies: buildEnemies(healthTypes),
    modifiers,
    healthTypes,
  };

  mkdirSync(join(ROOT, 'data'), { recursive: true });
  // tools/guard-snapshot.ts compares against this and restores it; a leftover one is from a run
  // that died before the guard, so it still holds the last good snapshot
  if (existsSync(OUT) && !existsSync(PREVIOUS)) copyFileSync(OUT, PREVIOUS);
  writeFileSync(OUT, JSON.stringify(snapshot));
  writeFileSync(join(ROOT, 'docs/unmatched-mods.txt'), unmatched.join('\n').replace(/\t/g, ' | ') + '\n');

  const bytes = readFileSync(OUT).length;
  console.log(`\nsnapshot: ${(bytes / 1024 / 1024).toFixed(1)}MB -> data/snapshot.json`);
  console.log(`partial mods listed in docs/unmatched-mods.txt (${String(unmatched.length)} lines)`);
}

if (process.argv[1] === new URL(import.meta.url).pathname) main();
