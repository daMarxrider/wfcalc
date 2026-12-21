/**
 * Exalted weapons (Exalted Blade, Artemis Bow, Regulators...) from the wiki's weapon database.
 *
 * WFCD leaves them out and DE's Public Export lists them at rank-0 ability values (Exalted Blade
 * 35 damage instead of 250), so the wiki modules are the source: their `Class = "Exalted Weapon"`
 * entries carry the max-rank stats at 100% Ability Strength. Strength scaling and augments are
 * applied by the engine (src/engine/exalted.ts).
 *
 *   node tools/build-exalted.ts            read data/raw/module-weapons-*.lua, write into data/snapshot.json
 *   node tools/build-exalted.ts --check    report only
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseLuaModule } from './parse-lua.ts';
import { DAMAGE_TYPES, type DamageType, type Snapshot, type WeaponData, type WeaponMode, type WeaponStats } from '../src/types.ts';
import { lookup } from '../src/lookup.ts';
import { heavyAttacksFrom } from './lib/heavy-attacks.ts';
import { attackFactsFrom, wikiBuiltFacts } from './lib/attack-facts.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const SNAPSHOT = join(ROOT, 'data/snapshot.json');
const FILES: [file: string, category: string][] = [
  ['module-weapons-primary.lua', 'primary'],
  ['module-weapons-secondary.lua', 'secondary'],
  ['module-weapons-melee.lua', 'melee'],
];
const check = process.argv.includes('--check');

type Loose = Record<string, any>;
const list = (value: unknown): any[] => (Array.isArray(value) ? value : value && typeof value === 'object' ? Object.values(value) : []);

/** Blade Storm deals Finisher damage, which ignores armour and shields like True damage. */
const DAMAGE_ALIAS: Record<string, DamageType> = { finisher: 'true' };

function statsOf(attack: Loose, entry: Loose): WeaponStats {
  const stats = {} as WeaponStats;
  for (const type of DAMAGE_TYPES) stats[type] = 0;
  for (const [key, value] of Object.entries<number>(attack.Damage ?? {})) {
    const type = DAMAGE_ALIAS[key.toLowerCase()] ?? (key.toLowerCase() as DamageType);
    if (typeof value === 'number' && type in stats) stats[type] += value;
  }
  stats.critChance = Number(attack.CritChance ?? 0);
  stats.critMultiplier = Number(attack.CritMultiplier ?? 1);
  stats.statusChance = Number(attack.StatusChance ?? 0);
  // A charged shot fires once per charge time.
  stats.fireRate = Number(attack.ChargeTime) > 0 ? 1 / Number(attack.ChargeTime) : Number(attack.FireRate ?? 1);
  stats.multishot = Number(attack.Multishot ?? 1);
  stats.magazineSize = Number(entry.Magazine ?? 0);
  stats.reloadTime = Number(entry.Reload ?? 0);
  return stats;
}

function typeOf(category: string, entry: Loose): { type: string; modClasses: string[] } {
  if (category === 'melee') return { type: 'Melee', modClasses: ['Melee'] };
  if (category === 'secondary') return { type: 'Pistol', modClasses: ['Pistol'] };
  if (entry.GripType === 'BOW') return { type: 'Bow', modClasses: ['Rifle', 'Bow'] };
  // Neutralizer is a sniper rifle (wiki: "uses Rifle Mods and can equip Sniper Mods").
  if (entry.Zoom) return { type: 'Sniper', modClasses: ['Rifle', 'Sniper'] };
  return { type: 'Rifle', modClasses: ['Rifle'] };
}

/**
 * One wiki weapon-module entry as a snapshot weapon: every attack a mode, the first one the stats.
 * Null without attacks. Shared with build-data, which takes weapons WFCD has not exported yet from
 * the same modules.
 */
export function weaponFromWiki(name: string, entry: Loose, category: string): WeaponData | null {
  const attacks = list(entry.Attacks);
  if (!attacks.length) return null;
  // The wiki repeats a name now and then (Artemis Bow's two headshot explosions); modes need unique names.
  const seen = new Map<string, number>();
  const modes: WeaponMode[] = attacks.map((attack) => ({
    name: ((base) => { const n = (seen.get(base) ?? 0) + 1; seen.set(base, n); return n > 1 ? `${base} ${String(n)}` : base; })(String(attack.AttackName ?? 'Attack')),
    stats: statsOf(attack, entry),
    trigger: typeof attack.ShotType === 'string' ? attack.ShotType : null,
    ...(attack.Falloff?.EndRange > 0
      ? { falloff: { start: Number(attack.Falloff.StartRange ?? 0), end: Number(attack.Falloff.EndRange), reduction: Number(attack.Falloff.Reduction ?? 0) } }
      : {}),
  }));
  return {
    id: name,
    name,
    category,
    ...typeOf(category, entry),
    masteryRank: 0,
    disposition: 0,
    dispositionMultiplier: 1,
    polarities: list(entry.Polarities).map((p) => String(p).toLowerCase()),
    exilusPolarity: null,
    trigger: String(entry.Trigger ?? ''),
    image: typeof entry.Image === 'string' ? entry.Image : null,
    stancePolarity: typeof entry.StancePolarity === 'string' ? entry.StancePolarity.toLowerCase() : null,
    description: '',
    stats: modes[0].stats,
    modes,
    hasRivenSlot: false,
    tags: list(entry.CompatibilityTags).map(String),
  };
}

