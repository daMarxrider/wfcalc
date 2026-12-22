/**
 * Riven mods.
 *
 * Riven attribute values follow the wiki (Riven Mods → Attributes):
 *
 *   value = base_attribute_value × disposition × roll_weight × random(0.9 … 1.1)
 *
 * then scaled by mod rank (rank 8 = full value) and by how many bonuses and
 * maluses the riven has:
 *
 *   | build        | bonus weight | malus weight |
 *   | 2 bonuses    | 0.99         | –            |
 *   | 2 + 1 malus  | 1.2375       | −0.495       |
 *   | 3 bonuses    | 0.75         | –            |
 *   | 3 + 1 malus  | 0.9375       | −0.75        |
 *
 * The base values are parsed from the wiki table into `snapshot.rivenStats`;
 * the disposition multiplier is the game's own value (`omegaAttenuation`).
 */
import type { DamageType, Effect, Faction, ModData, Snapshot, WeaponData } from '../types.ts';
import { DAMAGE_TYPES, LOWER_IS_BETTER } from '../types.ts';
import { variantFamily } from '../data.ts';
import { lookup } from '../lookup.ts';

/** Exalted weapons, Stena-Zix (45.0.2), Arquebex, Corecracker: no riven slot. */
export const hasRivenSlot = (weapon: WeaponData): boolean => !weapon.exalted && weapon.hasRivenSlot !== false;

/** Riven disposition is retired: every weapon rolls at 1.20x (wiki: Riven Mods). */
export const RIVEN_DISPOSITION = 1.2;

export interface RivenSpec {
  /** Attribute ids, see RIVEN_ATTRIBUTES. Two or three bonuses. */
  stats: string[];
  /** Optional negative attribute. */
  malus?: string;
  /** 0.9 … 1.1 random roll; 1 is an average riven. */
  roll?: number;
  /** Mod rank, 0-8. Defaults to 8 (max). */
  rank?: number;
  /**
   * The values printed on the player's own riven, by attribute id (malus included): percent for
   * percentage stats (142.3 for +142.3%), the multiplier for faction stats (1.24 for x1.24), the
   * plain amount for metres and seconds. A stat given here skips the disposition/roll estimate.
   */
  values?: Record<string, number>;
  /** Drain shown on the card at its rank, and its polarity: what the riven costs in its slot. */
  drain?: number;
  polarity?: string;
}

/** A riven's drain at max rank (8) when the card's is not given: the usual cost. */
export const DEFAULT_RIVEN_DRAIN = 16;

/** The riven as a mod for capacity: its card drain, polarity and slot (no effects of its own). */
export function rivenAsMod(spec: RivenSpec): ModData {
  const drain = spec.drain !== undefined && Number.isFinite(spec.drain) ? spec.drain : DEFAULT_RIVEN_DRAIN;
  return {
    id: 'Riven', name: 'Riven', category: 'Riven Mod', classes: [], polarity: spec.polarity ?? null, rarity: 'Riven',
    baseDrain: Math.max(0, drain), maxRank: 0, description: '', effects: [], cardImage: null, partial: false,
    outOfScopeLines: [], incompatible: [], set: null, upgradeTypes: [], isAugment: false, isRiven: true, conclave: false,
  };
}

export interface RivenAttribute {
  id: string;
  /** Label exactly as the wiki table writes it. */
  label: string;
  target: string;
  element?: DamageType;
  faction?: Faction;
  /** True when the wiki value is a flat amount (metres, seconds) instead of a fraction. */
  flat?: boolean;
  /** Never rolls as the negative stat (wiki: "—" in the malus column). */
  noMalus?: boolean;
  /** A spliced stat (Riven Splicer): always positive, at most one per riven. */
  spliced?: boolean;
}

const ELEMENT_ATTRIBUTES = ['heat', 'cold', 'electricity', 'toxin'] as const;
const PHYSICAL_ATTRIBUTES = ['impact', 'puncture', 'slash'] as const;
const COMBINED_ATTRIBUTES = ['blast', 'corrosive', 'gas', 'magnetic', 'radiation', 'viral'] as const;
/** Factions whose damage bonus only exists as a spliced stat (wiki: Riven Mods, Spliced Traits). */
const SPLICED_FACTIONS = new Set<Faction>(['orokin', 'scaldra', 'techrot']);
const FACTION_ATTRIBUTES: [string, Faction][] = [
  ['corpus', 'corpus'],
  ['grineer', 'grineer'],
  ['infested', 'infested'],
  ['orokin', 'orokin'],
  ['murmur', 'murmur'],
  ['sentient', 'sentient'],
  ['scaldra', 'scaldra'],
  ['techrot', 'techrot'],
];

