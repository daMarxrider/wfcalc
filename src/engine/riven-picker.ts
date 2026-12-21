/**
 * Riven picker: for every riven a weapon can roll (three positive stats, one negative, every stat
 * at its maximum), which mod of the player's build it should replace.
 *
 * Values: the +3 -1 layout at the best roll (wiki: Riven Mods, disposition 1.2 for every weapon);
 * the negative stat at its largest magnitude, the worst case. At most one spliced stat per riven.
 *
 * Many stats do nothing to damage (zoom, recoil, ammo, projectile speed, punch through, a faction
 * other than the target's), so rivens are grouped by the effects that do: each group is scored once
 * with the exact engine and the result applies to every riven in it.
 *
 * A riven carrying a combined element (Viral) can make one of the build's element mods (the Cold
 * or Toxin one) redundant: after the best replacement is known, each of those mods is also tried
 * against every other mod that fits the weapon.
 *
 * Capacity is not checked: the riven takes the replaced mod's slot whatever the drain. It only
 * takes a standard slot: the Exilus and stance mods (`fixed`) always stay. A build that already
 * holds a riven (`replaceRiven`) can only swap that riven: every other mod stays (#358).
 */
import { fireModeChoices, type Build, type BuildMod } from './build.ts';
import { makeScorer, scaleTarget, runOnPool } from './bruteforce.ts';
import { elementalOrders, modElement } from './element-orders.ts';
import type { ScaledEnemy } from './enemy.ts';
import { DEFAULT_KILLS } from './damage.ts';
import { hasRivenSlot, rivenClass, rivenEffects, RIVEN_ATTRIBUTES, type RivenSpec } from './riven.ts';
import { pickFireMode, searchableMods } from './search.ts';
import { BASE_ELEMENTS, ELEMENT_COMBINATIONS, type BaseElement, type Snapshot } from '../types.ts';
import { vectorModel, type GpuModel, type ModelItem, type ModelPlan } from './gpu-model.ts';
import { InputError } from '../errors.ts';
import { availableParallelism } from 'node:os';
import { currentModName, loadSnapshot } from '../data.ts';
import { lookup } from '../lookup.ts';

export interface RivenPickerRequest {
  weapon: string;
  /** The build's mods (Build tab), riven excluded. */
  mods: BuildMod[];
  /** The build already holds a riven (left out of `mods`): the new one takes its slot and every mod stays. */
  replaceRiven?: boolean;
  /** Mods the riven cannot replace (Exilus, stance slot); Exilus mods in `mods` count as fixed too. */
  fixed?: BuildMod[];
  /** Everything else of the build: arcanes, buffs, Incarnon, conditions... (its riven is ignored). */
  base?: Partial<Build>;
  enemy?: string;
  level?: number;
  steelPath?: boolean;
  eximus?: boolean;
  objective?: 'ttk' | 'dps' | 'kpm' | 'group';
  /** Kills in the run the time to kill is averaged over (default 10, see HitOptions.kills). */
  kills?: number;
  /** How many of the best riven groups to report (default 200). */
  limit?: number;
  /** Only rivens with all of these positive stats (ids), e.g. a riven the player owns. */
  stats?: string[];
  /** Only rivens with this negative stat. */
  malus?: string;
  /** Stats (ids) no riven may carry as a positive (#351 point 5), e.g. ones the player never rolls for. */
  rivenExclude?: string[];
  /** Stats (ids) no riven may carry as its negative. */
  rivenExcludeMalus?: string[];
  /** GPU finish: score only these rivens exactly (the GPU's best), with its counts over all rivens. */
  rivens?: { stats: string[]; malus: string }[];
  gpu?: { rivens: number; replacedCounts: Record<string, number>; elapsedMs: number; adapter?: string };
  workers?: number;
  snapshotPath?: string;
  /** With no mode in `base`: one pass per attack of the weapon (fireModeChoices), the best kept. */
  bestMode?: boolean;
  /** Aborting it stops the worker threads; the picker then rejects with the signal's reason. */
  signal?: AbortSignal;
  /** false: skip the element-mod swap (elementSwap), e.g. when a brute force picks the mods around the riven anyway. Default true. */
  swaps?: boolean;
}

