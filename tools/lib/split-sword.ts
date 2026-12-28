/**
 * Dark Split-Sword (#463): the export lists it once, with a placeholder of 10 damage; the wiki module has a row per form.
 * The weapon itself is the heavy blade (wiki: "Without any stance equipped, the Dark Split-Sword is used as a Heavy Blade
 * weapon by default"); the dual swords, with their own heavy attack, wind-up and reach, are a weapon of their own.
 */
export const SPLIT_SWORD = 'Dark Split-Sword';
export const SPLIT_SWORD_DUALS = `${SPLIT_SWORD} (Dual Swords)`;

/** The melee module with the heavy blade's row under the weapon's own name too, so every lookup by name finds it. */
export function withSplitSword<T>(module: Record<string, T>): Record<string, T> {
  const heavyBlade = `${SPLIT_SWORD} (Heavy Blade)`;
  return heavyBlade in module ? { ...module, [SPLIT_SWORD]: module[heavyBlade] } : module;
}
