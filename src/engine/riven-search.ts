/**
 * "Shortlist + riven" (#367, #351 point 1 without exactness): the brute force chooses the riven
 * together with the mods.
 *
 * 1. The plain brute force runs exactly as asked (the request's own riven, shortlist and budget).
 *    Its builds stay in the race, so this search is never worse than the plain one.
 * 2. Every riven effect group the weapon can roll (riven-picker.ts: all four layouts, perfect rolls) is scored
 *    in the plain winner, in place of the mod the winner misses least (or of its own riven), with
 *    every elemental order. On an all-rounder set, on each enemy (its faction's stats count there).
 * 3. The best groups (the best negative stat per set of positives, for variety) each get a brute
 *    force with that riven fixed in one slot and the other slots free, each with an equal share of
 *    the plain one's budget. A riven with a base element runs twice: first and last in the
 *    elemental order. The best build of all runs wins.
 * 4. When that is a better build than the one the rivens were scored in, steps 2 and 3 repeat in it with the
 *    rivens that have not run yet, at most `rivenRounds` times in all.
 *
 * There are two shortlists of `rivenRuns` each. What scores best in the plain winner need not be best
 * in the build that forms around the riven, and that goes for the negative's roll too (Tigris Prime:
 * -Status Duration was best at 0.9 in the plain winner, but at 1.1 the final build killed 35% faster). So
 * the first list is +3 -1 with the negative at its largest roll, the second every layout with the
 * negative at its better roll. A riven in both runs once.
 *
 * A run only keeps and simulates builds that could still enter the best `limit` of the runs before it:
 * the re-rank's own rule (rerank.ts, #230), with its margin learned over all runs. A run that finds
 * the margin too small is repeated with the larger one.
 */
import { bruteForce, bruteForceOnce, makeScorer, scaleTarget, type BruteForceBuild, type BruteForceRequest, type BruteForceResult } from './bruteforce.ts';
import { exclusionNote, physicalNote, rivenLabel, rivenPicker, type RivenPick, type RivenPickerRequest, type RolledRiven } from './riven-picker.ts';
import { leastEstimate, marginFor, SCORES_ARE_RATES, type RateScale } from './rerank.ts';
import { missionFrom } from './mission.ts';
import { noKillBelow, roomRateScale } from './room.ts';
import { RIVEN_ATTRIBUTES, type RivenSpec } from './riven.ts';
import { objectiveScore } from './search.ts';
import { DEFAULT_KILLS } from './damage.ts';
import type { BuildMod } from './build.ts';
import { BASE_ELEMENTS, type Snapshot } from '../types.ts';
import { lookup } from '../lookup.ts';
import { byCodeUnit } from '../sort.ts';
import { InputError } from '../errors.ts';

/** Brute force runs with a fixed riven per shortlist (default; a riven with a base element counts twice). */
export const RIVEN_RUNS = 8;
/** Rounds of scoring the rivens in the best build so far and running the best of them (default). */
export const RIVEN_ROUNDS = 3;
/** The plain search's default budget (bruteforce.ts), split over the riven runs. */
const DEFAULT_BUDGET = 2_000_000;

/** A riven the search tried. */
export interface RivenRun extends RolledRiven {
  /** "+2", "+2 -1", "+3" or "+3 -1", and every stat's value as its card prints it. */
  layout: string;
  values: Record<string, number>;
  /** Where its element sits in the elemental order: 0 first, undefined last. */
  rivenSlot?: number;
  lines: string[];
  /** Rivens with the same effect on the target, and a few of them. */
  equivalent: number;
  examples: string[];
  /** The best build's objective score of this run (null: none fits, or none could enter the best builds of the runs before). */
  score: number | null;
  /** The round that chose it: 1 scores the rivens in the plain winner, each later one in the best build so far. */
  round: number;
  /** The run's own time. */
  elapsedMs: number;
}

export interface RivenSearchInfo {
  /** Effect groups pre-scored (summed over the rounds and the set's enemies), and the time that took. */
  groups: number;
  preScoreMs: number;
  /** The riven runs, round by round, each in pre-score order. */
  runs: RivenRun[];
  /** The plain brute force's time. */
  plainMs: number;
}