export interface RivenPick {
  stats: string[];
  malus: string;
  /** The riven's stat lines as rolled at maximum. */
  lines: string[];
  /** The build mod the riven replaces ("Riven" when it swaps the build's riven). */
  replaces: string;
  score: number;
  timeToKill: number | null;
  /** With a combined element on the riven: one of its element mods swapped for another mod. */
  swap?: { out: string; in: string; score: number; timeToKill: number | null };
  /** Rivens with the same effect on this target (they differ in stats that do nothing here). */
  equivalent: number;
  /** A few of those, as "+a +b +c -d". */
  examples: string[];
}

export interface RivenPickerResult {
  weapon: string;
  enemy: string;
  level: number;
  objective: 'ttk' | 'dps' | 'kpm' | 'group';
  baseline: { score: number; timeToKill: number | null };
  /** Rivens enumerated, effect groups scored, builds evaluated. */
  rivens: number;
  groups: number;
  evaluated: number;
  workers: number;
  elapsedMs: number;
  /** The best riven groups, best first: one row per distinct effect on this target. */
  picks: RivenPick[];
  /** Where the rivens were scored, when not on the server's threads ("GPU: <adapter>"). */
  device?: string;
  /** For every build mod, how many of all rivens replace it. */
  replacedCounts: Record<string, number>;
  /** The attack the build fires (null: the arsenal profile); set when the picker chose it (bestMode). */
  mode?: string | null;
  assumptions: string[];
}

/** The request's mods split into the slots a riven can take and the ones it cannot (Exilus, stance). */
function splitMods(snapshot: Snapshot, request: RivenPickerRequest): { mods: BuildMod[]; fixed: BuildMod[] } {
  const known = (mod: BuildMod): boolean => Boolean(mod.name && snapshot.mods[mod.name]);
  const current = (mods: BuildMod[]): BuildMod[] => mods.map((mod) => ({ ...mod, name: currentModName(mod.name) }));
  const all = current(request.mods).filter(known);
  const mods = all.filter((mod) => !snapshot.mods[mod.name].isExilus);
  if (!mods.length && !request.replaceRiven) throw new InputError('the build has no mods to replace', 'invalid_argument');
  return { mods, fixed: [...current(request.fixed ?? []).filter(known), ...all.filter((mod) => snapshot.mods[mod.name].isExilus)] };
}

/** The name a riven has in the build's mod list (riven.ts rivenMod). */
const RIVEN_MOD = 'Riven';

/** Placeholder for the riven while elemental orders are tried. */
const RIVEN_SLOT = '\u0000riven';

/** Stats that never change damage in this engine. */
const NEUTRAL_TARGETS = new Set(['zoom', 'recoil', 'ammoMax', 'projectileSpeed', 'punchThrough']);

/** An enumerated riven: always one negative stat. */
type RolledRiven = RivenSpec & { malus: string };

/** Every way to take three items of the list, in order. */
function triples<T>(list: readonly T[]): T[][] {
  const result: T[][] = [];
  list.forEach((first, a) => {
    list.slice(a + 1).forEach((second, b) => {
      for (const third of list.slice(a + b + 2)) result.push([first, second, third]);
    });
  });
  return result;
}

/** Every riven the weapon can roll: three positives (at most one spliced), one malus. */
export function enumerateRivens(snapshot: Snapshot, weaponName: string): RolledRiven[] {
  const weapon = snapshot.weapons[weaponName];
  const table = snapshot.rivenStats[rivenClass(weapon)] ?? {};
  const attributes = RIVEN_ATTRIBUTES.filter((attribute) => (table[attribute.label] ?? 0) > 0);
  const maluses = attributes.filter((attribute) => !attribute.noMalus && !attribute.spliced);
  return triples(attributes)
    .filter((positives) => positives.filter((attribute) => attribute.spliced).length <= 1)
    .flatMap((positives) => maluses
      .filter((malus) => !positives.includes(malus))
      .map((malus) => ({ stats: positives.map((attribute) => attribute.id), malus: malus.id, roll: 1.1, rank: 8 })));
}

/** What a riven does to damage against this target: rivens with the same key score the same. */
function damageKey(snapshot: Snapshot, weaponName: string, spec: RivenSpec, faction: string): string {
  const { effects } = rivenEffects(snapshot, snapshot.weapons[weaponName], spec);
  return effects
    .filter((effect) => !NEUTRAL_TARGETS.has(String(effect.target)))
    .filter((effect) => effect.target !== 'factionDamage' || effect.faction === faction)
    .map((effect) => `${effect.target}:${effect.element ?? ''}:${effect.faction ?? ''}:${effect.value.toFixed(6)}`)
    .sort((a, b) => (a < b ? -1 : Number(a > b)))
    .join('|');
}