/** Every riven attribute the calculator understands, with the id used on the CLI. */
export const RIVEN_ATTRIBUTES: RivenAttribute[] = [
  { id: 'damage', label: 'Damage', target: 'baseDamage' },
  { id: 'multishot', label: 'Multishot', target: 'multishot' },
  { id: 'crit-chance', label: 'Critical Chance', target: 'critChance' },
  { id: 'crit-damage', label: 'Critical Damage', target: 'critDamage' },
  { id: 'status-chance', label: 'Status Chance', target: 'statusChance' },
  { id: 'status-duration', label: 'Status Duration', target: 'statusDuration' },
  { id: 'fire-rate', label: 'Fire Rate', target: 'fireRate' },
  { id: 'reload', label: 'Reload Speed', target: 'reloadSpeed' },
  { id: 'magazine', label: 'Magazine Capacity', target: 'magazine' },
  { id: 'ammo', label: 'Ammo Maximum', target: 'ammoMax' },
  { id: 'punch', label: 'Punch Through', target: 'punchThrough', flat: true, noMalus: true },
  { id: 'zoom', label: 'Zoom', target: 'zoom' },
  { id: 'recoil', label: 'Recoil', target: 'recoil' },
  { id: 'proj-speed', label: 'Projectile Speed', target: 'projectileSpeed' },
  ...ELEMENT_ATTRIBUTES.map((element) => ({
    id: element,
    label: `${element[0].toUpperCase()}${element.slice(1)} Damage`,
    target: 'element',
    element: element,
    noMalus: true,
  })),
  // Spliced stats (wiki: Riven Mods, Splicing): always positive, one per riven.
  ...COMBINED_ATTRIBUTES.map((element) => ({
    id: element,
    label: `${element[0].toUpperCase()}${element.slice(1)} Damage`,
    target: 'element',
    element: element,
    noMalus: true,
    spliced: true,
  })),
  { id: 'status-damage', label: 'Status Damage', target: 'statusDamage', noMalus: true, spliced: true },
  { id: 'weakpoint-damage', label: 'Weakpoint Damage', target: 'weakPointDamage', noMalus: true, spliced: true },
  { id: 'weakpoint-crit', label: 'Weakpoint Critical Chance', target: 'weakPointCritChance', noMalus: true, spliced: true },
  { id: 'ammo-efficiency', label: 'Ammo Efficiency', target: 'ammoEfficiency', noMalus: true, spliced: true },
  ...PHYSICAL_ATTRIBUTES.map((type) => ({
    id: type,
    label: `${type[0].toUpperCase()}${type.slice(1)} Damage`,
    target: 'element',
    element: type,
  })),
  ...FACTION_ATTRIBUTES.map(([id, faction]) => ({
    id: `faction-${id}`,
    label: `Damage vs. ${id[0].toUpperCase()}${id.slice(1)}`,
    target: 'factionDamage',
    faction,
    ...(SPLICED_FACTIONS.has(faction) ? { spliced: true } : {}),
  })),
];

export const findRivenAttribute = (id: string): RivenAttribute | undefined =>
  RIVEN_ATTRIBUTES.find((attribute) => attribute.id === id.toLowerCase())
  ?? RIVEN_ATTRIBUTES.find((attribute) => attribute.label.toLowerCase().replace(/[^a-z]/g, '') === id.toLowerCase().replace(/[^a-z]/g, ''));

/** Which column of the wiki table a weapon uses. */
export function rivenClass(weapon: WeaponData): string {
  // Shotguns are primaries in the data (category 'primary', type 'Shotgun') with their own column:
  // Multishot 119.7% against the rifle's 90%, Critical Chance 90% against 150%.
  if (weapon.type === 'Shotgun' && weapon.category === 'primary') return 'shotgun';
  switch (weapon.category) {
    case 'primary':
      return 'rifle'; // rifles, bows, snipers and launchers all share the rifle table
    case 'secondary':
      return 'pistol';
    case 'melee':
      return 'melee';
    case 'archgun':
      return 'archgun';
    default:
      return 'rifle';
  }
}

/** Least share of an attack's damage a physical type needs to roll on the weapon's rivens (wiki: "less than 25%"). */
const PHYSICAL_SHARE = 0.25;
/** The data's single-precision damage numbers put some exact quarters a hair below 0.25. */
const SHARE_ROUNDING = 1e-4;

