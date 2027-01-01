/**
 * Snapshot loading and name lookup.
 *
 * The snapshot is a single JSON file built by `npm run update`. It is loaded once
 * and kept in memory; lookups are case-insensitive and tolerant of partial names
 * ("lex prime", "LEX P", "kuva bramma").
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addModularWeapons } from './engine/modular.ts';
import { necrophagicVigor } from './engine/traits.ts';
import type { EnemyData, ModData, Snapshot, WarframeData, WeaponData } from './types.ts';
import { lookup } from './lookup.ts';
import { RENAMED_MODS } from './web/renamed-mods.js';

const DEFAULT_PATH = new URL('../data/snapshot.json', import.meta.url).pathname;

let cached: Snapshot | null = null;

export function loadSnapshot(path: string = DEFAULT_PATH): Snapshot {
  if (cached && path === DEFAULT_PATH) return cached;
  const snapshot = JSON.parse(readFileSync(path, 'utf8')) as Snapshot;
  addModularWeapons(snapshot);
  // The card text has no flat stat, so the parser finds none (engine/traits.ts). Search and the GPU
  // path read mod.effects: give them the max-rank bonus for a 300 Health frame; resolveBuild
  // swaps in the equipped rank and the real frame's health.
  const vigor = lookup(snapshot.mods, 'Necrophagic Vigor');
  if (vigor) { vigor.effects = necrophagicVigor(vigor.maxRank, 300); vigor.partial = false; }
  if (path === DEFAULT_PATH) cached = snapshot;
  return snapshot;
}

/** Normalises a name for matching: lowercase, no punctuation, single spaces. */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/['`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

interface LookupOptions {
  /** Show "did you mean" candidates. */
  limit?: number;
}

/** The exact or normalised name only, no partial match: for builds, where a typo must not pick another item. */
/** A mod's current name: DE renamed some (RENAMED_MODS); saved builds may carry the old one. */
export const currentModName = (name: string): string => lookup(RENAMED_MODS, name) ?? name;

export function byExactName<T extends { name: string }>(items: Record<string, T>, name: string): T | undefined {
  if (lookup(items, name)) return items[name];
  const renamed = lookup(RENAMED_MODS, name);
  if (renamed && lookup(items, renamed)) return items[renamed];
  const wanted = normalizeName(name);
  return wanted ? Object.values(items).find((item) => normalizeName(item.name) === wanted) : undefined;
}

/** Generic fuzzy lookup over a name-keyed record. */
export function findByName<T extends { name: string }>(
  items: Record<string, T>,
  query: string,
  options: LookupOptions = {},
): { item: T | null; suggestions: string[] } {
  const wanted = normalizeName(query);
  if (!wanted) return { item: null, suggestions: [] }; // empty query matches nothing
  const exact = byExactName(items, query);
  if (exact) return { item: exact, suggestions: [] };
  // Prefix / substring matches, shortest name first (so "lex" finds "Lex" before "Lex Prime").
  const partial = Object.values(items)
    .filter((item) => normalizeName(item.name).includes(wanted))
    .sort((a, b) => a.name.length - b.name.length);
  if (partial.length && normalizeName(partial[0].name).startsWith(wanted)) {
    return { item: partial[0], suggestions: partial.slice(0, options.limit ?? 5).map((i) => i.name) };
  }
  return { item: null, suggestions: partial.slice(0, options.limit ?? 5).map((i) => i.name) };
}

// Modular weapons are not enumerable (engine/modular.ts): only their exact "A / B / C" name finds them.
export const findWeapon = (snap: Snapshot, query: string) => {
  const modular = query.includes('/') ? snap.weapons[query.split('/').map((part) => part.trim()).join(' / ')] : undefined;
  return modular ? { item: modular, suggestions: [] } : findByName(snap.weapons, query);
};
export const findMod = (snap: Snapshot, query: string) => findByName(snap.mods, query);
export const findEnemy = (snap: Snapshot, query: string) => findByName(snap.enemies, query);
export const findWarframe = (snap: Snapshot, query: string) => findByName(snap.warframes, query);

// Variant words seen on augment-compatible weapons (wiki augment pages); Dual Skana is its own weapon, not a variant.
const VARIANT = /^(?:(?:kuva|tenet|coda|prisma|rakta|vaykor|sancti|synoid|secura|carmine|mara|dex) )?(.+?)(?: (?:prime|vandal|wraith))?$/;
/** The name a weapon shares with its variants, in lower case: "hek" for Hek, Vaykor Hek and Kuva Hek. */
export function variantFamily(name: string): string {
  const plain = name.toLowerCase().replace(/^mk1-/, '');
  return VARIANT.exec(plain)?.[1] ?? plain;
}

/**
 * Mod classes a weapon takes beyond its own `modClasses`. Weapon augments carry the weapon's name as
 * their class; variants take them too (Ballistica -> Rakta Ballistica, Ballistica Prime). "Assault
 * Rifle" mods (Tainted Mag, Spring-Loaded Chamber) fit plain rifles and launchers, not bows or snipers
 * (wiki: Tainted Mag "will work on launchers like the Tonkor"); the tags in modFitter rule out the rest.
 */
export function augmentFits(weapon: WeaponData, modClass: string): boolean {
  const name = weapon.name.toLowerCase();
  const key = modClass.toLowerCase();
  if (key === 'assault rifle') return weapon.category === 'primary' && (weapon.type === 'Rifle' || weapon.type === 'Launcher');
  // Glaive mods (Power Throw, Whirlwind, Rebound) fit every weapon the data gives a throw.
  if (key === 'thrown melee' || key === 'thrown') return weapon.modes.some((mode) => mode.trigger === 'Thrown');
  return name === key || (VARIANT.exec(name))?.[1] === key;
}

/**
 * Whether the Cannonade mods fit: every fire mode has to be semi-auto, the Incarnon form's too (wiki: Semi-Rifle, Semi-Pistol
 * and Semi-Shotgun Cannonade). A Genesis counts once the build has one of its evolutions (`incarnon`).
 */
function takesCannonade(weapon: WeaponData, incarnon: readonly string[]): boolean {
  return Boolean(weapon.trigger?.startsWith('Semi')) && (weapon.alsoFires === undefined || (weapon.alsoFires === 'genesis' && !incarnon.length));
}
/** Whether a mod is one of the Cannonade mods. */
export const needsSemiAuto = (mod: ModData): boolean => mod.effects.some((effect) => effect.target === 'requiresSemiTrigger');

/**
 * Whether a mod can go on a weapon: one of its classes is the weapon's own, the category's catch-all
 * ("Primary" mods such as Hunter Munitions fit every primary), or an augment or variant rule. The one
 * rule both the pickers and the build use (#144).
 */
export function modFitter(weapon: WeaponData, incarnon: readonly string[] = []): (mod: ModData) => boolean {
  const classes = new Set(weapon.modClasses.map((c) => c.toLowerCase()));
  // No wildcard for the bare "Mod" and "Antique" classes: those are fusion cores, transmute
  // cores and Operator focus arcanes, none of which can be equipped on a weapon. Letting them
  // through put 28 unmodellable entries in a rifle's candidate list.
  const categoryWildcards: Record<string, string[]> = {
    primary: ['primary'],
    secondary: ['secondary'],
    melee: ['melee'],
    archgun: ['archgun'],
    archmelee: ['archmelee'],
    sentinel: ['companion', 'companion weapon', 'sentinel', 'robotic'],
  };
  // The game's tags (#117). A weapon tag blocks a mod (Tactical Reload never on an AOE weapon). Of the
  // tags a mod needs only the ammo pool counts: the wiki leaves the rest off many weapons (no glaive
  // has THROWN, no launcher LAUNCHER_AMMO), so Rifle Ammo Mutation needs ASSAULT_AMMO only where the
  // weapon names its ammo pool at all.
  const tags = new Set(weapon.tags ?? []);
  // Stale in the wiki's mod data: Update 38.5 re-enabled Acolyte, Amalgam and combo mods on every
  // Exalted weapon, but Blood Rush and the rest still list POWER_WEAPON as blocking.
  tags.delete('POWER_WEAPON');
  if (weapon.type === 'Launcher') tags.add('LAUNCHER_AMMO');
  // Hound weapons have no heavy attack: Tennokai mods carry NO_HEAVY_ATTACK, not HOUND_WEAPON (wiki Akaten, Update 36.0).
  if (tags.has('HOUND_WEAPON')) tags.add('NO_HEAVY_ATTACK');
  // Hound weapons are sentinel-slot but take Melee mods only (wiki: Akaten, Brysko passive).
  const extra = tags.has('HOUND_WEAPON') ? [] : categoryWildcards[weapon.category] ?? [];
  const isAmmo = (tag: string): boolean => tag.endsWith('_AMMO');
  const knowsAmmo = [...tags].some(isAmmo);
  const tagsAllow = (mod: ModData): boolean => {
    if (mod.incompatibilityTags?.some((tag) => tags.has(tag))) return false;
    const ammo = mod.compatibilityTags?.filter(isAmmo) ?? [];
    return !knowsAmmo || !ammo.length || ammo.some((tag) => tags.has(tag));
  };
  const cannonade = takesCannonade(weapon, incarnon);
  return (mod) => tagsAllow(mod) && (cannonade || !needsSemiAuto(mod)) && mod.classes.some((c) => {
    const key = c.toLowerCase();
    return classes.has(key) || extra.includes(key) || augmentFits(weapon, c);
  });
}

/** Mods that fit a weapon, cheapest filter to build pickers from. */
export function modsForWeapon(snap: Snapshot, weapon: WeaponData, incarnon?: readonly string[]): ModData[] {
  const fits = modFitter(weapon, incarnon);
  // Flawed mods are obsolete beginner variants and only clutter the picker.
  return Object.values(snap.mods).filter((mod) => !mod.name.startsWith("Flawed ") && fits(mod));
}

export type { EnemyData, ModData, Snapshot, WarframeData, WeaponData };
export { join as _join };
