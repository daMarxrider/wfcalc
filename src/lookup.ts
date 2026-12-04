/**
 * An entry of a record or list that may be missing. The project's records (snapshot.mods,
 * snapshot.weapons...) are typed as always holding every key, so a plain `record[key]` hides
 * the missing case; this says it, and costs nothing over the index.
 */
export const lookup = <K extends PropertyKey, T>(container: Readonly<Record<K, T>>, key: K): T | undefined => container[key];
