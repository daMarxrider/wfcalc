/**
 * Archon Shards on the Warframe (wiki: Archon_Shard, the per-colour pages and the fusion notes).
 *
 * Five slots, one bonus per shard; Tauforged shards give 1.5x. Only the bonuses that change
 * weapon damage are modelled; the rest are accepted as `other` and do nothing here.
 *
 *   Crimson  +25% Melee Critical Damage | +25% Primary Status Chance | +25% Secondary Critical
 *            Chance | +10% Ability Strength            (weapon bonuses add to the mod pools)
 *   Violet   +30% Primary Electricity, +10% more per Crimson, Azure or Violet shard equipped
 *            (itself included), combining like an innate element | +25% Melee Critical Damage,
 *            doubled while max Energy is over 500
 *   Topaz    +1% Secondary Critical Chance per kill of a Heat-affected enemy, up to 50%
 *   Emerald  Toxin status effects deal +30% | Corrosion max stacks +2 (Tauforged +3)
 *
 * Violet, Topaz and Emerald also have +10% Ability Damage on enemies with their status (ability.ts).
 */
import type { DamageType, Effect } from '../types.ts';
import { lookup } from '../lookup.ts';

export type ShardColor = 'crimson' | 'amber' | 'azure' | 'violet' | 'topaz' | 'emerald';

export interface ShardSpec {
  color: ShardColor;
  /** The chosen bonus; see SHARD_BONUSES. */
  bonus: string;
  tauforged?: boolean;
}

/** Bonuses with a weapon effect, per colour, with what each one does. */
export const SHARD_BONUSES: Record<ShardColor, Record<string, string>> = {
  crimson: {
    meleeCritDamage: '+25% Melee Critical Damage',
    primaryStatus: '+25% Primary Status Chance',
    secondaryCrit: '+25% Secondary Critical Chance',
    abilityStrength: '+10% Ability Strength',
    other: 'Ability Duration (no weapon effect)',
  },
  amber: { other: 'no weapon effect' },
  azure: { other: 'no weapon effect' },
  violet: {
    primaryElectricity: '+30% Primary Electricity, +10% per Crimson/Azure/Violet shard',
    meleeCritDamage: '+25% Melee Critical Damage, doubled over 500 max Energy',
    abilityDamage: '+10% Ability Damage on enemies with Electricity (abilities only)',
    other: 'no weapon effect',
  },
  topaz: {
    secondaryHeatKillCrit: '+1% Secondary Critical Chance per Heat kill, max 50%',
    abilityDamage: '+10% Ability Damage on enemies with Radiation (abilities only)',
    other: 'no weapon effect',
  },
  emerald: {
    toxinStatusDamage: 'Toxin status effects deal +30%',
    corrosionStacks: 'Corrosion max stacks +2',
    abilityDamage: '+10% Ability Damage on enemies with Corrosion (abilities only)',
    other: 'no weapon effect',
  },
};

export interface ShardResult {
  /** Mod-pool effects, already filtered to the weapon's class. */
  effects: Effect[];
  /** Electricity as a share of base damage, joining the elements like an innate one. */
  electricity: number;
  /** Extra damage of Toxin status ticks (Emerald). */
  toxinStatusDamage: number;
  /** Extra Corrosion stacks allowed (Emerald). */
  corrosiveStacks: number;
  /** Ability Strength points (Crimson). */
  abilityStrength: number;
  warnings: string[];
}

/** Weapon classes a shard's "Primary", "Secondary" or "Melee" wording covers. */
const CLASS_OF: Record<string, 'primary' | 'secondary' | 'melee' | null> = {
  primary: 'primary',
  secondary: 'secondary',
  melee: 'melee',
};

/** What one shard needs to apply its bonus. */
interface ShardContext {
  /** 1.5 when Tauforged. */
  k: number;
  label: string;
  tauforged: boolean;
  weaponClass: 'primary' | 'secondary' | 'melee' | null;
  /** Crimson, Azure and Violet shards, for Violet Electricity. */
  counted: number;
}

const effect = (target: string, value: number, raw: string, extra: Partial<Effect> = {}): Effect =>
  ({ target, op: 'add', value, raw, ...extra });

