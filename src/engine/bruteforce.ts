/**
 * Exhaustive build search.
 *
 * `search.ts` is a greedy fill plus local search: fast, and usually right, but it can stop on a
 * local optimum. This module enumerates every feasible combination of mods instead and scores
 * each one with the same engine, so the answer is the best build that exists within the
 * candidate set, not merely a good one.
 *
 * What the player decides is fixed, not searched: the mods they pin (`fixed`), and everything in
 * `base` (Warframe buffs and Ability Strength, Incarnon evolutions, arcanes, riven, debuffs).
 * The target (enemy, level, Steel Path, Eximus) is scaled once.
 *
 * Cost control, stated rather than hidden:
 *   - Combinations that exceed the mod capacity or the Forma budget, or pair incompatible mods
 *     (Serration + Amalgam Serration), are pruned as a branch, never evaluated.
 *   - Elemental order changes the result, but only through which elements pair up. Each
 *     combination is evaluated once per distinct pairing (at most 3 for four elements), not once
 *     per permutation (24).
 *   - When every candidate fits in the evaluation budget the search is fully exhaustive. When it
 *     does not, it is exhaustive over a shortlist ranked from the greedy search's best builds
 *     (also those it finds with each left-out mod forced in), and the result says so and names the mods
 *     that were left out.
 *   - Work is split across worker threads; every worker walks the same tree and evaluates its
 *     own share of the leaves, so the split needs no coordination and is deterministic.
 */
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { abortReason, poolSettings, queued, releasePool, runOnPool, summedProgress, warmExactPool, workerLimits } from './bruteforce-pool.ts';
import type { Build, BuildMod } from './build.ts';
import { COMPRESSION_NOT_AIMING, fireModeChoices, needsAiming, resolveBuild } from './build.ts';
import { DEFAULT_KILLS, fewestRunSeconds, GROUP_SIZE, hitEnemy } from './damage.ts';
import type { SimulationResult } from './simulate.ts';
import { poolsOf, scaleEnemy, type ScaledEnemy } from './enemy.ts';
import { ARCANE_SET_TRIES, arcaneCandidates, bestSetResult } from '../web/all-rounder.js';
import { EnemyOrder, enemyLabel, planSet, RatioBudget, setRatio, setRatios, setScore, type Aggregate, type EnemyBest, type EnemyEntry, type PlanEnemy, type PlanSet, type SetTarget } from './enemy-set.ts';
import type { AttenuationProfile } from './attenuation.ts';
import { DAMAGE_TARGETS, drawbackTwins, factionModsAssumption, fitMods, isDrawback, objectiveScore, pickFireMode, rankArcaneSets, search, searchableMods } from './search.ts';
import { InputError } from '../errors.ts';
import { hasRivenSlot, rivenAsMod } from './riven.ts';
import { rivenSearch } from './riven-search.ts';
import { byExactName, currentModName, loadSnapshot, modsForWeapon } from '../data.ts';
import { BASE_ELEMENTS, DAMAGE_TYPES, type BaseElement, type DamageType, type ModData, type Snapshot, type WeaponData } from '../types.ts';
import { lookup } from '../lookup.ts';
import { elementalOrders, innateElements, modElement, tauRoles } from './element-orders.ts';
import { byCodeUnit, byScore } from '../sort.ts';
import { simulateUntilSafe, unprovenNote, type Kept } from './rerank.ts';
import { isPositive } from '../numbers.ts';
import { killsFor, missionAssumption, missionFieldsOf, missionFrom, missionRow, missionScoreOf, missionSettings, noScoreReason, swingAssumption, type MissionFields, type MissionRow, type Objective } from './mission.ts';
import { noKillBelow, ROOM_SECONDS, roomRateScale, type MissionOptions } from './room.ts';
import { killsAtAnyStacks, pricedOnce, roomBelow, secondsAllowed, simulatedOnce, SharedFloor } from './pruning.ts';
import { makeFightLimit, makeLeafCeiling, type FightLimit, type LeafCeiling } from './leaf-ceiling.ts';
import { LONGEST_RUN, makeSetKey } from './set-key.ts';

/** The eight standard mod slots. */
const STANDARD_SLOTS = 8;

export type { Objective };

/** What a progress call counts, when it is not the combinations of the walk. */
export type BruteForcePhase = 'planning' | 'simulating';

export interface BruteForceRequest extends MissionFields {
  weapon: string;
  enemy?: string;
  /**
   * Optimise for several enemies at once (#139): each enemy's score is divided by the best any
   * build reaches on it, and the weighted mean (or the worst) of those ratios is minimised. Each
   * entry's level and Steel Path default to the request's. Overrides `enemy`.
   */
  enemies?: (string | EnemyEntry)[];
  /** Without `enemies`: the default all-rounder set (enemy-set.ts ALL_ROUNDER_ENEMIES). */
  allRounder?: boolean;
  /** One weight per entry of the set (default: all 1). */
  weights?: number[];
  /** `mean` (default) minimises the weighted mean of the ratios, `max` the worst one. */
  aggregate?: Aggregate;
  level?: number;
  /** Steel Path target: health and shields x2.5. `level` is the enemy's actual level. */
  steelPath?: boolean;
  eximus?: boolean;
  overguard?: number;
  attenuation?: string | AttenuationProfile | null;
  /** `ttk` minimises time to kill the target; `dps` maximises damage per second against it. */
  objective?: Objective;
  /** Kills in the run the time to kill is averaged over (default 10, see HitOptions.kills). */
  kills?: number;
  /** Mod capacity: 30, or 60 with an Orokin Catalyst. */
  capacity?: number;
  /** How many Forma the player is willing to spend; null means as many as needed. */
  maxForma?: number | null;
  /** Mods that are always equipped, optionally under-ranked. An Exilus mod goes in the Exilus slot. */
  fixed?: (string | BuildMod)[];
  /** Mods the player does not own. */
  exclude?: string[];
  /** Search faction mods (Bane, Cleanse, Expel) too. Off by default: many players do not run them. */
  factionMods?: boolean;
  /** Damage types every build must carry (blast for Blast procs, viral...): builds without them are dropped. */
  requireStatus?: string[];
  /** Everything the player decides: buffs, Ability Strength, Incarnon, arcanes, riven, debuffs. */
  base?: Partial<Build>;
  /**
   * Choose the arcanes together with the mods: every free arcane slot is filled. The quick search
   * ranks the arcane sets (search.ts rankArcaneSets) and the brute force runs once per best set.
   */
  chooseArcane?: boolean;
  /**
   * Status effects build up over the fight (simulate.ts). Every combination is ranked with a fast
   * estimate of that build-up (damage.ts steadyStatus), and the best `rerank` are simulated shot
   * by shot for the final order. Default true; false counts only the player's own stacks throughout.
   */
  simulate?: boolean;
  /** How many of the best combinations to simulate first (default: 40 x limit, at least 200). A simulated search then goes on, a chunk this size at a time, while a build left out could still enter the best `limit` (#230). */
  rerank?: number;
  /** Shortlist size: this many candidate mods (never fewer than the seed builds' mods); nothing is added past it. Omitted: the budget sizes it, and builds that beat every seed may add mods. */
  pool?: number;
  /** Sizes the first shortlist (the most candidates whose combinations fit it); mods of builds that beat every seed may then push the count past it. */
  maxEvaluations?: number;
  /** Every candidate mod, no shortlist, however many combinations that is. */
  allCombinations?: boolean;
  /**
   * "search": choose the riven with the mods (riven-search.ts, #367). The plain brute force runs
   * first; the best riven groups in its winner each get a brute force with that riven fixed.
   */
  riven?: 'search';
  /** With `riven: "search"`: at most this many rounds of scoring the rivens in the best build so far (default RIVEN_ROUNDS, 2). */
  rivenRounds?: number;
  /** With `riven: "search"`: how many brute force runs with a fixed riven per shortlist (default RIVEN_RUNS, 8). */
  rivenRuns?: number;
  /** With `riven: "search"`: stats no riven may carry as a positive, and as its negative (#351 point 5). */
  rivenExclude?: string[];
  rivenExcludeMalus?: string[];
  /** Single-enemy searches with no mode in `base`: one brute force per attack (fireModeChoices), the best kept. */
  bestMode?: boolean;
  /** Checks the exact pruning (pruning.ts): walks the tree with and without it, and fails when the kept builds differ. Twice the time and more. */
  verifyPruning?: boolean;
  /**
   * Only builds with at least this estimate (on the walk's scale: 1 / time to kill, kills per minute...) are kept
   * and simulated. For a search that already holds builds from other runs (riven-search.ts); default: all.
   */
  keepAbove?: number;
  /** How many builds to return. */
  limit?: number;
  /**
   * Worker threads of the tree walk and the pool jobs; 1 walks in the calling thread. Default: every core.
   * Workers load the snapshot from `snapshotPath` (default: the bundled one), so a snapshot built in
   * memory runs in-thread, planning included. Planning on the pool always uses pool threads (at most this many).
   */
  workers?: number;
  snapshotPath?: string;
  /**
   * Called with (combinations evaluated, combinations planned) while the search runs, and before
   * that with (greedy searches run, planned, 'planning') while the shortlist is planned (#220): 0 of 0
   * until their number is known (#300). After the walk, with (builds simulated, builds to simulate
   * so far, 'simulating'): that total grows when the re-rank goes on past its first chunk (#308).
   */
  onProgress?: (done: number, total: number, phase?: BruteForcePhase) => void;
  /** Aborting it stops the worker threads; the search then rejects with the signal's reason. */
  signal?: AbortSignal;
}

/** Everything a shard needs to walk the tree; plain data so it can cross into a worker. */
export interface BruteForcePlan {
  weapon: string;
  objective: Objective;
  /** Kills in the run the time to kill is averaged over (HitOptions.kills). */
  kills: number;
  /** The room of the `mission` objective; null for the others. */
  mission: MissionOptions | null;
  enemy: string;
  level: number;
  capacity: number;
  maxForma: number | null;
  /** Fixed mods in the standard slots. */
  fixed: BuildMod[];
  /** Fixed Exilus mod, if any: equipped, drains capacity, takes no standard slot. */
  exilus: BuildMod | null;
  /** Mods the enumeration chooses from, best-ranked first. */
  candidates: string[];
  /** Standard slots left for the candidates. */
  freeSlots: number;
  /** Upper bound on leaves (binomial), for progress and for sizing the shortlist. */
  plannedCombinations: number;
  /** True when `candidates` is every mod that could matter, so the result is exact. */
  exhaustive: boolean;
  /** Candidates that were ranked out of the shortlist. */
  leftOut: string[];
  /** Mods added to the first shortlist past the budget (0 with `pool`). */
  added: number;
  /** The mods that count is of, best-ranked first. */
  extensionMods: string[];
  /** The combination budget that sized the shortlist; null when none applied (`allCombinations`, `pool`). */
  budget: number | null;
  /** Damage types every build must carry. */
  requireStatus: DamageType[];
  base: Partial<Build>;
  simulate: boolean;
  steelPath: boolean;
  eximus: boolean;
  overguard?: number;
  attenuation?: string | AttenuationProfile | null;
  /** The enemies an all-rounder search scores against, each with its best score; null for one enemy. */
  set: PlanSet | null;
  assumptions: string[];
  notes: string[];
}

export interface ScoredCombination {
  /** Mods in slot order (fixed first, then the chosen ones in their best elemental order). */
  mods: BuildMod[];
  score: number;
}

/** Which share of the leaves a shard scores (every `shards`-th, from `shard`), how many it keeps, and its progress. */
export interface ShardOptions {
  shard?: number;
  shards?: number;
  limit?: number;
  onProgress?: (done: number) => void;
  /** The walk's shared floor (SharedFloor.buffer); without it the shard prunes by its own builds alone. */
  floor?: ArrayBufferLike;
  /** Prune (pruning.ts); default true. The kept builds are the same either way. */
  prune?: boolean;
  /** Builds with a lower estimate are not kept (BruteForceRequest.keepAbove). */
  keepAbove?: number;
  /** Sets collected before they are scored best first (runShard); 0 scores each set as the walk meets it. The kept builds are the same for any value. */
  block?: number;
}

export interface ShardResult {
  top: ScoredCombination[];
  /** Builds scored, the ones given up included. */
  evaluated: number;
  /** Of those, the builds given up part-way or never priced: proven too slow to be kept. */
  givenUp: number;
  combinations: number;
}

export interface BruteForceBuild {
  mods: { name: string; rank: number; drain: number; polarity: string | null; halvedByPolarity: boolean; fixed: boolean }[];
  exilus: { name: string; rank: number } | null;
  capacityUsed: number;
  capacity: number;
  formaNeeded: number;
  damagePerShot: number;
  burstDps: number;
  sustainedDps: number;
  /** Damage per second against this target, status damage included. */
  totalDps: number;
  timeToKill: number | null;
  shotsToKill: number | null;
  /** Kills per minute against a stream of these targets (EnemyHit.killsPerMinute). */
  killsPerMinute: number;
  /** Seconds to clear GROUP_SIZE enemies in range (only for the group objective). */
  groupTimeToKill: number | null;
  /** The `mission` objective only: the room's result (mean over its layouts) and the score the builds are ranked by (null: damages nobody). */
  mission?: MissionRow | null;
  missionScore?: number | null;
  critChance: number;
  critMultiplier: number;
  statusChance: number;
  multishot: number;
  /** Damage composition per projectile, largest first. */
  elements: { type: DamageType; share: number }[];
  /** The riven's stat lines, when the build has one. */
  riven: string[];
  /** Weapon arcanes the build was searched with. */
  arcanes: { name: string; rank?: number }[];
  /** From the fight simulation: status stacks on the target when it died, and damage by source. */
  statusAtKill: SimulationResult['atEnd'] | null;
  damageBySource: Record<string, number> | null;
  /** All-rounder searches: how the build does on each enemy of the set (the fields above are the first enemy's). */
  enemies?: BuildOnEnemy[];
  /** All-rounder searches: the weighted mean (or worst) of the per-enemy ratios the build was ranked by. */
  aggregateRatio?: number;
  warnings: string[];
}

/** One enemy of the set: the build's result there, and how it compares to the best build on that enemy. */
export interface BuildOnEnemy {
  enemy: string;
  level: number;
  steelPath: boolean;
  timeToKill: number | null;
  totalDps: number;
  killsPerMinute: number;
  groupTimeToKill: number | null;
  /** The `mission` objective only: this enemy's room. */
  mission?: MissionRow | null;
  /** Best score over this build's score: 1 is as good as the best build on this enemy, 1.25 is 25% slower. */
  ratio: number;
}

/** One enemy of an all-rounder set in the result: its scaled pools, weight and best score. */
export interface ResultEnemy extends PlanEnemy {
  health: number;
  shield: number;
  armor: number;
  best: EnemyBest;
}

export interface BruteForceResult {
  weapon: string;
  objective: Objective;
  enemy: string;
  level: number;
  steelPath: boolean;
  health: number;
  shield: number;
  armor: number;
  overguard: number;
  capacity: number;
  /** Feasible combinations visited and builds scored (one per elemental pairing). */
  combinations: number;
  evaluated: number;
  /** Of `evaluated`: builds given up part-way through their run of kills, proven too slow to be kept (pruning.ts). Varies a little with thread timing; the builds kept never do. */
  givenUp?: number;
  elapsedMs: number;
  workers: number;
  /** Where the combinations were scored, when not on the server's threads ("GPU: <adapter>"). */
  device?: string;
  exhaustive: boolean;
  candidates: string[];
  leftOut: string[];
  /** Leaves of the tree the search planned (the bound `combinations` is counted against), however far past `budget` the extension took it. */
  plannedCombinations: number;
  /** The combination budget that sized the shortlist; null when none applied (`allCombinations`, `pool`). */
  budget: number | null;
  builds: BruteForceBuild[];
  /** The `mission` objective only, with no builds although some fit: why none has a score (also in `notes`). */
  noScore?: string;
  /** All-rounder searches: the set, and how the ratios were combined. `enemy` and the pools above are its first enemy. */
  set?: { aggregate: Aggregate; enemies: ResultEnemy[] };
  /**
   * Single-enemy searches: the best scores reached, while ranking and in the final order. An
   * all-rounder search measures this enemy by them (EnemyEntry.best; the Find tab's GPU path).
   */
  best?: EnemyBest;
  /** The attack the builds fire (null: the arsenal profile); set when the search chose it (bestMode). */
  mode?: string | null;
  assumptions: string[];
  notes: string[];
}

function binomial(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let result = 1;
  for (let i = 1; i <= k; i++) result = (result * (n - k + i)) / i;
  return Math.round(result);
}

/** Leaves of the enumeration: every set of up to `slots` candidates (a full set when possible). */
function combinationBound(candidates: number, slots: number): number {
  return binomial(candidates, Math.min(slots, candidates));
}

function findMod(snapshot: Snapshot, name: string): ModData {
  const found = byExactName(snapshot.mods, name);
  if (!found) throw new InputError(`unknown mod: ${name}`, 'unknown_mod');
  return found;
}

