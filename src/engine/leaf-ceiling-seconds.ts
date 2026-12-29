/**
 * From the ceiling of one slot order (leaf-ceiling.ts) to seconds: the fewest its run of kills can take, and the fewest it
 * takes to clear groups when it spreads damage. Proofs: docs/performance_research.md, appendix C, sections 14 and 19.
 */
import type { OrderCeiling } from './leaf-ceiling.ts';
import { groupWork } from './damage.ts';
import { atLeastTen, pullsBy, pullsIntegral } from './dot.ts';
import { creditedPulls, fewestPullsAt, GRID_SECONDS, killSlack } from './run-bound.ts';

/** damage.ts fewestRunSeconds for a ceiling: the time where the pulls a run needs meet the pulls its trigger fires, from below. */
export function fewestSeconds({ most, firing }: Pick<OrderCeiling, 'most' | 'firing'>, kills: number, limit: number): number {
  const needed = fewestPullsAt(most, kills);
  const tooLong = (seconds: number): boolean => needed(seconds) > creditedPulls(pullsBy(firing, seconds), { fireRate: firing.fireRate, kills, seconds });
  if (tooLong(limit)) return limit;
  let low = 0;
  let high = limit;
  for (let i = 0; i < 24; i++) {
    const middle = (low + high) / 2;
    if (tooLong(middle)) low = middle;
    else high = middle;
  }
  return low;
}

/** Each step of the kill lengths asked for a group: a kill between two of them counts as short as the first and as spreading as the second. */
const LENGTH_STEP = 1.05;
/** Headroom for rounding, far above it. */
const ROUNDING = 1e-9;

/** The most of a neighbour's health (1: all of it) a kill of at most `seconds` takes (damage.ts groupClear `carried`). It never falls with the seconds. */
export function mostCarried({ most, firing }: Pick<OrderCeiling, 'most' | 'firing'>): (seconds: number) => number {
  const { spread, pools: { health } } = most;
  if (!spread || health <= 0) return () => 1;
  const inFuse = pullsBy(firing, spread.fuse);
  return (seconds) => {
    // The step that kills may be booked up to `slack` past the kill (appendix B, L5).
    const slack = killSlack(seconds);
    const pulls = pullsBy(firing, seconds + slack) + firing.fireRate * slack;
    // Electricity and Gas: every tick of every pull, or the ticks that land before the kill (appendix B, L4).
    const chain = Math.min(spread.chain * pulls, spread.tick * (pullsIntegral(firing, seconds + slack) + pulls * slack));
    // Blast: the stacks of the last fuse burst, at least one pull's; every proc of the fight where they reach ten (damage.ts blendBlast).
    const fused = Math.max(1, Math.min(pulls, inFuse));
    const blast = spread.burst > 0 ? spread.burst * (fused + atLeastTen(spread.blastProcs * fused) * Math.max(0, pulls - fused)) : 0;
    return Math.min(1, ((chain + blast) / health) * (1 + ROUNDING));
  };
}

/**
 * The fewest seconds, at most `limit`, in which an order that spreads by its damage types clears `kills` groups of `targets`
 * (a whole number) enemies; 0 when nothing is proven. A kill that takes between u and v seconds clears its group in at least
 * u x the work left at mostCarried(v). That product can fall as well as rise with the length, so the lengths are walked.
 */
export function fewestGroupSeconds(one: Pick<OrderCeiling, 'most' | 'firing' | 'idleMost'>, { kills, targets, limit }: { kills: number; targets: number; limit: number }): number {
  // mostCarried does not hold for a fight that leaves the time grid (it books its last step's rate over its reloads) nor for one
  // longer than the `limit` the ceiling was built for. Such a fight counts as `cap` seconds and nothing else.
  const cap = one.idleMost === null ? 0 : Math.min(limit, GRID_SECONDS - one.idleMost);
  if (cap <= 0) return 0;
  const shortest = fewestSeconds(one, 1, cap);
  if (shortest <= 0) return 0;
  const carried = mostCarried(one);
  // A kill past the least found so far takes longer than that by itself.
  let least = cap;
  for (let from = shortest; from < least;) {
    const to = from * LENGTH_STEP;
    least = Math.min(least, from * groupWork(targets, carried(to)));
    from = to;
  }
  return Math.min(limit, kills * least * (1 - ROUNDING));
}
