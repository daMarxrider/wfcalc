/**
 * Elemental slot orders (#143): which orders of a set of mods give different element pairings,
 * Tau included, so the brute force and the riven picker evaluate each distinct build once.
 */
import { incarnonFormOn, statsForMode, weaponElementBonus } from './build.ts';
import type { Build, BuildMod } from './build.ts';
import { BASE_ELEMENTS, ELEMENT_COMBINATIONS, PHYSICAL_TYPES, type BaseElement, type DamageType, type ModData, type PhysicalType, type Snapshot, type WeaponData, type WeaponStats } from '../types.ts';
import { lookup } from '../lookup.ts';
import { byCodeUnit } from '../sort.ts';

/** The base element a mod adds, if any: what decides its place in the elemental hierarchy. */
export function modElement(mod: ModData | undefined): BaseElement | null {
  for (const effect of mod?.effects ?? []) {
    if (effect.target === 'element' && effect.element && (BASE_ELEMENTS as readonly string[]).includes(effect.element) && effect.value > 0) {
      return effect.element as BaseElement;
    }
  }
  return null;
}

/** What a mod adds to the Tau pairing (build.ts pairTau): Tau, a physical type, or nothing. */
export type TauRole = 'tau' | PhysicalType | null;

/**
 * A physical type counts when the attack has it as base damage (`stats`): otherwise the mod adds
 * nothing of it. A mod with two (Rending Strike: Slash, then Puncture) leads with its first.
 */
export function modTauRole(mod: ModData | undefined, stats: Partial<Record<DamageType, number>>): TauRole {
  for (const effect of mod?.effects ?? []) {
    if (effect.target !== 'element' || !effect.element || effect.value <= 0) continue;
    if (effect.element === 'tau') return 'tau';
    if ((PHYSICAL_TYPES as readonly string[]).includes(effect.element) && (lookup(stats, effect.element) ?? 0) > 0) return effect.element as PhysicalType;
  }
  return null;
}

/** modTauRole of each mod on the attack the build fires, looked up once per name (the search's inner loop asks per set). */
export function tauRoles(snapshot: Snapshot, weapon: WeaponData, base: Partial<Build>): (name: string) => TauRole {
  const stats = attackStats(weapon, base);
  const roles = new Map<string, TauRole>();
  return (name) => {
    let role = roles.get(name);
    if (role === undefined) {
      role = modTauRole(snapshot.mods[name], stats);
      roles.set(name, role);
    }
    return role;
  };
}

/**
 * With a Tau mod in the set, Tau pairs with the first physical mod in slot order (build.ts
 * pairTau), so each physical type the mods add gets an order where it leads; the order's own
 * leader stays first. Without Tau or with one physical type, the orders are unchanged.
 */
function tauPairings(orders: BuildMod[][], roleOf: (name: string) => TauRole): BuildMod[][] {
  const roles = orders[0].map((mod) => roleOf(mod.name));
  const physical = [...new Set(roles.filter((role): role is PhysicalType => role !== null && role !== 'tau'))];
  if (!roles.includes('tau') || physical.length < 2) return orders;
  return orders.flatMap((order) => {
    const lead = order.map((mod) => roleOf(mod.name)).find((role) => role !== null && role !== 'tau');
    return [order, ...physical.filter((type) => type !== lead).map((type) => [
      ...order.filter((mod) => roleOf(mod.name) === type), ...order.filter((mod) => roleOf(mod.name) !== type),
    ])];
  });
}

/** The base profile of the attack the build fires: the Incarnon form's or the mode's. */
const attackStats = (weapon: WeaponData, base: Partial<Build>): WeaponStats => (incarnonFormOn(weapon, base) && weapon.incarnonForm ? weapon.incarnonForm : statsForMode(weapon, base.mode).stats);

/** Innate base elements of the profile the build fires, in the hierarchy's HCET order. */
export function innateElements(weapon: WeaponData, base: Partial<Build>): BaseElement[] {
  const stats = attackStats(weapon, base);
  const bonus = weaponElementBonus(weapon, base.elementBonus);
  return BASE_ELEMENTS.filter((element) => (lookup(stats, element) ?? 0) > 0 || bonus?.type === element);
}

/** Which damage types a hierarchy produces: the key for "these two orders are the same build". */
function pairingSignature(hierarchy: BaseElement[]): string {
  const result: string[] = [];
  for (let index = 0; index < hierarchy.length; index += 2) {
    const first = hierarchy[index];
    const second = lookup(hierarchy, index + 1);
    if (!second) { result.push(first); continue; }
    const combined = Object.entries(ELEMENT_COMBINATIONS).find(([, pair]) => pair.includes(first) && pair.includes(second));
    result.push(combined ? combined[0] : `${first}+${second}`);
  }
  result.sort(byCodeUnit);
  return result.join(',');
}

/**
 * Slot orders worth evaluating for a set of mods: one per distinct elemental pairing, times one
 * per physical type a Tau mod can pair with (`tauRoleOf`, tauPairings).
 * Non-elemental mods keep their place; elemental mods are grouped by element, in the order of
 * each permutation of the distinct elements.
 */
export function elementalOrders(mods: BuildMod[], elementOf: (name: string) => BaseElement | null, innate: BaseElement[], tauRoleOf?: (name: string) => TauRole): BuildMod[][] {
  const orders = elementPairings(mods, elementOf, innate);
  return tauRoleOf ? tauPairings(orders, tauRoleOf) : orders;
}

function elementPairings(mods: BuildMod[], elementOf: (name: string) => BaseElement | null, innate: BaseElement[]): BuildMod[][] {
  const distinct: BaseElement[] = [];
  for (const mod of mods) {
    const element = elementOf(mod.name);
    if (element && !distinct.includes(element)) distinct.push(element);
  }
  if (distinct.length < 2) return [mods];

  const orders: BuildMod[][] = [];
  const seen = new Set<string>();
  const permute = (rest: BaseElement[], chosen: BaseElement[]): void => {
    if (!rest.length) {
      const hierarchy = [...chosen, ...innate.filter((element) => !chosen.includes(element))];
      const signature = pairingSignature(hierarchy);
      if (seen.has(signature)) return;
      seen.add(signature);
      const plain = mods.filter((mod) => !elementOf(mod.name));
      const elemental = chosen.flatMap((element) => mods.filter((mod) => elementOf(mod.name) === element));
      orders.push([...elemental, ...plain]);
      return;
    }
    for (let i = 0; i < rest.length; i++) permute([...rest.slice(0, i), ...rest.slice(i + 1)], [...chosen, rest[i]]);
  };
  permute(distinct, []);
  return orders;
}