/** What planning a brute force works from: the request read once, and what it decided so far. */
export interface PlanContext {
  snapshot: Snapshot;
  request: BruteForceRequest;
  weapon: WeaponData;
  enemy: Snapshot['enemies'][string];
  objective: Objective;
  /** The room of the `mission` objective. */
  mission: MissionOptions | null;
  level: number;
  capacity: number;
  maxForma: number | null;
  base: Partial<Build>;
  fixed: BuildMod[];
  exilus: BuildMod | null;
  /** True when the Exilus mod was chosen here, not pinned. */
  exilusPicked: boolean;
  rivenMod: ModData | null;
  freeSlots: number;
  requireStatus: DamageType[];
  /** All-rounder searches: the enemies; `enemy` and `level` are then the first one's. */
  set: PlanSet | null;
  assumptions: string[];
  notes: string[];
}

/** Damage types every build must carry, checked against the known ones. */
function requiredStatus(request: BruteForceRequest): DamageType[] {
  const requireStatus = [...new Set((request.requireStatus ?? []).map((type) => type.trim().toLowerCase()).filter(Boolean))] as DamageType[];
  const unknownStatus = requireStatus.find((type) => !(DAMAGE_TYPES as readonly string[]).includes(type));
  if (unknownStatus) throw new InputError(`unknown status type: ${unknownStatus} (one of ${DAMAGE_TYPES.join(', ')})`, 'invalid_argument');
  return requireStatus;
}

/**
 * Melee: Blood Rush and Weeping Wounds are worth nothing at 1x combo, so the same 12x
 * assumption as the greedy search applies unless the player gave a combo count.
 */
function planBase(weapon: WeaponData, request: BruteForceRequest, assumptions: string[]): Partial<Build> {
  const assumedCombo = weapon.category === 'melee' && request.base?.comboHits === undefined;
  const base: Partial<Build> = assumedCombo ? { ...(request.base ?? {}), comboHits: 220 } : { ...(request.base ?? {}) };
  if (assumedCombo) assumptions.push('Melee combo assumed at 12x (220 hits)');
  if (base.riven && !hasRivenSlot(weapon)) {
    delete base.riven;
    assumptions.push(`${weapon.name} has no riven slot; riven ignored`);
  }
  return base;
}

/** Fixed mods: resolve names, keep ranks, split off an Exilus mod. */
function fixedMods(snapshot: Snapshot, weapon: WeaponData, request: BruteForceRequest): { fixed: BuildMod[]; exilus: BuildMod | null } {
  const fitting = new Set(modsForWeapon(snapshot, weapon).map((mod) => mod.name));
  const fixed: BuildMod[] = [];
  let exilus: BuildMod | null = null;
  for (const entry of request.fixed ?? []) {
    const wanted = typeof entry === 'string' ? { name: entry } : entry;
    const mod = findMod(snapshot, wanted.name);
    if (!fitting.has(mod.name)) throw new InputError(`${mod.name} does not fit ${weapon.name}`, 'mod_does_not_fit');
    const resolved: BuildMod = { name: mod.name, rank: Math.min(wanted.rank ?? mod.maxRank, mod.maxRank) };
    if ([...fixed, ...(exilus ? [exilus] : [])].some((other) => other.name === mod.name)) {
      throw new InputError(`duplicate fixed mod: ${mod.name}`, 'duplicate_mod');
    }
    if (mod.isExilus && !exilus) exilus = resolved;
    else fixed.push(resolved);
  }
  return { fixed, exilus };
}

function fixedNamesOf(context: Pick<PlanContext, 'fixed' | 'exilus'>): Set<string> {
  return new Set([...context.fixed, ...(context.exilus ? [context.exilus] : [])].map((mod) => mod.name));
}

function checkFixedClashes(snapshot: Snapshot, fixedNames: Set<string>): void {
  for (const name of fixedNames) {
    const clash = snapshot.mods[name].incompatible.find((other) => fixedNames.has(other));
    if (clash) throw new InputError(`fixed mods ${name} and ${clash} cannot be equipped together`, 'incompatible_mods');
  }
}

/** Fit entries of the fixed mods, the given extra ones and the riven. */
function fitEntries(context: PlanContext, extra: BuildMod[]): { mod: ModData; rank: number }[] {
  const { snapshot, rivenMod } = context;
  return [
    ...[...context.fixed, ...extra].map((mod) => ({ mod: snapshot.mods[mod.name], rank: mod.rank ?? 0 })),
    ...(rivenMod ? [{ mod: rivenMod, rank: 0 }] : []),
  ];
}

function checkFixedFit(context: PlanContext): void {
  const { capacity, maxForma } = context;
  const exilusDrain = exilusCost(context.snapshot, context.weapon, context.exilus, maxForma).drain;
  const fixedFit = fitMods(fitEntries(context, []), context.weapon, capacity - exilusDrain);
  if (fixedFit.drain + exilusDrain > capacity || (maxForma !== null && fixedFit.formaNeeded > maxForma)) {
    const forma = maxForma !== null ? ` with ${String(maxForma)} Forma` : '';
    throw new InputError(`the fixed mods alone do not fit in ${String(capacity)} capacity${forma}`, 'does_not_fit');
  }
}

/** Mods that only work while aiming (Bladed Rounds) are dead weight unless the player aims: they join `excluded`. */
function aimingOnlyMods(snapshot: Snapshot, weapon: WeaponData, base: Partial<Build>, excluded: Set<string>): string[] {
  const aiming = base.stackMode !== 'none' && Boolean(base.conditions?.aiming);
  const aimingOnly: string[] = [];
  if (aiming) return aimingOnly;
  for (const mod of modsForWeapon(snapshot, weapon)) {
    const live = mod.effects.filter((effect) => DAMAGE_TARGETS.has(String(effect.target)));
    if (live.length && live.every((effect) => effect.condition?.split('+').includes('aiming')) && !base.sourceStacks?.[mod.name]) {
      excluded.add(mod.name.toLowerCase());
      aimingOnly.push(mod.name);
    }
  }
  return aimingOnly;
}

/**
 * The mods worth searching. A mod whose Primed version is also a candidate is not searched: the
 * Primed one does the same job better. Exclude the Primed one (not owned) and the plain one comes back.
 */
function searchCandidates(context: PlanContext, excluded: Set<string>, fixedNames: Set<string>): ModData[] {
  const fittingMods = searchableMods(context.snapshot, context.weapon, excluded, { factionMods: context.request.factionMods, base: context.base })
    .filter((mod) => !fixedNames.has(mod.name))
    .filter((mod) => !mod.incompatible.some((other) => fixedNames.has(other)));
  const names = new Set(fittingMods.map((mod) => mod.name));
  const all = fittingMods.filter((mod) => !names.has(`Primed ${mod.name}`));
  const outclassed = fittingMods.filter((mod) => names.has(`Primed ${mod.name}`)).map((mod) => mod.name);
  if (outclassed.length) context.assumptions.push(`Primed versions only: ${outclassed.join(', ')} not searched`);
  return all;
}

/**
 * The greedy search on one target. `model`: as the brute force scores (steady estimate when it
 * simulates, its kills); without it, plain, as the shortlist has always been seeded.
 */
export function greedyBuilds(context: PlanContext, excluded: Set<string>, target: { enemy: string; level: number; steelPath?: boolean }, mustInclude: string[], limit: number, model = true) {
  const { snapshot, request, weapon, objective, capacity, maxForma, base } = context;
  return search(snapshot, {
    weapon: weapon.name, objective, enemy: target.enemy, level: target.level, capacity, maxForma,
    exclude: [...excluded], mustInclude, eximus: request.eximus, overguard: request.overguard, steelPath: target.steelPath,
    attenuation: request.attenuation, base, limit, factionMods: request.factionMods, ...missionFieldsOf(request),
    ...(model ? { simulate: request.simulate !== false, kills: request.kills ?? DEFAULT_KILLS } : {}),
  }).builds;
}

/** An all-rounder set ranks the candidates in the company of every enemy's best greedy builds. */
function seedTargets(context: PlanContext): { enemy: string; level: number; steelPath?: boolean }[] {
  return context.set?.enemies ?? [{ enemy: context.enemy.name, level: context.level, steelPath: Boolean(context.request.steelPath) }];
}

const seedKey = (set: string[]): string => [...set].sort(byCodeUnit).join('|');

/** A greedy build's mods without the fixed ones (the riven's slot is already left free). */
function seedOf(context: PlanContext, fixedNames: Set<string>, build: { mods: { name: string }[] }): string[] {
  return build.mods.map((mod) => mod.name).filter((name) => !fixedNames.has(name)).slice(0, context.freeSlots);
}

/** Mods forced into the greedy search for the build seen as fixed (the Exilus is not one of the eight). */
function pinnedOf(context: PlanContext, fixedNames: Set<string>): string[] {
  return [...fixedNames].filter((name) => name !== context.exilus?.name);
}

/**
 * The greedy search's best builds, without the fixed mods: the company candidates are ranked in.
 * `model` false: the plain search the shortlist is ranked from; true: the search run as the brute
 * force scores, whose builds may extend the shortlist (so the brute force never loses to it).
 */
function greedySeeds(context: PlanContext, excluded: Set<string>, fixedNames: Set<string>, model: boolean): string[][] {
  const seeds = new Map<string, string[]>();
  for (const target of seedTargets(context)) {
    for (const build of greedyBuilds(context, excluded, target, pinnedOf(context, fixedNames), 3, model)) {
      const set = seedOf(context, fixedNames, build);
      seeds.set(seedKey(set), set);
    }
  }
  return [...seeds.values()];
}

/** Anchored builds that may extend the shortlist, best first (#220). */
const ANCHORED_SEEDS = 3;

/** Where planning is: `done` of `total` anchored greedy searches run. */
export interface PlanStep { done: number; total: number }

/** What the anchored searches found: from plain anchors, and (only) from drawback twin anchors. */
export interface AnchoredFound { plain: string[][]; twin: string[][] }

/**
 * The greedy search run once with each left-out mod forced in, on every target: the distinct
 * builds it finds that are not seeds already. A generator, so the caller can yield between
 * searches (each takes about a second in the simulated model).
 *
 * Mods that only pay off together (a slash build's Hunter Munitions, Critical Delay, Continuous
 * Misery) are worth little in the plain seeds' company and get ranked out (#220). A better build
 * of shortlisted mods only is found by the enumeration anyway, so only the left-out mods need an
 * anchor. A drawback twin (Heavy Caliber) is one too, forced in together with its clean mod.
 */
export function* anchoredBuilds(context: PlanContext, excluded: Set<string>, fixedNames: Set<string>, anchors: string[], seeds: string[][], twins: Map<string, string>): Generator<PlanStep, AnchoredFound> {
  const tasks = anchorTasks(context, anchors, twins);
  const entries: AnchoredEntry[] = [];
  for (const [done, task] of tasks.entries()) {
    const target = seedTargets(context)[task.target];
    for (const build of greedyBuilds(context, excluded, target, [...pinnedOf(context, fixedNames), ...task.forced], task.limit)) {
      entries.push({ twin: task.twin, set: seedOf(context, fixedNames, build) });
    }
    yield { done: done + 1, total: tasks.length };
  }
  return foldAnchored(seeds, entries);
}

/** One greedy search of the plan: on target `target`, the mods `forced` pinned in, `limit` builds, scored plain or as the brute force scores. */
export interface PlanTask { target: number; forced: string[]; limit: number; model: boolean; twin: boolean }

/** The anchored searches in the order they run: every target, each with every anchor (a drawback twin forced in with its clean mod). */
function anchorTasks(context: PlanContext, anchors: string[], twins: Map<string, string>): PlanTask[] {
  return seedTargets(context).flatMap((_, target) => anchors.map((name): PlanTask => {
    const clean = twins.get(name);
    return { target, forced: clean ? [name, clean] : [name], limit: 1, model: true, twin: clean !== undefined };
  }));
}

/** A build an anchored search found (the mods without the fixed ones), and whether it came from a twin anchor. */
interface AnchoredEntry { twin: boolean; set: string[] }

/** The distinct builds that are not seeds already, in the order found: plain anchors apart from (only) twin ones. */
function foldAnchored(seeds: string[][], entries: AnchoredEntry[]): AnchoredFound {
  const known = new Set(seeds.map(seedKey));
  const found = new Map<string, string[]>();
  const foundByTwin = new Map<string, string[]>();
  for (const { twin, set } of entries) {
    if (!known.has(seedKey(set))) (twin ? foundByTwin : found).set(seedKey(set), set);
  }
  return { plain: [...found.values()], twin: [...foundByTwin].filter(([key]) => !found.has(key)).map(([, set]) => set) };
}

type ModScorer = ReturnType<typeof makeScorer>;

/** Whether the mods fit next to the fixed ones and the riven with an Exilus drain of `drain`, within the Forma budget. */
function setFits(context: PlanContext, set: string[], drain: number): boolean {
  const { snapshot, weapon, capacity, maxForma } = context;
  const fit = fitMods(fitEntries(context, set.map((name) => ({ name, rank: snapshot.mods[name].maxRank }))), weapon, capacity - drain);
  return fit.drain <= capacity - drain && (maxForma === null || fit.formaNeeded <= maxForma);
}

/**
 * Exilus slot, when none is pinned: the Exilus mod that does most for the greedy builds (and
 * still fits) takes it, before the ranking, so set pieces in the eight slots are valued with it.
 * shortcut: picked once on the greedy builds, not searched per combination; pin one with --fixed to override.
 */
function pickExilus(context: PlanContext, seedSets: string[][], scoreOf: ModScorer, excluded: Set<string>): BuildMod | null {
  const { snapshot, weapon, maxForma, fixed } = context;
  const fitsWith = (set: string[], drain: number): boolean => setFits(context, set, drain);
  const bestWith = (candidate: BuildMod | null, above?: number): number => bestScore(scoreOf, seedSets
    .filter((set) => fitsWith(set, exilusCost(snapshot, weapon, candidate, maxForma).drain))
    .map((set) => [...fixed, ...set.map((name) => ({ name }))]), candidate, above);
  let best = bestWith(null);
  let picked: BuildMod | null = null;
  for (const mod of searchableMods(snapshot, weapon, excluded, { exilus: true, factionMods: context.request.factionMods, base: context.base })) {
    const candidate: BuildMod = { name: mod.name, rank: mod.maxRank };
    const score = bestWith(candidate, best);
    if (score > best) [best, picked] = [score, candidate];
  }
  return picked;
}

/** The best score of some builds, at least `above`: one proven below the best so far is given up, which leaves the maximum as it is. */
export function bestScore(scoreOf: ModScorer, builds: BuildMod[][], exilus: BuildMod | null, above = -Infinity): number {
  const floor: ScoreFloor = { score: above, givenUp: 0 };
  for (const mods of builds) floor.score = Math.max(floor.score, scoreOf(mods, exilus, floor));
  return floor.score;
}

/** A seed set with `name` added, or swapped into each of its slots when it is full. */
function trialsOf(set: string[], name: string, freeSlots: number): string[][] {
  return set.length < freeSlots ? [[...set, name]] : set.map((_, slot) => set.map((other, i) => (i === slot ? name : other)));
}

/** Candidates best first, each worth the best score of a greedy build with it swapped in. */
function rankInSeeds(context: PlanContext, all: ModData[], seedSets: string[][], scoreOf: ModScorer): string[] {
  return rankByValue(all.map((mod) => mod.name), rankValues(context, all, seedSets, scoreOf));
}

/** What each mod is worth in the seeds' company: the best score of a seed with it swapped in (each mod on its own, so any slice of the mods can be valued apart). */
function rankValues(context: PlanContext, mods: ModData[], seedSets: string[][], scoreOf: ModScorer): [string, number][] {
  return mods.map((mod): [string, number] => {
    const trials = seedSets.flatMap((set) => trialsOf(set, mod.name, context.freeSlots)).filter((trial) => new Set(trial).size === trial.length);
    return [mod.name, bestScore(scoreOf, trials.map((trial) => [...context.fixed, ...trial.map((name) => ({ name }))]), context.exilus)];
  });
}

/** The names best value first (a tie keeps their order). */
function rankByValue(names: string[], values: [string, number][]): string[] {
  const value = new Map(values);
  return [...names].sort((a, b) => (value.get(b) ?? -Infinity) - (value.get(a) ?? -Infinity));
}

/**
 * Every ranked mod when the full set fits the budget; otherwise the best-ranked that do, plus the
 * greedy builds' mods and the two best mods of every base element. `room` is what the budget left
 * past the seeds and the elements.
 */
function shortlist(context: PlanContext, ranked: string[], seedSets: string[][], maxEvaluations: number): { candidates: string[]; exhaustive: boolean; room: number } {
  const { request, freeSlots, snapshot } = context;
  if (request.pool === undefined && combinationBound(ranked.length, freeSlots) <= maxEvaluations) return { candidates: ranked, exhaustive: true, room: 0 };
  let size = request.pool ?? freeSlots;
  if (request.pool === undefined) {
    while (size < ranked.length && combinationBound(size + 1, freeSlots) <= maxEvaluations) size++;
  }
  size = Math.max(0, Math.min(size, ranked.length));
  const keep = new Set<string>(seedSets.flat());
  for (const element of BASE_ELEMENTS) {
    ranked.filter((name) => modElement(snapshot.mods[name]) === element).slice(0, 2).forEach((name) => keep.add(name));
  }
  const room = size - keep.size;
  for (const name of ranked) {
    if (keep.size >= size) break;
    keep.add(name);
  }
  const candidates = ranked.filter((name) => keep.has(name));
  return { candidates, exhaustive: candidates.length === ranked.length, room };
}