export type RivenBuild = BruteForceBuild & { rivenPick?: RivenCandidate };
export type RivenSearchResult = Omit<BruteForceResult, 'builds'> & { builds: RivenBuild[]; rivenSearch: RivenSearchInfo };

/** A riven of the shortlist, before its run. */
type RivenCandidate = Omit<RivenRun, 'score' | 'round' | 'elapsedMs'>;

type PickerObjective = 'ttk' | 'dps' | 'kpm' | 'group';

/** The picker has no room model: the mission objective pre-scores by kills per minute. */
const pickerObjective = (objective: string | undefined): PickerObjective => (objective === 'mission' ? 'kpm' : (objective as PickerObjective | undefined) ?? 'ttk');

/** The winner's mods as the picker takes them: the ones a riven may replace, and the rest. */
function winnerMods(build: BruteForceBuild): { mods: BuildMod[]; fixed: BuildMod[] } {
  const as = (mod: { name: string; rank: number }): BuildMod => ({ name: mod.name, rank: mod.rank });
  return {
    mods: build.mods.filter((mod) => !mod.fixed).map(as),
    fixed: [...build.mods.filter((mod) => mod.fixed).map(as), ...(build.exilus ? [as(build.exilus)] : [])],
  };
}

interface Target { enemy: string; level: number; steelPath: boolean }

/** The mod of `mods` the build misses least (steady estimate), dropped so the riven takes its slot. */
function withoutWeakest(snapshot: Snapshot, request: BruteForceRequest, target: Target, { mods, fixed, base }: { mods: BuildMod[]; fixed: BuildMod[]; base: BruteForceRequest['base'] }): BuildMod[] {
  const enemy = lookup(snapshot.enemies, target.enemy);
  if (!enemy) throw new InputError(`unknown enemy: ${target.enemy}`, 'unknown_enemy');
  const scaled = scaleTarget(snapshot, { steelPath: target.steelPath, eximus: request.eximus }, enemy, target.level);
  const scorer = makeScorer(snapshot, request.weapon, { ...(base ?? {}), riven: undefined }, { scaled, objective: pickerObjective(request.objective), attenuation: null, mode: 'steady', kills: request.kills ?? DEFAULT_KILLS });
  let best: { index: number; score: number } | null = null;
  for (const index of mods.keys()) {
    const score = scorer([...mods.filter((_, i) => i !== index), ...fixed], null);
    if (score > (best?.score ?? -Infinity)) best = { index, score };
  }
  return mods.filter((_, i) => i !== best?.index);
}

/** A riven stat id carries a base element (Heat, Cold, Electricity, Toxin). */
const hasBaseElement = (stats: string[]): boolean => stats.some((id) => {
  const element = RIVEN_ATTRIBUTES.find((attribute) => attribute.id === id)?.element;
  return element !== undefined && (BASE_ELEMENTS as readonly string[]).includes(element);
});

/** The picks of every target, merged round-robin; the best negative per set of positives that has not run yet. */
function shortlist(pickLists: RivenPick[][], runs: number, ran: Set<string>): RivenCandidate[] {
  const seen = new Set<string>();
  const chosen: RivenCandidate[] = [];
  const longest = Math.max(0, ...pickLists.map((list) => list.length));
  for (let rank = 0; rank < longest && chosen.length < runs; rank++) {
    for (const list of pickLists) {
      const pick = list.at(rank);
      if (!pick || chosen.length >= runs) continue;
      const key = [...pick.stats].sort(byCodeUnit).join(',');
      if (seen.has(key) || ran.has(runKey(pick))) continue;
      seen.add(key);
      const run = { stats: pick.stats, malus: pick.malus, layout: pick.layout, values: pick.values, lines: pick.lines, equivalent: pick.equivalent, examples: pick.examples };
      chosen.push(run);
      if (hasBaseElement(pick.stats) && chosen.length < runs) chosen.push({ ...run, rivenSlot: 0 });
    }
  }
  return chosen;
}

/** One riven at one set of values: what tells two runs apart. */
const runKey = ({ stats, values, rivenSlot }: Pick<RivenCandidate, 'stats' | 'values' | 'rivenSlot'>): string => `${stats.join(',')} ${JSON.stringify(values)} ${String(rivenSlot)}`;