export interface RivenShardJob {
  kind: 'riven';
  request: RivenPickerRequest;
  /** One representative riven per effect group. */
  rivens: RolledRiven[];
}

export interface RivenShardResult {
  picks: Omit<RivenPick, 'lines' | 'equivalent' | 'examples'>[];
  evaluated: number;
}

type Objective = NonNullable<RivenPickerRequest['objective']>;

/** What every riven of a shard is scored against; `evaluated` counts the builds scored. */
interface ShardContext {
  snapshot: Snapshot;
  request: RivenPickerRequest;
  weapon: Snapshot['weapons'][string];
  scaled: ScaledEnemy;
  objective: Objective;
  fixed: BuildMod[];
  /** Mods not in the build, for the element swap. */
  pool: string[];
  evaluated: number;
}

/** The riven being scored and the element it places in the elemental order. */
interface ShardRiven {
  riven: RolledRiven;
  element: BaseElement | undefined;
}

function timeToKillOf(objective: Objective, score: number): number | null {
  return objective === 'ttk' && score > 0 && Number.isFinite(score) ? 1 / score : null;
}

/** The elements on the riven's stats, in stat order. */
function rivenElements(riven: RivenSpec): (string | undefined)[] {
  return riven.stats.map((id) => RIVEN_ATTRIBUTES.find((attribute) => attribute.id === id)?.element);
}

/**
 * The riven takes slot i; players arrange mods freely, so every distinct elemental order of the
 * kept mods plus the riven is tried, the riven placed by its own element. The best score counts.
 */
function placedScore(context: ShardContext, shardRiven: ShardRiven, kept: BuildMod[]): number {
  const { snapshot, request, scaled, objective, fixed } = context;
  const elementOf = (name: string): BaseElement | null => (name === RIVEN_SLOT ? shardRiven.element ?? null : modElement(snapshot.mods[name]));
  let top = -Infinity;
  for (const order of elementalOrders([...kept, { name: RIVEN_SLOT }], elementOf, [])) {
    const slot = order.findIndex((mod) => mod.name === RIVEN_SLOT);
    const base = { ...(request.base ?? {}), riven: shardRiven.riven, rivenSlot: slot };
    const scorer = makeScorer(snapshot, context.weapon.name, base, { scaled, objective, attenuation: null, mode: 'steady', kills: request.kills ?? DEFAULT_KILLS });
    top = Math.max(top, scorer([...order.filter((mod) => mod.name !== RIVEN_SLOT), ...fixed], null));
    context.evaluated++;
  }
  return top;
}

/** The build mod whose slot the riven takes best, and the mods that stay; the build's own riven when it has one. */
function bestReplacement(context: ShardContext, shardRiven: ShardRiven): { replaces: string; kept: BuildMod[]; score: number } | null {
  const { mods, replaceRiven } = context.request;
  if (replaceRiven) return { replaces: RIVEN_MOD, kept: mods, score: placedScore(context, shardRiven, mods) };
  let best: { replaces: string; kept: BuildMod[]; score: number } | null = null;
  for (const [index, mod] of mods.entries()) {
    const kept = mods.filter((_, i) => i !== index);
    const score = placedScore(context, shardRiven, kept);
    if (score > (best?.score ?? -Infinity)) best = { replaces: mod.name, kept, score };
  }
  return best;
}

/** The best mod from the pool in place of `out` (one of the kept element mods), when it beats `toBeat`. */
function swapFor(context: ShardContext, shardRiven: ShardRiven, { kept, out, toBeat }: { kept: BuildMod[]; out: BuildMod; toBeat: number }): RivenPick['swap'] {
  let swap: RivenPick['swap'];
  const clashes = (candidate: string): boolean => Boolean(lookup(context.snapshot.mods, candidate)?.incompatible
    .some((name) => kept.some((mod) => mod.name === name)));
  for (const candidate of context.pool.filter((name) => !clashes(name))) {
    const score = placedScore(context, shardRiven, kept.map((mod) => (mod === out ? { name: candidate } : mod)));
    if (score > (swap?.score ?? toBeat)) swap = { out: out.name, in: candidate, score, timeToKill: timeToKillOf(context.objective, score) };
  }
  return swap;
}