/**
 * The extra greedy builds that beat every plain seed, scored as the shortlist is ranked (the
 * steady estimate or plain; the set score for an all-rounder), the best few, best first. A weaker
 * build adds nothing the seeds do not already cover, so it is never admitted.
 */
export function betterAnchored(context: PlanContext, scoreOf: ModScorer, seeds: string[][], anchored: string[][]): string[][] {
  const score = (set: string[]): number => scoreOf([...context.fixed, ...set.map((name) => ({ name }))], context.exilus);
  // The bar is the best seed that fits with the Exilus mod's drain: a seed the walk cannot use
  // must not keep out an anchored build. The anchored builds themselves are not filtered: the
  // greedy search ignores the Exilus drain, and a build that misses by it still brings mods
  // (Vile Acceleration, Critical Delay) the walk can combine with others (Soma Prime, one Forma).
  const drain = exilusCost(context.snapshot, context.weapon, context.exilus, context.maxForma).drain;
  const bar = Math.max(...seeds.filter((set) => setFits(context, set, drain)).map(score));
  return anchored.map((set) => ({ set, value: score(set) }))
    .filter(({ value }) => value > bar)
    .sort((a, b) => b.value - a.value)
    .slice(0, ANCHORED_SEEDS)
    .map(({ set }) => set);
}

/**
 * The mods the extension adds: the better builds of the plain greedy and anchored searches, as
 * ever, and on top of them the better builds of the twin anchors. Twin builds are ranked apart,
 * so one can never take the place of a build the plain searches would have admitted (the
 * candidate set only grows, #229).
 */
export function extensionMods(context: PlanContext, scoreOf: ModScorer, seeds: string[][], plain: string[][], twin: string[][]): string[] {
  return [...betterAnchored(context, scoreOf, seeds, plain), ...betterAnchored(context, scoreOf, seeds, twin)].flat();
}

/** A kept drawback twin (Heavy Caliber) is only usable next to its clean mod (Serration): keep both. */
function addTwins(candidates: string[], all: ModData[]): void {
  const shortlistTwins = drawbackTwins(all);
  for (const name of [...candidates]) {
    const clean = shortlistTwins.get(name);
    if (clean && !candidates.includes(clean)) candidates.push(clean);
  }
}

function objectiveAssumption(objective: Objective, enemy: string, level: number, mission: MissionOptions | null): string {
  if (mission) return missionAssumption(enemy, level, mission);
  return {
    ttk: `Objective: kill ${enemy} at level ${String(level)} as fast as possible`,
    dps: `Objective: highest damage per second against ${enemy} at level ${String(level)}, status damage included`,
    group: `Objective: fastest clear of ${String(GROUP_SIZE)} ${enemy} at level ${String(level)} in range of each other (Electricity, Gas and Blast spread to the others)`,
    kpm: `Objective: most kills per minute of ${enemy} at level ${String(level)}, one after the other (reloads between kills count)`,
  }[objective as Exclude<Objective, 'mission'>];
}

const OBJECTIVE_NAMES: Record<Objective, string> = { ttk: 'time to kill', dps: 'damage per second', kpm: 'kills per minute', group: 'group clear time', mission: 'mission score' };

function setAssumption(objective: Objective, set: PlanSet, mission: MissionOptions | null): string {
  const equal = set.enemies.every((entry) => entry.weight === set.enemies[0].weight);
  const label = (entry: PlanEnemy): string => (equal ? enemyLabel(entry) : `${enemyLabel(entry)} (weight ${String(entry.weight)})`);
  let how = 'the weighted mean';
  if (set.aggregate === 'max') how = 'the worst';
  else if (equal) how = 'the mean';
  return `Objective: all-rounder over ${set.enemies.map(label).join(', ')}: ${how} of each enemy's best ${OBJECTIVE_NAMES[objective]} over this build's, the best coming from a single-enemy brute force per enemy${mission ? ` (${missionSettings(mission)})` : ''}`;
}

function capacityAssumption(capacity: number, maxForma: number | null): string {
  const catalyst = capacity === 60 ? ' (Orokin Catalyst)' : '';
  const forma = maxForma !== null ? `, at most ${String(maxForma)} Forma` : '';
  return `${String(capacity)} capacity${catalyst}${forma}`;
}

/** The target, and what the player fixed: mods, buffs, Incarnon, arcanes. */
function settingAssumptions(context: PlanContext, requireStatus: DamageType[]): string[] {
  const { request } = context;
  const objective = context.set ? setAssumption(context.objective, context.set, context.mission) : objectiveAssumption(context.objective, context.enemy.name, context.level, context.mission);
  const lines = [capacityAssumption(context.capacity, context.maxForma), objective];
  const swing = context.mission ? swingAssumption(resolveBuild(context.snapshot, { ...context.base, weapon: context.weapon.name, mods: [] })) : null;
  if (swing) lines.push(swing);
  if (context.set ? context.set.enemies.some((entry) => entry.steelPath) : request.steelPath) lines.push('Steel Path: target health and shields x2.5 (armour unchanged)');
  if (request.eximus) lines.push('Eximus target: raised base health/shields and Overguard');
  if (requireStatus.length) lines.push(`Every build carries ${requireStatus.join(', ')} damage`);
  lines.push(...factionModsAssumption(context.snapshot, context.weapon, request.factionMods));
  // The loadout: an Exilus picked by the search is reported with the closing lines instead.
  const { base, fixed, exilus } = context;
  const pinned = exilus && !context.exilusPicked ? [...fixed, exilus] : fixed;
  const modLabel = (mod: BuildMod): string => `${mod.name} R${String(mod.rank)}`;
  if (pinned.length) lines.push(`Fixed mods: ${pinned.map(modLabel).join(', ')}`);
  const strength = base.abilityStrength ? ` at ${String(base.abilityStrength)}% Ability Strength` : '';
  if (base.buffs?.length) lines.push(`Buffs: ${base.buffs.join(', ')}${strength}`);
  if (base.incarnon?.length) lines.push(`Incarnon: ${base.incarnon.join(', ')}`);
  if (base.arcanes?.length) lines.push(`Arcanes: ${base.arcanes.map(arcaneName).join(', ')}`);
  return lines;
}

const arcaneName = (entry: string | { name: string }): string => (typeof entry === 'string' ? entry : entry.name);

/** Notes on the shortlist and assumptions on the Exilus slot and aiming, in the order the result shows them. */
function closingLines(context: PlanContext, shortlisted: { candidates: string[]; ranked: string[]; exhaustive: boolean; maxEvaluations: number; budget: number | null; added: number }, aimingOnly: string[]): void {
  const { assumptions, notes, exilus, base } = context;
  const { candidates, ranked, exhaustive, maxEvaluations, budget } = shortlisted;
  const { added } = shortlisted;
  const count = (value: number): string => value.toLocaleString('en-US');
  const planned = combinationBound(candidates.length, context.freeSlots);
  if (!exhaustive) {
    notes.push(
      `Exhaustive over the ${String(candidates.length)} best-ranked of ${String(ranked.length)} candidate mods `
      + `(budget ${count(maxEvaluations)}); raise --max-evals or --pool to widen it.`,
    );
  }
  if (budget !== null && planned > budget) {
    const over = `${count(planned)} combinations planned against the budget of ${count(budget)}, ${count(planned - budget)} (${(planned / budget).toFixed(1)}x) over`;
    notes.push(added > 0
      ? `Shortlist extended past the budget: ${String(added)} ${added === 1 ? 'mod was' : 'mods were'} added because builds that beat every plain seed use ${added === 1 ? 'it' : 'them'}; ${over}.`
      : `The shortlist holds the seed builds' mods and the best mods of each element, which is already past the budget: ${over}.`);
  }
  if (context.exilusPicked && exilus) assumptions.push(`Exilus: ${exilus.name} R${String(exilus.rank)}, the best Exilus mod on the greedy builds; pin one with --fixed to choose`);
  else if (!exilus) notes.push('No Exilus mod adds damage here, so the Exilus slot stays empty.');
  if (aimingOnly.length) assumptions.push(`Not aiming: ${aimingOnly.join(', ')} left out`);
  if (needsAiming(base)) assumptions.push(COMPRESSION_NOT_AIMING);
}

/** A riven occupies one of the eight slots: the slots left, and the riven as a mod. */
function rivenSlot(base: Partial<Build>, fixed: BuildMod[], assumptions: string[]): { freeSlots: number; rivenMod: ModData | null } {
  const rivenSlots = base.riven ? 1 : 0;
  const freeSlots = STANDARD_SLOTS - fixed.length - rivenSlots;
  if (freeSlots < 0) throw new InputError(`too many fixed mods: ${String(fixed.length)} (+${String(rivenSlots)} riven) for ${String(STANDARD_SLOTS)} slots`, 'too_many_mods');
  const rivenMod = base.riven ? rivenAsMod(base.riven) : null;
  if (rivenMod) {
    const polarity = rivenMod.polarity ? `, ${rivenMod.polarity}` : '';
    assumptions.push(`Riven in one slot: drain ${String(rivenMod.baseDrain)}${polarity}`);
  }
  return { freeSlots, rivenMod };
}

/** The weapon and the enemy the request names (an all-rounder set's first one). */
function requestTarget(snapshot: Snapshot, request: BruteForceRequest, set: PlanSet | null): { weapon: WeaponData; enemy: Snapshot['enemies'][string] } {
  const weapon = lookup(snapshot.weapons, request.weapon);
  if (!weapon) throw new InputError(`unknown weapon: ${request.weapon}`, 'unknown_weapon');
  const enemyName = set?.enemies[0].enemy ?? request.enemy ?? 'Bombard';
  const enemy = lookup(snapshot.enemies, enemyName);
  if (!enemy) throw new InputError(`unknown enemy: ${enemyName}`, 'unknown_enemy');
  return { weapon, enemy };
}

/** The request read and checked: weapon, target, base, fixed mods and the riven's slot. */
export function planContext(snapshot: Snapshot, request: BruteForceRequest): PlanContext {
  const set = planSet(snapshot, request);
  const { weapon, enemy } = requestTarget(snapshot, request, set);
  const requireStatus = requiredStatus(request);
  const assumptions: string[] = [];
  const base = planBase(weapon, request, assumptions);
  const { fixed, exilus } = fixedMods(snapshot, weapon, request);
  checkFixedClashes(snapshot, fixedNamesOf({ fixed, exilus }));
  const { freeSlots, rivenMod } = rivenSlot(base, fixed, assumptions);
  return {
    snapshot, request, weapon, enemy, base, fixed, exilus, rivenMod, freeSlots, requireStatus, assumptions, set,
    objective: request.objective ?? 'ttk',
    mission: missionFrom(request, request.objective) ?? null,
    level: set?.enemies[0].level ?? request.level ?? 150,
    capacity: request.capacity ?? 60,
    maxForma: request.maxForma ?? null,
    exilusPicked: false,
    notes: [],
  };
}

/** What the candidates are ranked by: the walk's own score, on the target or the whole set. */
export function planningScorer(context: PlanContext): ModScorer {
  const { snapshot, request, set } = context;
  const steelPath = set?.enemies[0].steelPath ?? request.steelPath;
  const scaled = scaleTarget(snapshot, { ...request, steelPath }, context.enemy, context.level);
  return makeScorer(snapshot, context.weapon.name, context.base, {
    scaled, objective: context.objective, attenuation: request.attenuation, mode: request.simulate === false ? 'plain' : 'steady', kills: killsFor(context.objective, request.kills, DEFAULT_KILLS), mission: context.mission ?? undefined,
    set: setTargets(snapshot, { set, eximus: Boolean(request.eximus), overguard: request.overguard, mission: context.mission }, 'ranking'),
  });
}

/**
 * Validates the request and decides the candidate set.
 *
 * The shortlist (when the full set is too large) is ranked by how much each mod is worth inside
 * the greedy search's best builds: the score of each build with that mod swapped into its best
 * slot. That measures a mod in the company it would actually keep, which a mod-on-its-own score
 * does not (Vital Sense is worthless alone and essential next to Point Strike). The two best mods
 * of every base element are always kept, because the best elemental pairing is the decision a
 * greedy seed is most likely to get wrong. A cut shortlist (no `pool`) is then extended with the mods
 * of the extra greedy builds (the simulated model's, and anchoredBuilds from each left-out mod) that
 * beat every plain seed, for mods that only pay off together (#220); the budget sizes the first shortlist only.
 */
export function planBruteForce(snapshot: Snapshot, request: BruteForceRequest): BruteForcePlan {
  const steps = planSteps(snapshot, request);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * planBruteForce that stops when `request.signal` aborts and reports through `request.onProgress`
 * with the phase 'planning'. Off the main thread when worker threads can load the snapshot (see
 * planOnPool); in this thread otherwise, handing the event loop back between the greedy searches.
 */
export async function planBruteForceAsync(snapshot: Snapshot, request: BruteForceRequest): Promise<BruteForcePlan> {
  if (workersCanLoad(snapshot, request)) return planOnPool(snapshot, request);
  const steps = planSteps(snapshot, request);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    request.onProgress?.(step.value.done, step.value.total, 'planning');
    await new Promise((resolve) => setTimeout(resolve, 5));
    request.signal?.throwIfAborted();
  }
}

/** What planning reads from the request, decided once: the context, what the player excluded, every candidate, the ranking score. */
interface PlanSetup {
  context: PlanContext;
  fixedNames: Set<string>;
  excluded: Set<string>;
  aimingOnly: string[];
  all: ModData[];
  scoreOf: ModScorer;
  maxEvaluations: number;
}

function planSetup(snapshot: Snapshot, request: BruteForceRequest): PlanSetup {
  const maxEvaluations = request.allCombinations ? Infinity : request.maxEvaluations ?? 2_000_000;
  const context = planContext(snapshot, request);
  const fixedNames = fixedNamesOf(context);
  checkFixedFit(context);
  const excluded = new Set((request.exclude ?? []).map((name) => currentModName(name).toLowerCase()));
  const aimingOnly = aimingOnlyMods(snapshot, context.weapon, context.base, excluded);
  const all = searchCandidates(context, excluded, fixedNames);
  return { context, fixedNames, excluded, aimingOnly, all, scoreOf: planningScorer(context), maxEvaluations };
}

/** The Exilus mod of the build: the pinned one, or the pick on the greedy builds. */
interface PlanExilus { exilus: BuildMod | null; exilusPicked: boolean }

function planExilus(setup: PlanSetup, seedSets: string[][]): PlanExilus {
  const { context, excluded, scoreOf } = setup;
  if (!context.exilus) {
    context.exilus = pickExilus(context, seedSets, scoreOf, excluded);
    context.exilusPicked = context.exilus !== null;
  }
  return { exilus: context.exilus, exilusPicked: context.exilusPicked };
}

/** The Exilus pick, the candidates ranked in the seeds' company and the first shortlist. */
interface PlanHead extends PlanExilus { ranked: string[]; first: { candidates: string[]; exhaustive: boolean; room: number } }

/** Rank the candidates in the company of the greedy search's best builds. */
function planHead(setup: PlanSetup, seedSets: string[][]): PlanHead {
  const { context, all, scoreOf, maxEvaluations } = setup;
  const picked = planExilus(setup, seedSets);
  const ranked = rankInSeeds(context, all, seedSets, scoreOf);
  return { ...picked, ranked, first: shortlist(context, ranked, seedSets, maxEvaluations) };
}

/** The left-out mods that anchor an extension of a cut shortlist (none past an explicit pool or with no room), and the drawback twins. */
function extensionAnchors(setup: PlanSetup, head: PlanHead): { twins: Map<string, string>; anchors: string[] } | null {
  const { context, all } = setup;
  if (head.first.exhaustive || context.request.pool !== undefined) return null;
  const twins = drawbackTwins(all);
  // A twin needs two of the slots (itself and its clean mod).
  const anchors = head.first.room > 0 ? head.ranked.filter((name) => !head.first.candidates.includes(name) && (!twins.has(name) || context.freeSlots >= 2)) : [];
  return { twins, anchors };
}

/** The shortlist extended by the better builds the extra and anchored searches found (#220, #229). */
function extended(setup: PlanSetup, head: PlanHead, seedSets: string[][], extra: string[][], twinBuilds: string[][]): { candidates: string[]; exhaustive: boolean } {
  const keep = new Set([...head.first.candidates, ...extensionMods(setup.context, setup.scoreOf, seedSets, extra, twinBuilds)]);
  const candidates = head.ranked.filter((name) => keep.has(name));
  return { candidates, exhaustive: candidates.length === head.ranked.length };
}

