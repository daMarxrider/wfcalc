/** Plain string order by UTF-16 code unit, what `sort()` without a comparator does. */
export const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : Number(a > b));