/** Whether the damage type makes up a quarter of any attack of the weapon: arsenal stats, every fire mode, the Incarnon form. */
function hasPhysicalShare(weapon: WeaponData, type: DamageType): boolean {
  const attacks = [weapon.stats, ...weapon.modes.map((mode) => mode.stats), ...(weapon.incarnonForm ? [weapon.incarnonForm] : [])];
  return attacks.some((stats) => {
    const total = DAMAGE_TYPES.reduce((sum, each) => sum + (stats[each] ?? 0), 0);
    return total > 0 && (stats[type] ?? 0) / total >= PHYSICAL_SHARE - SHARE_ROUNDING;
  });
}

/** The physical damage stats the weapon's rivens cannot roll: under a quarter in every attack of the weapon and its variants. */
export function unrollablePhysical(snapshot: Snapshot, weapon: WeaponData): string[] {
  const family = variantFamily(weapon.name);
  const variants = [weapon, ...Object.values(snapshot.weapons).filter((other) => other.category === weapon.category && variantFamily(other.name) === family)];
  return PHYSICAL_ATTRIBUTES.filter((type) => !variants.some((variant) => hasPhysicalShare(variant, type)));
}

/**
 * The stats a riven for this weapon can roll, as positives and as the negative (docs/formulas.md section 9).
 * Only what the picker and the search enumerate: a riven the player types in is not checked against it.
 */
export function rollableStats(snapshot: Snapshot, weapon: WeaponData): { positives: RivenAttribute[]; negatives: RivenAttribute[] } {
  const riven = rivenClass(weapon);
  const table = lookup(snapshot.rivenStats, riven) ?? {};
  const unrollable = unrollablePhysical(snapshot, weapon);
  const positives = RIVEN_ATTRIBUTES.filter((attribute) => (table[attribute.label] ?? 0) > 0 && !unrollable.includes(attribute.id));
  // Melee Damage is the one stat that can be negative on guns and not on melee weapons.
  const alwaysPositive = (attribute: RivenAttribute): boolean => attribute.noMalus === true || attribute.spliced === true || (riven === 'melee' && attribute.id === 'damage');
  return { positives, negatives: positives.filter((attribute) => !alwaysPositive(attribute)) };
}

/** Bonus/malus weights by riven layout (wiki: Attribute Value Formula). */
export function rivenWeights(stats: string[], malus: string | undefined): { bonus: number; malus: number } {
  const hasMalus = Boolean(malus);
  if (stats.length >= 3) return { bonus: hasMalus ? 0.9375 : 0.75, malus: hasMalus ? -0.75 : 0 };
  return { bonus: hasMalus ? 1.2375 : 0.99, malus: hasMalus ? -0.495 : 0 };
}

/** The ends of a stat's random roll (wiki: "a range between 90% and 110% of the base value"). */
export const LARGEST_ROLL = 1.1;
export const SMALLEST_ROLL = 0.9;

/** The layout as players write it: "+2", "+2 -1", "+3" or "+3 -1". */
export const rivenLayout = ({ stats, malus }: Pick<RivenSpec, 'stats' | 'malus'>): string => `+${String(stats.length)}${malus ? ' -1' : ''}`;

/**
 * A max-rank stat as its card prints it: percent, the multiplier for faction stats, the plain amount
 * for metres and seconds. `share` is the signed layout weight times the roll. Six decimals, far below
 * what the card shows, so a value copied into a build is the value that was scored.
 */
function printedValue(table: Record<string, number>, id: string, share: number): number {
  const attribute = findRivenAttribute(id);
  const value = (attribute && lookup(table, attribute.label) ? table[attribute.label] : 0) * RIVEN_DISPOSITION * share;
  if (attribute?.faction) return Number((1 + value).toFixed(6));
  return Number((Math.abs(value) * (attribute?.flat ? 1 : 100)).toFixed(6));
}

/** The riven with every positive at its largest roll and the negative at `malusRoll`, each as its own card value. */
export function perfectRiven(snapshot: Snapshot, weapon: WeaponData, { stats, malus }: Pick<RivenSpec, 'stats' | 'malus'>, malusRoll: number): RivenSpec & { values: Record<string, number> } {
  const table = lookup(snapshot.rivenStats, rivenClass(weapon)) ?? {};
  const weights = rivenWeights(stats, malus);
  const values = Object.fromEntries(stats.map((id) => [id, printedValue(table, id, weights.bonus * LARGEST_ROLL)]));
  if (!malus) return { stats, values, rank: 8 };
  return { stats, malus, values: { ...values, [malus]: printedValue(table, malus, weights.malus * malusRoll) }, rank: 8 };
}

export interface RivenResult {
  effects: Effect[];
  /** Human-readable summary lines, e.g. "Damage +120.4%". */
  lines: string[];
  warnings: string[];
  disposition: number;
}