/** The plan from the shortlist the search ended with. */
function finishPlan(setup: PlanSetup, head: PlanHead, shortlisted: { candidates: string[]; exhaustive: boolean }): BruteForcePlan {
  const { context, all, aimingOnly, maxEvaluations } = setup;
  const { weapon, objective, base, requireStatus, request } = context;
  const { ranked } = head;
  const { exhaustive } = shortlisted;
  const { candidates } = shortlisted;
  // The first shortlist with its drawback twins, to count what the extension adds past it.
  const withTwins = [...head.first.candidates];
  addTwins(withTwins, all);
  addTwins(candidates, all);
  const extensionMods = candidates.filter((name) => !withTwins.includes(name));
  const added = extensionMods.length;
  const leftOut = ranked.filter((name) => !candidates.includes(name));

  context.assumptions.push(...settingAssumptions(context, requireStatus));
  const budget = request.allCombinations || request.pool !== undefined ? null : maxEvaluations;
  closingLines(context, { candidates, ranked, exhaustive, maxEvaluations, budget, added }, aimingOnly);

  return {
    weapon: weapon.name,
    objective,
    enemy: context.enemy.name,
    level: context.level,
    capacity: context.capacity,
    maxForma: context.maxForma,
    fixed: context.fixed,
    exilus: context.exilus,
    candidates,
    freeSlots: context.freeSlots,
    plannedCombinations: combinationBound(candidates.length, context.freeSlots),
    exhaustive,
    leftOut,
    added,
    extensionMods,
    budget,
    requireStatus,
    base,
    simulate: request.simulate !== false,
    kills: killsFor(objective, request.kills, DEFAULT_KILLS),
    mission: context.mission,
    steelPath: Boolean(context.set?.enemies[0].steelPath ?? request.steelPath),
    eximus: Boolean(request.eximus),
    overguard: request.overguard,
    attenuation: request.attenuation,
    set: context.set,
    assumptions: context.assumptions,
    notes: context.notes,
  };
}

export function* planSteps(snapshot: Snapshot, request: BruteForceRequest): Generator<PlanStep, BruteForcePlan> {
  const setup = planSetup(snapshot, request);
  const { context, excluded, fixedNames } = setup;
  const seedSets = greedySeeds(context, excluded, fixedNames, false);
  const head = planHead(setup, seedSets);
  let shortlisted = { candidates: head.first.candidates, exhaustive: head.first.exhaustive };
  // A cut shortlist is extended, never changed (#220), so it holds every mod it held before and
  // the result can only get better. It gets the mods of the builds that beat every plain seed:
  // the greedy search's run as the brute force scores (the simulated model ranks differently from
  // the plain one) and, with room past the seeds (when the seeds fill the shortlist there is no
  // anchor), the greedy search's run from each left-out mod. The extension can push the combinations
  // past the budget. An explicit `pool` skips it. The Exilus stays the plain seeds' pick, as in the
  // GPU plan, which is never cut.
  const extension = extensionAnchors(setup, head);
  if (extension) {
    const { twins, anchors } = extension;
    const total = seedTargets(context).length * anchors.length;
    let extra: string[][] = [];
    if (context.request.simulate !== false) {
      yield { done: 0, total };
      extra = greedySeeds(context, excluded, fixedNames, true);
      yield { done: 0, total };
    }
    let twinBuilds: string[][] = [];
    if (anchors.length) {
      const anchored = yield* anchoredBuilds(context, excluded, fixedNames, anchors, seedSets, twins);
      extra.push(...anchored.plain);
      twinBuilds = anchored.twin;
    }
    shortlisted = extended(setup, head, seedSets, extra, twinBuilds);
  }
  return finishPlan(setup, head, shortlisted);
}

/** Jobs of the planning on the warm pool (see runPlanJob). */
export type PlanJob = { kind: 'plan-search'; request: BruteForceRequest; tasks: PlanTask[] }
  | { kind: 'plan-exilus'; request: BruteForceRequest; seedSets: string[][] }
  | { kind: 'plan-rank'; request: BruteForceRequest; seedSets: string[][]; exilus: BuildMod | null; mods: string[] };

/** The request as a worker takes it: no callbacks, no signal. */
const wireRequest = (request: BruteForceRequest): BruteForceRequest => ({ ...request, onProgress: undefined, signal: undefined });

/**
 * One pool job of the planning, run in a worker: greedy searches (the builds' mods of each, in task
 * order; `onProgress` gets the number finished), the Exilus pick, or the value of some mods.
 */
export function runPlanJob(snapshot: Snapshot, job: PlanJob, onProgress?: (done: number) => void): string[][][] | PlanExilus | [string, number][] {
  if (job.kind === 'plan-exilus') return planExilus(planSetup(snapshot, job.request), job.seedSets);
  if (job.kind === 'plan-rank') {
    const { context, all, scoreOf } = planSetup(snapshot, job.request);
    // The Exilus was picked (or pinned) before the ranking, and the ranking is scored with it.
    context.exilus = job.exilus;
    const wanted = new Set(job.mods);
    return rankValues(context, all.filter((mod) => wanted.has(mod.name)), job.seedSets, scoreOf);
  }
  const { context, fixedNames, excluded } = planSetup(snapshot, job.request);
  const targets = seedTargets(context);
  return job.tasks.map((task, i) => {
    const builds = greedyBuilds(context, excluded, targets[task.target], [...pinnedOf(context, fixedNames), ...task.forced], task.limit, task.model);
    onProgress?.(i + 1);
    return builds.map((build) => seedOf(context, fixedNames, build));
  });
}

/** Fewest mods worth a thread of their own when the ranking is split. */
const RANK_SLICE = 16;

/** `items` in `parts` runs of consecutive items, the sizes differing by one at most. */
function splitEvenly<T>(items: T[], parts: number): T[][] {
  const count = Math.max(1, Math.min(parts, items.length));
  return Array.from({ length: count }, (_, i) => items.slice(Math.floor((i * items.length) / count), Math.floor(((i + 1) * items.length) / count)));
}

/** The distinct sets by their mods, in the order first seen (a later one with the same mods replaces the earlier). */
const distinctSets = (sets: string[][]): string[][] => [...new Map(sets.map((set) => [seedKey(set), set] as const)).values()];

/**
 * planSteps with every greedy search on the warm pool, the independent ones side by side (the
 * left-out mods' anchored searches, each target's seeds), so the event loop stays free and Stop
 * ends the threads at once. The searches' results are folded in the order planSteps runs them,
 * so the plan is exactly the one planSteps returns.
 *
 * Progress: 0 of 0 while the seeds are searched and the mods ranked (how many searches follow is
 * not known yet), then each finished search of the extension.
 */
async function planOnPool(snapshot: Snapshot, request: BruteForceRequest): Promise<BruteForcePlan> {
  const { signal, onProgress } = request;
  signal?.throwIfAborted();
  const setup = planSetup(snapshot, request);
  const { context } = setup;
  const wire = wireRequest(request);
  const workers = Math.max(1, Math.min(request.workers ?? availableParallelism(), 64));
  const search = async (tasks: PlanTask[], finished?: (done: number) => void): Promise<string[][][]> => {
    const jobs = splitEvenly(tasks, workers).map((slice): PlanJob => ({ kind: 'plan-search', request: wire, tasks: slice }));
    const parts = await runOnPool<string[][][]>(request.snapshotPath, jobs, signal, summedProgress(jobs.length, finished));
    signal?.throwIfAborted();
    return parts.flat();
  };
  onProgress?.(0, 0, 'planning');
  const targets = seedTargets(context);
  const seedSets = distinctSets((await search(targets.map((_, target) => ({ target, forced: [], limit: 3, model: false, twin: false })))).flat());
  const [picked] = await runOnPool<PlanExilus>(request.snapshotPath, [{ kind: 'plan-exilus', request: wire, seedSets }], signal);
  signal?.throwIfAborted();
  context.exilus = picked.exilus;
  context.exilusPicked = picked.exilusPicked;
  const names = setup.all.map((mod) => mod.name);
  const values = await runOnPool<[string, number][]>(request.snapshotPath, splitEvenly(names, Math.min(workers, Math.ceil(names.length / RANK_SLICE))).map((mods): PlanJob => (
    { kind: 'plan-rank', request: wire, seedSets, exilus: picked.exilus, mods })), signal);
  signal?.throwIfAborted();
  const ranked = rankByValue(names, values.flat());
  const head: PlanHead = { ...picked, ranked, first: shortlist(context, ranked, seedSets, setup.maxEvaluations) };
  let shortlisted = { candidates: head.first.candidates, exhaustive: head.first.exhaustive };
  const extension = extensionAnchors(setup, head);
  if (extension) {
    const { twins, anchors } = extension;
    const extraTasks: PlanTask[] = request.simulate !== false ? targets.map((_, target) => ({ target, forced: [], limit: 3, model: true, twin: false })) : [];
    const anchorList = anchorTasks(context, anchors, twins);
    const tasks = [...extraTasks, ...anchorList];
    const finished = (done: number): void => { onProgress?.(done, tasks.length, 'planning'); };
    finished(0);
    const found = await search(tasks, finished);
    const extra = distinctSets(found.slice(0, extraTasks.length).flat());
    const anchored = foldAnchored(seedSets, found.slice(extraTasks.length).flatMap((sets, i) => sets.map((set) => ({ twin: anchorList[i].twin, set }))));
    extra.push(...anchored.plain);
    shortlisted = extended(setup, head, seedSets, extra, anchored.twin);
  }
  return finishPlan(setup, head, shortlisted);
}

/**
 * The Exilus mod's drain, and the Forma its slot takes: like any slot it can be Forma'd to the mod's polarity.
 * shortcut: with a Forma budget the Exilus slot keeps its own polarity instead of competing for the budget.
 */
export function exilusCost(snapshot: Snapshot, weapon: WeaponData, exilus: BuildMod | null, maxForma: number | null): { drain: number; forma: number } {
  if (!exilus) return { drain: 0, forma: 0 };
  const mod = snapshot.mods[exilus.name];
  const full = (mod.baseDrain) + (exilus.rank ?? mod.maxRank);
  if (!mod.polarity) return { drain: full, forma: 0 };
  if (mod.polarity === weapon.exilusPolarity) return { drain: Math.ceil(full / 2), forma: 0 };
  return maxForma === null ? { drain: Math.ceil(full / 2), forma: 1 } : { drain: full, forma: 0 };
}

export function scaleTarget(
  snapshot: Snapshot,
  request: { eximus?: boolean; overguard?: number; steelPath?: boolean },
  enemy: Snapshot['enemies'][string],
  level: number,
): ScaledEnemy {
  return scaleEnemy(snapshot, enemy, level, { eximus: request.eximus, overguard: request.overguard, steelPath: request.steelPath });
}

/** An all-rounder set's enemies scaled, each measured by its best score while ranking or in the final order. */
function setTargets(snapshot: Snapshot, plan: Pick<BruteForcePlan, 'set' | 'eximus' | 'overguard' | 'mission'>, which: keyof EnemyBest): ScorerTarget['set'] {
  const { set } = plan;
  if (!set) return undefined;
  const targets = set.enemies.map((entry): SetTarget => {
    if (!entry.best) throw new InputError(`no best score for ${enemyLabel(entry)}: the single-enemy searches run first`, 'invalid_argument');
    const scale = { eximus: plan.eximus, overguard: plan.overguard, steelPath: entry.steelPath };
    return { scaled: scaleTarget(snapshot, scale, snapshot.enemies[entry.enemy], entry.level), weight: entry.weight, best: entry.best[which] };
  });
  return { targets, aggregate: set.aggregate, noKillBelow: plan.mission ? noKillBelow(plan.mission.layouts) : 0 };
}

/**
 * Between builds that are equally fast: fewer drawbacks first, then less drain. Heavy Caliber and
 * Serration both add +165% damage; Heavy Caliber also costs accuracy and 2 more capacity, so the
 * tie goes to Serration. At most ~1e-6 of the score: it never reorders builds that really differ.
 */
function tiePenalty(snapshot: Snapshot, mods: BuildMod[]): number {
  let penalty = 0;
  for (const { name } of mods) {
    const mod = lookup(snapshot.mods, name);
    if (!mod) continue;
    penalty += (mod.baseDrain) + mod.maxRank;
    penalty += 100 * mod.effects.filter(isDrawback).length;
  }
  return penalty;
}

/** What a scorer scores against: the target, the objective, and how status build-up is counted. */
export interface ScorerTarget {
  scaled: ScaledEnemy;
  objective: Objective;
  attenuation: string | AttenuationProfile | null | undefined;
  mode?: 'steady' | 'simulate' | 'plain';
  requireStatus?: DamageType[];
  kills?: number;
  /** HitOptions.fightBounds: false leaves the bounds from one fight out (docs/performance_research.md, appendix B). */
  fightBounds?: boolean;
  /** The room of the `mission` objective (required for it). */
  mission?: MissionOptions;
  /** An all-rounder set: scored on each of its enemies against their best (enemy-set.ts setScore); `scaled` is then unused. */
  set?: { targets: SetTarget[]; aggregate: Aggregate; noKillBelow: number };
}

/** A hit's score for the objective, `tie` applied; -Infinity when it never kills. */
function objectiveValue(hit: ReturnType<typeof hitEnemy>, objective: Objective, tie: number): number {
  if (objective === 'dps') return hit.totalDps * tie;
  if (objective === 'mission') return hit.mission && hit.mission.score > 0 ? hit.mission.score * tie : -Infinity;
  if (objective === 'kpm') return hit.killsPerMinute > 0 ? hit.killsPerMinute * tie : -Infinity;
  if (objective === 'group') return hit.groupTimeToKill ? tie / hit.groupTimeToKill : -Infinity;
  if (hit.timeToKill === null) return -Infinity;
  // Builds that one-shot all share a kill time; the harder hit wins the tie (at most a 1e-4
  // relative nudge, so it never reorders builds whose times really differ).
  return (1 / Math.max(hit.timeToKill, 1e-9)) * (1 + 1e-4 * Math.min(1, Math.log10(1 + hit.damagePerShotHealth) / 10)) * tie;
}

/** Score of one mod list: higher is better for either objective. Invalid builds score -Infinity, and so does one given up as proven below `floor`. */
export function makeScorer(snapshot: Snapshot, weapon: string, base: Partial<Build>, target: ScorerTarget): (mods: BuildMod[], exilus: BuildMod | null, floor?: ScoreFloor) => number {
  const { set, scaled } = target;
  const pricerOf = makePricer(snapshot, weapon, base, target);
  const order = new EnemyOrder(set?.targets.length ?? 1);
  const key = makeSetKey(snapshot, weapon, base, target);
  return (mods, exilus, floor) => {
    try {
      const asked = set && floor && { floor, budget: new RatioBudget(set.targets, set.aggregate, floor.score, key?.parts(mods, exilus, floor.score)) };
      if (asked?.budget.lost) {
        asked.floor.givenUp++;
        return -Infinity;
      }
      const build = pricerOf(mods, exilus);
      if (!build) return -Infinity;
      if (set) return setScoreAbove(build.on, set, order, asked);
      const value = build.on(scaled, floor?.score);
      if (value !== null) return value;
      if (floor) floor.givenUp++;
      return -Infinity;
    } catch {
      return -Infinity;
    }
  };
}

/** A build's score on the set (enemy-set.ts setScore); -Infinity, with the enemies left unpriced, once it is proven below `floor` or fails on one of them. */
function setScoreAbove(priceOn: BuildPricer, set: SetTargets, order: EnemyOrder, asked?: SetFloor): number {
  const { targets, aggregate, noKillBelow } = set;
  if (!asked) return setScore(targets.map(({ scaled }) => priceOn(scaled) ?? -Infinity), targets, aggregate, noKillBelow);
  const values = setValuesAbove(priceOn, set, order, asked);
  return values ? setScore(values, targets, aggregate, noKillBelow) : -Infinity;
}

/** A build's value on each enemy of the set; null, with the enemies left unpriced, once its score is proven below `floor` or it fails on one of them. */
function setValuesAbove(priceOn: BuildPricer, { targets }: SetTargets, order: EnemyOrder, { floor, budget }: SetFloor): number[] | null {
  const values = new Array<number>(targets.length);
  for (const i of order.next()) {
    const least = budget.least(i);
    const started = performance.now();
    const value = least === null ? null : priceOn(targets[i].scaled, least);
    // One enemy it never kills fails the whole set.
    if (value !== null && value <= 0) return null;
    // A run given up is known to score below the least value it needed.
    if (least !== null) order.learn(i, budget.spend(i, value ?? least), performance.now() - started);
    if (value === null) {
      floor.givenUp++;
      return null;
    }
    values[i] = value;
  }
  return values;
}

/** The score a build must reach to matter, and how many were given up below it. */
export interface ScoreFloor { score: number; givenUp: number }
/** The same for a set: what the floor leaves a build to spend on its enemies. */
interface SetFloor { floor: ScoreFloor; budget: RatioBudget }

/** One build's objective value on an enemy, `tie` applied; null when the run was given up as proven below `least`. */
type BuildPricer = (enemy: ScaledEnemy, least?: number) => number | null;

/** A mod list resolved once, to be priced on any enemy. */
interface PricedBuild {
  on: BuildPricer;
  /** The fewest seconds its run of kills on the enemy can take, at most `limit`; 0 where `on` would not give the run up for being longer. */
  fewestSeconds: (enemy: ScaledEnemy, limit: number) => number;
}

