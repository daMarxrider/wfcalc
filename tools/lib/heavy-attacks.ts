/**
 * Melee heavy attacks from the wiki's weapon module (#175): HeavyAttack (the total) and WindUp,
 * lower-case name keyed. Shared by build-data and the snapshot patch, so both give the same fields.
 *
 * - A 0 or missing HeavyAttack is left out: glaives (the heavy attack is the charged throw).
 * - data/weapon-overrides.json `heavyAttack` wins (Hespar, Pride, Wrath: the module has the bugged
 *   18x arsenal figure; wiki Hespar, Bugs: the real total is 1,680, 6x).
 * - Gunblades and Corufell fire a projectile on a heavy attack (wiki: Gunblade, Corufell), which
 *   the module's total does not describe: no heavyAttack, a note instead.
 * - A multiple of the normal attack unlike the class's usual one (the most common over the class
 *   in the same data) keeps its value and gets a note; exalted weapons have no class to compare.
 */
interface Entry { HeavyAttack?: unknown; WindUp?: unknown; Class?: string; Attacks?: unknown }
export interface HeavyAttack { heavyAttack?: number; windUp?: number; heavyAttackNote?: string }
type Overrides = Record<string, Record<string, unknown> | undefined>;

/** Classes and weapons whose heavy attack is a projectile, not a swing. */
const PROJECTILE_HEAVY = /^gunblade$/i;
const PROJECTILE_WEAPONS = new Set(['corufell', 'corufell prime']);

function normalTotal(entry: Entry): number {
  const attacks = (Array.isArray(entry.Attacks) ? entry.Attacks : Object.values(entry.Attacks ?? {})) as { AttackName?: string; Damage?: Record<string, number> }[];
  const normal = attacks.find((attack) => /normal attack/i.test(attack.AttackName ?? '')) ?? attacks.at(0);
  return Object.values(normal?.Damage ?? {}).reduce((sum, value) => sum + (typeof value === 'number' ? value : 0), 0);
}

/** The most common multiple per class, rounded to 0.1. */
function usualMultiples(ratios: { klass: string; ratio: number }[]): Map<string, number> {
  const counts = new Map<string, Map<number, number>>();
  for (const { klass, ratio } of ratios) {
    const perClass = counts.get(klass) ?? new Map<number, number>();
    const key = Math.round(ratio * 10) / 10;
    perClass.set(key, (perClass.get(key) ?? 0) + 1);
    counts.set(klass, perClass);
  }
  return new Map([...counts].map(([klass, perClass]) => [klass, [...perClass].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0]]));
}

/** One weapon's fields, or null without a heavy attack. */
function heavyAttackOf(name: string, entry: Entry, overrides: Overrides): HeavyAttack | null {
  const override = Number(overrides[name]?.heavyAttack);
  const heavyAttack = override > 0 ? override : Number(entry.HeavyAttack);
  if (Number.isNaN(heavyAttack) || heavyAttack <= 0) return null;
  const windUp = Number(entry.WindUp);
  const wind = windUp > 0 ? { windUp } : {};
  if (PROJECTILE_HEAVY.test(entry.Class ?? '') || PROJECTILE_WEAPONS.has(name.toLowerCase())) {
    return { ...wind, heavyAttackNote: `${name}'s heavy attack fires a projectile (wiki: Gunblade, Corufell), not modelled: the heavy attack is the normal attack x the combo multiplier` };
  }
  return { heavyAttack, ...wind };
}

export function heavyAttacksFrom(module: Record<string, Entry>, overrides: Overrides): Map<string, HeavyAttack> {
  const out = new Map<string, HeavyAttack>();
  const ratios: { entry: HeavyAttack; name: string; klass: string; ratio: number }[] = [];
  for (const [name, entry] of Object.entries(module)) {
    const heavy = heavyAttackOf(name, entry, overrides);
    if (!heavy) continue;
    out.set(name.toLowerCase(), heavy);
    const total = normalTotal(entry);
    const klass = entry.Class ?? '';
    if (heavy.heavyAttack && total > 0 && klass !== 'Exalted Weapon') ratios.push({ entry: heavy, name, klass, ratio: heavy.heavyAttack / total });
  }
  const usual = usualMultiples(ratios);
  for (const { entry, name, klass, ratio } of ratios) {
    const typical = usual.get(klass) ?? ratio;
    if (Math.abs(ratio / typical - 1) > 0.02) entry.heavyAttackNote = `${name}'s heavy attack is ${ratio.toFixed(2)}x its normal attack where a ${klass} usually has ${String(typical)}x (wiki data, unconfirmed)`;
  }
  return out;
}
