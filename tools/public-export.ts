/**
 * Weapon stats straight from DE's official Public Export.
 *
 * The snapshot's weapons come from WFCD/warframe-items, which is itself built from this export.
 * This tool goes to the source: it reads ExportWeapons_en.json as `node tools/fetch.ts` saved it
 * in data/raw (`--export` downloads a fresh copy), the same copy build-data read, and checks every
 * snapshot weapon's arsenal stat block against it.
 *
 *   node tools/public-export.ts           report differences and write them into the snapshot
 *   node tools/public-export.ts --check   report only, exit 1 when anything differs
 *
 * Only the fields the export defines for the primary attack are touched: the damage
 * distribution, crit chance and multiplier, status chance, fire rate, multishot, magazine,
 * reload and Mastery Rank. data/weapon-overrides.json wins over the export: the verified
 * corrections of known export quirks (Fulmin Prime's magazine).
 * The export's `omegaAttenuation` (1.2 everywhere) is not read: disposition is retired, and
 * riven.ts uses the flat 1.2 itself.
 * Non-positive values (a charge weapon's `fireRate: 0`) are never applied.
 *
 * Stack caps come from the same export: ExportUpgrades (mods) and ExportRelicArcane (arcanes)
 * carry DE's own effect text ("Stacks up to 12x"). It is parsed with the snapshot's parser and
 * every conditional effect's `maxStacks` is checked against it: a missing cap is filled, a
 * different one is replaced, and a cap DE does not state is reported but kept. A weapon whose export damage total differs from
 * the snapshot by more than 1% is reported and left alone: that is almost always a different
 * attack (charged shot, alt-fire, a bow's full draw), not a balance change. Weapons the export
 * has but the snapshot lacks are listed; they cannot be added here because the export carries
 * no polarities or mod classes.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PUBLIC_EXPORT_INDEX, indexEntry, readExportList, type ExportRow } from './lib/public-export.ts';
import { parseModEffects } from '../src/mods/parse.ts';
import { lookup } from '../src/lookup.ts';
import { DAMAGE_TYPES, type DamageType, type Effect, type Snapshot, type WeaponData } from '../src/types.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const SNAPSHOT = join(ROOT, 'data/snapshot.json');
const OVERRIDES = join(ROOT, 'data/weapon-overrides.json');
const RAW = join(ROOT, 'data/raw');
const check = process.argv.includes('--check');

/**
 * `damagePerShot` is a fixed-order array of damage types; these are the ones the engine models.
 * Update 45 grew it from 20 to 23 entries (three slots before True, for Bind, Marrow and Rend).
 */
const EXPORT_DAMAGE_ORDER: (DamageType | null)[] = [
  'impact', 'puncture', 'slash', 'heat', 'cold', 'electricity', 'toxin', 'blast', 'radiation', 'gas',
  'magnetic', 'viral', 'corrosive', 'void', 'tau', null, null, null, null, null, null, null, 'true',
];

/** productCategory → snapshot category, to tell apart weapons that share a name. */
const CATEGORY: Record<string, string> = {
  LongGuns: 'primary',
  Pistols: 'secondary',
  Melee: 'melee',
  SpaceGuns: 'archgun',
  SpaceMelee: 'archmelee',
  SentinelWeapons: 'sentinel',
};

interface ExportWeapon {
  name: string;
  uniqueName: string;
  productCategory?: string;
  damagePerShot?: number[];
  totalDamage?: number;
  criticalChance?: number;
  criticalMultiplier?: number;
  procChance?: number;
  fireRate?: number;
  multishot?: number;
  magazineSize?: number;
  reloadTime?: number;
  masteryReq?: number;
  trigger?: string;
  description?: string;
  heavyAttackDamage?: number;
  windUp?: number;
}