/** Resolves a mod list once, to be priced on any enemy; null when it lacks a required status. An invalid build throws. */
function makePricer(snapshot: Snapshot, weapon: string, base: Partial<Build>, target: Omit<ScorerTarget, 'scaled' | 'set'>): (mods: BuildMod[], exilus: BuildMod | null) => PricedBuild | null {
  const { objective, attenuation, mode = 'plain', requireStatus = [], kills = 1, fightBounds, mission } = target;
  if (objective === 'mission' && !mission) throw new Error('the mission objective is scored without its room options');
  const options = { attenuation, steadyStatus: mode === 'steady', simulate: mode === 'simulate', kills, fightBounds, targets: objective === 'group' ? GROUP_SIZE : undefined, mission };
  return (mods, exilus) => {
    const input = { ...base, weapon, mods: exilus ? [...mods, exilus] : mods };
    const resolved = resolveBuild(snapshot, input);
    if (requireStatus.some((type) => !isPositive(resolved.damage.perProjectile[type] ?? 0))) return null;
    // Arcane stacks build up in the fight, as the reported build and /api/calc do (#143): the
    // simulated final order step by step, the ranking at the stacks halfway through the kill.
    const hitOptions = mode === 'plain' ? options : { ...options, input };
    let once: boolean | undefined;
    const scoredByFirstRun = (): boolean => (once ??= mode === 'simulate' ? simulatedOnce(resolved) : pricedOnce(snapshot, input, resolved));
    let tie: number | undefined;
    const on: BuildPricer = (enemy, least = 0) => {
      tie ??= 1 - 1e-9 * tiePenalty(snapshot, mods);
      if (mission && mode === 'steady' && roomBelow(snapshot, input, resolved, { scaled: enemy, floor: least, attenuation, kills, mission })) return null;
      const giveUpSeconds = mode === 'plain' ? Infinity : secondsAllowed(objective, kills, least, poolsOf(enemy));
      if (Number.isFinite(giveUpSeconds) && scoredByFirstRun()) {
        const hit = hitEnemy(snapshot, resolved, enemy, { ...hitOptions, giveUpSeconds });
        if (!hit.gaveUp) return objectiveValue(hit, objective, tie);
        // A simulated run is given up after a kill, its mean taken over its kills, or before its first step only when it kills by the steady estimate too (damage.ts simulatedRunTooLong).
        if (objective !== 'dps' || mode === 'simulate' || killsAtAnyStacks(snapshot, input, resolved, enemy, attenuation)) return null;
      }
      return objectiveValue(hitEnemy(snapshot, resolved, enemy, hitOptions), objective, tie);
    };
    // The same conditions as in `on`: a steady run that is the build's score, and for dps a build that kills.
    const fewestSeconds: PricedBuild['fewestSeconds'] = (enemy, limit) => {
      if (mode !== 'steady' || mission || !Number.isFinite(secondsAllowed(objective, kills, 1, poolsOf(enemy))) || !scoredByFirstRun()) return 0;
      const seconds = fewestRunSeconds(snapshot, resolved, enemy, { ...hitOptions, limit });
      return seconds > 0 && objective === 'dps' && !killsAtAnyStacks(snapshot, input, resolved, enemy, attenuation) ? 0 : seconds;
    };
    return { on, fewestSeconds };
  };
}

/** What makeRunBound's function says of one mod list: the fewest seconds its run of kills can take, 0 when nothing is proven, null when the list never scores. */
type RunBound = (mods: BuildMod[], exilus: BuildMod | null, limit: number) => number | null;

/** A scorer's run bound (makeRunBound): a mod list's proven fewest run seconds, and the run seconds a score of `floor` allows. */
export interface RunBounds {
  fewestSeconds: RunBound;
  secondsAllowed: (floor: number) => number;
  /** A cheaper and lower minimum for all slot orders of a set (leaf-ceiling.ts), for a search it covers. */
  ceiling?: LeafCeiling | null;
  /** Whether one fight of an order's run is proven not to fit (leaf-ceiling.ts makeFightLimit), asked before the build is resolved. */
  fights?: FightLimit | null;
}

/**
 * The proven fewest seconds (at most `limit`) of the run of kills makeScorer scores a mod list by, and the run seconds
 * a score of `floor` allows; null where the score is not one such run (mission, one kill, no status build-up). For an
 * all-rounder set both are parts of its budget instead of seconds (set-key.ts). A list whose run takes longer than `secondsAllowed` is one the scorer returns -Infinity for at that floor.
 */
export function makeRunBound(snapshot: Snapshot, weapon: string, base: Partial<Build>, target: ScorerTarget): RunBounds | null {
  const { scaled, objective, kills = 1 } = target;
  const allowed = (floor: number): number => secondsAllowed(objective, kills, floor, poolsOf(scaled));
  if (target.set) {
    const key = makeSetKey(snapshot, weapon, base, target);
    return key && { secondsAllowed: key.allowed, ceiling: key.keys, fewestSeconds: () => 0 };
  }
  if (target.mode !== 'steady' || target.mission || !Number.isFinite(allowed(1))) return null;
  const pricerOf = makePricer(snapshot, weapon, base, target);
  const fewestSeconds: RunBound = (mods, exilus, limit) => {
    let build: PricedBuild | null;
    try {
      build = pricerOf(mods, exilus);
    } catch {
      // An invalid build: the scorer returns -Infinity for it as well.
      return null;
    }
    if (!build) return null;
    try {
      return build.fewestSeconds(scaled, limit);
    } catch {
      // Nothing proven: the scorer decides, as for any build without a bound.
      return 0;
    }
  };
  // A required status needs a build that has it: only a resolved one tells.
  const covered = objective !== 'mission' && !target.requireStatus?.length;
  const ceiling = covered ? makeLeafCeiling(snapshot, { weapon, base, kills, attenuation: target.attenuation, targets: objective === 'group' ? GROUP_SIZE : undefined, mustKill: objective === 'dps' }, scaled) : null;
  // Only for melee, whose short fights are often ruled out one by one: guns get no faster (docs/performance.md). Its proof is about the seconds of the kills, so not for group or dps.
  const asksFights = ceiling && snapshot.weapons[weapon].category === 'melee' && (objective === 'ttk' || objective === 'kpm');
  const fights = asksFights ? makeFightLimit(snapshot, { weapon, base, kills, attenuation: target.attenuation }, scaled) : null;
  return { fewestSeconds, secondsAllowed: allowed, ceiling, fights };
}

/** Adds a build to a best-first list of at most `limit`, in `byScore` order, so ties do not depend on the order builds arrive in. */
export function keepTop(top: ScoredCombination[], candidate: ScoredCombination, limit: number): void {
  if (top.length >= limit && byScore(candidate, top[top.length - 1]) >= 0) return;
  let low = 0;
  let high = top.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (byScore(candidate, top[mid]) < 0) high = mid;
    else low = mid + 1;
  }
  top.splice(low, 0, candidate);
  if (top.length > limit) top.pop();
}

/** The best builds one shard has seen, and the floor it prunes by (pruning.ts): shared with the other shards, or its own last build kept. */
export class KeptBuilds {
  readonly top: ScoredCombination[] = [];
  readonly #limit: number;
  readonly #shared: SharedFloor;
  readonly #floor: ScoreFloor | undefined;

  constructor({ shard = 0, limit = 5, floor, prune }: Pick<ShardOptions, 'shard' | 'limit' | 'floor' | 'prune'>) {
    this.#limit = limit;
    this.#shared = new SharedFloor(floor ?? SharedFloor.buffer(1), floor ? shard : 0, limit);
    this.#floor = prune === false ? undefined : { score: 0, givenUp: 0 };
  }

