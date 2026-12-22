/**
 * The simulated re-rank of a brute force (#230). The search ranks every combination with the fast
 * estimate of the status build-up and keeps the best few; a shot-by-shot simulation then gives the
 * final order. A build outside the simulated prefix could still simulate best, so the prefix grows
 * until it cannot: a build whose estimate is far enough below the build that must be beaten is out.
 * Scores are higher-is-better for every objective (ttk and group are ranked as their inverse, a
 * build that never kills scores -Infinity), so a ratio above 1 means the simulation did better.
 */
import type { ScoredCombination } from './bruteforce.ts';

/** The least a simulation may beat its estimate by: simulated / estimate ran 0.90 to 1.17 for ttk, kpm and dps at first; measured since: kpm up to 1.51 and the mission 0.80 to 1.49 (#282 review), which the learned margin follows. */
export const MIN_MARGIN = 1.2;

/** The margin follows the worst ratio seen, with this much on top (group runs up to 1.24 and its estimate is poor). */
export const MARGIN_HEADROOM = 1.1;

/** The shortlist is first kept this many times the first re-rank chunk, and is widened to the cap when it runs out. */
export const RERANK_KEEP_FACTOR = 4;

/**
 * The most builds ever kept. Every worker sends this many to the main thread, and simulating this
 * many takes minutes; past it the order is reported as not confirmed.
 */
export const MAX_KEPT = 12_800;

/** The margin for what has been simulated so far: at least MIN_MARGIN, and above the largest ratio seen. */
export function marginFor(ratio: number): number {
  return Math.max(MIN_MARGIN, MARGIN_HEADROOM * ratio);
}

/** Simulated / estimate on the higher-is-better score; null when it says nothing (no finite positive estimate). */
export function simulationRatio(estimate: number, simulated: number): number | null {
  if (!Number.isFinite(estimate) || estimate <= 0 || Number.isNaN(simulated)) return null;
  return Math.max(0, simulated) / estimate;
}

/** Whether a build whose estimate is at most `estimate` may still simulate better than `target`. */
export function mayBeat(estimate: number, target: number, margin: number): boolean {
  if (target === -Infinity) return true;
  return Number.isFinite(estimate) ? estimate * margin >= target : estimate === Infinity;
}

/**
 * How scores turn into the rates the margin compares. The identity, except for the mission, where a room without a kill
 * is scored far below its rate (room.ts roomRateScale).
 */
export interface RateScale {
  rate: (score: number) => number;
  /** The highest rate of any build that scores at most this. */
  most: (score: number) => number;
  /** The lowest rate that can beat this score. */
  least: (score: number) => number;
}

const same = (score: number): number => score;
export const SCORES_ARE_RATES: RateScale = { rate: same, most: same, least: same };

/**
 * The lowest estimate that may still simulate better than `target` (mayBeat on this scale); -Infinity: any.
 * `reaching` undoes the scale's `most`: the lowest score that reaches a rate.
 */
export function leastEstimate(target: number, margin: number, scale: RateScale, reaching = same): number {
  return target === -Infinity ? -Infinity : reaching(scale.least(target) / margin);
}

/** What a walk of the combinations kept: the best by estimate, and whether nothing was dropped. */
export interface Kept {
  top: ScoredCombination[];
  complete: boolean;
}

export interface Reranked {
  /** The builds simulated, best estimate first. */
  ranked: ScoredCombination[];
  /** The same builds, simulated, in the same order. */
  ordered: ScoredCombination[];
  /** False when the cap stopped the growth while a build left out might still have won. */
  proven: boolean;
  /** How many builds the final walk kept. */
  kept: number;
  /** The largest simulated / estimate ratio seen (0: none), which the margin was learned from. */
  ratio: number;
}

export interface RerankOptions {
  /** The first chunk: the builds simulated before the stopping rule is asked. */
  chunk: number;
  /** The builds that must be right: the best this many are protected, so the bound is the last of them. */
  limit: number;
  /** Walks the combinations, keeping this many by estimate. */
  walk: (keep: number) => Promise<Kept>;
  simulate: (slice: ScoredCombination[]) => Promise<ScoredCombination[]>;
  signal?: AbortSignal;
  cap?: number;
  scale?: RateScale;
}

const keyOf = (build: ScoredCombination): string => build.mods.map((mod) => mod.name).join('\n');

/** What has been simulated so far. */
interface State {
  ranked: ScoredCombination[];
  ordered: ScoredCombination[];
  seen: Set<string>;
  /** Simulated scores, best first. */
  scores: number[];
  /** The largest simulated / estimate ratio seen. */
  ratio: number;
  scale: RateScale;
}

function absorb(state: State, part: ScoredCombination[], done: ScoredCombination[]): void {
  for (const [i, build] of done.entries()) {
    state.seen.add(keyOf(part[i]));
    const r = simulationRatio(state.scale.rate(part[i].score), state.scale.rate(build.score));
    if (r !== null) state.ratio = Math.max(state.ratio, r);
    state.scores.push(build.score);
  }
  state.scores.sort((a, b) => b - a);
  state.ranked.push(...part);
  state.ordered.push(...done);
}

/** Whether a build with an estimate of at most `bound` may still enter the best `limit` simulations. */
function open(state: State, limit: number, bound: number): boolean {
  const target = state.scores.length < limit ? -Infinity : state.scores[limit - 1];
  return mayBeat(state.scale.most(bound), state.scale.least(target), marginFor(state.ratio));
}

/**
 * Simulates the best builds by estimate, a chunk at a time, until no build left out can beat the
 * `limit`-th best simulation: the next estimate (or, when the kept list ran out, the last one kept)
 * times the margin is below it. A list that runs out is widened once, by walking again with the cap as the keep.
 */
export async function simulateUntilSafe(options: RerankOptions): Promise<Reranked> {
  const { chunk, limit, walk, simulate, signal, cap = MAX_KEPT, scale = SCORES_ARE_RATES } = options;
  const size = Math.max(1, chunk);
  const state: State = { ranked: [], ordered: [], seen: new Set(), scores: [], ratio: 0, scale };
  const result = (proven: boolean, keep: number): Reranked => ({ ranked: state.ranked, ordered: state.ordered, proven, kept: keep, ratio: state.ratio });
  let keep = Math.min(cap, size * RERANK_KEEP_FACTOR);
  let kept = await walk(keep);
  for (;;) {
    signal?.throwIfAborted();
    const pending = kept.top.filter((build) => !state.seen.has(keyOf(build)));
    if (!pending.length && kept.complete) return result(true, keep);
    // The bound for everything not yet simulated: the next in line, or the last the walk kept.
    const bound = pending.length ? pending[0].score : (kept.top.at(-1)?.score ?? -Infinity);
    if (state.ranked.length >= size && !open(state, limit, bound)) return result(true, keep);
    if (pending.length) {
      const part = pending.slice(0, size);
      absorb(state, part, await simulate(part));
    } else if (keep >= cap) {
      return result(false, keep);
    } else {
      // A walk of a big tree takes minutes: one widening, straight to the cap, not a step at a time.
      keep = cap;
      kept = await walk(keep);
    }
  }
}

/** The note for a re-rank the cap cut short: the order past the simulated builds is a best guess. */
export function unprovenNote(simulated: number, kept: number): string {
  return `The order past the ${String(simulated)} builds simulated is a best guess: the margin is learned from the builds simulated so far, and more of the ${String(kept)} kept by estimate could still have simulated better, but the cap on kept builds was reached.`;
}
