/**
 * Part optimiser for modular weapons: which strike/grip/link (zaw), chamber/grip/loader (kitgun)
 * or prism/scaffold/brace (amp) makes the best weapon, mods and arcane included.
 *
 * A full mod search per combination (~2,000 zaws) would take minutes, and the mods that suit a
 * weapon barely change with its grip or link. So:
 *   1. per first part (strike, chamber, prism): the combination that scores best without mods
 *      gets a mod search, and those mods score every combination with that first part;
 *   2. the best `top` combinations get a search of their own (arcane included when asked) and
 *      are ranked by it.
 * Amps take no mods, so step 1 is exact for them; their scaffold is picked by its alt-fire.
 */
import type { ModularKind, Snapshot } from '../types.ts';
import { InputError } from '../errors.ts';
import { makeScorer } from './bruteforce.ts';
import { DEFAULT_KILLS } from './damage.ts';
import { scaleEnemy } from './enemy.ts';
import { combinations, modularParts } from './modular.ts';
import { search, type SearchBuild, type SearchRequest } from './search.ts';
import { lookup } from '../lookup.ts';
import { killsFor, missionFrom, type Objective } from './mission.ts';

export interface PartSearchRequest extends Omit<SearchRequest, 'weapon' | 'limit'> {
  kind: ModularKind;
  /** Allowed parts per position (the parts the player owns); missing or empty means all. */
  parts?: (string[] | null | undefined)[];
  /** How many combinations get a full search in the last step. */
  top?: number;
}

export interface PartSearchResult {
  kind: ModularKind;
  objective: Objective;
  enemy: string;
  level: number;
  /** Combinations scored in step 1 (amps: prism x brace, the scaffold is picked afterwards). */
  combinations: number;
  elapsedMs: number;
  /** Best first, each with the build its own search found. */
  results: { weapon: string; parts: string[]; build: SearchBuild }[];
}

/** Higher is better, as in search(): the score of a search's best build. */
export function buildScore(build: SearchBuild | undefined, objective: PartSearchResult['objective']): number {
  if (!build) return -Infinity;
  if (objective === 'mission') return build.missionScore ?? -Infinity;
  if (objective === 'kpm') return build.killsPerMinute || -Infinity;
  if (objective === 'group') return build.groupTimeToKill ? -build.groupTimeToKill : -Infinity;
  if (objective === 'dps') return build.totalDps;
  return build.timeToKill === null ? -Infinity : -build.timeToKill;
}

/** The parts each position may use: the kind's parts, cut down to the allowed ones when given. */
function allowedParts(snapshot: Snapshot, request: PartSearchRequest): string[][] {
  if (!snapshot.modular) throw new Error('no modular weapon data in the snapshot (run node tools/fetch-modular.ts)');
  const all = lookup(modularParts(snapshot.modular), request.kind);
  if (!all) throw new InputError(`unknown modular kind: ${request.kind}`, 'invalid_argument');
  const lists = all.map((names, index) => {
    const allowed = request.parts?.[index]?.filter(Boolean) ?? [];
    return allowed.length ? names.filter((name) => allowed.includes(name)) : names;
  });
  if (lists.some((list) => !list.length)) throw new InputError('none of the allowed parts exist for one of the positions', 'invalid_argument');
  return lists;
}

type Scorer = (parts: string[], build?: Partial<SearchBuild>, mode?: string) => number;

/** Scores a part combination with a build's mods and arcane, without a search of its own. */
export function partScorer(snapshot: Snapshot, request: PartSearchRequest, objective: PartSearchResult['objective']): Scorer {
  const enemyName = request.enemy ?? 'Bombard';
  const enemy = lookup(snapshot.enemies, enemyName);
  if (!enemy) throw new InputError(`enemy not found: ${enemyName}`, 'enemy_not_found');
  const scaled = scaleEnemy(snapshot, enemy, request.level ?? 150, { eximus: request.eximus, overguard: request.overguard, steelPath: request.steelPath });
  // search() assumes a 12x melee combo unless told otherwise; the scores here have to match.
  const base = request.kind === 'zaw' && request.base?.comboHits === undefined ? { ...(request.base ?? {}), comboHits: 220 } : (request.base ?? {});
  return (parts, build = {}, mode = base.mode) => makeScorer(
    snapshot, parts.join(' / '), { ...base, mode, arcanes: build.arcanes ?? base.arcanes },
    { scaled, objective, attenuation: request.attenuation, mode: request.simulate ? 'steady' : 'plain', kills: killsFor(objective, request.kills, DEFAULT_KILLS), mission: missionFrom(request, objective) },
  )((build.mods ?? []).map(({ name, rank }) => ({ name, rank })), null);
}

/** Step 1: per first part, the mods of the best unmodded combination score every combination with it. */
function scoreCombinations(every: string[][], firsts: string[], score: Scorer, searchFor: (parts: string[], chooseArcane: boolean) => SearchBuild | undefined) {
  const scored: { parts: string[]; score: number }[] = [];
  for (const first of firsts) {
    const group = every.filter((parts) => parts[0] === first);
    const plain = group.map((parts) => score(parts));
    const seed = group[plain.indexOf(Math.max(...plain))];
    const build = searchFor(seed, false);
    for (const parts of group) scored.push({ parts, score: score(parts, build) });
  }
  return scored.sort((a, b) => b.score - a.score);
}

export function partSearch(snapshot: Snapshot, request: PartSearchRequest): PartSearchResult {
  const started = performance.now();
  const objective = request.objective ?? 'ttk';
  const lists = allowedParts(snapshot, request);
  const score = partScorer(snapshot, request, objective);
  const searchFor = (parts: string[], chooseArcane: boolean): SearchBuild | undefined =>
    search(snapshot, { ...request, weapon: parts.join(' / '), limit: 1, chooseArcane }).builds[0];

  // An amp's scaffold is its alt-fire and never changes the prism's shot: prism + brace are ranked
  // with one scaffold, then each result gets the scaffold whose own alt-fire scores best.
  const scaffolds = request.kind === 'amp' ? lists[1] : [];
  if (scaffolds.length) lists[1] = [scaffolds[0]];
  const every = combinations(lists);
  const scored = scoreCombinations(every, lists[0], score, searchFor);

  const results = scored.slice(0, Math.max(1, request.top ?? 5)).flatMap(({ parts }) => {
    const build = searchFor(parts, Boolean(request.chooseArcane));
    return build ? [{ weapon: parts.join(' / '), parts, build }] : [];
  });
  results.sort((a, b) => buildScore(b.build, objective) - buildScore(a.build, objective));
  for (const result of scaffolds.length ? results : []) {
    const alt = scaffolds.map((scaffold) => score([result.parts[0], scaffold, result.parts[2]], result.build, scaffold));
    result.parts[1] = scaffolds[alt.indexOf(Math.max(...alt))];
    result.weapon = result.parts.join(' / ');
  }
  return { kind: request.kind, objective, enemy: request.enemy ?? 'Bombard', level: request.level ?? 150, combinations: every.length, elapsedMs: Math.round(performance.now() - started), results };
}