  /** Keeps a build. `instead`: the slot order of the same set kept so far, which it replaces (a set is kept once). */
  add(candidate: ScoredCombination, instead?: ScoredCombination): void {
    const at = instead ? this.top.indexOf(instead) : -1;
    if (at >= 0) this.top.splice(at, 1);
    keepTop(this.top, candidate, this.#limit);
    const { rank } = this.#shared;
    if (this.#floor && this.top.length >= rank) this.#shared.publish(this.top[rank - 1].score);
  }

  /** What the next build must reach, `atLeast` included; undefined without pruning. */
  floorNow(atLeast = 0): ScoreFloor | undefined {
    if (this.#floor) this.#floor.score = Math.max(this.#shared.value(), atLeast);
    return this.#floor;
  }

  get givenUp(): number {
    return this.#floor?.givenUp ?? 0;
  }
}

/** Sets of one best-first block (ShardOptions.block): some 15 MB of sets and bounds a shard, whatever the size of the tree. */
const BEST_FIRST_BLOCK = 65536;
/** A slot order (its place among its set's orders) of a set of the block, and its proven fewest run seconds (as far as they are worked out); 0 when nothing is proven. */
interface BoundOrder { set: number; order: number; seconds: number }

const lowestFirst = (a: BoundOrder, b: BoundOrder): number => a.seconds - b.seconds || a.set - b.set || a.order - b.order;

/** What pricing a block takes from its walk: the scorer and its run bound, the slot orders of a set, the builds kept and the bar (ShardOptions.keepAbove). */
export interface BlockWalk {
  ordersOf: (chosen: number[]) => BuildMod[][];
  scoreOf: ReturnType<typeof makeScorer>;
  exilus: BuildMod | null;
  bound: RunBounds;
  kept: KeptBuilds;
  keepAbove: number;
}

/**
 * Prices the slot orders of a block of sets best first (runShard): every order gets its proven fewest run seconds, and
 * they are priced in that order until one's minimum is past what the floor allows. Every later one is too slow as well.
 * An order with a cheap ceiling (RunBounds.ceiling) goes by that one. Its exact minimum is not worked out: nearly every order
 * whose ceiling comes up gets priced, and the scorer starts with the same question (#522).
 * Kept as scoreSet keeps them: a set by its best slot order, the first of equals, and an order has to beat its set's
 * best so far. Returns the orders counted and how many of them were never priced; `report` gets the share done.
 */
export function priceBlock({ ordersOf, scoreOf, exilus, bound, kept, keepAbove }: BlockWalk, sets: number[][], report: (share: number) => void): { orders: number; unpriced: number } {
  // Best first only runs with pruning, so there is a floor.
  const floorNow = (): ScoreFloor => kept.floorNow(keepAbove) ?? { score: 0, givenUp: 0 };
  const best = new Map<number, { build: ScoredCombination; order: number }>();
  const proven: BoundOrder[] = [];
  const unproven: BoundOrder[] = [];
  const allowedAtStart = bound.secondsAllowed(floorNow().score);
  const limit = Math.min(allowedAtStart, LONGEST_RUN);
  let orders = 0;
  let unpriced = 0;
  for (const [set, chosen] of sets.entries()) {
    const slotOrders = ordersOf(chosen);
    const ceilings = bound.ceiling?.(slotOrders, exilus, limit);
    for (const [order, slots] of slotOrders.entries()) {
      orders++;
      const cheap = ceilings?.[order] ?? 0;
      const seconds = cheap > 0 ? cheap : bound.fewestSeconds(slots, exilus, limit);
      // null: the order never scores.
      if (seconds === null) continue;
      // Too slow for the floor the block starts with, which never falls: never priced, so not worth a place in the lists.
      if (seconds >= allowedAtStart) unpriced++;
      else (seconds > 0 ? proven : unproven).push({ set, order, seconds });
    }
    // The bounds are the first half of the block's work, the pricing the second (a guess: it depends on the tree).
    if (set % 4096 === 4095) report(set / sets.length / 2);
  }
  proven.sort(lowestFirst);
  const total = orders;

  let done = 0;
  const price = ({ set, order, seconds }: BoundOrder): void => {
    if (++done % 256 === 0) report(0.5 + done / total / 2);
    const floor = floorNow();
    const own = best.get(set);
    if (own) floor.score = Math.max(floor.score, own.build.score);
    // Proven slower than the set's best order: never priced (a minimum of 0 is below any time allowed).
    if (seconds >= bound.secondsAllowed(floor.score)) { unpriced++; return; }
    const slots = ordersOf(sets[set])[order];
    if (bound.fights?.(slots, exilus, bound.secondsAllowed(floor.score))) { unpriced++; return; }
    const score = scoreOf(slots, exilus, floor);
    if (!Number.isFinite(score) || score < keepAbove) return;
    if (own && (score < own.build.score || (score === own.build.score && order > own.order))) return;
    const build = { mods: slots, score };
    kept.add(build, own?.build);
    best.set(set, { build, order });
  };
  // A run takes at least its proven minimum, and one longer than the floor allows scores below the floor.
  for (const [at, first] of proven.entries()) {
    if (first.seconds >= bound.secondsAllowed(floorNow().score)) {
      unpriced += proven.length - at;
      break;
    }
    price(first);
  }
  // An order nothing is proven for is priced last, when the floor gives its run up soonest.
  for (const entry of unproven) price(entry);
  return { orders, unpriced };
}

/**
 * Walks the combination tree and scores this shard's share of the leaves.
 *
 * A node is a set of candidates (in candidate order) that fits. Its children add one later
 * candidate; an infeasible child is pruned with its whole subtree, which is sound because adding
 * a mod never lowers drain or Forma. A node is a leaf when it is full, or when no later candidate
 * fits (a seven-mod build is the answer when nothing else fits the capacity).
 *
 * Best first (docs/formulas.md section 14, "Best first"): where a run has a proven fewest seconds
 * (leafScorer `runBound`), the leaves are collected in blocks and the slot orders of a block are priced in
 * order of that minimum. Once an order's minimum is past what the floor allows, so is every later one's:
 * the rest of the block is never priced. The order only changes how soon the floor rises, never what is kept.
 */
export function runShard(snapshot: Snapshot, plan: BruteForcePlan, options: ShardOptions = {}): ShardResult {
  const { shard = 0, shards = 1, keepAbove = -Infinity, onProgress, block = BEST_FIRST_BLOCK } = options;
  const { mods, clashes, fits, scoreSet, twinsOk, ordersOf, scoreOf, runBound } = leafScorer(snapshot, plan);
  const kept = new KeptBuilds(options);
  // Best first needs a floor to stop at: without pruning there is none.
  const bestFirst = options.prune !== false && block > 0 ? runBound : null;

  let leaf = 0;
  let evaluated = 0;
  // Progress in full-size combinations (the plan's total): a pruned branch counts every full set
  // it would have held, a full set counts one, so the count ends exactly at the total.
  const size = Math.min(plan.freeSlots, mods.length);
  let covered = 0;
  let steps = 0;
  const advance = (amount: number): void => {
    covered += amount;
    // Best first reports from scoreBlock: the walk only collects, far ahead of the scoring.
    if (onProgress && !bestFirst && ++steps % 4096 === 0) onProgress(covered);
  };
  const waiting: number[][] = [];
  const visit = (chosen: number[]): void => {
    const current = leaf++;
    if (current % shards !== shard) return;
    if (!twinsOk(chosen)) return;
    if (bestFirst) {
      // A copy: the walk goes on changing its one list.
      if (waiting.push([...chosen]) >= block) scoreBlock(bestFirst);
      return;
    }
    const { best, orders } = scoreSet(chosen, kept.floorNow(keepAbove));
    evaluated += orders;
    if (best && Number.isFinite(best.score) && best.score >= keepAbove) kept.add(best);
  };

  // Orders never priced: their fewest seconds were past what the floor, or their set's best order, allowed.
  let unpriced = 0;
  // Progress up to the last block priced. A block's share is what the walk covered while collecting it.
  let reported = 0;
  // The last share of a block, the block's end and the walk's end can be one count: it is told once.
  let told = -1;
  const tell = (done: number): void => {
    if (done <= told) return;
    told = done;
    onProgress?.(done);
  };
  const scoreBlock = (bound: RunBounds): void => {
    const span = covered - reported;
    const counts = priceBlock({ ordersOf, scoreOf, exilus: plan.exilus, bound, kept, keepAbove }, waiting, (share) => { tell(reported + span * share); });
    evaluated += counts.orders;
    unpriced += counts.unpriced;
    waiting.length = 0;
    reported = covered;
    tell(reported);
  };

  const clashesWith = (i: number, chosen: number[]): boolean => {
    for (const j of chosen) if (clashes[i][j]) return true;
    return false;
  };
  /** Every node below `chosen`, the one list of the walk: it grows and shrinks, and is back as it was at the end. */
  const walk = (chosen: number[], start: number): void => {
    if (chosen.length === size) advance(1);
    if (chosen.length === plan.freeSlots) { visit(chosen); return; }
    let extended = false;
    for (let i = start; i < mods.length; i++) {
      if (!clashesWith(i, chosen)) {
        chosen.push(i);
        const fitting = fits(chosen);
        if (fitting) walk(chosen, i + 1);
        chosen.pop();
        if (fitting) {
          extended = true;
          continue;
        }
      }
      // Pruned with its whole subtree.
      advance(binomial(mods.length - i - 1, size - chosen.length - 1));
    }
    // Nothing more fits after this set: it is a leaf in its own right. A set that could have
    // grown is not, since a fuller set with the same mods is scored on its own branch.
    if (!extended && !canGrow(chosen)) visit(chosen);
  };
  // True when some candidate (earlier ones included) could still be added: then a superset
  // exists on another branch, and this smaller set does not need scoring.
  const canGrow = (chosen: number[]): boolean => {
    for (let i = 0; i < mods.length; i++) {
      if (chosen.includes(i)) continue;
      if (clashesWith(i, chosen)) continue;
      if (fits([...chosen, i])) return true;
    }
    return false;
  };
  walk([], 0);
  if (bestFirst && waiting.length) scoreBlock(bestFirst);
  tell(covered);
  return { top: kept.top, evaluated, givenUp: kept.givenUp + unpriced, combinations: leaf };
}

/**
 * For each candidate, the candidate index of the clean mod it is a drawback twin of (Heavy Caliber
 * -> Serration), or -1: such a twin is only allowed in a set that also holds that clean mod. A
 * clean mod that is fixed is always there, and one that is not available leaves the twin free.
 */
export function twinRequirements(snapshot: Snapshot, plan: BruteForcePlan): number[] {
  const twins = drawbackTwins([...plan.candidates, ...plan.fixed.map((mod) => mod.name)].map((name) => snapshot.mods[name]));
  return plan.candidates.map((name) => {
    const clean = twins.get(name);
    return clean ? plan.candidates.indexOf(clean) : -1;
  });
}

/** What scoring one set of candidates (by index) needs: its feasibility and its best elemental order. */
function leafScorer(snapshot: Snapshot, plan: BruteForcePlan) {
  const weapon = snapshot.weapons[plan.weapon];
  const enemy = snapshot.enemies[plan.enemy];
  const scaled = scaleTarget(snapshot, plan, enemy, plan.level);
  const set = setTargets(snapshot, plan, 'ranking');
  const target: ScorerTarget = { scaled, objective: plan.objective, attenuation: plan.attenuation, mode: plan.simulate ? 'steady' : 'plain', requireStatus: plan.requireStatus, kills: plan.kills, mission: plan.mission ?? undefined, set };
  const scoreOf = makeScorer(snapshot, weapon.name, plan.base, target);
  const runBound = makeRunBound(snapshot, weapon.name, plan.base, target);
  const innate = innateElements(weapon, plan.base);
  const exilusDrain = exilusCost(snapshot, weapon, plan.exilus, plan.maxForma).drain;

  const mods = plan.candidates.map((name) => snapshot.mods[name]);
  const elementByName = new Map<string, BaseElement | null>(
    [...plan.fixed.map((mod) => mod.name), ...plan.candidates].map((name) => [name, modElement(snapshot.mods[name])]),
  );
  const elementOf = (name: string): BaseElement | null => elementByName.get(name) ?? null;
  const tauRoleOf = tauRoles(snapshot, weapon, plan.base);
  // Incompatibility as index pairs, so the inner loop does not compare strings.
  const index = new Map(plan.candidates.map((name, i) => [name, i]));
  const excluded = mods.map((mod) => new Set(mod.incompatible.map((name) => index.get(name))));
  /** clashes[i][j]: 1 when candidates i and j exclude each other, whichever of the two says so. */
  const clashes = mods.map((_, i) => Uint8Array.from(mods, (__, j) => Number(excluded[i].has(j) || excluded[j].has(i))));
  // The riven fits like a fixed mod: its card drain in its slot.
  const rivenMod = plan.base.riven ? rivenAsMod(plan.base.riven) : null;
  const fixedEntries = [
    ...plan.fixed.map((mod) => ({ mod: snapshot.mods[mod.name], rank: mod.rank ?? 0 })),
    ...(rivenMod ? [{ mod: rivenMod, rank: 0 }] : []),
  ];

  // Every worker walks the whole tree, so feasibility must be cheap. A set's drain lies between
  // the sum of halved costs (every slot matched) and the sum of mismatched costs (+25%, rounded
  // up): under the upper bound it fits with no Forma, over the lower bound nothing fits, and with
  // unlimited Forma the lower bound decides alone. Only a Forma budget in between needs the exact
  // placement (fitMods).
  const capacity = plan.capacity - exilusDrain;
  const fullCost = mods.map((mod) => (mod.baseDrain) + mod.maxRank);
  const halfCost = fullCost.map((cost) => Math.ceil(cost / 2));
  const fixedFull = fixedEntries.reduce((sum, entry) => sum + (entry.mod.baseDrain) + entry.rank, 0);
  const fixedHalf = fixedEntries.reduce((sum, entry) => sum + Math.ceil(((entry.mod.baseDrain) + entry.rank) / 2), 0);
  const sumOf = (chosen: number[], costs: number[], start: number): number => chosen.reduce((sum, i) => sum + costs[i], start);
  const fits = (chosen: number[]): boolean => {
    // Full cost plus the 25% mismatch penalty everywhere is an upper bound on the drain.
    if (sumOf(chosen, fullCost, fixedFull) * 1.25 + chosen.length + fixedEntries.length <= capacity) return true;
    if (sumOf(chosen, halfCost, fixedHalf) > capacity) return false;
    if (plan.maxForma === null) return true;
    const entries = [...fixedEntries, ...chosen.map((i) => ({ mod: mods[i], rank: mods[i].maxRank }))];
    const fit = fitMods(entries, weapon, capacity);
    return fit.drain <= capacity && fit.formaNeeded <= plan.maxForma;
  };

  const ordersOf = (chosen: number[]): BuildMod[][] => elementalOrders([...plan.fixed, ...chosen.map((i) => ({ name: plan.candidates[i] }))], elementOf, innate, tauRoleOf);
  const scoreSet = (chosen: number[], floor?: ScoreFloor): { best: ScoredCombination | null; orders: number } => {
    let best: ScoredCombination | null = null;
    let orders = 0;
    for (const order of ordersOf(chosen)) {
      const score = scoreOf(order, plan.exilus, floor);
      orders++;
      if (!best || score > best.score) best = { mods: order, score };
      // Only the set's best order is kept, so the next one has to beat it as well.
      if (floor) floor.score = Math.max(floor.score, best.score);
    }
    return { best, orders };
  };
  const requires = twinRequirements(snapshot, plan);
  const twinsOk = (chosen: number[]): boolean => chosen.every((i) => requires[i] < 0 || chosen.includes(requires[i]));
  return { mods, clashes, fits, scoreSet, twinsOk, ordersOf, scoreOf, runBound };
}

/** How the combination and the riven sit in the slots, and what the Exilus mod adds. */
function combinationFit(snapshot: Snapshot, plan: BruteForcePlan, combination: ScoredCombination) {
  const weapon = snapshot.weapons[plan.weapon];
  const rivenMod = plan.base.riven ? rivenAsMod(plan.base.riven) : null;
  const entries = [
    ...combination.mods.map((mod) => ({ mod: snapshot.mods[mod.name], rank: mod.rank ?? snapshot.mods[mod.name].maxRank })),
    ...(rivenMod ? [{ mod: rivenMod, rank: 0 }] : []),
  ];
  const { drain: exilusDrain, forma: exilusForma } = exilusCost(snapshot, weapon, plan.exilus, plan.maxForma);
  return { fit: fitMods(entries, weapon, plan.capacity - exilusDrain), exilusDrain, exilusForma };
}

/** Damage composition per projectile, largest first. */
function elementShares(resolved: ReturnType<typeof resolveBuild>): BruteForceBuild['elements'] {
  const total = resolved.damage.projectileTotal || 1;
  return (Object.entries(resolved.damage.perProjectile) as [DamageType, number][])
    .filter(([, amount]) => amount > 0)
    .map(([type, amount]) => ({ type, share: amount / total }))
    .sort((a, b) => b.share - a.share);
}

type SetTargets = NonNullable<ScorerTarget['set']>;
type HitOptions = Parameters<typeof hitEnemy>[3];

/** The build on each enemy of an all-rounder set, measured like the final ranking, and its aggregate ratio. */
function onEnemies(snapshot: Snapshot, build: { resolved: ReturnType<typeof resolveBuild>; mods: BuildMod[]; objective: Objective; options: HitOptions }, set: SetTargets): Pick<BruteForceBuild, 'enemies' | 'aggregateRatio'> {
  const tie = 1 - 1e-9 * tiePenalty(snapshot, build.mods);
  const hits = set.targets.map((target) => hitEnemy(snapshot, build.resolved, target.scaled, build.options));
  const values = hits.map((hit) => objectiveValue(hit, build.objective, tie));
  const ratios = setRatios(values, set.targets);
  const enemies = hits.map((hit, i): BuildOnEnemy => {
    const { scaled } = set.targets[i];
    return {
      enemy: scaled.enemy.name, level: scaled.level, steelPath: scaled.steelPath, ratio: ratios[i],
      timeToKill: hit.timeToKill, totalDps: hit.totalDps, killsPerMinute: hit.killsPerMinute, groupTimeToKill: hit.groupTimeToKill,
      ...(hit.mission ? { mission: missionRow(hit.mission) } : {}),
    };
  });
  return { enemies, aggregateRatio: setRatio(values, set.targets, set.aggregate, set.noKillBelow) };
}

/** Full report for one winning combination. */
function describe(snapshot: Snapshot, plan: BruteForcePlan, target: { scaled: ScaledEnemy; set: ScorerTarget['set'] }, combination: ScoredCombination): BruteForceBuild {
  const { scaled, set } = target;
  const weapon = snapshot.weapons[plan.weapon];
  const fixedNames = new Set(plan.fixed.map((mod) => mod.name));
  const input = { ...plan.base, weapon: weapon.name, mods: plan.exilus ? [...combination.mods, plan.exilus] : combination.mods };
  const resolved = resolveBuild(snapshot, input);
  const options: HitOptions = { attenuation: plan.attenuation, simulate: plan.simulate, input, kills: plan.kills, targets: plan.objective === 'group' ? GROUP_SIZE : undefined, mission: plan.mission ?? undefined };
  const hit = hitEnemy(snapshot, resolved, scaled, options);
  const { fit, exilusDrain, exilusForma } = combinationFit(snapshot, plan, combination);
  return {
    mods: fit.entries.map((entry) => ({ ...entry, fixed: fixedNames.has(entry.name) || entry.name === 'Riven' })),
    riven: resolved.rivenLines,
    arcanes: (plan.base.arcanes ?? []).map((entry) => (typeof entry === 'string' ? { name: entry } : { name: entry.name, rank: entry.rank })),
    exilus: plan.exilus ? { name: plan.exilus.name, rank: plan.exilus.rank ?? 0 } : null,
    capacityUsed: fit.drain + exilusDrain,
    capacity: plan.capacity,
    formaNeeded: fit.formaNeeded + exilusForma,
    damagePerShot: resolved.averageShotDamage,
    burstDps: resolved.burstDps,
    sustainedDps: resolved.sustainedDps,
    totalDps: hit.totalDps,
    timeToKill: hit.timeToKill,
    shotsToKill: Number.isFinite(hit.shotsToKill) ? hit.shotsToKill : null,
    killsPerMinute: hit.killsPerMinute,
    groupTimeToKill: hit.groupTimeToKill,
    ...(plan.mission ? { mission: missionRow(hit.mission), missionScore: missionScoreOf(hit.mission) } : {}),
    critChance: resolved.critChance,
    critMultiplier: resolved.critMultiplier,
    statusChance: resolved.statusChance,
    multishot: resolved.multishot,
    elements: elementShares(resolved),
    statusAtKill: hit.simulation?.atEnd ?? null,
    damageBySource: hit.simulation?.damageBySource ?? null,
    ...(set ? onEnemies(snapshot, { resolved, mods: combination.mods, objective: plan.objective, options }, set) : {}),
    warnings: [...resolved.warnings, ...hit.warnings],
  };
}

export function mergeTop(results: Pick<ShardResult, 'top'>[], limit: number): ScoredCombination[] {
  return results.flatMap((result) => result.top).sort(byScore).slice(0, limit);
}

/** Where worker threads load the snapshot from, how many run, and how the caller follows or stops them. */
interface WorkerRun {
  snapshotPath: string | undefined;
  workers: number;
  limit: number;
  onProgress?: (done: number) => void;
  signal?: AbortSignal;
  prune?: boolean;
  keepAbove?: number;
}

function runInWorkers(plan: BruteForcePlan, run: WorkerRun): Promise<ShardResult[]> {
  const { snapshotPath, workers, limit, onProgress, signal, prune, keepAbove } = run;
  const floor = SharedFloor.sharedBuffer(workers);
  const progress = new Array<number>(workers).fill(0);
  const started: Worker[] = [];
  const shards = Array.from({ length: workers }, (_, shard) => new Promise<ShardResult>((resolve, reject) => {
    const worker = new Worker(new URL('./bruteforce-worker.ts', import.meta.url), {
      workerData: { plan, snapshotPath, shard, shards: workers, limit, prune, floor, keepAbove },
      resourceLimits: workerLimits(workers),
    });
    started.push(worker);
    const stop = (): void => {
      if (signal) reject(abortReason(signal));
      void worker.terminate();
    };
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
    worker.on('exit', () => signal?.removeEventListener('abort', stop));
    worker.on('message', (message: { type: 'progress'; done: number } | { type: 'done'; result: ShardResult }) => {
      if (message.type === 'progress') {
        progress[shard] = message.done;
        // Every worker walks the whole tree; the search is done when the slowest one is.
        onProgress?.(progress.reduce((sum, done) => sum + done, 0) / workers);
      } else {
        resolve(message.result);
        // A Node thread exits by itself once its shard is done; a Web Worker (GitHub Pages build) does not.
        void worker.terminate();
      }
    });
    worker.on('error', reject);
    worker.on('exit', (code) => { if (code !== 0) reject(new Error(`brute-force worker ${String(shard)} exited with code ${String(code)}`)); });
  }));
  return Promise.all(shards).catch(async (error: unknown) => {
    // Without the failed shard there is no result: the others end too, and are gone before a next search starts.
    await Promise.all(started.map((worker) => worker.terminate()));
    throw error;
  });
}

/** Plans, enumerates (in parallel when allowed) and reports the best builds. */
/** How many arcane sets get a full brute force each when the arcanes are chosen too. */
export const ARCANE_SETS = 3;

/**
 * The arcane sets worth a brute force each: the quick search's best few, with the player's own
 * arcanes kept and every free slot filled. Ranked on the quick search's mods, so the mods each set
 * really wants are found by the brute force that follows.
 */
export function arcaneSetsFor(snapshot: Snapshot, request: BruteForceRequest, keep = ARCANE_SETS): { name: string; rank?: number }[][] {
  return rankArcaneSets(snapshot, {
    weapon: request.weapon, objective: request.objective, enemy: request.enemy, level: request.level,
    steelPath: request.steelPath, eximus: request.eximus, overguard: request.overguard, attenuation: request.attenuation,
    capacity: request.capacity, maxForma: request.maxForma, exclude: request.exclude, factionMods: request.factionMods,
    mustInclude: (request.fixed ?? []).map((entry) => (typeof entry === 'string' ? entry : entry.name)),
    simulate: request.simulate, kills: request.kills, base: request.base, limit: 1, chooseArcane: true, ...missionFieldsOf(request),
  }).slice(0, keep).map((set) => set.arcanes);
}

/** The best of one brute force per arcane set, with a note on what was tried. */
export function bestArcaneSet(results: BruteForceResult[], elapsedMs: number): BruteForceResult {
  const scored = results.map((result) => ({ result, score: objectiveScore(result.builds[0], result.objective) }));
  const first = lookup(scored, 0);
  if (!first) throw new Error('no arcane set was searched');
  const rest = scored.slice(1);
  const best = rest.reduce((a, b) => (b.score > a.score + 1e-9 ? b : a), first).result;
  const label = (result: BruteForceResult) => result.builds[0]?.arcanes.map((arcane) => arcane.name).join(' + ') || 'no arcane';
  return {
    ...best,
    elapsedMs: Math.round(elapsedMs),
    combinations: results.reduce((sum, result) => sum + result.combinations, 0),
    evaluated: results.reduce((sum, result) => sum + result.evaluated, 0),
    givenUp: results.reduce((sum, result) => sum + (result.givenUp ?? 0), 0),
    notes: [`Arcanes chosen with the mods: the quick search's best ${String(results.length)} arcane set${results.length === 1 ? '' : 's'} (${results.map(label).join('; ')}) each got a full brute force; ${label(best)} won.`, ...best.notes],
  };
}

export async function bruteForce(snapshot: Snapshot, request: BruteForceRequest): Promise<BruteForceResult> {
  if (request.riven === 'search') return rivenSearch(snapshot, request);
  const set = planSet(snapshot, request);
  if (set) return bruteForceSet(snapshot, request, set);
  const modes = request.bestMode ? fireModeChoices(lookup(snapshot.weapons, request.weapon), request.base) : [];
  if (modes.length > 1) return bestModeBruteForce(snapshot, request, modes);
  if (!request.chooseArcane) return (await bruteForceOnce(snapshot, request)).result;
  const started = performance.now();
  const sets = arcaneSetsFor(snapshot, request);
  const { onProgress } = request;
  const results: BruteForceResult[] = [];
  for (const [index, arcanes] of sets.entries()) {
    const { result } = await bruteForceOnce(snapshot, {
      ...request,
      base: { ...(request.base ?? {}), arcanes },
      onProgress: onProgress && ((done, total, phase) => { onProgress(index * total + done, sets.length * total, phase); }),
    });
    results.push(result);
  }
  return bestArcaneSet(results, performance.now() - started);
}

/** One brute force per fire mode, the best kept (search.ts pickFireMode). */
async function bestModeBruteForce(snapshot: Snapshot, request: BruteForceRequest, modes: (string | undefined)[]): Promise<BruteForceResult> {
  const { onProgress } = request;
  const tries: { mode: string | undefined; result: BruteForceResult }[] = [];
  for (const [index, mode] of modes.entries()) {
    const result = await bruteForce(snapshot, {
      ...request, bestMode: false, base: { ...(request.base ?? {}), mode },
      onProgress: onProgress && ((done, total, phase) => { onProgress(index * total + done, modes.length * total, phase); }),
    });
    tries.push({ mode, result });
  }
  return pickFireMode(tries, (result) => objectiveScore(result.builds[0], result.objective));
}

/**
 * An all-rounder search: first a single-enemy brute force per enemy whose best is not known yet,
 * for the score each enemy is measured by, then one brute force over the whole set.
 *
 * With the arcanes chosen too, each enemy's own search chooses its arcanes (so its best is the best
 * with any arcanes), the arcane sets that won on most enemies get one set search each, and the
 * best of those wins (all-rounder.js bestSetResult).
 */
async function bruteForceSet(snapshot: Snapshot, request: BruteForceRequest, set: PlanSet): Promise<BruteForceResult> {
  const started = performance.now();
  const missing = set.enemies.filter((entry) => !entry.best);
  const tries = request.chooseArcane ? ARCANE_SET_TRIES : 1;
  const stages = missing.length + tries;
  const { onProgress } = request;
  const stage = (index: number): BruteForceRequest['onProgress'] => onProgress && ((done, total, phase) => { onProgress(index * total + done, stages * total, phase); });
  const winners: Arcanes[] = [];
  for (const [index, entry] of missing.entries()) {
    // shortcut: a set keeps the request's mode (no bestMode), so every enemy's best is on the attack the set searches; try modes per set if asked for.
    const single = await bruteForce(snapshot, {
      ...request, bestMode: false, enemies: [], allRounder: false, enemy: entry.enemy, level: entry.level, steelPath: entry.steelPath, limit: 1, onProgress: stage(index),
    });
    if (!single.best) throw new InputError(`no build fits and kills ${enemyLabel(entry)}, so it cannot be part of the set`, 'no_build');
    entry.best = single.best;
    winners.push(single.builds[0]?.arcanes ?? []);
  }
  const enemies: EnemyEntry[] = set.enemies.map((entry) => ({ ...entry, best: entry.best ?? undefined }));
  const arcaneSets = request.chooseArcane ? setArcaneCandidates(snapshot, request, winners) : [null];
  const results: BruteForceResult[] = [];
  for (const [index, arcanes] of arcaneSets.entries()) {
    const base = arcanes ? { ...(request.base ?? {}), arcanes } : request.base;
    const { result } = await bruteForceOnce(snapshot, {
      ...request, base, chooseArcane: false, enemies, weights: undefined, aggregate: set.aggregate, onProgress: stage(missing.length + index),
    });
    results.push(result);
  }
  const result = request.chooseArcane ? bestSetResult(results, 0) : results[0];
  if (missing.length) {
    const arcaneNote = request.chooseArcane ? ', each choosing its arcanes too' : '';
    result.notes.push(`Each enemy's best came from a single-enemy brute force first (${String(missing.length)} searches${arcaneNote}, included in the time).`);
  }
  return { ...result, elapsedMs: Math.round(performance.now() - started) };
}

type Arcanes = { name: string; rank?: number }[];

/**
 * The arcane sets an all-rounder tries: those that won on most enemies. When every enemy's best
 * was given (no single-enemy search ran, so none voted), the quick search's ranking on the first enemy.
 */
function setArcaneCandidates(snapshot: Snapshot, request: BruteForceRequest, winners: Arcanes[]): Arcanes[] {
  if (winners.length) return arcaneCandidates(winners, ARCANE_SET_TRIES);
  const first = planSet(snapshot, request)?.enemies[0];
  return arcaneSetsFor(snapshot, { ...request, enemies: [], allRounder: false, enemy: first?.enemy, level: first?.level, steelPath: first?.steelPath }, ARCANE_SET_TRIES);
}

/** Worker threads load the snapshot from a path: the given one, or the bundled one when that is what runs. */
function workersCanLoad(snapshot: Snapshot, request: BruteForceRequest): boolean {
  return request.snapshotPath !== undefined || snapshot === loadSnapshot();
}

/**
 * How many of the best combinations to keep. Ranking uses the fast build-up estimate; the best few
 * are then simulated shot by shot, because the stacks a fight actually reaches can reorder close builds.
 */
function rerankPool(plan: BruteForcePlan, request: BruteForceRequest, limit: number): number {
  if (!plan.simulate) return limit;
  return Math.max(request.rerank ?? Math.max(limit * 40, 200), limit);
}

/**
 * The kept builds and their simulated forms. A single-enemy simulated search simulates the first
 * `pool`, then goes on while a build left out could still enter the best `limit` (rerank.ts, #230);
 * the others keep and simulate exactly `pool`.
 */
async function rerankedOrder(
  snapshot: Snapshot, plan: BruteForcePlan, request: BruteForceRequest,
  run: { pool: number; limit: number; walk: (keep: number) => Promise<Kept> },
): Promise<{ ranked: ScoredCombination[]; ordered: ScoredCombination[] | null; rows?: SetRow[] | null; unproven?: string; ratio?: number }> {
  const { pool, limit, walk } = run;
  // Builds simulated before this slice: the single-enemy re-rank goes on a chunk at a time.
  let simulated = 0;
  const progressOf = (count: number): ((done: number) => void) => {
    const before = simulated;
    simulated += count;
    const progress = (done: number): void => { request.onProgress?.(before + done, simulated, 'simulating'); };
    progress(0);
    return progress;
  };
  if (!plan.simulate) return { ranked: (await walk(pool)).top, ordered: null };
  if (plan.set) {
    const { top } = await walk(pool);
    const progress = progressOf(top.length);
    return { ranked: top, ordered: null, rows: (await setRowsInWorkers(snapshot, plan, top, request, progress)) ?? setRowsOf(snapshot, plan, top, progress) };
  }
  const simulate = (slice: ScoredCombination[]): Promise<ScoredCombination[]> => orderBuilds(snapshot, plan, slice, request, progressOf(slice.length));
  const result = await simulateUntilSafe({ chunk: pool, limit, walk, simulate, signal: request.signal, scale: plan.mission ? roomRateScale(plan.mission.layouts) : undefined });
  return { ranked: result.ranked, ordered: result.ordered, unproven: result.proven ? undefined : unprovenNote(result.ranked.length, result.kept), ratio: result.ratio };
}

/** verifyPruning: the pruned walk must keep the same builds, in the same order, with the same scores. */
function checkSameKept(pruned: ScoredCombination[], full: ScoredCombination[]): void {
  const line = (build?: ScoredCombination): string => (build ? `${build.mods.map((mod) => mod.name).join(' + ')} at ${String(build.score)}` : 'nothing');
  const at = Array.from({ length: Math.max(pruned.length, full.length) }).findIndex((_, i) => line(pruned[i]) !== line(full[i]));
  if (at >= 0) throw new Error(`exact pruning changed the search: place ${String(at + 1)} is ${line(pruned[at])}, without pruning ${line(full[at])}`);
}

/** One brute force of one enemy, attack and arcane set, with what its re-rank learned (Reported.ratio). */
export async function bruteForceOnce(snapshot: Snapshot, request: BruteForceRequest): Promise<Reported> {
  const started = performance.now();
  request.signal?.throwIfAborted();
  const plan = await planBruteForceAsync(snapshot, request);
  const limit = request.limit ?? 5;
  // Small trees are not worth a thread start-up each.
  const workers = !workersCanLoad(snapshot, request) || plan.plannedCombinations < 2000 ? 1 : Math.max(1, Math.min(request.workers ?? availableParallelism(), 64));
  const { onProgress, keepAbove } = request;
  const progress = onProgress && ((done: number) => { onProgress(Math.min(done, plan.plannedCombinations), plan.plannedCombinations); });
  const pool = rerankPool(plan, request, limit);
  let first: ShardResult[] | undefined;
  // Walks the tree keeping this many by estimate; the first walk's counts are the search's.
  const walkTree = async (keep: number, prune: boolean): Promise<ShardResult[]> => (
    workers === 1
      ? [runShard(snapshot, plan, { limit: keep, prune, keepAbove, onProgress: first ? undefined : progress })]
      : await queued(() => {
        // Stopped while waiting its turn: no threads to start.
        request.signal?.throwIfAborted();
        if (poolSettings.oneSetOnly) releasePool();
        return runInWorkers(plan, { snapshotPath: request.snapshotPath, workers, limit: keep, prune, keepAbove, onProgress: first ? undefined : progress, signal: request.signal });
      }));
  const walk = async (keep: number): Promise<Kept> => {
    const shards = await walkTree(keep, true);
    if (request.verifyPruning) checkSameKept(mergeTop(shards, keep), mergeTop(await walkTree(keep, false), keep));
    // An in-thread walk cannot be interrupted (it is small: under 2,000 leaves), so check after it.
    request.signal?.throwIfAborted();
    first ??= shards;
    return { top: mergeTop(shards, keep), complete: shards.reduce((sum, shard) => sum + shard.top.length, 0) < keep };
  };
  const { ranked, ordered, rows, unproven, ratio } = await rerankedOrder(snapshot, plan, request, { pool, limit, walk });
  const shards = first ?? [];
  // Every worker counts every leaf it walks, so one shard's count is the tree's.
  const reported = report(snapshot, plan, ranked, {
    limit, workers, started, ordered, rows,
    combinations: shards[0]?.combinations ?? 0,
    evaluated: shards.reduce((sum, shard) => sum + shard.evaluated, 0),
  });
  reported.result.givenUp = shards.reduce((sum, shard) => sum + shard.givenUp, 0);
  if (unproven) reported.result.notes.push(unproven);
  return { ...reported, ratio };
}

/**
 * The exact pass of a GPU search: the browser's pre-filter (src/web/gpu-search.js) sends the
 * combinations its reduced model liked best, and each is checked and scored here with the real
 * engine, exactly as the CPU brute force would. `plan` must come from gpuPlan for the same request.
 */
/** Bad names are refused before any thread starts. */
function checkCombinations(plan: BruteForcePlan, combinations: string[][]): void {
  const known = new Set(plan.candidates);
  if (combinations.some((names) => names.some((name) => !known.has(name)) || new Set(names).size !== names.length)) {
    throw new InputError('combination with a mod that is not a candidate of this search', 'invalid_argument');
  }
}

export async function bruteForceFromCombinations(
  snapshot: Snapshot,
  request: BruteForceRequest,
  combinations: string[][],
  gpu: { combinations: number; elapsedMs: number; adapter?: string; drift?: number; margin?: number },
): Promise<BruteForceResult> {
  const started = performance.now() - gpu.elapsedMs;
  // A short list is scored in this thread, where nothing else looks at the signal.
  request.signal?.throwIfAborted();
  const plan = gpuPlan(snapshot, request);
  const limit = request.limit ?? 5;
  const pool = rerankPool(plan, request, limit);
  // An all-rounder's shortlists come from one GPU pass per enemy, each over its own candidates:
  // a combination with a mod the set's plan does not search is skipped, not refused.
  const usable = plan.set ? combinations.filter((names) => names.every((name) => plan.candidates.includes(name))) : combinations;
  checkCombinations(plan, usable);
  // About 35 µs a build: below a few thousand combinations a thread's start-up costs more than it saves.
  const workers = workersCanLoad(snapshot, request) ? Math.max(1, Math.min(request.workers ?? availableParallelism(), 64, Math.ceil(usable.length / 1500))) : 1;
  let first: ScoredList[] | undefined;
  const { onProgress } = request;
  const scoreList = async (keep: number, prune: boolean, progress?: (done: number) => void): Promise<ScoredList[]> => (workers === 1
    ? [scoreCombinations(snapshot, plan, progress ? counted(usable, progress) : usable, keep, { prune })]
    : await scoreInWorkers(plan, { snapshotPath: request.snapshotPath, workers, limit: keep, prune, signal: request.signal }, usable, progress));
  const walk = async (keep: number): Promise<Kept> => {
    // Only the first walk reports: a re-rank walk that goes on repeats the same builds.
    const progress = first || !onProgress ? undefined : (done: number) => { onProgress(Math.min(done, usable.length), usable.length); };
    const parts = await scoreList(keep, true, progress);
    if (request.verifyPruning) checkSameKept(mergeTop(parts, keep), mergeTop(await scoreList(keep, false), keep));
    progress?.(usable.length);
    first ??= parts;
    return { top: mergeTop(parts, keep), complete: parts.reduce((sum, part) => sum + part.top.length, 0) < keep };
  };
  const { ranked, ordered, rows, unproven } = await rerankedOrder(snapshot, plan, request, { pool, limit, walk });
  const { result } = report(snapshot, plan, ranked, {
    limit, workers, started, ordered, rows, combinations: gpu.combinations,
    evaluated: (first ?? []).reduce((sum, part) => sum + part.evaluated, 0),
  });
  result.givenUp = (first ?? []).reduce((sum, part) => sum + part.givenUp, 0);
  if (unproven) result.notes.push(unproven);
  result.device = gpu.adapter ? `GPU: ${gpu.adapter}` : 'GPU';
  result.notes.unshift(gpuNote(plan, gpu, { sent: combinations.length, scored: usable.length }));
  if (gpu.drift !== undefined && gpu.drift > 1e-3) {
    result.notes.unshift(`GPU and JS reduced models disagree by ${(gpu.drift * 100).toFixed(2)}%: the shader may be out of date.`);
  }
  return result;
}

/** From this margin on (gpu-search.js setMargin) the shortlists surely hold the set's best build: 1, and the shader's rounding. */
const SURE_MARGIN = 1.001;

/** What the GPU pre-filter did, and what it can miss. */
function gpuNote(plan: BruteForcePlan, gpu: { combinations: number; adapter?: string; margin?: number }, shortlist: { sent: number; scored: number }): string {
  const on = gpu.adapter ? ` on ${gpu.adapter}` : '';
  const count = (value: number): string => value.toLocaleString('en-US');
  if (!plan.set) {
    return `GPU pre-filter${on}: all ${count(gpu.combinations)} combinations scored with a reduced model; `
      + `the best ${count(shortlist.sent)} were scored exactly. A build the reduced model ranks far too low can be missed.`;
  }
  const skipped = shortlist.sent - shortlist.scored;
  // With skipped builds the best one of the shortlists may not have been scored, so nothing is proven.
  const proven = skipped === 0 && (gpu.margin ?? 0) >= SURE_MARGIN;
  const skippedNote = skipped > 0 ? ` (${count(skipped)} with mods outside the set's candidates skipped)` : '';
  return `GPU pre-filter${on}, once per enemy: ${count(gpu.combinations)} combinations scored with a reduced model; `
    + `the ${count(shortlist.scored)} on some enemy's shortlist were scored exactly on the whole set${skippedNote}. `
    + (proven
      ? "By the reduced model no build outside the shortlists can beat the set's best one."
      : "A compromise build on no single enemy's shortlist can be missed.");
}

function candidateIndex(index: Map<string, number>, name: string): number {
  const found = index.get(name);
  if (found === undefined) throw new InputError(`${name} is not a candidate of this search`, 'invalid_argument');
  return found;
}

/** Builds between two progress calls of a counted list (about 20 ms of scoring). */
const PROGRESS_EVERY = 512;

/** `combinations` as they are; `onProgress` gets the number taken from the list so far, now and then. */
export function* counted(combinations: string[][], onProgress: (done: number) => void): Generator<string[]> {
  for (const [done, names] of combinations.entries()) {
    if (done % PROGRESS_EVERY === 0) onProgress(done);
    yield names;
  }
}

/** What scoring a list of combinations found (ShardResult's fields, with no tree to count). */
type ScoredList = Omit<ShardResult, 'combinations'>;

/** Scores a list of combinations (candidate names) exactly; infeasible ones are skipped. `options` are runShard's: the shard only names its place on the shared floor, the list is its share already. */
export function scoreCombinations(snapshot: Snapshot, plan: BruteForcePlan, combinations: Iterable<string[]>, limit: number, options: Pick<ShardOptions, 'shard' | 'floor' | 'prune'> = {}): ScoredList {
  const index = new Map(plan.candidates.map((name, i) => [name, i]));
  const { clashes, fits, scoreSet, twinsOk } = leafScorer(snapshot, plan);
  const kept = new KeptBuilds({ ...options, limit });
  let evaluated = 0;
  for (const names of combinations) {
    const picked = names.map((name) => candidateIndex(index, name)).sort((a, b) => a - b);
    if (picked.some((i) => picked.some((j) => clashes[i][j] === 1)) || !twinsOk(picked) || !fits(picked)) continue;
    const { best, orders } = scoreSet(picked, kept.floorNow());
    evaluated += orders;
    if (best && Number.isFinite(best.score)) kept.add(best);
  }
  return { top: kept.top, evaluated, givenUp: kept.givenUp };
}

export { runOnPool, warmExactPool };

/**
 * scoreCombinations split across warm worker threads. The list comes best first, so it is dealt out in turns: every
 * thread meets good builds early, and the floor they share is high from the start.
 */
function scoreInWorkers(plan: BruteForcePlan, run: WorkerRun, combinations: string[][], onProgress?: (done: number) => void) {
  const { snapshotPath, workers, limit, signal, prune } = run;
  const floor = SharedFloor.sharedBuffer(workers);
  return runOnPool<ScoredList>(snapshotPath, Array.from({ length: workers }, (_, shard) => (
    { kind: 'combinations', plan, limit, shard, floor, prune, combinations: combinations.filter((_names, i) => i % workers === shard) })), signal, summedProgress(workers, onProgress));
}

/**
 * The candidates of a GPU search over more than GPU_CANDIDATES mods: the extension's mods (the
 * ones the CPU search adds past its shortlist because builds that beat every seed need them, #220)
 * always stay, and the best-ranked of the others fill the rest. A plain cut by rank would drop
 * them, and with them the best build. The CPU's extension is planned for a budget of exactly the
 * 64-candidate tree, so it only adds mods the cut would otherwise lose.
 */
function gpuCandidates(snapshot: Snapshot, request: BruteForceRequest, plan: BruteForcePlan): string[] {
  if (plan.candidates.length <= GPU_CANDIDATES) return plan.candidates;
  const { extensionMods } = planBruteForce(snapshot, { ...request, allCombinations: false, maxEvaluations: combinationBound(GPU_CANDIDATES, plan.freeSlots) });
  return cutForGpu(plan.candidates, extensionMods);
}

/** `ranked` (best first) cut to `limit` mods: the extension's mods stay (best-ranked of them if they alone are too many), the best-ranked of the others fill the rest. */
export function cutForGpu(ranked: string[], extension: string[], limit = GPU_CANDIDATES): string[] {
  const kept = new Set(ranked.filter((name) => extension.includes(name)).slice(0, limit));
  for (const name of ranked) {
    if (kept.size >= limit) break;
    kept.add(name);
  }
  return ranked.filter((name) => kept.has(name));
}

/** The plan a GPU search runs on: every candidate (no shortlist), at most 64 of them (two 32-bit masks). */
export function gpuPlan(snapshot: Snapshot, request: BruteForceRequest): BruteForcePlan {
  // The pre-filter ranks by single-target time to kill and keeps 20,000 of up to 4.4e9 combinations: it missed the mission's winner by 8.8% (#282 review). Part F (#267) models the room.
  if (request.objective === 'mission') throw new InputError('the mission objective does not run on the GPU yet (#267): use the CPU brute force', 'invalid_argument');
  const plan = planBruteForce(snapshot, { ...request, allCombinations: true });
  const kept = gpuCandidates(snapshot, request, plan);
  const dropped = plan.candidates.filter((name) => !kept.includes(name));
  return {
    ...plan,
    candidates: kept,
    leftOut: [...dropped, ...plan.leftOut],
    exhaustive: plan.exhaustive && !dropped.length,
    plannedCombinations: combinationBound(kept.length, plan.freeSlots),
    notes: plan.notes.filter((note) => !note.startsWith('Exhaustive over')),
  };
}

/** Most candidates the GPU search takes. */
const GPU_CANDIDATES = 64;

/** The set in the result: each enemy with its scaled pools and best scores. */
function resultSet(set: PlanSet, targets: SetTargets): BruteForceResult['set'] {
  const enemies = set.enemies.map((entry, i): ResultEnemy => {
    const { scaled } = targets.targets[i];
    if (!entry.best) throw new Error(`no best score for ${enemyLabel(entry)}`);
    // The final best may have been raised by a build of this search (rerankSet).
    const best = { ranking: entry.best.ranking, final: targets.targets[i].best };
    return { ...entry, best, health: scaled.health, shield: scaled.shield, armor: scaled.armor };
  });
  return { aggregate: set.aggregate, enemies };
}

/**
 * Every elemental slot order of a kept build, the build's own first (#143). The search picks one
 * order per set with its fast estimate, which can prefer another pairing than the final measure:
 * on Cedo Prime against a Corpus Tech it took Cold + Electricity (Magnetic, 0.68 s) over Toxin +
 * Cold (Viral, 0.40 s). The final pass tries them all again.
 */
export function slotOrdersOf(snapshot: Snapshot, plan: BruteForcePlan): (mods: BuildMod[]) => BuildMod[][] {
  const innate = innateElements(snapshot.weapons[plan.weapon], plan.base);
  const elementOf = (name: string): BaseElement | null => modElement(snapshot.mods[name]);
  const tauRoleOf = tauRoles(snapshot, snapshot.weapons[plan.weapon], plan.base);
  return (mods) => elementalOrders(mods, elementOf, innate, tauRoleOf);
}

/** The order the score likes best; a tie keeps the first, the build's own. `score` may give an order up once it is proven below `best`. */
function bestOrder(orders: BuildMod[][], score: (mods: BuildMod[], best: number) => number): ScoredCombination {
  let best: ScoredCombination = { mods: orders[0], score: score(orders[0], -Infinity) };
  for (const mods of orders.slice(1)) {
    const candidate = score(mods, best.score);
    if (candidate > best.score) best = { mods, score: candidate };
  }
  return best;
}

/** A kept build of an all-rounder search in the slot order the final measure likes best, and its value on each enemy (null when it is no valid build). */
export interface SetRow { mods: BuildMod[]; value: number[] | null }

/**
 * Each kept build's row, against the bests as they were: the builds are independent, so slices of `ranked` can be rowed apart.
 * A build's first slot order is valued on every enemy. Another one is valued only while its score on the set can still
 * beat the best order so far (setValuesAbove, as the walk drops a build): a lost order's values are never read.
 */
function setRows(snapshot: Snapshot, plan: BruteForcePlan, ranked: ScoredCombination[], set: SetTargets, onProgress?: (done: number) => void): SetRow[] {
  const pricerOf = makePricer(snapshot, plan.weapon, plan.base, {
    objective: plan.objective, attenuation: plan.attenuation, mode: plan.simulate ? 'simulate' : 'plain', requireStatus: plan.requireStatus, kills: plan.kills, mission: plan.mission ?? undefined,
  });
  const enemyOrder = new EnemyOrder(set.targets.length);
  /** The order's value on each enemy; null for an invalid build, and for one that cannot beat `best`. */
  const valuesOf = (mods: BuildMod[], best: number): number[] | null => {
    try {
      const priceOn = pricerOf(mods, plan.exilus)?.on;
      if (!priceOn) return null;
      // A room without a kill is scored apart from its ratio (noKillBelow): those sets are valued whole.
      if (best === -Infinity || set.noKillBelow > 0) return set.targets.map(({ scaled }) => priceOn(scaled) ?? -Infinity);
      return setValuesAbove(priceOn, set, enemyOrder, { floor: { score: best, givenUp: 0 }, budget: new RatioBudget(set.targets, set.aggregate, best) });
    } catch {
      return null;
    }
  };
  const ordersOf = slotOrdersOf(snapshot, plan);
  return ranked.map((winner, i) => {
    // The values are kept from the ordering: measuring the best order again would simulate every enemy's fight twice.
    const values = new Map<BuildMod[], number[] | null>();
    const { mods } = bestOrder(ordersOf(winner.mods), (orderMods, best) => {
      const value = valuesOf(orderMods, best);
      values.set(orderMods, value);
      return value ? setScore(value, set.targets, set.aggregate, set.noKillBelow) : -Infinity;
    });
    onProgress?.(i + 1);
    return { mods, value: values.get(mods) ?? null };
  });
}

/** A worker's share of setRows: the kept builds (the plan's own bests give the set). */
export function setRowsOf(snapshot: Snapshot, plan: BruteForcePlan, ranked: ScoredCombination[], onProgress?: (done: number) => void): SetRow[] {
  const set = setTargets(snapshot, plan, 'final');
  if (!set) throw new Error('setRows needs an all-rounder plan');
  return setRows(snapshot, plan, ranked, set, onProgress);
}

/**
 * The final order of an all-rounder search: each kept build valued on every enemy as the final
 * ranking measures it (simulated, when asked). When a single-enemy search's shortlist missed a
 * build that this search kept, that build's value on the enemy becomes its best, so no ratio
 * falls below 1.
 */
function rerankSet(snapshot: Snapshot, plan: BruteForcePlan, ranked: ScoredCombination[], set: SetTargets, rows = setRows(snapshot, plan, ranked, set)): { winners: ScoredCombination[]; set: SetTargets } {
  const ordered = rows.map((row) => row.mods);
  const values = rows.map((row) => row.value);
  const targets = set.targets.map((target, i) => ({ ...target, best: Math.max(target.best, ...values.map((value) => value?.[i] ?? -Infinity)) }));
  const raised = { ...set, targets };
  const winners = ranked
    .map((winner, k) => {
      const value = values[k];
      return { ...winner, mods: ordered[k], score: value ? setScore(value, targets, set.aggregate, set.noKillBelow) : -Infinity };
    })
    .sort((a, b) => b.score - a.score);
  return { winners, set: raised };
}

/** Each kept build in the slot order a simulated fight likes best, scored by that fight (a single enemy's final pass). */
export function orderSimulated(snapshot: Snapshot, plan: BruteForcePlan, ranked: ScoredCombination[], onProgress?: (done: number) => void): ScoredCombination[] {
  const scaled = scaleTarget(snapshot, plan, snapshot.enemies[plan.enemy], plan.level);
  const simulated = makeScorer(snapshot, plan.weapon, plan.base, { scaled, objective: plan.objective, attenuation: plan.attenuation, mode: 'simulate', requireStatus: plan.requireStatus, kills: plan.kills, mission: plan.mission ?? undefined });
  const ordersOf = slotOrdersOf(snapshot, plan);
  return ranked.map((winner, i) => {
    const best = bestOrder(ordersOf(winner.mods), (mods, score) => simulated(mods, plan.exilus, { score, givenUp: 0 }));
    onProgress?.(i + 1);
    return best;
  });
}

/** More re-rank threads than this gain nothing (8 and 16 took the same time) and cost ~80 MB each. */
const RERANK_WORKERS = 8;

/**
 * The final simulated pass over the kept builds, split across the warm workers (#223): a fight is
 * ~0.1 s, and the pool holds 200+ builds in several slot orders each (on every enemy of a set), a
 * minute or more on one thread. Null when it runs in this thread instead.
 */
async function rerankOnPool<T>(snapshot: Snapshot, job: { kind: 'order' | 'set-rows'; plan: BruteForcePlan; ranked: ScoredCombination[] }, request: BruteForceRequest, onProgress?: (done: number) => void): Promise<T[] | null> {
  const { ranked } = job;
  if (!job.plan.simulate || !workersCanLoad(snapshot, request)) return null;
  const workers = Math.max(1, Math.min(request.workers ?? availableParallelism(), RERANK_WORKERS, Math.ceil(ranked.length / 8)));
  if (workers === 1) return null;
  const size = Math.ceil(ranked.length / workers);
  const parts = await runOnPool<T[]>(request.snapshotPath, Array.from({ length: workers }, (_, shard) => ({ ...job, ranked: ranked.slice(shard * size, (shard + 1) * size) })), request.signal,
    summedProgress(workers, onProgress));
  request.signal?.throwIfAborted();
  return parts.flat();
}

/** orderSimulated on the pool, or in this thread when that is where it runs. */
async function orderBuilds(snapshot: Snapshot, plan: BruteForcePlan, ranked: ScoredCombination[], request: BruteForceRequest, onProgress?: (done: number) => void): Promise<ScoredCombination[]> {
  return (await rerankOnPool<ScoredCombination>(snapshot, { kind: 'order', plan, ranked }, request, onProgress)) ?? orderSimulated(snapshot, plan, ranked, onProgress);
}

/** setRowsOf on the pool; null when it runs in this thread instead. */
export function setRowsInWorkers(snapshot: Snapshot, plan: BruteForcePlan, ranked: ScoredCombination[], request: BruteForceRequest, onProgress?: (done: number) => void): Promise<SetRow[] | null> {
  return rerankOnPool<SetRow>(snapshot, { kind: 'set-rows', plan, ranked }, request, onProgress);
}

/** The kept builds in their final order (simulated, when asked), the set as finally measured, and notes on it. */
function finalOrder(snapshot: Snapshot, plan: BruteForcePlan, ranked: ScoredCombination[], ordered: ScoredCombination[] | null, rows?: SetRow[] | null): { winners: ScoredCombination[]; set: ScorerTarget['set']; notes: string[] } {
  const notes = [...plan.notes];
  const set = setTargets(snapshot, plan, 'final');
  if (set) {
    const reranked = rerankSet(snapshot, plan, ranked, set, rows ?? undefined);
    notes.push(...raisedBestNotes(set, reranked.set, plan.objective));
    return { winners: reranked.winners, set: reranked.set, notes };
  }
  if (!plan.simulate) return { winners: ranked, set, notes };
  const winners = (ordered ?? orderSimulated(snapshot, plan, ranked)).sort((a, b) => b.score - a.score);
  return { winners, set, notes };
}

/** Says where a build of this search beat a single-enemy search's best. */
function raisedBestNotes(before: SetTargets, after: SetTargets, objective: Objective): string[] {
  return after.targets.flatMap((target, i) => {
    const gain = target.best / before.targets[i].best - 1;
    if (gain < 1e-6) return [];
    const name = target.scaled.enemy.name;
    return [`On ${name} a build of this search was ${(gain * 100).toFixed(1)}% better (${OBJECTIVE_NAMES[objective]}) than the single-enemy search's best, whose shortlist missed it: ratios on ${name} use it.`];
  });
}

/** A search's result, and the best scores it reached (what an all-rounder set measures this enemy by). */
interface Reported {
  result: BruteForceResult;
  best: EnemyBest | null;
  /** The largest simulated / estimate ratio the re-rank saw (rerank.ts), for a single-enemy simulated search. */
  ratio?: number;
}

/** Why no build that fits has a mission score, read off the room of the fixed mods alone: the reach is the same for every mod list. */
function noRoomScore(snapshot: Snapshot, plan: BruteForcePlan, scaled: ScaledEnemy): string | undefined {
  if (!plan.mission) return undefined;
  const mods = plan.exilus ? [...plan.fixed, plan.exilus] : plan.fixed;
  const resolved = resolveBuild(snapshot, { ...plan.base, weapon: plan.weapon, mods });
  const { mission } = hitEnemy(snapshot, resolved, scaled, { attenuation: plan.attenuation, kills: plan.kills, mission: plan.mission });
  const row = missionRow(mission);
  return row && missionScoreOf(mission) === null ? noScoreReason(row) : undefined;
}

/** Simulates the best few (when asked), describes the winners and fills in the result. */
function report(
  snapshot: Snapshot,
  plan: BruteForcePlan,
  ranked: ScoredCombination[],
  run: { limit: number; workers: number; started: number; combinations: number; evaluated: number; ordered: ScoredCombination[] | null; rows?: SetRow[] | null },
): Reported {
  const { limit, workers, started, combinations, evaluated } = run;
  const scaled = scaleTarget(snapshot, plan, snapshot.enemies[plan.enemy], plan.level);
  const { winners: ordered, set, notes } = finalOrder(snapshot, plan, ranked, run.ordered, run.rows);
  let winners = ordered;
  const best = ranked.length && winners.length ? { ranking: ranked[0].score, final: winners[0].score } : null;
  winners = winners.slice(0, limit);
  if (plan.simulate) notes.push(`Ranked with a fast estimate of the status build-up; the best ${String(ranked.length)} were simulated over the fight for the final order, going on until no build left out was likely to beat them (the margin is learned from the builds simulated so far).`);
  const noScore = !winners.length && evaluated > 0 ? noRoomScore(snapshot, plan, scaled) : undefined;
  if (noScore) {
    notes.push(noScore);
  } else if (!winners.length) {
    notes.push(plan.requireStatus.length
      ? `No combination of the candidates fits the capacity and Forma limits and carries ${plan.requireStatus.join(', ')}.`
      : 'No combination of the candidates fits the capacity and Forma limits.');
  }
  const builds = winners.map((winner) => describe(snapshot, plan, { scaled, set }, winner));
  if (!set && builds[0]?.mission?.noKill) notes.push(`No build finishes a kill in the room in ${String(ROOM_SECONDS)} s: they are ranked by how far they get into the first one.`);
  const result: BruteForceResult = {
    weapon: plan.weapon,
    objective: plan.objective,
    enemy: plan.enemy,
    level: plan.level,
    steelPath: plan.steelPath,
    health: scaled.health,
    shield: scaled.shield,
    armor: scaled.armor,
    overguard: scaled.overguard,
    capacity: plan.capacity,
    combinations,
    evaluated,
    elapsedMs: Math.round(performance.now() - started),
    workers,
    exhaustive: plan.exhaustive,
    candidates: plan.candidates,
    leftOut: plan.leftOut,
    plannedCombinations: plan.plannedCombinations,
    budget: plan.budget,
    builds,
    ...(noScore ? { noScore } : {}),
    ...(plan.set && set ? { set: resultSet(plan.set, set) } : {}),
    ...(!plan.set && best ? { best } : {}),
    assumptions: plan.assumptions,
    notes,
  };
  return { result, best };
}