/**
 * Weapons WFCD and the wiki modules lack but the export has. The export carries no polarities,
 * mod class or attack modes, so each one is listed here with what the export cannot say, and is
 * only added while the snapshot lacks it: once WFCD or the wiki has the weapon, build-data's copy
 * stands and this entry does nothing.
 * - Arquebex: Voidrig Guard Mode artillery. Wiki: Archgun mods, Madurai, infinite ammo, no reload.
 * - Update 45 (2026-12-09 patch notes): Vondar is a shotgun, Dabormu tonfas, Rain & Shine fists.
 *   Their polarities are not published yet: none, so the search counts every slot as unpolarised.
 */
const EXPORT_ONLY: Record<string, Partial<WeaponData> & { type: string }> = {
  Arquebex: {
    category: 'archgun', type: 'Arch-Gun', polarities: ['madurai'], modClasses: ['Archgun'], trigger: 'Auto', image: 'ThanotechArchGun.png', hasRivenSlot: false,
    description: 'Voidrig Guard Mode artillery: dual energy mortars. 6 m explosion, no falloff.',
  },
  Vondar: { type: 'Shotgun', modClasses: ['Shotgun'] },
  Dabormu: { type: 'Melee', modClasses: ['Melee'] },
  'Rain & Shine': { type: 'Melee', modClasses: ['Melee'] },
};

/** "SEMI" -> "Semi", as WFCD writes triggers. */
const triggerName = (trigger: string | undefined): string => (trigger ? trigger.charAt(0) + trigger.slice(1).toLowerCase() : '');

function exportStats(source: ExportWeapon, overrides: Record<string, Record<string, unknown>>): WeaponData['stats'] {
  const stats = Object.fromEntries(DAMAGE_TYPES.map((type) => [type, 0])) as Record<string, number>;
  EXPORT_DAMAGE_ORDER.forEach((type, i) => { if (type) stats[type] = source.damagePerShot?.[i] ?? 0; });
  Object.assign(stats, {
    critChance: source.criticalChance, critMultiplier: source.criticalMultiplier, statusChance: source.procChance,
    fireRate: source.fireRate, multishot: source.multishot ?? 1,
    magazineSize: source.magazineSize ?? 0, reloadTime: source.reloadTime ?? 0,
  });
  // Arquebex has infinite ammo: shortcut as a huge magazine, switch if the engine grows an infinite-ammo flag.
  if (source.name === 'Arquebex') Object.assign(stats, { magazineSize: 1e6, reloadTime: Number(lookup(overrides, 'Arquebex')?.reloadTime ?? 0) });
  return stats as unknown as WeaponData['stats'];
}

/** Adds the EXPORT_ONLY weapons the snapshot lacks; true when it added any. */
function addMissingWeapons(snapshot: Snapshot, byName: Map<string, ExportWeapon[]>, overrides: Record<string, Record<string, unknown>>): boolean {
  let added = false;
  for (const [name, curated] of Object.entries(EXPORT_ONLY)) {
    const options = byName.get(name.toLowerCase()) ?? [];
    const source = options.find((weapon) => CATEGORY[weapon.productCategory ?? '']) ?? options.at(0);
    const category = curated.category ?? CATEGORY[source?.productCategory ?? ''];
    if (!source?.damagePerShot || !category || name in snapshot.weapons) continue;
    const stats = exportStats(source, overrides);
    const melee = category === 'melee';
    snapshot.weapons[name] = {
      id: name, name, category, masteryRank: source.masteryReq ?? 0, disposition: 4, dispositionMultiplier: 1.2,
      polarities: [], exilusPolarity: null, trigger: melee ? '' : triggerName(source.trigger), image: null, stancePolarity: null,
      hasRivenSlot: true, description: (source.description ?? '').replace(/<[^<>]*>/g, '').replace(/\s+/g, ' ').trim(),
      ...curated,
      stats, modes: [{ name: name === 'Arquebex' ? 'Mortar' : 'Normal Attack', stats, trigger: name === 'Arquebex' ? 'Projectile' : null }],
      ...(melee && source.heavyAttackDamage ? { heavyAttack: source.heavyAttackDamage } : {}),
      ...(melee && source.windUp ? { windUp: source.windUp } : {}),
    } as WeaponData;
    added = true;
    console.log(`added ${name} from the export`);
  }
  return added;
}

