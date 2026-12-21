/** Plain string order by UTF-16 code unit, what `sort()` without a comparator does. */
export const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : Number(a > b));

/** A scored build, as far as ranking it goes. */
interface Ranked {
  score: number;
  mods: readonly { name: string }[];
}

/** Compares two name lists element by element, by code unit; a shorter list that is a prefix comes first. */
const byNames = (a: readonly string[], b: readonly string[]): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = byCodeUnit(a[i], b[i]);
    if (order) return order;
  }
  return a.length - b.length;
};

const namesOf = (build: Ranked): string[] => build.mods.map((mod) => mod.name);

/**
 * The one order of builds: higher score first, and equal scores by their sorted mod names, then by
 * slot order, so the list does not depend on the order the tree was walked in (the worker count).
 * The names are only looked at when the scores are exactly equal.
 */
export const byScore = (a: Ranked, b: Ranked): number => {
  if (a.score !== b.score) return b.score - a.score;
  const x = namesOf(a);
  const y = namesOf(b);
  return byNames([...x].sort(byCodeUnit), [...y].sort(byCodeUnit)) || byNames(x, y);
};