/** A combined element on the riven: maybe one of the build's element mods for it is now spare. */
function elementSwap(context: ShardContext, shardRiven: ShardRiven, kept: BuildMod[], bestScore: number): RivenPick['swap'] {
  const combined = rivenElements(shardRiven.riven).find((element) => element && ELEMENT_COMBINATIONS[element]);
  if (!combined) return undefined;
  const parts: readonly string[] = ELEMENT_COMBINATIONS[combined];
  let swap: RivenPick['swap'];
  for (const out of kept) {
    const element = modElement(context.snapshot.mods[out.name]);
    if (!element || !parts.includes(element)) continue;
    swap = swapFor(context, shardRiven, { kept, out, toBeat: swap?.score ?? bestScore }) ?? swap;
  }
  return swap;
}

/** Scores a slice of the effect groups exactly (one worker's share). */
export function rivenShard(snapshot: Snapshot, job: RivenShardJob): RivenShardResult {
  const { request } = job;
  const weapon = snapshot.weapons[request.weapon];
  const enemy = snapshot.enemies[request.enemy ?? 'Bombard'];
  const { mods } = request;
  const fixed = request.fixed ?? [];
  const context: ShardContext = {
    snapshot, request, weapon, fixed, evaluated: 0,
    scaled: scaleTarget(snapshot, { steelPath: request.steelPath, eximus: request.eximus }, enemy, request.level ?? 150),
    objective: request.objective ?? 'ttk',
    pool: searchableMods(snapshot, weapon).map((mod) => mod.name).filter((name) => ![...mods, ...fixed].some((mod) => mod.name === name)),
  };
  const picks: RivenShardResult['picks'] = [];
  for (const riven of job.rivens) {
    const element = rivenElements(riven).find((entry) => entry && (BASE_ELEMENTS as readonly string[]).includes(entry)) as BaseElement | undefined;
    const shardRiven = { riven, element };
    const best = bestReplacement(context, shardRiven);
    if (!best) continue;
    const pick: RivenShardResult['picks'][number] = {
      stats: riven.stats, malus: riven.malus, replaces: best.replaces, score: best.score, timeToKill: timeToKillOf(context.objective, best.score),
    };
    const swap = request.swaps === false ? undefined : elementSwap(context, shardRiven, best.kept, best.score);
    if (swap) pick.swap = swap;
    picks.push(pick);
  }
  return { picks, evaluated: context.evaluated };
}

const rivenKey = (riven: { stats: string[]; malus: string }): string => `${riven.stats.join(',')}/${riven.malus}`;

/** GPU finish: only the rivens the GPU ranked best, checked against what the weapon can roll. */
function requestedRivens(every: RolledRiven[], request: RivenPickerRequest): RolledRiven[] {
  if (!request.rivens) return every;
  const known = new Map(every.map((riven) => [rivenKey(riven), riven]));
  return request.rivens.map((riven) => known.get(rivenKey(riven))).filter((riven): riven is RolledRiven => Boolean(riven));
}

/** The rivens left once the excluded stats are gone; an unknown id is the caller's mistake. */
export function withoutExcluded<T extends RivenSpec>(rivens: T[], { rivenExclude = [], rivenExcludeMalus = [] }: { rivenExclude?: string[]; rivenExcludeMalus?: string[] }): T[] {
  const unknown = [...rivenExclude, ...rivenExcludeMalus].filter((id) => !RIVEN_ATTRIBUTES.some((attribute) => attribute.id === id));
  if (unknown.length) throw new InputError(`unknown riven stat: ${unknown.join(', ')} (known: ${RIVEN_ATTRIBUTES.map((attribute) => attribute.id).join(', ')})`, 'invalid_argument');
  if (!rivenExclude.length && !rivenExcludeMalus.length) return rivens;
  return rivens.filter((riven) => !riven.stats.some((id) => rivenExclude.includes(id)) && !(riven.malus && rivenExcludeMalus.includes(riven.malus)));
}

/** The assumption naming the stats left out, or none. */
export function exclusionNote({ rivenExclude = [], rivenExcludeMalus = [] }: { rivenExclude?: string[]; rivenExcludeMalus?: string[] }): string[] {
  const parts = [
    ...(rivenExclude.length ? [`as positives: ${rivenExclude.join(', ')}`] : []),
    ...(rivenExcludeMalus.length ? [`as the negative: ${rivenExcludeMalus.join(', ')}`] : []),
  ];
  return parts.length ? [`Rivens with these stats left out, ${parts.join('; ')}`] : [];
}