/** A saved file from data/raw, or a hint to fetch it. */
function readExportText(file: string): string {
  if (!existsSync(join(RAW, file))) throw new Error(`data/raw/${file} is missing: run node tools/fetch.ts --export`);
  return readFileSync(join(RAW, file), 'utf8');
}

const close = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-4 * Math.max(1, Math.abs(a), Math.abs(b));
const total = (stats: Partial<Record<DamageType, number>>): number => DAMAGE_TYPES.reduce((sum, type) => sum + (stats[type] ?? 0), 0);

type UpgradeRow = ExportRow & { baseDrain?: number; fusionLimit?: number; rarity?: string; polarity?: string; levelStats?: { stats: string[] }[] };
interface FieldChange { weapon: string; field: string; from: number; to: number }

/**
 * Several cards share a name (Flawed = /Beginner/, /Intermediate/, /Expert/, Tau variants): "Flawed X" is the
 * /Beginner/ card named X, the rest never are.
 */
function rowsByCardName(upgrades: UpgradeRow[]): Map<string, UpgradeRow[]> {
  const rows = new Map<string, UpgradeRow[]>();
  for (const row of upgrades) {
    const key = `${row.uniqueName.includes('/Beginner/') ? 'flawed ' : ''}${row.name.toLowerCase()}`;
    rows.set(key, [...(rows.get(key) ?? []), row]);
  }
  return rows;
}

const cardFields = (row: UpgradeRow): Record<string, unknown> => ({ baseDrain: row.baseDrain, rarity: row.rarity && capitalised(row.rarity), polarity: row.polarity && POLARITY[row.polarity] });

/** The one export card for a snapshot mod: same name and max rank, and every such card agrees; riven cards never (placeholder rarity). */
function exportCard(rows: Map<string, UpgradeRow[]>, mod: Record<string, unknown>): UpgradeRow | undefined {
  if (String(mod.name).endsWith(' Riven Mod')) return undefined;
  const candidates = (rows.get(String(mod.name).toLowerCase()) ?? []).filter((row) => row.fusionLimit === mod.maxRank);
  return new Set(candidates.map((row) => JSON.stringify(cardFields(row)))).size === 1 ? candidates[0] : undefined;
}

/** Mod card fields from ExportUpgrades: the wiki module's BaseDrain is the Flawed card's on ~40 mods, and it copied Sensate Rounds onto Sensate Barrel/Edge/Claws. */
function modCardChanges(snapshot: Snapshot, upgrades: UpgradeRow[]): FieldChange[] {
  const changes: FieldChange[] = [];
  const rows = rowsByCardName(upgrades);
  for (const mod of Object.values(snapshot.mods) as unknown as Record<string, unknown>[]) {
    const de = exportCard(rows, mod);
    if (!de) continue;
    const want = cardFields(de);
    // card text: DE's max-rank text wins when only it reads as the stored effects (Sensate Barrel/Edge "+90%")
    const text = de.levelStats?.at(-1)?.stats.join('\n');
    const stored = effectsKey(mod.effects as Effect[]);
    if (text && effectsKey(parseModEffects([[String(mod.description)]]).effects) !== stored && effectsKey(parseModEffects([[text]]).effects) === stored) want.description = text;
    for (const [field, value] of Object.entries(want)) {
      if (value === undefined || mod[field] === undefined || mod[field] === value) continue;
      changes.push({ weapon: String(mod.name), field, from: mod[field] as number, to: value as number });
      mod[field] = value;
    }
  }
  return changes;
}

const POLARITY: Record<string, string> = { AP_ATTACK: 'madurai', AP_DEFENSE: 'vazarin', AP_TACTIC: 'naramon', AP_POWER: 'zenurik', AP_WARD: 'unairu', AP_UMBRA: 'umbra', AP_PRECEPT: 'penjaga', AP_ANY: 'any' };
/** Effects without their source text, to compare what two card texts mean. */
const effectsKey = (effects: Effect[]): string => JSON.stringify(effects.map((effect) => ({ ...effect, raw: undefined })));
const capitalised = (text: string): string => text.charAt(0) + text.slice(1).toLowerCase();