export function exaltedFromModules(modules: [module: Loose, category: string][]): Record<string, WeaponData> {
  const out: Record<string, WeaponData> = {};
  for (const [module, category] of modules) {
    for (const entry of list(module.Weapons ?? module)) {
      if (entry?.Class !== 'Exalted Weapon' || !entry.Name) continue;
      const name = String(entry.Name);
      const weapon = weaponFromWiki(name, entry, category);
      if (!weapon) continue;
      out[name] = {
        ...weapon,
        exalted: {
          frames: list(entry.Users).map(String),
          family: String(entry.Family ?? name),
          ...(weapon.tags?.includes('NO_ATTACK_SPEED') ? { fixedRate: true } : {}),
        },
      };
    }
  }
  return out;
}

/** A hand-entered weapon (data/curated-weapons.json): a wiki-module entry plus what the module would imply. */
interface Curated { category: string; type?: string; modClasses?: string[]; sources: string[]; note: string; entry: Loose }

/**
 * Curated weapons no source has yet (Update 45's Corecracker and Stena-Zix), built like a wiki entry.
 * `taken` says a real source already has the name: the curated entry then steps aside for good.
 */
export function curatedWeapons(curated: Record<string, Curated | string>, taken: (name: string) => boolean): Record<string, WeaponData> {
  const out: Record<string, WeaponData> = {};
  for (const [name, item] of Object.entries(curated)) {
    if (typeof item === 'string') continue;
    if (taken(name)) {
      console.log(`curated entry ${name} skipped: a real source has it, delete it from data/curated-weapons.json`);
      continue;
    }
    const exalted = item.entry.Class === 'Exalted Weapon' ? exaltedFromModules([[[item.entry], item.category]])[name] : undefined;
    const weapon = exalted ?? weaponFromWiki(name, item.entry, item.category);
    if (!weapon) continue;
    const facts = attackFactsFrom([{ [name]: item.entry }]).get(name);
    out[name] = {
      ...weapon,
      ...(item.type ? { type: item.type } : {}),
      ...(item.modClasses ? { modClasses: item.modClasses } : {}),
      modes: weapon.modes.map((mode) => ({ ...mode, ...wikiBuiltFacts(facts?.get(mode.name)) })),
      curated: item.sources.join(' | '),
    };
  }
  return out;
}

function main(): void {
  const modules = FILES.map(([file, category]) => [parseLuaModule(readFileSync(join(ROOT, 'data/raw', file), 'utf8')) as Loose, category] as [Loose, string]);
  const exalted = exaltedFromModules(modules);
  const curated = JSON.parse(readFileSync(join(ROOT, 'data/curated-weapons.json'), 'utf8')) as Record<string, Curated | string>;
  const before = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as Snapshot;
  const own = curatedWeapons(curated, (name) => name in exalted || Boolean(lookup(before.weapons, name) && !lookup(before.weapons, name)?.curated));
  for (const name of Object.keys(own)) console.log(`curated: ${name} (data/curated-weapons.json)`);
  // Melee heavy attacks (#175) the same way build-data reads them; without this a rebuild dropped them from Exalted Blade & co.
  const overrides = JSON.parse(readFileSync(join(ROOT, 'data/weapon-overrides.json'), 'utf8')) as Record<string, Record<string, unknown>>;
  const heavy = heavyAttacksFrom(modules.find(([, category]) => category === 'melee')?.[0] ?? {}, overrides);
  for (const weapon of Object.values(exalted)) if (weapon.category === 'melee') Object.assign(weapon, heavy.get(weapon.name.toLowerCase()));
  const names = Object.keys(exalted);
  if (names.length < 30) throw new Error(`exalted weapons: only ${String(names.length)} found (wiki module layout changed?)`);
  console.log(`exalted weapons: ${String(names.length)}`);
  if (check) return;
  const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as Snapshot;
  // Curated weapons are counted apart: the guard above checks the wiki module's layout.
  Object.assign(exalted, own);
  for (const name of Object.keys(exalted)) {
    if (lookup(snapshot.weapons, name) && !snapshot.weapons[name].exalted && !snapshot.weapons[name].curated) throw new Error(`${name} is already a regular weapon in the snapshot`);
    snapshot.weapons[name] = exalted[name];
  }
  writeFileSync(SNAPSHOT, JSON.stringify(snapshot));
  console.log('snapshot updated');
}

if (import.meta.main) main();
