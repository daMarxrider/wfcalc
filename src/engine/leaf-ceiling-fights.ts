/**
 * One fight of a slot order's run, asked about before the build is resolved: with the numbers of the leaf ceiling (leaf-ceiling.ts),
 * a run is too slow when its fight with the fewest pulls, or its shortest one, cannot kill. damage.ts oneFightTooLong asks
 * the same of a resolved build. Proof: docs/performance_research.md, appendix C, section 22.
 */
import { pullsBy, pullsIntegral } from './dot.ts';
import type { Scalars } from './leaf-ceiling-case.ts';
import { cannotKill, creditedPulls, fewestPulls, GRID_SECONDS, killSlack, tickSecondsBy, type FightCeiling } from './run-bound.ts';

/** What is asked of a slot order. */
export interface OrderFights {
  /** The fastest trigger any build of it has. */
  firing: Scalars['firing'];
  /** The longest that trigger can stay silent between two magazines. */
  idleMost: number;
  /** The most a pull deals in a fight of at most `seconds` and at most `pulls` pulls. */
  ceilingAt: (seconds: number, pulls: number) => FightCeiling;
}

/** Whether a run of `kills` kills is proven to take more than `seconds`. */
export function fightTooLong(order: OrderFights, kills: number, seconds: number): boolean {
  return fewestPullsFight(order, kills, seconds) || shortestFight(order, seconds / kills);
}

/** The fight with the fewest pulls has at most the run's pulls over its kills, but it may last as long as the run. */
function fewestPullsFight({ firing, idleMost, ceilingAt }: OrderFights, kills: number, seconds: number): boolean {
  const { fireRate } = firing;
  const fired = pullsBy(firing, seconds);
  // A trigger that never stops fires the same in every fight of one length: the shortest fight says as much.
  if (fired >= fireRate * seconds * (1 - 1e-12) || seconds + idleMost >= GRID_SECONDS) return false;
  const slack = killSlack(seconds);
  const pulls = creditedPulls(fired, { fireRate, kills, seconds }) / kills;
  // Its Heat may tick for the whole run, not only for the mean kill.
  return fewestPulls(ceilingAt(seconds + slack, pulls + fireRate * slack).most, 1, seconds + slack) > pulls;
}

/** The shortest fight lasts at most `mean`, the run's seconds over its kills, and starts from a full magazine at best. */
function shortestFight({ firing, idleMost, ceilingAt }: OrderFights, mean: number): boolean {
  const longest = mean + killSlack(mean);
  if (longest + idleMost >= GRID_SECONDS) return false;
  const slack = killSlack(longest);
  const pulls = pullsBy(firing, longest) + firing.fireRate * slack;
  const ceiling = ceilingAt(longest, pulls + firing.fireRate * slack);
  if (fewestPulls(ceiling.most, 1, longest) > pulls) return true;
  // Only the ticks that land inside it count, each status on the layer where it weighs most.
  return cannotKill(ceiling, pulls, ({ type, ticks }) =>
    Math.min(pulls * (type === 'heat' ? longest : ticks), tickSecondsBy(type, longest, (to) => pullsIntegral(firing, to))) + pulls * slack);
}