function main(): void {
  // The saved index names the version (`ExportWeapons_en.json!<hash>`) for the report and the snapshot.
  const entry = indexEntry(readExportText(PUBLIC_EXPORT_INDEX), 'ExportWeapons');
  if (!entry) throw new Error(`${PUBLIC_EXPORT_INDEX} names no ExportWeapons file: run node tools/fetch.ts --export`);
  const exported = readExportList(join(RAW, 'ExportWeapons_en.json'), 'ExportWeapons') as unknown as ExportWeapon[];
  console.log(`Public Export: ${String(exported.length)} weapons (${entry})`);

  const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as Snapshot & { publicExport?: unknown };
  const overrides = JSON.parse(readFileSync(OVERRIDES, 'utf8')) as Record<string, Record<string, unknown>>;
  // Archwing guns and melee are exported as "<ARCHWING> Velocitus".
  const plainName = (name: string): string => name.replace(/^<ARCHWING>\s*/, '').toLowerCase();
  const byName = new Map<string, ExportWeapon[]>();
  for (const weapon of exported) {
    const key = plainName(weapon.name);
    byName.set(key, [...(byName.get(key) ?? []), weapon]);
  }

  const changes: { weapon: string; field: string; from: number; to: number }[] = [];
  const profileMismatch: string[] = [];
  const unmatched: string[] = [];
  const added = addMissingWeapons(snapshot, byName, overrides);
  for (const weapon of Object.values(snapshot.weapons) as WeaponData[]) {
    // The export holds rank-0 ability values for exalted weapons; the wiki's max rank wins.
    if (weapon.exalted) continue;
    // DE exports the space stats of an archgun, the snapshot has the ground ones (#470).
    if (weapon.category === 'archgun') continue;
    const options = byName.get(weapon.name.toLowerCase()) ?? [];
    const source = options.find((candidate) => CATEGORY[candidate.productCategory ?? ''] === weapon.category) ?? (options.length === 1 ? options[0] : undefined);
    if (!source) { unmatched.push(weapon.name); continue; }

    const damage: Partial<Record<DamageType, number>> = {};
    (source.damagePerShot ?? []).forEach((value, i) => {
      const type = EXPORT_DAMAGE_ORDER[i];
      if (type && value) damage[type] = value;
    });
    const exportTotal = total(damage);
    const snapshotTotal = total(weapon.stats);
    if (!exportTotal || Math.abs(exportTotal - snapshotTotal) > 0.01 * snapshotTotal) {
      profileMismatch.push(`${weapon.name} (export ${exportTotal.toFixed(1)} vs snapshot ${snapshotTotal.toFixed(1)})`);
      continue;
    }

    const stats = weapon.stats as unknown as Record<string, number>;
    const corrected = new Set(Object.keys(overrides[weapon.name] ?? {}));
    const set = (field: string, value: number | undefined, target: Record<string, number> = stats): void => {
      if (value === undefined || !Number.isFinite(value) || value < 0) return;
      if (corrected.has(field)) return;
      if (value === 0 && field !== 'masteryRank' && !(DAMAGE_TYPES as readonly string[]).includes(field)) return;
      const from = target[field] ?? 0;
      if (close(from, value)) return;
      changes.push({ weapon: weapon.name, field, from, to: value });
      target[field] = value;
    };
    for (const type of DAMAGE_TYPES) set(type, damage[type] ?? 0);
    set('critChance', source.criticalChance);
    set('critMultiplier', source.criticalMultiplier);
    set('statusChance', source.procChance);
    set('fireRate', source.fireRate);
    set('multishot', source.multishot);
    set('magazineSize', source.magazineSize);
    set('reloadTime', source.reloadTime);
    set('masteryRank', source.masteryReq, weapon as unknown as Record<string, number>);
  }
  const known = new Set(Object.keys(snapshot.weapons).map((name) => name.toLowerCase()));
  const missing = exported
    .filter((weapon) => CATEGORY[weapon.productCategory ?? ''] && weapon.damagePerShot && !known.has(plainName(weapon.name)))
    .map((weapon) => weapon.name);

  // ---- stack caps from DE's mod and arcane text
  const stackChanges: { item: string; effect: string; from: number | null; to: number }[] = [];
  const stackUnconfirmed: string[] = [];
  type ExportCard = ExportRow & { levelStats?: { stats: string[] }[] };
  const exportFile = (name: string): ExportCard[] => readExportList(join(RAW, `${name}_en.json`), name);
  const upgrades = exportFile('ExportUpgrades');
  const relicArcane = exportFile('ExportRelicArcane');
  const effectKey = (effect: { target: string; condition?: string; element?: string }): string =>
    `${effect.target}|${effect.condition ?? ''}|${effect.element ?? ''}`;
  for (const [list, items] of [[upgrades, snapshot.mods], [relicArcane, snapshot.arcanes]] as const) {
    const deByName = new Map(list.filter((item) => item.levelStats?.length).map((item) => [item.name.toLowerCase(), item]));
    for (const item of Object.values(items) as { name: string; effects: { target: string; condition?: string; element?: string; maxStacks?: number; raw: string }[] }[]) {
      const de = deByName.get(item.name.toLowerCase());
      if (!de) continue;
      const parsed = parseModEffects(de.levelStats!.map((rank) => rank.stats)).effects;
      for (const effect of item.effects) {
        if (!effect.condition) continue;
        const match = parsed.find((candidate) => effectKey(candidate) === effectKey(effect));
        if (match?.maxStacks !== undefined && match.maxStacks !== effect.maxStacks) {
          stackChanges.push({ item: item.name, effect: effect.raw, from: effect.maxStacks ?? null, to: match.maxStacks });
          effect.maxStacks = match.maxStacks;
        } else if (match && match.maxStacks === undefined && effect.maxStacks !== undefined) {
          stackUnconfirmed.push(`${item.name}: ${effect.raw} (snapshot ${String(effect.maxStacks)}x, DE states no cap)`);
        }
      }
    }
  }
  changes.push(...modCardChanges(snapshot, upgrades));

  for (const change of stackChanges) console.log(`  ${change.item}: ${change.effect} stacks ${String(change.from ?? 'none')} -> ${String(change.to)}`);
  console.log(`stack caps: ${String(stackChanges.length)} set from DE text, ${String(stackUnconfirmed.length)} not stated by DE (kept)`);
  changes.push(...stackChanges.map((change) => ({ weapon: change.item, field: 'maxStacks', from: change.from ?? 0, to: change.to })));

  for (const change of changes) console.log(`  ${change.weapon}: ${change.field} ${String(change.from)} -> ${String(change.to)}`);
  console.log(`${String(changes.length)} field(s) differ across ${String(new Set(changes.map((change) => change.weapon)).size)} weapon(s)`);
  if (profileMismatch.length) console.log(`kept (different attack profile): ${String(profileMismatch.length)}, see data/public-export-report.json`);
  if (unmatched.length) console.log(`not in the export under the same name: ${String(unmatched.length)}`);
  if (missing.length) console.log(`in the export but not in the snapshot: ${String(missing.length)}`);

  writeFileSync(join(ROOT, 'data/public-export-report.json'), JSON.stringify({
    source: entry, checkedAt: new Date().toISOString(), changes, profileMismatch, unmatched, missing, stackUnconfirmed,
  }, null, 2) + '\n');
  if (check) {
    process.exitCode = changes.length || added ? 1 : 0;
    return;
  }
  if (!changes.length && !added) {
    console.log('snapshot already matches the Public Export');
    return;
  }
  snapshot.publicExport = { source: entry, appliedAt: new Date().toISOString(), changedFields: changes.length };
  writeFileSync(SNAPSHOT, JSON.stringify(snapshot));
  console.log('snapshot updated');
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