/** Rivens grouped by what they do to damage against the enemy's faction. */
function effectGroups(snapshot: Snapshot, weaponName: string, rivens: RolledRiven[], faction: string): Map<string, RolledRiven[]> {
  const groups = new Map<string, RolledRiven[]>();
  for (const riven of rivens) {
    const key = damageKey(snapshot, weaponName, riven, faction);
    groups.set(key, [...(groups.get(key) ?? []), riven]);
  }
  return groups;
}

/** Small requests run here; big ones on the warm worker threads (snapshot loaded once each). */
function workerCount(snapshot: Snapshot, request: RivenPickerRequest, groups: number): number {
  const loadable = request.snapshotPath !== undefined || snapshot === loadSnapshot();
  return loadable ? Math.max(1, Math.min(request.workers ?? availableParallelism(), 64, Math.ceil(groups / 50))) : 1;
}

/** One row per effect group with a riven the request asks for; counts every riven's replaced mod. */
function pickRows(groups: Map<string, RolledRiven[]>, results: RivenShardResult[], request: RivenPickerRequest, replacedCounts: Record<string, number>): RivenPick[] {
  const byRepresentative = new Map(results.flatMap((shard) => shard.picks).map((pick) => [rivenKey(pick), pick]));
  const wanted = (riven: RivenSpec): boolean => (request.stats ?? []).every((id) => riven.stats.includes(id))
    && (!request.malus || riven.malus === request.malus);
  const label = (riven: RolledRiven): string => `+${riven.stats.join(' +')} -${riven.malus}`;
  const rows: RivenPick[] = [];
  for (const members of groups.values()) {
    const result = byRepresentative.get(rivenKey(members[0]));
    if (!result) continue;
    replacedCounts[result.replaces] = (lookup(replacedCounts, result.replaces) ?? 0) + members.length;
    const matching = members.filter(wanted);
    if (!matching.length) continue;
    rows.push({
      ...result, stats: matching[0].stats, malus: matching[0].malus, lines: [],
      equivalent: matching.length, examples: matching.slice(1, 6).map(label),
    });
  }
  return rows;
}

/** " on <adapter>" style suffix, empty without an adapter. */
function adapterSuffix(gpu: NonNullable<RivenPickerRequest['gpu']>, separator: string): string {
  return gpu.adapter ? `${separator}${gpu.adapter}` : '';
}

function assumptionsOf(request: RivenPickerRequest, enemyName: string, level: number, scored: number): string[] {
  const assumptions = [
    'Riven values: +3 -1 layout, best roll, rank 8, disposition 1.2 (wiki); the negative stat at its worst',
    'At most one spliced stat per riven; capacity is not checked (the riven takes the replaced slot)',
    `Scored with a fast estimate of the status build-up against ${enemyName} level ${String(level)}`,
  ];
  if (request.gpu) {
    assumptions.unshift(`GPU pre-filter${adapterSuffix(request.gpu, ' on ')}: all ${request.gpu.rivens.toLocaleString('en-US')} rivens `
      + `scored with a reduced model; the best ${scored.toLocaleString('en-US')} exactly. The replaced-mod shares come from the reduced model.`);
  }
  return assumptions;
}

/** Scores the representatives here (one worker) or split over the worker pool. */
async function scoreShards(snapshot: Snapshot, { request, rivens, workers, signal }: { request: RivenPickerRequest; rivens: RolledRiven[]; workers: number; signal?: AbortSignal }): Promise<RivenShardResult[]> {
  if (workers === 1) return [rivenShard(snapshot, { kind: 'riven', request, rivens })];
  const size = Math.ceil(rivens.length / workers);
  return runOnPool<RivenShardResult>(request.snapshotPath, Array.from({ length: workers }, (_, shard) => (
    { kind: 'riven', request, rivens: rivens.slice(shard * size, (shard + 1) * size) })), signal);
}