/** A stat as printed on the player's own card, its sign set by bonus or malus. */
function cardValue(attribute: RivenAttribute, given: number, negative: boolean): number {
  const magnitude = Math.abs(given);
  let fraction = magnitude / 100;
  // Faction cards read x1.24 (or a percentage above 3); flat stats are the plain amount.
  if (attribute.faction) fraction = magnitude < 3 ? magnitude - 1 : magnitude / 100;
  else if (attribute.flat) fraction = magnitude;
  // A faction malus card reads x0.64 (fraction -0.36): the magnitude is what the sign applies to.
  return negative ? -Math.abs(fraction) : Math.abs(fraction);
}

/** What rivenEffects needs to turn one stat into an effect. */
interface RivenStatContext {
  spec: RivenSpec;
  weapon: WeaponData;
  table: Record<string, number>;
  disposition: number;
  /** 0.9 … 1.1 */
  roll: number;
  /** (rank + 1) / 9 */
  rankScale: number;
  weights: ReturnType<typeof rivenWeights>;
  warnings: string[];
}

/** A stat's value from the class table, the disposition, its weight, the roll and the rank; null when it cannot roll. */
function rolledValue(attribute: RivenAttribute, negative: boolean, context: RivenStatContext): number | null {
  const base = lookup(context.table, attribute.label);
  if (base === undefined || base === 0) {
    context.warnings.push(`${attribute.label} is not available on ${context.weapon.type} rivens`);
    return null;
  }
  const weight = negative ? context.weights.malus : context.weights.bonus;
  if (weight === 0) return null;
  return base * context.disposition * Math.abs(weight) * context.roll * context.rankScale * (negative ? -1 : 1);
}

/** The card value when the player gave one, else the rolled estimate. */
function statValue(id: string, attribute: RivenAttribute, negative: boolean, context: RivenStatContext): number | null {
  const given = context.spec.values?.[id] ?? context.spec.values?.[attribute.id];
  return given !== undefined && Number.isFinite(given) ? cardValue(attribute, given, negative) : rolledValue(attribute, negative, context);
}

/** One riven stat as an effect, or null (with a warning) when it does not apply. */
function rivenStatEffect(id: string, negative: boolean, context: RivenStatContext): Effect | null {
  const attribute = findRivenAttribute(id);
  if (!attribute) {
    context.warnings.push(`unknown riven attribute: ${id}`);
    return null;
  }
  if (negative && attribute.noMalus) {
    context.warnings.push(`${attribute.label} cannot be a riven's negative stat; ignored`);
    return null;
  }
  let value = statValue(id, attribute, negative, context);
  if (value === null) return null;
  // The negative stat is always a drawback: less recoil is good, so a recoil malus adds recoil
  // and a recoil bonus removes it.
  if (LOWER_IS_BETTER.has(attribute.target)) value = -value;
  const amount = attribute.flat ? `${value.toFixed(1)}m` : `${(value * 100).toFixed(1)}%`;
  const raw = `${attribute.label} ${value >= 0 ? '+' : ''}${amount}`;
  return {
    target: attribute.target,
    op: 'add',
    value,
    element: attribute.element,
    faction: attribute.faction,
    raw,
    ...(attribute.flat ? { flat: true } : {}),
  };
}

/** Turns a riven spec into effects for a specific weapon. */
export function rivenEffects(snapshot: Snapshot, weapon: WeaponData, spec: RivenSpec): RivenResult {
  const warnings: string[] = [];

  // Old per-weapon dispositions in the data are ignored: the game uses 1.2 for every weapon now.
  const disposition = RIVEN_DISPOSITION;
  const roll = Math.min(1.1, Math.max(0.9, spec.roll ?? 1));
  const rank = Math.max(0, Math.min(8, spec.rank ?? 8));
  const context: RivenStatContext = {
    spec, weapon, warnings,
    table: lookup(snapshot.rivenStats, rivenClass(weapon)) ?? {},
    disposition, roll, rankScale: (rank + 1) / 9,
    weights: rivenWeights(spec.stats, spec.malus),
  };

  const stats = spec.stats.slice(0, 3);
  if (!stats.length) warnings.push('riven has no positive stats');
  if (stats.length > 3) warnings.push('rivens have at most three positive stats; extras ignored');

  const spliced = [...stats, spec.malus ?? ''].filter((id) => findRivenAttribute(id)?.spliced);
  if (spliced.length > 1) warnings.push(`a riven carries one spliced stat; this one has ${String(spliced.length)}`);
  const effects = [...stats.map((id) => rivenStatEffect(id, false, context)), ...(spec.malus ? [rivenStatEffect(spec.malus, true, context)] : [])];
  return { effects: effects.filter((effect) => effect !== null), lines: effects.flatMap((effect) => (effect ? [effect.raw] : [])), warnings, disposition };
}