/** The first list, then the rivens of the second that are not in it. */
function withoutRepeats(first: RivenCandidate[], second: RivenCandidate[]): RivenCandidate[] {
  const known = new Set(first.map(runKey));
  return [...first, ...second.filter((run) => !known.has(runKey(run)))];
}

/** The targets the pre-score runs on: the plain result's enemy, or each enemy of its set. */
function targetsOf(plain: BruteForceResult): Target[] {
  if (plain.set) return plain.set.enemies.map((entry) => ({ enemy: entry.enemy, level: entry.level, steelPath: entry.steelPath }));
  return [{ enemy: plain.enemy, level: plain.level, steelPath: plain.steelPath }];
}

/** Scores every riven group in the best build so far, on each target, and picks the rivens to run: `chosen` is the `first` list and what the second adds. */
async function shortlists(
  snapshot: Snapshot, request: BruteForceRequest,
  { plain, winner, base, runs, ran }: { plain: BruteForceResult; winner: RivenBuild; base: BruteForceRequest['base']; runs: number; ran: Set<string> },
): Promise<{ groups: number; first: RivenCandidate[]; chosen: RivenCandidate[] }> {
  const { mods, fixed } = winnerMods(winner);
  const hasRiven = Boolean(request.base?.riven ?? winner.rivenPick);
  const lists: { largest: RivenPick[]; any: RivenPick[] }[] = [];
  let groups = 0;
  for (const target of targetsOf(plain)) {
    const kept = hasRiven ? mods : withoutWeakest(snapshot, request, target, { mods, fixed, base });
    const pickerRequest: RivenPickerRequest = {
      weapon: request.weapon, mods: kept, fixed, replaceRiven: true, base: { ...base, riven: undefined },
      enemy: target.enemy, level: target.level, steelPath: target.steelPath, eximus: request.eximus,
      objective: pickerObjective(request.objective), kills: request.kills, swaps: false,
      // Four layouts and two rolls put the same positives in many rows of `picks`: more rows, so the list still fills up.
      limit: runs * 16 + 16 * ran.size, largest: runs * 4 + 4 * ran.size,
      rivenExclude: request.rivenExclude, rivenExcludeMalus: request.rivenExcludeMalus,
      workers: request.workers, snapshotPath: request.snapshotPath, signal: request.signal,
    };
    const picked = await rivenPicker(snapshot, pickerRequest);
    groups += picked.groups;
    lists.push({ largest: picked.largest ?? [], any: picked.picks });
  }
  const first = shortlist(lists.map((list) => list.largest), runs, ran);
  return { groups, first, chosen: withoutRepeats(first, shortlist(lists.map((list) => list.any), runs, ran)) };
}

/** Runs the plain brute force, then rounds of scoring the rivens in the best build so far and brute-forcing the best of them. */
export async function rivenSearch(snapshot: Snapshot, request: BruteForceRequest): Promise<RivenSearchResult> {
  const started = performance.now();
  const runs = Math.max(1, Math.floor(request.rivenRuns ?? RIVEN_RUNS));
  const { onProgress } = request;
  const rounds = Math.max(1, Math.floor(request.rivenRounds ?? RIVEN_ROUNDS));
  // Two shortlists a round at most; rivens in both, and a round that finds nothing better, make the search end earlier than announced.
  const stages = 1 + rounds * 2 * runs;
  const stage = (index: number): BruteForceRequest['onProgress'] => onProgress && ((done, total, phase) => { onProgress(index * total + done, stages * total, phase); });
  const plainRequest: BruteForceRequest = { ...request, riven: undefined, onProgress: stage(0) };
  const plain = await bruteForce(snapshot, plainRequest);
  const winner = plain.builds.at(0);
  if (!winner) return { ...plain, rivenSearch: { groups: 0, preScoreMs: 0, runs: [], plainMs: plain.elapsedMs } };

  // Everything the riven runs share with the plain winner: its attack and its arcanes.
  const base: BruteForceRequest['base'] = {
    ...(request.base ?? {}),
    ...(plain.mode === undefined ? {} : { mode: plain.mode ?? undefined }),
    ...(request.chooseArcane ? { arcanes: winner.arcanes } : {}),
  };
  const results: RunResult[] = [{ run: null, round: 0, result: plain }];
  const runOne = rivenRunner(snapshot, request, { plain, base, results, stage });
  const ran = new Set<string>();
  let groups = 0;
  let preScoreMs = 0;
  let best: RivenBuild = winner;
  for (let round = 1; round <= rounds; round++) {
    const preStarted = performance.now();
    const lists = await shortlists(snapshot, request, { plain, winner: best, base, runs, ran });
    groups += lists.groups;
    preScoreMs += performance.now() - preStarted;
    const share = Math.max(1000, Math.ceil((request.maxEvaluations ?? DEFAULT_BUDGET) / Math.max(1, lists.first.length)));
    for (const run of lists.chosen) {
      ran.add(runKey(run));
      results.push({ run, round, result: await runOne(run, share) });
    }
    // Without a better build the next round would score every riven in the same mods again.
    const [now] = ranked(plain, results);
    if (scoreOf(plain, now) <= scoreOf(plain, best)) break;
    best = now;
  }
  return merged(plain, results, { groups, preScoreMs: Math.round(preScoreMs), started, excluded: [...physicalNote(snapshot, plain.weapon), ...exclusionNote(request)] });
}

