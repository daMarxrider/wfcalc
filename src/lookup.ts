/**
 * An entry of a record or list that may be missing. The project's records (snapshot.mods,
 * snapshot.weapons...) are typed as always holding every key, so a plain `record[key]` hides
 * the missing case; this says it, and costs nothing over the index.
 */
export function lookup<T>(list: readonly T[], index: number): T | undefined;
export function lookup<C extends object, K extends keyof C>(record: C, key: K): C[K] | undefined;
export function lookup(container: object, key: PropertyKey): unknown {
  return (container as Record<PropertyKey, unknown>)[key];
}
