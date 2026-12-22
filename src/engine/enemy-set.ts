/**
 * All-rounder searches: one build scored against several enemies at once (#139).
 *
 * A single-enemy search picks the elements, faction mods and status types that suit that one
 * unit, and can be poor everywhere else. Here each enemy's score is divided by the best score any
 * build reaches on that enemy (found first by a single-enemy brute force), so a slow-to-kill
 * target does not dominate; the build then minimises the weighted mean of those ratios, or the
 * worst one (`max`).
 *
 * For the time-to-kill objective a ratio is the build's time to kill over the best time to kill:
 * 1.25 means 25% slower than the best build on that enemy. Every objective is "higher is
 * better" inside the engine, so a ratio is best / value, and the set's score is 1 / aggregate.
 */
import { InputError } from '../errors.ts';
import { lookup } from '../lookup.ts';
import type { Snapshot } from '../types.ts';
import type { ScaledEnemy } from './enemy.ts';
import { aggregateRatio as combineRatios, NO_KILL_RATIO } from '../web/all-rounder.js';

/** How the per-enemy ratios combine: weighted mean, or the worst one (weights then only pick the set). */
export type Aggregate = 'mean' | 'max';

export const AGGREGATES: readonly Aggregate[] = ['mean', 'max'];

/**
 * The default all-rounder set: one common heavy unit per faction a player meets in mixed missions.
 * At level 200 on the Steel Path their effective health (armour counted) spans about 0.5M to 4M;
 * the normalisation by each enemy's best keeps the weaker ones from counting less.
 *
 * Update 45's Fornax Drowners and Sump Dazannah have no unit data yet: their entries are proxies
 * (tools/lib/new-factions.ts) with a sibling unit's stats and the sub-faction's assumed
 * multipliers, to be swapped for a real heavy once one is in the snapshot (#191).
 */
export const ALL_ROUNDER_ENEMIES: readonly string[] = [
  'Heavy Gunner', 'Corpus Tech', 'Ancient Healer', 'Corrupted Bombard', 'Rogue Culverin', 'Techrot Obsolyte', 'Scaldra Eradicator',
  'Fornax Drowner (proxy: Battalyst stats)', 'Sump Dazannah (proxy: Anarch Libritor stats)',
];

/** The best score any build reaches on one enemy: while ranking (fast estimate), and in the final order. */
export interface EnemyBest {
  /** With the estimate the tree walk ranks by (steady status build-up, or none). */
  ranking: number;
  /** With the shot-by-shot simulation the best few are re-ranked by; equals `ranking` without it. */
  final: number;
}

/** One enemy of the set as the request names it. */
export interface EnemyEntry {
  enemy: string;
  /** Default: the request's level. */
  level?: number;
  /** Default: the request's Steel Path setting. */
  steelPath?: boolean;
  /** Share in the mean (default 1). */
  weight?: number;
  /** The best scores on this enemy, when already known (a GPU search passes them to its exact pass). */
  best?: EnemyBest;
}

/** One enemy of the set, checked: plain data, so it can cross into a worker thread. */
export interface PlanEnemy {
  enemy: string;
  level: number;
  steelPath: boolean;
  weight: number;
  best: EnemyBest | null;
}

/** The set a plan scores against. */
export interface PlanSet {
  aggregate: Aggregate;
  enemies: PlanEnemy[];
}

/** One enemy of the set, scaled, with its weight and the best score it is measured by. */
export interface SetTarget {
  scaled: ScaledEnemy;
  weight: number;
  best: number;
}

/** Ratios to the best (1 = as good as the best build on that enemy); Infinity when the build never gets there. */
export function setRatios(values: number[], targets: readonly { best: number }[]): number[] {
  return values.map((value, i) => (value > 0 && Number.isFinite(value) ? targets[i].best / value : Infinity));
}

/** The set's aggregate ratio: weighted mean, or the worst (shared with the browser: all-rounder.js). */
export function aggregateRatio(ratios: number[], targets: readonly { weight: number }[], aggregate: Aggregate): number {
  return combineRatios(ratios, targets.map((target) => target.weight), aggregate);
}