/** A brute force with one riven fixed, on the plain search's attack, arcanes and (all-rounder) per-enemy bests. */
function rivenRunner(
  snapshot: Snapshot, request: BruteForceRequest,
  { plain, base, results, stage }: { plain: BruteForceResult; base: BruteForceRequest['base']; results: RunResult[]; stage: (index: number) => BruteForceRequest['onProgress'] },
): (run: RivenCandidate, maxEvaluations: number) => Promise<BruteForceResult> {
  // An all-rounder keeps the plain search's per-enemy bests, so every run measures by the same ratios.
  const enemies = plain.set?.enemies.map((entry) => ({ enemy: entry.enemy, level: entry.level, steelPath: entry.steelPath, weight: entry.weight, best: entry.best }));
  const bar = new RunBar(request);
  return (run, maxEvaluations) => {
    const riven: RivenSpec = { stats: run.stats, malus: run.malus, values: run.values, rank: 8 };
    const runRequest: BruteForceRequest = {
      ...request, riven: undefined, bestMode: false, chooseArcane: false,
      base: { ...base, riven, rivenSlot: run.rivenSlot },
      ...(request.allCombinations || request.pool !== undefined ? {} : { maxEvaluations }),
      ...(enemies ? { enemies, weights: undefined, aggregate: plain.set?.aggregate } : {}),
      onProgress: stage(results.length),
    };
    return enemies ? bruteForce(snapshot, runRequest) : bar.run(snapshot, runRequest, results);
  };
}

/** One brute force of the search: the plain one (run null) or one with a fixed riven. */
interface RunResult { run: RivenCandidate | null; round: number; result: BruteForceResult }

/** A build's score as the search ranks it: higher is better (all-rounder: the lowest aggregate ratio). */
function scoreOf(plain: BruteForceResult, build: BruteForceBuild): number {
  return plain.set ? -(build.aggregateRatio ?? Infinity) : objectiveScore(build, plain.objective);
}

/** Every run's builds, best first. Stable: on a tie the plain build (listed first) stays ahead. */
function ranked(plain: BruteForceResult, results: RunResult[]): RivenBuild[] {
  return results
    .flatMap(({ run, result }) => result.builds.map((build): RivenBuild => (run ? { ...build, rivenPick: run } : build)))
    .sort((a, b) => scoreOf(plain, b) - scoreOf(plain, a));
}

/** A reported build on the scale of the walk's estimate (bruteforce.ts objectiveValue, up to its tie-breaks). */
function walkScore(build: BruteForceBuild, objective: BruteForceResult['objective']): number {
  if (objective === 'mission') return build.missionScore ?? -Infinity;
  if (objective === 'dps') return build.totalDps;
  if (objective === 'kpm') return build.killsPerMinute;
  const seconds = objective === 'group' ? build.groupTimeToKill : build.timeToKill;
  return seconds ? 1 / seconds : -Infinity;
}

