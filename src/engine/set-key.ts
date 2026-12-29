/**
 * An all-rounder set's cheap bound: a proven least part of the budget (enemy-set.ts RatioBudget) a slot order spends, read
 * from the leaf ceiling of each enemy (leaf-ceiling.ts) before the build is resolved. Proof: docs/performance_research.md,
 * appendix C, section 17.
 */
import type { Build, BuildMod } from './build.ts';
import type { ScorerTarget } from './bruteforce.ts';
import type { Snapshot } from '../types.ts';
import { allowedBudget } from './enemy-set.ts';
import { makeLeafCeiling, type LeafCeiling } from './leaf-ceiling.ts';
import { secondsAllowed } from './pruning.ts';

/** The longest run a bound is asked for while there is no floor yet. fewestRunSeconds is exact to limit / 2^24: 1 ms here. */
export const LONGEST_RUN = 16384;
/** Pays for the rounding of the parts and their sum. */
const ROUNDING = 1 - 1e-12;

export interface SetKey {
  /** The budget a floor on the set's score allows. */
  allowed: (floor: number) => number;
  /** What each slot order spends at least, from the first covered enemy alone: enough to sort a block by, and one ceiling an order. */
  keys: LeafCeiling;
  /** What one slot order spends at least on each enemy (0: nothing known), for the budget that `floor` allows; null when nothing is known. */
  parts: (mods: BuildMod[], exilus: BuildMod | null, floor: number) => number[] | null;
}

/** The key of a set's search; null where its values are not runs of kills (mission, dps, one kill, no status build-up) or no enemy has a ceiling. */
export function makeSetKey(snapshot: Snapshot, weapon: string, base: Partial<Build>, target: ScorerTarget): SetKey | null {
  const { set, objective, kills = 1, attenuation } = target;
  if (!set || target.mode !== 'steady' || target.mission || set.noKillBelow > 0 || (objective !== 'ttk' && objective !== 'kpm')) return null;
  const { targets, aggregate } = set;
  const enemies = targets.map(({ scaled, best, weight }) => {
    // The share of the budget one second of the run on this enemy costs: its ratio is 1 when the run takes what its best score allows.
    const perSecond = (aggregate === 'max' ? 1 : weight) / secondsAllowed(objective, kills, best);
    const ceiling = perSecond > 0 ? makeLeafCeiling(snapshot, { weapon, base, kills, attenuation }, scaled) : null;
    return ceiling && ((orders: readonly BuildMod[][], exilus: BuildMod | null, budget: number): number[] | null =>
      ceiling(orders, exilus, Math.min(LONGEST_RUN, (budget / perSecond) * (1 + 1e-9)))?.map((seconds) => perSecond * seconds * ROUNDING) ?? null);
  });
  const keys = enemies.find((enemy) => enemy !== null);
  if (!keys) return null;
  const allowed = (floor: number): number => allowedBudget(targets, aggregate, floor);
  return {
    allowed,
    keys,
    parts: (mods, exilus, floor) => {
      if (floor <= 0) return null;
      const budget = allowed(floor);
      return enemies.map((enemy) => enemy?.([mods], exilus, budget)?.[0] ?? 0);
    },
  };
}