/**
 * A build's aggregate ratio on the set. A value below `noKillBelow` (mission: room.ts) is a room without a kill: the
 * build still gets a finite ratio, behind every build that kills on each enemy.
 */
export function setRatio(values: number[], targets: readonly { best: number; weight: number }[], aggregate: Aggregate, noKillBelow = 0): number {
  const ratio = aggregateRatio(setRatios(values, targets), targets, aggregate);
  return values.some((value) => value < noKillBelow) ? ratio + NO_KILL_RATIO : ratio;
}

/**
 * A build's score on the set, higher is better: 1 / aggregate ratio, -Infinity when it fails on
 * any enemy. A set of one is the value over the best, so it ranks exactly like a single-enemy search.
 */
export function setScore(values: number[], targets: readonly SetTarget[], aggregate: Aggregate, noKillBelow = 0): number {
  const only = lookup(targets, 0);
  if (targets.length === 1 && only) return values[0] > 0 && Number.isFinite(values[0]) ? values[0] / only.best : -Infinity;
  const ratio = setRatio(values, targets, aggregate, noKillBelow);
  return Number.isFinite(ratio) ? 1 / ratio : -Infinity;
}

/** What the request says about the set: an explicit list, the all-rounder preset, or none. */
export interface SetRequest {
  enemies?: (string | EnemyEntry)[];
  allRounder?: boolean;
  weights?: number[];
  aggregate?: Aggregate;
  level?: number;
  steelPath?: boolean;
}

function checkedBest(best: EnemyBest | undefined, name: string): EnemyBest | null {
  if (!best) return null;
  if (![best.ranking, best.final].every((value) => Number.isFinite(value) && value > 0)) {
    throw new InputError(`best scores for ${name} must be positive numbers`, 'invalid_argument');
  }
  return best;
}

function checkedWeight(weight: number | undefined, name: string): number {
  if (weight === undefined) return 1;
  if (!Number.isFinite(weight) || weight <= 0) throw new InputError(`weight for ${name} must be a positive number, got ${String(weight)}`, 'invalid_argument');
  return weight;
}

/** The set the request asks for, checked against the snapshot; null for a single-enemy search. */
export function planSet(snapshot: Snapshot, request: SetRequest): PlanSet | null {
  let listed: readonly (string | EnemyEntry)[] | null = null;
  if (request.enemies?.length) listed = request.enemies;
  else if (request.allRounder) listed = ALL_ROUNDER_ENEMIES;
  if (!listed) return null;
  const aggregate = request.aggregate ?? 'mean';
  if (!AGGREGATES.includes(aggregate)) throw new InputError(`unknown aggregate: ${aggregate} (one of ${AGGREGATES.join(', ')})`, 'invalid_argument');
  if (request.weights && request.weights.length !== listed.length) {
    throw new InputError(`${String(request.weights.length)} weights for ${String(listed.length)} enemies`, 'invalid_argument');
  }
  const enemies = listed.map((entry, i): PlanEnemy => {
    const wanted: EnemyEntry = typeof entry === 'string' ? { enemy: entry } : entry;
    const found = lookup(snapshot.enemies, wanted.enemy);
    if (!found) throw new InputError(`unknown enemy: ${wanted.enemy}`, 'unknown_enemy');
    return {
      enemy: found.name,
      level: wanted.level ?? request.level ?? 150,
      steelPath: wanted.steelPath ?? Boolean(request.steelPath),
      weight: checkedWeight(wanted.weight ?? request.weights?.[i], found.name),
      best: checkedBest(wanted.best, found.name),
    };
  });
  const seen = new Set<string>();
  for (const entry of enemies) {
    const key = `${entry.enemy}|${String(entry.level)}|${String(entry.steelPath)}`;
    if (seen.has(key)) throw new InputError(`${entry.enemy} is in the set twice`, 'invalid_argument');
    seen.add(key);
  }
  return { aggregate, enemies };
}

/** "Heavy Gunner lv200 SP" */
export function enemyLabel(entry: { enemy: string; level: number; steelPath: boolean }): string {
  return `${entry.enemy} lv${String(entry.level)}${entry.steelPath ? ' SP' : ''}`;
}