/** The lowest mission score whose rate, taken at its most (roomRateScale), reaches this one. */
export const roomReaching = (layouts: number) => (rate: number): number => (rate <= 1 ? rate * noKillBelow(layouts) : rate);

/** The estimate a run's builds must reach to matter, raised as the runs find better builds. */
class RunBar {
  /** The largest simulated / estimate ratio of any run so far. */
  #ratio = 0;
  readonly #limit: number;
  /** Only a simulated search has a margin. */
  readonly #applies: boolean;
  readonly #scale: RateScale;
  readonly #reaching?: (rate: number) => number;

  constructor(request: BruteForceRequest) {
    this.#limit = request.limit ?? 5;
    this.#applies = request.simulate !== false;
    const mission = missionFrom(request, request.objective);
    this.#scale = mission ? roomRateScale(mission.layouts) : SCORES_ARE_RATES;
    this.#reaching = mission ? roomReaching(mission.layouts) : undefined;
  }

  /** What an estimate must reach so its simulation could still enter the best `limit` of these runs. */
  #needed(results: RunResult[]): number {
    const scores = results.flatMap(({ result }) => result.builds.map((build) => walkScore(build, result.objective))).sort((a, b) => b - a);
    return scores.length < this.#limit ? -Infinity : leastEstimate(scores[this.#limit - 1], marginFor(this.#ratio), this.#scale, this.#reaching);
  }

  async run(snapshot: Snapshot, request: BruteForceRequest, before: RunResult[]): Promise<BruteForceResult> {
    if (!this.#applies) return bruteForce(snapshot, request);
    for (;;) {
      const margin = marginFor(this.#ratio);
      const { result, ratio = 0 } = await bruteForceOnce(snapshot, { ...request, keepAbove: this.#needed(before) });
      this.#ratio = Math.max(this.#ratio, ratio);
      // A build simulated further above its estimate than the bar allowed for: one below the bar could too.
      if (marginFor(this.#ratio) <= margin) return result;
    }
  }
}

/** Every run's builds in one list, best first (all-rounder: lowest aggregate ratio). */
function merged(
  plain: BruteForceResult,
  results: RunResult[],
  { groups, preScoreMs, started, excluded }: { groups: number; preScoreMs: number; started: number; excluded: string[] },
): RivenSearchResult {
  const { objective } = plain;
  const limit = Math.max(1, plain.builds.length);
  const top = ranked(plain, results).slice(0, limit);
  const runs: RivenRun[] = results.flatMap(({ run, round, result }) => (run ? [{ ...run, round, score: result.builds.length ? scoreOf(plain, result.builds[0]) : null, elapsedMs: result.elapsedMs }] : []));
  const won = top[0]?.rivenPick;
  const wonLabel = won ? rivenLabel(won) : 'no riven (the plain search\'s build)';
  return {
    ...plain,
    builds: top,
    elapsedMs: Math.round(performance.now() - started),
    combinations: results.reduce((sum, { result }) => sum + result.combinations, 0),
    evaluated: results.reduce((sum, { result }) => sum + result.evaluated, 0),
    rivenSearch: { groups, preScoreMs, runs, plainMs: plain.elapsedMs },
    assumptions: [
      ...plain.assumptions,
      'Riven search: +2, +2 -1, +3 and +3 -1 rivens at rank 8, the positives at the best roll (1.1), the negative at its smallest (0.9) or largest (1.1); drain 16, no polarity',
      `Riven search: ${String(groups)} riven effect groups scored in the plain winner, then in each better build found (the picker's fast estimate${objective === 'mission' ? ', kills per minute for the mission objective' : ''}); ${String(runs.length)} each got a brute force with the riven fixed: the best +3 -1 with the negative at its largest roll, and the best of every layout with it at its better roll in that build`,
      ...(plain.set ? ['Riven search: each enemy\'s ratio is measured against its best build without a riven (the plain search\'s)'] : []),
      ...excluded,
    ],
    notes: [`Riven search: ${String(runs.length)} riven runs after the plain brute force; best: ${wonLabel}.`, ...plain.notes],
  };
}
