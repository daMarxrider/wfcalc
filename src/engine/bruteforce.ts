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
 *     does not, it is exhaustive over a shortlist ranked from the greedy search's best builds,
 *     and the result says so and names the mods that were left out.
 *   - Work is split across worker threads; every worker walks the same tree and evaluates its
 *     own share of the leaves, so the split needs no coordination and is deterministic.
 */
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import type { Build, BuildMod } from './build.ts';
import { COMPRESSION_NOT_AIMING, incarnonFormOn, needsAiming, resolveBuild, statsForMode, weaponElementBonus } from './build.ts';
import { DEFAULT_KILLS, GROUP_SIZE, hitEnemy } from './damage.ts';
import type { SimulationResult } from './simulate.ts';
import { scaleEnemy, type ScaledEnemy } from './enemy.ts';
import type { AttenuationProfile } from './attenuation.ts';
import { DAMAGE_TARGETS, drawbackTwins, fitMods, isDrawback, objectiveScore, rankArcaneSets, search, searchableMods } from './search.ts';
import { InputError } from '../errors.ts';
import { rivenAsMod } from './riven.ts';
import { byExactName, loadSnapshot, modsForWeapon } from '../data.ts';
import { BASE_ELEMENTS, DAMAGE_TYPES, ELEMENT_COMBINATIONS, type BaseElement, type DamageType, type ModData, type Snapshot, type WeaponData } from '../types.ts';
import { lookup } from '../lookup.ts';
import { byCodeUnit } from '../sort.ts';
import { isPositive } from '../numbers.ts';

/** The eight standard mod slots. */
const STANDARD_SLOTS = 8;

export type Objective = 'ttk' | 'dps' | 'kpm' | 'group';

export interface BruteForceRequest {
  weapon: string;
  enemy?: string;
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
  /** How many of the best combinations to simulate (default: 40 x limit, at least 200). */
  rerank?: number;
  /** Shortlist size. Omitted: as many candidates as `maxEvaluations` allows. */
  pool?: number;
  /** Upper bound on combinations to evaluate; decides the automatic shortlist size. */
  maxEvaluations?: number;
  /** Every candidate mod, no shortlist, however many combinations that is. */
  allCombinations?: boolean;
  /** How many builds to return. */
  limit?: number;
  /**
   * Worker threads; 1 runs in the calling thread. Default: every core. Workers load the snapshot
   * from `snapshotPath` (default: the bundled one), so a snapshot built in memory runs in-thread.
   */
  workers?: number;
  snapshotPath?: string;
  /** Called with (combinations evaluated, combinations planned) while the search runs. */
  onProgress?: (done: number, total: number) => void;
  /** Aborting it stops the worker threads; the search then rejects with the signal's reason. */
  signal?: AbortSignal;
}

/** Everything a shard needs to walk the tree; plain data so it can cross into a worker. */
export interface BruteForcePlan {
  weapon: string;
  objective: Objective;
  /** Kills in the run the time to kill is averaged over (HitOptions.kills). */
  kills: number;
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
  /** Damage types every build must carry. */
  requireStatus: DamageType[];
  base: Partial<Build>;
  simulate: boolean;
  steelPath: boolean;
  eximus: boolean;
  overguard?: number;
  attenuation?: string | AttenuationProfile | null;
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
}