/** Each modelled bonus by `color:bonus`; a bonus that is not here has no weapon effect. */
const SHARD_RULES: Record<string, (result: ShardResult, shard: ShardContext) => void> = {
  'crimson:meleeCritDamage': (result, { k, label, weaponClass }) => {
    if (weaponClass === 'melee') result.effects.push(effect('critDamage', 0.25 * k, `${label}: Melee Critical Damage`));
  },
  'crimson:primaryStatus': (result, { k, label, weaponClass }) => {
    if (weaponClass === 'primary') result.effects.push(effect('statusChance', 0.25 * k, `${label}: Primary Status Chance`));
  },
  'crimson:secondaryCrit': (result, { k, label, weaponClass }) => {
    if (weaponClass === 'secondary') result.effects.push(effect('critChance', 0.25 * k, `${label}: Secondary Critical Chance`));
  },
  'crimson:abilityStrength': (result, { k }) => {
    result.abilityStrength += 10 * k;
  },
  'violet:primaryElectricity': (result, { k, weaponClass, counted }) => {
    if (weaponClass === 'primary') result.electricity += (0.3 + 0.1 * counted) * k;
  },
  'violet:meleeCritDamage': (result, { k, label, weaponClass }) => {
    if (weaponClass !== 'melee') return;
    result.effects.push(effect('critDamage', 0.25 * k, `${label}: Melee Critical Damage`));
    // Doubled while max Energy is over 500: the second half is a condition.
    result.effects.push(effect('critDamage', 0.25 * k, `${label}: doubled over 500 max Energy`, { condition: 'energyOver500' }));
  },
  'topaz:secondaryHeatKillCrit': (result, { k, label, weaponClass }) => {
    if (weaponClass !== 'secondary') return;
    result.effects.push(effect('critChance', 0.01 * k, `${label}: +${String(k)}% Secondary Critical Chance per Heat kill`, { condition: 'onHeatKill', maxStacks: 50 }));
  },
  'emerald:toxinStatusDamage': (result, { k }) => {
    result.toxinStatusDamage += 0.3 * k;
  },
  'emerald:corrosionStacks': (result, { tauforged }) => {
    result.corrosiveStacks += tauforged ? 3 : 2;
  },
};

/** Shards from their text form "crimson:primaryStatus,emerald:abilityDamage:tau"; throws on an unknown colour or bonus. */
export function shardsFromText(text: string): ShardSpec[] {
  return text.split(',').map((entry) => entry.trim()).filter(Boolean).map((entry) => {
    const [color, bonus = 'other', tau = ''] = entry.split(':').map((part) => part.trim());
    const colour = color.toLowerCase() as ShardColor;
    const known = lookup(SHARD_BONUSES, colour);
    if (!known) throw new Error(`unknown shard colour: ${color} (${Object.keys(SHARD_BONUSES).join(', ')})`);
    if (!(bonus in known)) throw new Error(`unknown ${colour} shard bonus: ${bonus} (${Object.keys(known).join(', ')})`);
    return { color: colour, bonus, tauforged: /^(tau|tauforged)$/i.test(tau) };
  });
}

/** The status an enemy needs for each colour's Ability Damage bonus. */
const ABILITY_DAMAGE_STATUS: Partial<Record<ShardColor, DamageType>> = { violet: 'electricity', topaz: 'radiation', emerald: 'corrosive' };

/**
 * Ability Damage from shards on an enemy that already had these statuses (wiki Archon_Shard: +10%,
 * Tauforged +15%; shards add up whatever their colour, the sum multiplies Ability Strength).
 */
export function shardAbilityDamage(shards: ShardSpec[] | undefined, statuses: string[]): number {
  return (shards ?? []).slice(0, 5)
    .filter((shard) => shard.bonus === 'abilityDamage' && statuses.includes(lookup(ABILITY_DAMAGE_STATUS, shard.color) ?? ''))
    .reduce((sum, shard) => sum + (shard.tauforged ? 0.15 : 0.1), 0);
}

export function shardEffects(shards: ShardSpec[] | undefined, weaponCategory: string): ShardResult {
  const result: ShardResult = { effects: [], electricity: 0, toxinStatusDamage: 0, corrosiveStacks: 0, abilityStrength: 0, warnings: [] };
  const list = shards ?? [];
  if (list.length > 5) result.warnings.push(`${String(list.length)} Archon Shards: a Warframe has 5 slots, the first 5 are used`);
  const used = list.slice(0, 5);
  const weaponClass = lookup(CLASS_OF, weaponCategory) ?? null;
  // Violet Electricity counts every Crimson, Azure and Violet shard, itself included.
  const counted = used.filter((shard) => shard.color === 'crimson' || shard.color === 'azure' || shard.color === 'violet').length;

  for (const shard of used) {
    const known = lookup(SHARD_BONUSES, shard.color);
    if (!known || !(shard.bonus in known)) {
      result.warnings.push(`unknown ${shard.color} shard bonus: ${shard.bonus}`);
      continue;
    }
    const tauforged = Boolean(shard.tauforged);
    const label = `${tauforged ? 'Tauforged ' : ''}${shard.color} shard`;
    lookup(SHARD_RULES, `${shard.color}:${shard.bonus}`)?.(result, { k: tauforged ? 1.5 : 1, label, tauforged, weaponClass, counted });
  }
  return result;
}
