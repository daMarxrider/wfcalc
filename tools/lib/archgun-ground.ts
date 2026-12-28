/**
 * Archguns as they fire on the ground (#470). WFCD and DE's export give their space (Archwing) stats; the wiki's
 * Module:Weapons/data/archwing has a second row for the ground, "Imperator (Atmosphere)". Since Update 35 most of
 * them deal double damage there, reload in another time and have no long-range falloff.
 *
 * Taken from the row: damage, multishot, reload, and falloff with the explosion radius. Left as they are, with the
 * reason: crit, status and fire rate (the same in both rows, except Kuva Grattler's crit multiplier, 2.0 on the
 * ground against 2.1, which the wiki's own page contradicts: "higher critical multiplier" than the Grattler's 2.0);
 * punch through and the ammo reserve (not part of the model).
 */
import { DAMAGE_TYPES, type DamageType, type WeaponData, type WeaponMode, type WeaponStats } from '../../src/types.ts';
import { baseSum } from '../../src/engine/attacks.ts';

interface GroundAttack {
  AttackParentIndex?: number; AttackName?: string; Damage?: Record<string, number>; Multishot?: number; ShotType?: string;
  Falloff?: { StartRange?: number; EndRange?: number; Reduction?: number };
}
interface GroundRow { Reload?: number; Attacks?: Record<string, GroundAttack> }

/** Corvas' ground row says 80 / 160 damage, the Update 35 patch notes 880 / 1,760: left out until it is checked in game. */
const UNCLEAR = new Set(['Corvas']);
/** Six rockets a shot, each its own attack in the row (#222): the weapon's 6 stay on every attack. */
const KEEPS_MULTISHOT = new Set(['Arbucep']);

const damageOf = (attack: GroundAttack): Record<DamageType, number> =>
  Object.fromEntries(DAMAGE_TYPES.map((type) => [type, attack.Damage?.[type.charAt(0).toUpperCase() + type.slice(1)] ?? 0])) as Record<DamageType, number>;
const sumOf = (blocks: Record<DamageType, number>[]): Record<DamageType, number> =>
  Object.fromEntries(DAMAGE_TYPES.map((type) => [type, blocks.reduce((sum, block) => sum + block[type], 0)])) as Record<DamageType, number>;

function groundMode(mode: WeaponMode, attack: GroundAttack, reloadTime: number, keepsMultishot: boolean): WeaponMode {
  const { falloff: space, ...rest } = mode;
  const own = attack.Falloff;
  const ground = own ? { start: own.StartRange ?? 0, end: own.EndRange ?? 0, reduction: own.Reduction ?? 0 } : undefined;
  // An explosion whose row has no falloff keeps its own (Mausolon's alternate fire): it carries the radius.
  const falloff = ground ?? (mode.trigger === 'AoE' ? space : undefined);
  const stats = { ...mode.stats, ...damageOf(attack), reloadTime, ...(keepsMultishot ? {} : { multishot: attack.Multishot ?? 1 }) };
  return { ...rest, stats, ...(falloff ? { falloff } : {}) };
}

/**
 * The attacks the arsenal block stands for: one direct attack, with its explosion or without. The nearest damage wins,
 * since the block itself can mix both rows (Grattler: 225 + 310, its ground damage, with the space reload).
 */
function arsenalAttacks(weapon: WeaponData): number[] {
  const options = weapon.modes.flatMap((mode, index) => {
    const child = weapon.modes.findIndex((candidate) => candidate.parent === mode.name);
    return mode.trigger === 'AoE' ? [] : [[index], ...(child < 0 ? [] : [[index, child]])];
  });
  const distance = (option: number[]): number => DAMAGE_TYPES.reduce((sum, type) =>
    sum + Math.abs((weapon.stats[type] ?? 0) - option.reduce((damage, index) => damage + (weapon.modes[index].stats[type] ?? 0), 0)), 0);
  const closest = Math.min(...options.map(distance));
  return options.find((option) => distance(option) === closest) ?? [];
}

/** The weapon with its ground row's numbers; unchanged when the row is missing or unclear. */
export function onTheGround(weapon: WeaponData, rows: Record<string, unknown>): WeaponData {
  const row = rows[`${weapon.name} (Atmosphere)`] as GroundRow | undefined;
  if (!row || UNCLEAR.has(weapon.name)) return weapon;
  // By position: the names differ in places (Morgha: "Auto Burst Explosion", on the ground "Radial Attack").
  const attacks = Object.values(row.Attacks ?? {});
  const matches = attacks.length === weapon.modes.length && attacks.every((attack, i) => (attack.ShotType === 'AoE') === (weapon.modes[i].trigger === 'AoE'));
  if (!matches || !row.Reload) throw new Error(`${weapon.name}: the wiki's ground row does not match its attacks`);
  const reloadTime = row.Reload;
  const modes = weapon.modes.map((mode, i) => groundMode(mode, attacks[i], reloadTime, KEEPS_MULTISHOT.has(weapon.name)));
  const damage = sumOf(arsenalAttacks(weapon).map((index) => damageOf(attacks[index])));
  const stats: WeaponStats = { ...weapon.stats, ...damage, reloadTime };
  if (baseSum(stats) === 0) throw new Error(`${weapon.name}: the wiki's ground row has no damage`);
  return { ...weapon, stats, modes };
}