/** The request checked against the snapshot, with its defaults filled in. */
function pickerSetup(snapshot: Snapshot, request: RivenPickerRequest) {
  const weapon = lookup(snapshot.weapons, request.weapon);
  if (!weapon) throw new InputError(`unknown weapon: ${request.weapon}`, 'unknown_weapon');
  if (!hasRivenSlot(weapon)) throw new InputError(`${weapon.name} has no riven slot`, 'invalid_argument');
  const enemyName = request.enemy ?? 'Bombard';
  const enemy = lookup(snapshot.enemies, enemyName);
  if (!enemy) throw new InputError(`unknown enemy: ${enemyName}`, 'unknown_enemy');
  const { mods, fixed } = splitMods(snapshot, request);
  const objective = request.objective ?? 'ttk';
  // The room is priced per build in the search and the brute force; the picker scores thousands of rivens and does not carry it.
  if ((objective as string) === 'mission') throw new InputError('the riven picker does not support the mission objective (use ttk, dps, kpm or group)', 'invalid_argument');
  const level = request.level ?? 150;
  const base: Partial<Build> = { ...(request.base ?? {}), riven: undefined, mods: [] };
  const job = { ...request, signal: undefined, mods, fixed, base, objective, enemy: enemyName };
  return {
    weapon, enemy, enemyName, mods, fixed, objective, level, base, job,
    kills: request.kills ?? DEFAULT_KILLS, limit: request.limit ?? 200, faction: (enemy.faction ?? '').toLowerCase(),
  };
}

/** Plans, scores every effect group on the warm worker threads, and reports the best rivens. */
export async function rivenPicker(snapshot: Snapshot, request: RivenPickerRequest): Promise<RivenPickerResult> {
  const modes = request.bestMode ? fireModeChoices(lookup(snapshot.weapons, request.weapon), request.base) : [];
  if (modes.length > 1) {
    const tries: { mode: string | undefined; result: RivenPickerResult }[] = [];
    for (const mode of modes) tries.push({ mode, result: await rivenPicker(snapshot, { ...request, bestMode: false, base: { ...request.base, mode } }) });
    const top = (result: RivenPickerResult): number => Math.max(result.picks[0]?.score ?? -Infinity, result.picks[0]?.swap?.score ?? -Infinity);
    return pickFireMode(tries, top);
  }
  const started = performance.now();
  const { weapon, enemy, enemyName, mods, fixed, objective, level, base, job, kills, limit, faction } = pickerSetup(snapshot, request);
  const rivens = withoutExcluded(requestedRivens(enumerateRivens(snapshot, weapon.name), request), request);
  const groups = effectGroups(snapshot, weapon.name, rivens, faction);
  const representatives = [...groups.values()].map((members) => members[0]);

  const workers = workerCount(snapshot, request, representatives.length);
  const shards = await scoreShards(snapshot, { request: job, rivens: representatives, workers, signal: request.signal });

  // Every riven of a group shares its representative's result; the counts cover all rivens.
  const replacedCounts: Record<string, number> = Object.fromEntries((request.replaceRiven ? [RIVEN_MOD] : mods.map((mod) => mod.name)).map((name) => [name, 0]));
  const rows = pickRows(groups, shards, request, replacedCounts);
  const best = (pick: RivenPick): number => Math.max(pick.score, pick.swap?.score ?? -Infinity);
  rows.sort((a, b) => best(b) - best(a));
  const picks = rows.slice(0, limit).map((pick) => ({
    ...pick,
    lines: rivenEffects(snapshot, weapon, { stats: pick.stats, malus: pick.malus, roll: 1.1, rank: 8 }).lines,
  }));

  const scaled = scaleTarget(snapshot, { steelPath: request.steelPath, eximus: request.eximus }, enemy, level);
  const baselineScore = makeScorer(snapshot, weapon.name, base, { scaled, objective, attenuation: null, mode: 'steady', kills })([...mods, ...fixed], null);
  const { gpu } = request;
  return {
    weapon: weapon.name,
    enemy: enemyName,
    level,
    objective,
    baseline: { score: baselineScore, timeToKill: objective === 'ttk' && baselineScore > 0 ? 1 / baselineScore : null },
    rivens: gpu?.rivens ?? rivens.length,
    groups: representatives.length,
    evaluated: shards.reduce((sum, shard) => sum + shard.evaluated, 0),
    workers,
    elapsedMs: Math.round(performance.now() - started + (gpu?.elapsedMs ?? 0)),
    picks,
    replacedCounts: gpu?.replacedCounts ?? replacedCounts,
    assumptions: [...assumptionsOf(request, enemyName, level, rivens.length), ...exclusionNote(request)],
    ...(gpu ? { device: `GPU${adapterSuffix(gpu, ': ')}` } : {}),
  };
}