export interface ShardResult {
  top: ScoredCombination[];
  evaluated: number;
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
  warnings: string[];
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
  elapsedMs: number;
  workers: number;
  /** Where the combinations were scored, when not on the server's threads ("GPU: <adapter>"). */
  device?: string;
  exhaustive: boolean;
  candidates: string[];
  leftOut: string[];
  builds: BruteForceBuild[];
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

/** The base element a mod adds, if any: what decides its place in the elemental hierarchy. */
export function modElement(mod: ModData | undefined): BaseElement | null {
  for (const effect of mod?.effects ?? []) {
    if (effect.target === 'element' && effect.element && (BASE_ELEMENTS as readonly string[]).includes(effect.element) && effect.value > 0) {
      return effect.element as BaseElement;
    }
  }
  return null;
}

/** Innate base elements of the profile the build fires, in the hierarchy's HCET order. */
function innateElements(weapon: WeaponData, base: Partial<Build>): BaseElement[] {
  const stats = incarnonFormOn(weapon, base) && weapon.incarnonForm ? weapon.incarnonForm : statsForMode(weapon, base.mode).stats;
  const bonus = weaponElementBonus(weapon, base.elementBonus);
  return BASE_ELEMENTS.filter((element) => (lookup(stats, element) ?? 0) > 0 || bonus?.type === element);
}

/** Which damage types a hierarchy produces: the key for "these two orders are the same build". */
function pairingSignature(hierarchy: BaseElement[]): string {
  const result: string[] = [];
  for (let index = 0; index < hierarchy.length; index += 2) {
    const first = hierarchy[index];
    const second = lookup(hierarchy, index + 1);
    if (!second) { result.push(first); continue; }
    const combined = Object.entries(ELEMENT_COMBINATIONS).find(([, pair]) => pair.includes(first) && pair.includes(second));
    result.push(combined ? combined[0] : `${first}+${second}`);
  }
  result.sort(byCodeUnit);
  return result.join(',');
}

/**
 * Slot orders worth evaluating for a set of mods: one per distinct elemental pairing.
 * Non-elemental mods keep their place; elemental mods are grouped by element, in the order of
 * each permutation of the distinct elements.
 */
export function elementalOrders(mods: BuildMod[], elementOf: (name: string) => BaseElement | null, innate: BaseElement[]): BuildMod[][] {
  const distinct: BaseElement[] = [];
  for (const mod of mods) {
    const element = elementOf(mod.name);
    if (element && !distinct.includes(element)) distinct.push(element);
  }
  if (distinct.length < 2) return [mods];

  const orders: BuildMod[][] = [];
  const seen = new Set<string>();
  const permute = (rest: BaseElement[], chosen: BaseElement[]): void => {
    if (!rest.length) {
      const hierarchy = [...chosen, ...innate.filter((element) => !chosen.includes(element))];
      const signature = pairingSignature(hierarchy);
      if (seen.has(signature)) return;
      seen.add(signature);
      const plain = mods.filter((mod) => !elementOf(mod.name));
      const elemental = chosen.flatMap((element) => mods.filter((mod) => elementOf(mod.name) === element));
      orders.push([...elemental, ...plain]);
      return;
    }
    for (let i = 0; i < rest.length; i++) permute([...rest.slice(0, i), ...rest.slice(i + 1)], [...chosen, rest[i]]);
  };
  permute(distinct, []);
  return orders;
}

/** What planning a brute force works from: the request read once, and what it decided so far. */
interface PlanContext {
  snapshot: Snapshot;
  request: BruteForceRequest;
  weapon: WeaponData;
  enemy: Snapshot['enemies'][string];
  objective: Objective;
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
  const fittingMods = searchableMods(context.snapshot, context.weapon, excluded)
    .filter((mod) => !fixedNames.has(mod.name))
    .filter((mod) => !mod.incompatible.some((other) => fixedNames.has(other)));
  const names = new Set(fittingMods.map((mod) => mod.name));
  const all = fittingMods.filter((mod) => !names.has(`Primed ${mod.name}`));
  const outclassed = fittingMods.filter((mod) => names.has(`Primed ${mod.name}`)).map((mod) => mod.name);
  if (outclassed.length) context.assumptions.push(`Primed versions only: ${outclassed.join(', ')} not searched`);
  return all;
}

/** The greedy search's best builds, without the fixed mods: the company candidates are ranked in. */
function greedySeeds(context: PlanContext, excluded: Set<string>, fixedNames: Set<string>): string[][] {
  const { snapshot, request, weapon, objective, enemy, level, capacity, maxForma, base, exilus, freeSlots } = context;
  const seed = search(snapshot, {
    weapon: weapon.name, objective, enemy: enemy.name, level, capacity, maxForma,
    exclude: [...excluded], mustInclude: [...fixedNames].filter((name) => name !== exilus?.name),
    eximus: request.eximus, overguard: request.overguard, steelPath: request.steelPath,
    attenuation: request.attenuation, base, limit: 3,
  });
  // The greedy seed already leaves the riven's slot free; the trim drops the fixed mods' share.
  return seed.builds.map((build) => build.mods.map((mod) => mod.name).filter((name) => !fixedNames.has(name)).slice(0, freeSlots));
}

type ModScorer = (mods: BuildMod[], exilus: BuildMod | null) => number;

/**
 * Exilus slot, when none is pinned: the Exilus mod that does most for the greedy builds (and
 * still fits) takes it, before the ranking, so set pieces in the eight slots are valued with it.
 * shortcut: picked once on the greedy builds, not searched per combination; pin one with --fixed to override.
 */
function pickExilus(context: PlanContext, seedSets: string[][], scoreOf: ModScorer, excluded: Set<string>): void {
  const { snapshot, weapon, capacity, maxForma, fixed } = context;
  const fitsWith = (set: string[], drain: number): boolean => {
    const fit = fitMods(fitEntries(context, set.map((name) => ({ name, rank: snapshot.mods[name].maxRank }))), weapon, capacity - drain);
    return fit.drain <= capacity - drain && (maxForma === null || fit.formaNeeded <= maxForma);
  };
  const bestWith = (candidate: BuildMod | null): number => Math.max(...seedSets
    .filter((set) => fitsWith(set, exilusCost(snapshot, weapon, candidate, maxForma).drain))
    .map((set) => scoreOf([...fixed, ...set.map((name) => ({ name }))], candidate)));
  let best = bestWith(null);
  for (const mod of searchableMods(snapshot, weapon, excluded, true)) {
    const candidate: BuildMod = { name: mod.name, rank: mod.maxRank };
    const score = bestWith(candidate);
    if (score > best) [best, context.exilus, context.exilusPicked] = [score, candidate, true];
  }
}

/** A seed set with `name` added, or swapped into each of its slots when it is full. */
function trialsOf(set: string[], name: string, freeSlots: number): string[][] {
  return set.length < freeSlots ? [[...set, name]] : set.map((_, slot) => set.map((other, i) => (i === slot ? name : other)));
}

/** Candidates best first, each worth the best score of a greedy build with it swapped in. */
function rankInSeeds(context: PlanContext, all: ModData[], seedSets: string[][], scoreOf: ModScorer): string[] {
  const value = new Map<string, number>();
  for (const mod of all) {
    let best = -Infinity;
    const trials = seedSets.flatMap((set) => trialsOf(set, mod.name, context.freeSlots)).filter((trial) => new Set(trial).size === trial.length);
    for (const trial of trials) best = Math.max(best, scoreOf([...context.fixed, ...trial.map((name) => ({ name }))], context.exilus));
    value.set(mod.name, best);
  }
  return all.map((mod) => mod.name).sort((a, b) => (value.get(b) ?? -Infinity) - (value.get(a) ?? -Infinity));
}

/**
 * Every ranked mod when the full set fits the budget; otherwise the best-ranked that do, plus the
 * greedy builds' mods and the two best mods of every base element.
 */
function shortlist(context: PlanContext, ranked: string[], seedSets: string[][], maxEvaluations: number): { candidates: string[]; exhaustive: boolean } {
  const { request, freeSlots, snapshot } = context;
  if (request.pool === undefined && combinationBound(ranked.length, freeSlots) <= maxEvaluations) return { candidates: ranked, exhaustive: true };
  let size = request.pool ?? freeSlots;
  if (request.pool === undefined) {
    while (size < ranked.length && combinationBound(size + 1, freeSlots) <= maxEvaluations) size++;
  }
  size = Math.max(0, Math.min(size, ranked.length));
  const keep = new Set<string>(seedSets.flat());
  for (const element of BASE_ELEMENTS) {
    ranked.filter((name) => modElement(snapshot.mods[name]) === element).slice(0, 2).forEach((name) => keep.add(name));
  }
  for (const name of ranked) {
    if (keep.size >= size) break;
    keep.add(name);
  }
  const candidates = ranked.filter((name) => keep.has(name));
  return { candidates, exhaustive: candidates.length === ranked.length };
}

/** A kept drawback twin (Heavy Caliber) is only usable next to its clean mod (Serration): keep both. */
function addTwins(candidates: string[], all: ModData[]): void {
  const shortlistTwins = drawbackTwins(all);
  for (const name of [...candidates]) {
    const clean = shortlistTwins.get(name);
    if (clean && !candidates.includes(clean)) candidates.push(clean);
  }
}

function objectiveAssumption(objective: Objective, enemy: string, level: number): string {
  return {
    ttk: `Objective: kill ${enemy} at level ${String(level)} as fast as possible`,
    dps: `Objective: highest damage per second against ${enemy} at level ${String(level)}, status damage included`,
    group: `Objective: fastest clear of ${String(GROUP_SIZE)} ${enemy} at level ${String(level)} in range of each other (Electricity, Gas and Blast spread to the others)`,
    kpm: `Objective: most kills per minute of ${enemy} at level ${String(level)}, one after the other (reloads between kills count)`,
  }[objective];
}

function capacityAssumption(capacity: number, maxForma: number | null): string {
  const catalyst = capacity === 60 ? ' (Orokin Catalyst)' : '';
  const forma = maxForma !== null ? `, at most ${String(maxForma)} Forma` : '';
  return `${String(capacity)} capacity${catalyst}${forma}`;
}

/** The target, and what the player fixed: mods, buffs, Incarnon, arcanes. */
function settingAssumptions(context: PlanContext, requireStatus: DamageType[]): string[] {
  const { request } = context;
  const lines = [capacityAssumption(context.capacity, context.maxForma), objectiveAssumption(context.objective, context.enemy.name, context.level)];
  if (request.steelPath) lines.push('Steel Path: target health and shields x2.5 (armour unchanged)');
  if (request.eximus) lines.push('Eximus target: raised base health/shields and Overguard');
  if (requireStatus.length) lines.push(`Every build carries ${requireStatus.join(', ')} damage`);
  return [...lines, ...loadoutAssumptions(context)];
}

/** The mods the player fixed: an Exilus mod picked here is not one. */
function pinnedMods({ fixed, exilus, exilusPicked }: PlanContext): BuildMod[] {
  return [...fixed, ...(exilus && !exilusPicked ? [exilus] : [])];
}

const arcaneName = (entry: string | { name: string }): string => (typeof entry === 'string' ? entry : entry.name);

/** What the player fixed: mods, buffs, Incarnon, arcanes. */
function loadoutAssumptions(context: PlanContext): string[] {
  const { base } = context;
  const lines: string[] = [];
  const pinned = pinnedMods(context);
  const modLabel = (mod: BuildMod): string => `${mod.name} R${String(mod.rank)}`;
  if (pinned.length) lines.push(`Fixed mods: ${pinned.map(modLabel).join(', ')}`);
  const strength = base.abilityStrength ? ` at ${String(base.abilityStrength)}% Ability Strength` : '';
  if (base.buffs?.length) lines.push(`Buffs: ${base.buffs.join(', ')}${strength}`);
  if (base.incarnon?.length) lines.push(`Incarnon: ${base.incarnon.join(', ')}`);
  if (base.arcanes?.length) lines.push(`Arcanes: ${base.arcanes.map(arcaneName).join(', ')}`);
  return lines;
}

/** Notes on the shortlist and assumptions on the Exilus slot and aiming, in the order the result shows them. */
function closingLines(context: PlanContext, shortlisted: { candidates: string[]; ranked: string[]; exhaustive: boolean; maxEvaluations: number }, aimingOnly: string[]): void {
  const { assumptions, notes, exilus, base } = context;
  const { candidates, ranked, exhaustive, maxEvaluations } = shortlisted;
  if (!exhaustive) {
    notes.push(
      `Exhaustive over the ${String(candidates.length)} best-ranked of ${String(ranked.length)} candidate mods `
      + `(budget ${maxEvaluations.toLocaleString('en-US')}); raise --max-evals or --pool to widen it.`,
    );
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

/** The weapon and the enemy the request names. */
function requestTarget(snapshot: Snapshot, request: BruteForceRequest): { weapon: WeaponData; enemy: Snapshot['enemies'][string] } {
  const weapon = lookup(snapshot.weapons, request.weapon);
  if (!weapon) throw new InputError(`unknown weapon: ${request.weapon}`, 'unknown_weapon');
  const enemyName = request.enemy ?? 'Bombard';
  const enemy = lookup(snapshot.enemies, enemyName);
  if (!enemy) throw new InputError(`unknown enemy: ${enemyName}`, 'unknown_enemy');
  return { weapon, enemy };
}

/** The request read and checked: weapon, target, base, fixed mods and the riven's slot. */
function planContext(snapshot: Snapshot, request: BruteForceRequest): PlanContext {
  const { weapon, enemy } = requestTarget(snapshot, request);
  const requireStatus = requiredStatus(request);
  const assumptions: string[] = [];
  const base = planBase(weapon, request, assumptions);
  const { fixed, exilus } = fixedMods(snapshot, weapon, request);
  checkFixedClashes(snapshot, fixedNamesOf({ fixed, exilus }));
  const { freeSlots, rivenMod } = rivenSlot(base, fixed, assumptions);
  return {
    snapshot, request, weapon, enemy, base, fixed, exilus, rivenMod, freeSlots, requireStatus, assumptions,
    objective: request.objective ?? 'ttk',
    level: request.level ?? 150,
    capacity: request.capacity ?? 60,
    maxForma: request.maxForma ?? null,
    exilusPicked: false,
    notes: [],
  };
}

/**
 * Validates the request and decides the candidate set.
 *
 * The shortlist (when the full set is too large) is ranked by how much each mod is worth inside
 * the greedy search's best builds: the score of each build with that mod swapped into its best
 * slot. That measures a mod in the company it would actually keep, which a mod-on-its-own score
 * does not (Vital Sense is worthless alone and essential next to Point Strike). The two best mods
 * of every base element are always kept, because the best elemental pairing is the decision a
 * greedy seed is most likely to get wrong.
 */
export function planBruteForce(snapshot: Snapshot, request: BruteForceRequest): BruteForcePlan {
  const maxEvaluations = request.allCombinations ? Infinity : request.maxEvaluations ?? 2_000_000;
  const context = planContext(snapshot, request);
  const { weapon, objective, base, requireStatus } = context;
  const fixedNames = fixedNamesOf(context);
  checkFixedFit(context);

  const excluded = new Set((request.exclude ?? []).map((name) => name.toLowerCase()));
  const aimingOnly = aimingOnlyMods(snapshot, weapon, base, excluded);
  const all = searchCandidates(context, excluded, fixedNames);

  // Rank the candidates in the company of the greedy search's best builds.
  const scaled = scaleTarget(snapshot, request, context.enemy, context.level);
  const scoreOf = makeScorer(snapshot, weapon.name, base, {
    scaled, objective, attenuation: request.attenuation, mode: request.simulate === false ? 'plain' : 'steady', kills: request.kills ?? DEFAULT_KILLS,
  });
  const seedSets = greedySeeds(context, excluded, fixedNames);
  if (!context.exilus) pickExilus(context, seedSets, scoreOf, excluded);
  const ranked = rankInSeeds(context, all, seedSets, scoreOf);
  const { candidates, exhaustive } = shortlist(context, ranked, seedSets, maxEvaluations);
  addTwins(candidates, all);
  const leftOut = ranked.filter((name) => !candidates.includes(name));

  context.assumptions.push(...settingAssumptions(context, requireStatus));
  closingLines(context, { candidates, ranked, exhaustive, maxEvaluations }, aimingOnly);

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
    requireStatus,
    base,
    simulate: request.simulate !== false,
    kills: request.kills ?? DEFAULT_KILLS,
    steelPath: Boolean(request.steelPath),
    eximus: Boolean(request.eximus),
    overguard: request.overguard,
    attenuation: request.attenuation,
    assumptions: context.assumptions,
    notes: context.notes,
  };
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
}

/** A hit's score for the objective, `tie` applied; -Infinity when it never kills. */
function objectiveValue(hit: ReturnType<typeof hitEnemy>, objective: Objective, tie: number): number {
  if (objective === 'dps') return hit.totalDps * tie;
  if (objective === 'kpm') return hit.killsPerMinute > 0 ? hit.killsPerMinute * tie : -Infinity;
  if (objective === 'group') return hit.groupTimeToKill ? tie / hit.groupTimeToKill : -Infinity;
  if (hit.timeToKill === null) return -Infinity;
  // Builds that one-shot all share a kill time; the harder hit wins the tie (at most a 1e-4
  // relative nudge, so it never reorders builds whose times really differ).
  return (1 / Math.max(hit.timeToKill, 1e-9)) * (1 + 1e-4 * Math.min(1, Math.log10(1 + hit.damagePerShotHealth) / 10)) * tie;
}

/** Score of one mod list: higher is better for either objective. Invalid builds score -Infinity. */
export function makeScorer(snapshot: Snapshot, weapon: string, base: Partial<Build>, target: ScorerTarget): ModScorer {
  const { scaled, objective, attenuation, mode = 'plain', requireStatus = [], kills = 1 } = target;
  return (mods, exilus) => {
    try {
      const resolved = resolveBuild(snapshot, { ...base, weapon, mods: exilus ? [...mods, exilus] : mods });
      if (requireStatus.some((type) => !isPositive(resolved.damage.perProjectile[type] ?? 0))) return -Infinity;
      const hit = hitEnemy(snapshot, resolved, scaled, { attenuation, steadyStatus: mode === 'steady', simulate: mode === 'simulate', kills, targets: objective === 'group' ? GROUP_SIZE : undefined });
      return objectiveValue(hit, objective, 1 - 1e-9 * tiePenalty(snapshot, mods));
    } catch {
      return -Infinity;
    }
  };
}

/**
 * Walks the combination tree and scores this shard's share of the leaves.
 *
 * A node is a set of candidates (in candidate order) that fits. Its children add one later
 * candidate; an infeasible child is pruned with its whole subtree, which is sound because adding
 * a mod never lowers drain or Forma. A node is a leaf when it is full, or when no later candidate
 * fits (a seven-mod build is the answer when nothing else fits the capacity).
 */
export function runShard(snapshot: Snapshot, plan: BruteForcePlan, options: ShardOptions = {}): ShardResult {
  const { shard = 0, shards = 1, limit = 5, onProgress } = options;
  const { mods, clashes, fits, scoreSet, twinsOk } = leafScorer(snapshot, plan);
  const top: ScoredCombination[] = [];
  const keep = (candidate: ScoredCombination): void => {
    if (top.length >= limit && candidate.score <= top[top.length - 1].score) return;
    top.push(candidate);
    top.sort((a, b) => b.score - a.score);
    if (top.length > limit) top.pop();
  };

  let leaf = 0;
  let evaluated = 0;
  // Progress in full-size combinations (the plan's total): a pruned branch counts every full set
  // it would have held, a full set counts one, so the count ends exactly at the total.
  const size = Math.min(plan.freeSlots, mods.length);
  let covered = 0;
  let steps = 0;
  const advance = (amount: number): void => {
    covered += amount;
    if (onProgress && ++steps % 4096 === 0) onProgress(covered);
  };
  const visit = (chosen: number[]): void => {
    const current = leaf++;
    if (current % shards !== shard) return;
    if (!twinsOk(chosen)) return;
    const { best, orders } = scoreSet(chosen);
    evaluated += orders;
    if (best && Number.isFinite(best.score)) keep(best);
  };

  const walk = (chosen: number[], start: number): void => {
    if (chosen.length === size) advance(1);
    if (chosen.length === plan.freeSlots) { visit(chosen); return; }
    let extended = false;
    for (let i = start; i < mods.length; i++) {
      const pruned = (): void => { advance(binomial(mods.length - i - 1, size - chosen.length - 1)); };
      if (chosen.some((j) => clashes[i].has(j) || clashes[j].has(i))) { pruned(); continue; }
      const next = [...chosen, i];
      if (!fits(next)) { pruned(); continue; }
      extended = true;
      walk(next, i + 1);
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
      if (chosen.some((j) => clashes[i].has(j) || clashes[j].has(i))) continue;
      if (fits([...chosen, i])) return true;
    }
    return false;
  };
  walk([], 0);
  onProgress?.(covered);
  return { top, evaluated, combinations: leaf };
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
  const scoreOf = makeScorer(snapshot, weapon.name, plan.base, { scaled, objective: plan.objective, attenuation: plan.attenuation, mode: plan.simulate ? 'steady' : 'plain', requireStatus: plan.requireStatus, kills: plan.kills });
  const innate = innateElements(weapon, plan.base);
  const exilusDrain = exilusCost(snapshot, weapon, plan.exilus, plan.maxForma).drain;

  const mods = plan.candidates.map((name) => snapshot.mods[name]);
  const elementByName = new Map<string, BaseElement | null>(
    [...plan.fixed.map((mod) => mod.name), ...plan.candidates].map((name) => [name, modElement(snapshot.mods[name])]),
  );
  const elementOf = (name: string): BaseElement | null => elementByName.get(name) ?? null;
  // Incompatibility as index pairs, so the inner loop does not compare strings.
  const index = new Map(plan.candidates.map((name, i) => [name, i]));
  const clashes = mods.map((mod) => new Set(mod.incompatible.map((name) => index.get(name)).filter((i): i is number => i !== undefined)));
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

  const scoreSet = (chosen: number[]): { best: ScoredCombination | null; orders: number } => {
    const set: BuildMod[] = [...plan.fixed, ...chosen.map((i) => ({ name: plan.candidates[i] }))];
    let best: ScoredCombination | null = null;
    let orders = 0;
    for (const order of elementalOrders(set, elementOf, innate)) {
      const score = scoreOf(order, plan.exilus);
      orders++;
      if (!best || score > best.score) best = { mods: order, score };
    }
    return { best, orders };
  };
  const requires = twinRequirements(snapshot, plan);
  const twinsOk = (chosen: number[]): boolean => chosen.every((i) => requires[i] < 0 || chosen.includes(requires[i]));
  return { mods, clashes, fits, scoreSet, twinsOk };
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

function exilusOf(plan: BruteForcePlan): BruteForceBuild['exilus'] {
  return plan.exilus ? { name: plan.exilus.name, rank: plan.exilus.rank ?? 0 } : null;
}

/** Damage composition per projectile, largest first. */
function elementShares(resolved: ReturnType<typeof resolveBuild>): BruteForceBuild['elements'] {
  const total = resolved.damage.projectileTotal || 1;
  return (Object.entries(resolved.damage.perProjectile) as [DamageType, number][])
    .filter(([, amount]) => amount > 0)
    .map(([type, amount]) => ({ type, share: amount / total }))
    .sort((a, b) => b.share - a.share);
}

function simulationOf(hit: ReturnType<typeof hitEnemy>): Pick<BruteForceBuild, 'statusAtKill' | 'damageBySource'> {
  return { statusAtKill: hit.simulation?.atEnd ?? null, damageBySource: hit.simulation?.damageBySource ?? null };
}

/** Full report for one winning combination. */
function describe(snapshot: Snapshot, plan: BruteForcePlan, scaled: ScaledEnemy, combination: ScoredCombination): BruteForceBuild {
  const weapon = snapshot.weapons[plan.weapon];
  const fixedNames = new Set(plan.fixed.map((mod) => mod.name));
  const input = { ...plan.base, weapon: weapon.name, mods: plan.exilus ? [...combination.mods, plan.exilus] : combination.mods };
  const resolved = resolveBuild(snapshot, input);
  const hit = hitEnemy(snapshot, resolved, scaled, { attenuation: plan.attenuation, simulate: plan.simulate, input, kills: plan.kills, targets: plan.objective === 'group' ? GROUP_SIZE : undefined });
  const { fit, exilusDrain, exilusForma } = combinationFit(snapshot, plan, combination);
  return {
    mods: fit.entries.map((entry) => ({ ...entry, fixed: fixedNames.has(entry.name) || entry.name === 'Riven' })),
    riven: resolved.rivenLines,
    arcanes: (plan.base.arcanes ?? []).map((entry) => (typeof entry === 'string' ? { name: entry } : { name: entry.name, rank: entry.rank })),
    exilus: exilusOf(plan),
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
    critChance: resolved.critChance,
    critMultiplier: resolved.critMultiplier,
    statusChance: resolved.statusChance,
    multishot: resolved.multishot,
    elements: elementShares(resolved),
    ...simulationOf(hit),
    warnings: [...resolved.warnings, ...hit.warnings],
  };
}

function mergeTop(results: ShardResult[], limit: number): ScoredCombination[] {
  return results.flatMap((result) => result.top).sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Where worker threads load the snapshot from, how many run, and how the caller follows or stops them. */
interface WorkerRun {
  snapshotPath: string | undefined;
  workers: number;
  limit: number;
  onProgress?: (done: number) => void;
  signal?: AbortSignal;
}

/** An aborted signal's reason as an Error (an AbortSignal's default reason already is one). */
function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error(String(reason));
}

function runInWorkers(plan: BruteForcePlan, run: WorkerRun): Promise<ShardResult[]> {
  const { snapshotPath, workers, limit, onProgress, signal } = run;
  const progress = new Array<number>(workers).fill(0);
  return Promise.all(Array.from({ length: workers }, (_, shard) => new Promise<ShardResult>((resolve, reject) => {
    const worker = new Worker(new URL('./bruteforce-worker.ts', import.meta.url), {
      workerData: { plan, snapshotPath, shard, shards: workers, limit },
    });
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
  })));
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
    capacity: request.capacity, maxForma: request.maxForma, exclude: request.exclude,
    mustInclude: (request.fixed ?? []).map((entry) => (typeof entry === 'string' ? entry : entry.name)),
    simulate: request.simulate, kills: request.kills, base: request.base, limit: 1, chooseArcane: true,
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
    notes: [`Arcanes chosen with the mods: the quick search's best ${String(results.length)} arcane set${results.length === 1 ? '' : 's'} (${results.map(label).join('; ')}) each got a full brute force; ${label(best)} won.`, ...best.notes],
  };
}

export async function bruteForce(snapshot: Snapshot, request: BruteForceRequest): Promise<BruteForceResult> {
  if (!request.chooseArcane) return bruteForceOnce(snapshot, request);
  const started = performance.now();
  const sets = arcaneSetsFor(snapshot, request);
  const { onProgress } = request;
  const results: BruteForceResult[] = [];
  for (const [index, arcanes] of sets.entries()) {
    results.push(await bruteForceOnce(snapshot, {
      ...request,
      base: { ...(request.base ?? {}), arcanes },
      onProgress: onProgress && ((done, total) => { onProgress(index * total + done, sets.length * total); }),
    }));
  }
  return bestArcaneSet(results, performance.now() - started);
}

/** The worker threads asked for, every core by default, at most 64. */
function threadCount(request: BruteForceRequest): number {
  return Math.max(1, Math.min(request.workers ?? availableParallelism(), 64));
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
  return plan.simulate ? Math.max(request.rerank ?? limit * 40, 200, limit) : limit;
}

async function bruteForceOnce(snapshot: Snapshot, request: BruteForceRequest): Promise<BruteForceResult> {
  const started = performance.now();
  request.signal?.throwIfAborted();
  const plan = planBruteForce(snapshot, request);
  const limit = request.limit ?? 5;
  // Small trees are not worth a thread start-up each.
  const workers = !workersCanLoad(snapshot, request) || plan.plannedCombinations < 2000 ? 1 : threadCount(request);
  const { onProgress } = request;
  const progress = onProgress && ((done: number) => { onProgress(Math.min(done, plan.plannedCombinations), plan.plannedCombinations); });
  const pool = rerankPool(plan, request, limit);
  const shards = workers === 1
    ? [runShard(snapshot, plan, { limit: pool, onProgress: progress })]
    : await queued(() => {
      // Stopped while waiting its turn: no threads to start.
      request.signal?.throwIfAborted();
      return runInWorkers(plan, { snapshotPath: request.snapshotPath, workers, limit: pool, onProgress: progress, signal: request.signal });
    });
  // An in-thread walk cannot be interrupted (it is small: under 2,000 leaves), so check after it.
  request.signal?.throwIfAborted();
  // Every worker counts every leaf it walks, so one shard's count is the tree's.
  return report(snapshot, plan, mergeTop(shards, pool), {
    limit, pool, workers, started,
    combinations: shards[0]?.combinations ?? 0,
    evaluated: shards.reduce((sum, shard) => sum + shard.evaluated, 0),
  });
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
  gpu: { combinations: number; elapsedMs: number; adapter?: string; drift?: number },
): Promise<BruteForceResult> {
  const started = performance.now() - gpu.elapsedMs;
  const plan = gpuPlan(snapshot, request);
  const limit = request.limit ?? 5;
  const pool = rerankPool(plan, request, limit);
  checkCombinations(plan, combinations);
  // About 35 µs a build: below a few thousand combinations a thread's start-up costs more than it saves.
  const workers = workersCanLoad(snapshot, request) ? Math.max(1, Math.min(request.workers ?? availableParallelism(), 64, Math.ceil(combinations.length / 1500))) : 1;
  const parts = workers === 1
    ? [scoreCombinations(snapshot, plan, combinations, pool)]
    : await scoreInWorkers(plan, { snapshotPath: request.snapshotPath, workers, limit: pool }, combinations);
  const top = mergeTop(parts.map((part) => ({ ...part, combinations: 0 })), pool);
  const result = report(snapshot, plan, top, {
    limit, pool, workers, started, combinations: gpu.combinations,
    evaluated: parts.reduce((sum, part) => sum + part.evaluated, 0),
  });
  result.device = gpu.adapter ? `GPU: ${gpu.adapter}` : 'GPU';
  const on = gpu.adapter ? ` on ${gpu.adapter}` : '';
  result.notes.unshift(
    `GPU pre-filter${on}: all ${gpu.combinations.toLocaleString('en-US')} combinations scored with a reduced model; `
    + `the best ${combinations.length.toLocaleString('en-US')} were scored exactly. A build the reduced model ranks far too low can be missed.`,
  );
  if (gpu.drift !== undefined && gpu.drift > 1e-3) {
    result.notes.unshift(`GPU and JS reduced models disagree by ${(gpu.drift * 100).toFixed(2)}%: the shader may be out of date.`);
  }
  return result;
}

function candidateIndex(index: Map<string, number>, name: string): number {
  const found = index.get(name);
  if (found === undefined) throw new InputError(`${name} is not a candidate of this search`, 'invalid_argument');
  return found;
}

/** Scores a list of combinations (candidate names) exactly; infeasible ones are skipped. */
export function scoreCombinations(snapshot: Snapshot, plan: BruteForcePlan, combinations: string[][], limit: number): { top: ScoredCombination[]; evaluated: number } {
  const index = new Map(plan.candidates.map((name, i) => [name, i]));
  const { clashes, fits, scoreSet, twinsOk } = leafScorer(snapshot, plan);
  const top: ScoredCombination[] = [];
  let evaluated = 0;
  for (const names of combinations) {
    const picked = names.map((name) => candidateIndex(index, name)).sort((a, b) => a - b);
    if (picked.some((i) => picked.some((j) => clashes[i].has(j))) || !twinsOk(picked) || !fits(picked)) continue;
    const { best, orders } = scoreSet(picked);
    evaluated += orders;
    if (best && Number.isFinite(best.score)) top.push(best);
  }
  top.sort((a, b) => b.score - a.score);
  return { top: top.slice(0, limit), evaluated };
}

/**
 * Warm workers for the exact pass, per snapshot path: a thread spends ~0.4 s loading the snapshot,
 * longer than its share of a 20,000-build shortlist takes, so they are kept between requests.
 * Unref'd, so they never keep the process alive.
 */
const exactPool = new Map<string, Worker[]>();

/** Starts (or tops up) the exact-pass workers, e.g. while the GPU is still busy. */
export function warmExactPool(snapshotPath?: string, workers = availableParallelism()): Worker[] {
  const key = snapshotPath ?? '';
  const pool = exactPool.get(key) ?? [];
  exactPool.set(key, pool);
  while (pool.length < Math.min(workers, 64)) {
    const worker = new Worker(new URL('./bruteforce-worker.ts', import.meta.url), { workerData: { snapshotPath, persistent: true } });
    worker.unref();
    // A dead worker leaves the pool; the next request starts a fresh one.
    worker.on('exit', () => pool.splice(pool.indexOf(worker) >>> 0, 1));
    pool.push(worker);
  }
  return pool;
}

/**
 * Searches that use worker threads run one at a time, in arrival order. Two requests on the warm
 * pool would both listen for the first answer and take each other's results; two tree walks
 * would only fight over the cores.
 */
let searchQueue: Promise<unknown> = Promise.resolve();
function queued<T>(work: () => Promise<T>): Promise<T> {
  const run = searchQueue.then(work);
  // A failed search must not stall the ones behind it.
  searchQueue = run.catch(() => undefined);
  return run;
}

/** Runs one job per warm worker (see bruteforce-worker.ts for the job kinds) and collects the results. */
export function runOnPool<T>(snapshotPath: string | undefined, jobs: object[]): Promise<T[]> {
  return queued(() => runJobs<T>(snapshotPath, jobs));
}

function runJobs<T>(snapshotPath: string | undefined, jobs: object[]): Promise<T[]> {
  const pool = warmExactPool(snapshotPath, jobs.length);
  return Promise.all(jobs.map((job, shard) => new Promise<T>((resolve, reject) => {
    const worker = pool[shard];
    const done = (message: { type: 'done'; result: T } | { type: 'error'; message: string }): void => {
      worker.off('error', failed);
      if (message.type === 'done') resolve(message.result);
      else reject(new Error(message.message));
    };
    const failed = (error: Error): void => { worker.off('message', done); reject(error); };
    worker.once('message', done);
    worker.once('error', failed);
    worker.postMessage(job);
  })));
}

/** scoreCombinations split across warm worker threads, one slice of the list each. */
function scoreInWorkers(plan: BruteForcePlan, run: WorkerRun, combinations: string[][]) {
  const { snapshotPath, workers, limit } = run;
  const size = Math.ceil(combinations.length / workers);
  return runOnPool<{ top: ScoredCombination[]; evaluated: number }>(snapshotPath, Array.from({ length: workers }, (_, shard) => (
    { kind: 'combinations', plan, limit, combinations: combinations.slice(shard * size, (shard + 1) * size) })));
}

/** The plan a GPU search runs on: every candidate (no shortlist), at most 64 of them (two 32-bit masks). */
export function gpuPlan(snapshot: Snapshot, request: BruteForceRequest): BruteForcePlan {
  const plan = planBruteForce(snapshot, { ...request, allCombinations: true });
  const kept = plan.candidates.slice(0, GPU_CANDIDATES);
  const dropped = plan.candidates.slice(GPU_CANDIDATES);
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

/** Simulates the best few (when asked), describes the winners and fills in the result. */
function report(
  snapshot: Snapshot,
  plan: BruteForcePlan,
  ranked: ScoredCombination[],
  run: { limit: number; pool: number; workers: number; started: number; combinations: number; evaluated: number },
): BruteForceResult {
  const { limit, pool, workers, started, combinations, evaluated } = run;
  const scaled = scaleTarget(snapshot, plan, snapshot.enemies[plan.enemy], plan.level);
  let winners = ranked;
  if (plan.simulate) {
    const simulated = makeScorer(snapshot, plan.weapon, plan.base, { scaled, objective: plan.objective, attenuation: plan.attenuation, mode: 'simulate', requireStatus: plan.requireStatus, kills: plan.kills });
    winners = winners
      .map((winner) => ({ ...winner, score: simulated(winner.mods, plan.exilus) }))
      .sort((a, b) => b.score - a.score);
  }
  winners = winners.slice(0, limit);
  const notes = [...plan.notes];
  if (plan.simulate) notes.push(`Ranked with a fast estimate of the status build-up; the best ${String(pool)} were simulated over the fight for the final order.`);
  if (!winners.length) {
    notes.push(plan.requireStatus.length
      ? `No combination of the candidates fits the capacity and Forma limits and carries ${plan.requireStatus.join(', ')}.`
      : 'No combination of the candidates fits the capacity and Forma limits.');
  }
  return {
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
    builds: winners.map((winner) => describe(snapshot, plan, scaled, winner)),
    assumptions: plan.assumptions,
    notes,
  };
}