function attributeById(id: string): (typeof RIVEN_ATTRIBUTES)[number] {
  const attribute = RIVEN_ATTRIBUTES.find((entry) => entry.id === id);
  if (!attribute) throw new Error(`unknown riven stat: ${id}`);
  return attribute;
}

/** Value of a riven stat at its best (bonus) or worst (malus), in the units a riven card shows. */
function cardValue(snapshot: Snapshot, weaponName: string, id: string, negative: boolean): number {
  const attribute = attributeById(id);
  const base = lookup(snapshot.rivenStats, rivenClass(snapshot.weapons[weaponName]))?.[attribute.label] ?? 0;
  const value = base * 1.2 * (negative ? 0.75 : 0.9375) * 1.1;
  if (attribute.faction) return negative ? 1 - value : 1 + value;
  return attribute.flat ? value : value * 100;
}

export interface RivenGpuModel extends GpuModel {
  /** Build mods first (the replaceable slots), then one vector per riven stat and sign. */
  slots: number;
  /** Per riven, four candidate indices: three positive stat vectors and the negative one. */
  rivenIndex: number[];
  rivenSpecs: { stats: string[]; malus: string }[];
}

/**
 * The GPU riven picker's model: the build mods and one vector per riven stat (positive at its
 * best, negative at its worst), so a riven is the sum of four vectors (see src/web/gpu-search.js).
 */
export function rivenGpuModel(snapshot: Snapshot, request: RivenPickerRequest): RivenGpuModel {
  const weapon = lookup(snapshot.weapons, request.weapon);
  if (!weapon) throw new InputError(`unknown weapon: ${request.weapon}`, 'unknown_weapon');
  if (!hasRivenSlot(weapon)) throw new InputError(`${weapon.name} has no riven slot`, 'invalid_argument');
  const enemyName = request.enemy ?? 'Bombard';
  if (!lookup(snapshot.enemies, enemyName)) throw new InputError(`unknown enemy: ${enemyName}`, 'unknown_enemy');
  const { mods, fixed } = splitMods(snapshot, request);
  const rivens = enumerateRivens(snapshot, weapon.name);
  const ids = [...new Set(rivens.flatMap((riven) => riven.stats))];
  const maluses = [...new Set(rivens.map((riven) => riven.malus))];
  // With a riven in the build, its (empty) slot is the only one: the build's mods stay as fixed ones.
  const slots: ModelItem[] = request.replaceRiven ? [{ name: RIVEN_MOD, mods: [] }] : mods.map((mod) => ({ name: mod.name, mods: [mod] }));
  const items: ModelItem[] = [
    ...slots,
    ...ids.map((id) => {
      const element = RIVEN_ATTRIBUTES.find((entry) => entry.id === id)?.element;
      return {
        name: `+${id}`,
        riven: { stats: [id], values: { [id]: cardValue(snapshot, weapon.name, id, false) } },
        // A base element on the riven takes part in the elemental order like a mod's.
        element: element && BASE_ELEMENTS.includes(element as never) ? BASE_ELEMENTS.indexOf(element as never) : -1,
      };
    }),
    ...maluses.map((id) => ({ name: `-${id}`, riven: { stats: [], malus: id, values: { [id]: cardValue(snapshot, weapon.name, id, true) } } })),
  ];
  const plan: ModelPlan = {
    weapon: weapon.name, enemy: enemyName, fixed: request.replaceRiven ? [...mods, ...fixed] : fixed, exilus: null,
    base: { ...(request.base ?? {}), riven: undefined, mods: [] },
    level: request.level ?? 150, eximus: Boolean(request.eximus), overguard: undefined, steelPath: Boolean(request.steelPath),
    simulate: true, objective: request.objective ?? 'ttk', kills: request.kills ?? DEFAULT_KILLS, requireStatus: [], capacity: 1e9, maxForma: null, freeSlots: 0,
  };
  const model = vectorModel(snapshot, plan, items, { keep: 0, requires: items.map(() => -1) });
  const position = new Map(items.map((item, i) => [item.name, i]));
  const indexOf = (name: string): number => {
    const index = position.get(name);
    if (index === undefined) throw new Error(`no model item ${name}`);
    return index;
  };
  return {
    ...model,
    slots: slots.length,
    rivenIndex: rivens.flatMap((riven) => [...riven.stats.map((id) => indexOf(`+${id}`)), indexOf(`-${riven.malus}`)]),
    rivenSpecs: rivens.map((riven) => ({ stats: riven.stats, malus: riven.malus })),
  };
}
