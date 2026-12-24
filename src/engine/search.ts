/**
 * Build search.
 *
 * The calculator evaluates what it is given; this finds what to give it. Greedy fill followed
 * by local search over the mods that fit the weapon, under the real constraints: mod capacity,
 * polarities, how many Forma are available, the Exilus rule, and mods the player does not own.
 *
 * Every number it reports comes from the same engine the rest of the tool uses, so a build
 * found here can be pasted into the UI or the API and will resolve identically. What it cannot
 * do is stated in `notes` rather than hidden: the stance slot and Exilus slot are not searched,
 * and a mod marked `partial` makes the result a lower bound.
 */
import { isMovementEffect } from './frame-stats.ts';
import type { Build, ResolvedBuild } from './build.ts';
import { arcaneGroupOf, arcaneSlotsOf, COMPRESSION_NOT_AIMING, fireModeChoices, needsAiming, resolveBuild } from './build.ts';
import { arcaneEffectsAt, RESIDUAL_ARCANE_ELEMENT, runKillSources } from './arcanes.ts';
import { DEFAULT_KILLS, GROUP_SIZE, hitEnemy, type EnemyHit, type HitOptions } from './damage.ts';
import { scaleEnemy, type ScaledEnemy } from './enemy.ts';
import { automaticAttenuation, resolveAttenuation, type AttenuationProfile, type ResolvedAttenuation } from './attenuation.ts';
import type { BaseElement, ModData, Snapshot, WeaponData } from '../types.ts';
import { BASE_ELEMENTS, LOWER_IS_BETTER } from '../types.ts';
import { byExactName, currentModName, modsForWeapon } from '../data.ts';
import { hasRivenSlot, rivenAsMod } from './riven.ts';
import { InputError } from '../errors.ts';
import { pricedOnce, secondsAllowed } from './pruning.ts';
import { killsFor, missionAssumption, missionFrom, missionRow, missionScoreOf, noScoreReason, swingAssumption, type MissionFields, type MissionRow, type Objective as ObjectiveName } from './mission.ts';
import type { MissionOptions } from './room.ts';
import { lookup } from '../lookup.ts';
import { modElement } from './element-orders.ts';
import { byCodeUnit } from '../sort.ts';

/** Effect axes that can change damage, and so are worth searching over. */
export const DAMAGE_TARGETS = new Set([
  'baseDamage', 'multishot', 'critChance', 'critDamage', 'statusChance', 'statusDuration',
  'statusDamage', 'fireRate', 'reloadSpeed', 'magazine', 'element', 'forcedProc',
  'directDamage', 'factionDamage', 'headshotMultiplier', 'heavyAttackDamage', 'heavyAttackSpeed', 'comboDuration',
  'convert', 'ammoMax', 'blastRadius',
]);

export { LOWER_IS_BETTER };
export const isDrawback = (effect: { value: number; target: unknown }): boolean =>
  effect.value < 0 && !LOWER_IS_BETTER.has(String(effect.target));

/**
 * Mods that are another mod plus drawbacks, as twin -> clean mod: Heavy Caliber is Serration with
 * -55% accuracy, Hollow Point is Target Cracker with -15% damage. Among `mods` (the ones available),
 * a twin belongs in a build only next to its clean mod.
 */
export function drawbackTwins(mods: ModData[]): Map<string, string> {
  const useful = (mod: ModData): string => JSON.stringify(mod.effects
    .filter((effect) => !isDrawback(effect))
    .map((effect) => {
      const rest: Omit<typeof effect, 'raw'> & { raw?: string } = { ...effect };
      delete rest.raw;
      return JSON.stringify({ ...rest, value: Math.round(rest.value * 1e6) / 1e6 }, Object.keys(rest).sort(byCodeUnit));
    })
    .sort(byCodeUnit));
  const clean = new Map<string, string>();
  for (const mod of mods) {
    if (mod.effects.length && !mod.effects.some(isDrawback) && !clean.has(useful(mod))) clean.set(useful(mod), mod.name);
  }
  const twins = new Map<string, string>();
  for (const mod of mods) {
    if (!mod.effects.some(isDrawback)) continue;
    const twin = clean.get(useful(mod));
    if (twin && twin !== mod.name) twins.set(mod.name, twin);
  }
  return twins;
}

/** Set bonuses build.ts turns into damage: Vigilante (enhanced crits), Gladiator (crit per combo). */
const DAMAGE_SETS = new Set(['Vigilante Set', 'Gladiator Set']);

/** Slots the search fills: the eight standard ones, not the Exilus or stance slot. */
const SEARCH_SLOTS = 8;
/**
 * Local search restarts from the best builds one swap away (#200). 2 cost 1.6-1.8x the evaluations
 * of none. 3 (#352) add about 20% more and reach Tigris Prime's 2.67 s build (2.77 s with 2).
 */
const RESTARTS = 3;
/** Share of the budget the restarts may use, so the alternative builds still get evaluations (#352). */
const RESTART_SHARE = 0.8;
/**
 * How near a fill from another element must come to a build with no element pair to be searched on
 * from (#401): Nikana Prime's dps fill from Cold is at 95% of the Heat build and ends 21% ahead.
 */
const UNPAIRED_NEAR = 0.9;

export interface SearchRequest extends MissionFields {
  weapon: string;
  /** `ttk` minimises time to kill the target; `dps` maximises sustained damage. */
  objective?: ObjectiveName;
  /** Kills in the run the time to kill is averaged over (default 10, see HitOptions.kills). */
  kills?: number;
  enemy?: string;
  level?: number;
  /** Mod capacity: 30, or 60 with an Orokin Catalyst. */
  capacity?: number;
  /** How many Forma the player is willing to spend; null means as many as needed. */
  maxForma?: number | null;
  /** Mods the player does not own. */
  exclude?: string[];
  /** Mods that must be in the build, e.g. one the player already has equipped. */
  mustInclude?: string[];
  /** Search faction mods (Bane, Cleanse, Expel) too. Off by default: many players do not run them. */
  factionMods?: boolean;
  /**
   * Let the search choose the Incarnon evolutions. Off by default: the Incarnon form is an
   * endgame unlock (built through the Circuit, with a transformation to manage), so assuming
   * it would be assuming too much about the player's account.
   */
  chooseIncarnon?: boolean;
  /** Try every weapon arcane whose slot fits and keep the best result. */
  chooseArcane?: boolean;
  /** Target is an Eximus: add its level-scaled Overguard. */
  eximus?: boolean;
  /** Explicit Overguard amount (used as-is) instead of the Eximus formula. */
  overguard?: number;
  /** Steel Path target: health and shields x2.5. `level` stays the enemy's actual level. */
  steelPath?: boolean;
  /**
   * Status effects build up over the fight: builds are compared with a fast estimate of it and the
   * returned ones are simulated (see simulate.ts). Default false here; the CLI and API turn it on.
   */
  simulate?: boolean;
  /** Boss damage attenuation: a profile id, an explicit profile, or null to disable. */
  attenuation?: string | AttenuationProfile | null;
  /** Everything else that affects the result: buffs, frame, arcanes, riven, debuffs. */
  base?: Partial<Build>;
  /** How many builds to return. */
  limit?: number;
  /** Evaluation budget; roughly 20k evaluations per second. */
  budget?: number;
  /** Give a build up once it is proven too slow to be taken (evaluateOrder); default true. The builds found are the same either way (tests). */
  prune?: boolean;
  /**
   * The starts from other elements (otherElements, #401). Omitted: their builds compete with the rest.
   * 'apart': they come back in the result's `otherStarts`, and `builds` is what the search finds
   * without them. false: they are not run. Nor are they where they do not pay (otherStartsPay).
   */
  otherStarts?: 'apart' | false;
  /** With no mode in `base`: search every attack of the weapon (fireModeChoices) and keep the best. */
  bestMode?: boolean;
}

export interface SearchBuild {
  mods: { name: string; rank: number; drain: number; polarity: string | null; halvedByPolarity: boolean }[];
  capacityUsed: number;
  capacity: number;
  formaNeeded: number;
  fits: boolean;
  damagePerShot: number;
  burstDps: number;
  /** Sustained direct damage, procs excluded. */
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
  warnings: string[];
  /** Weapon arcanes this build assumes (empty when none). */
  arcanes: { name: string; rank?: number }[];
  /** Mods with a conditional effect that is off (`--stacks`, aiming, ...): not counted, nor earned by the run's kills. */
  conditionalMods: string[];
  /** Incarnon evolutions this build assumes, as "EVO2:0" selections. */
  incarnon: string[];
  /** Evolution names, for showing to the player. */
  incarnonNames: string[];
  /** Mods in the build whose numbers are a lower bound. */
  partialMods: string[];
}

export interface SearchResult {
  weapon: string;
  objective: ObjectiveName;
  enemy: string;
  level: number;
  capacity: number;
  evaluated: number;
  elapsedMs: number;
  /** Target Overguard, 0 unless the request asked for an Eximus/custom amount. */
  overguard: number;
  /** Damage attenuation applied to the target, if any. */
  attenuation: ResolvedAttenuation | null;
  builds: SearchBuild[];
  /** With `otherStarts: 'apart'`: the builds only the starts from other elements found, best first; empty when they found nothing better. */
  otherStarts?: SearchBuild[];
  /** The attack the builds fire (null: the arsenal profile); set when the search chose it (bestMode). */
  mode?: string | null;
  assumptions: string[];
  notes: string[];
}

/**
 * A faction mod (Bane, Cleanse, Expel): its only damage is against one faction. Mods with general
 * stats and a faction bonus besides (Sacrificial Steel) are plain mods.
 */
export function isFactionMod(mod: ModData): boolean {
  const live = mod.effects.filter((effect) => DAMAGE_TARGETS.has(String(effect.target)));
  return live.length > 0 && live.every((effect) => effect.target === 'factionDamage');
}

/** Which mods a search may pick besides the plain ones: Exilus mods (for that slot only), faction mods. */
export interface SearchableOptions {
  exilus?: boolean;
  factionMods?: boolean;
}

/** Says that faction mods were left out, when one would fit the weapon. */
export function factionModsAssumption(snapshot: Snapshot, weapon: WeaponData, factionMods: boolean | undefined): string[] {
  if (factionMods || !modsForWeapon(snapshot, weapon).some(isFactionMod)) return [];
  return ['Faction mods (Bane, Cleanse, Expel) not searched; turn them on to include them'];
}

/**
 * Mods worth searching for a weapon: they fit it, can change damage, are not Conclave, Flawed or
 * Exilus, and the player owns them (`excluded` holds lower-cased names). Faction mods only when asked.
 */
export function searchableMods(snapshot: Snapshot, weapon: WeaponData, excluded = new Set<string>(), options: SearchableOptions = {}): ModData[] {
  const { exilus = false, factionMods = false } = options;
  // modsForWeapon also accepts the category-wide classes ("Primary": Hunter Munitions), which a
  // match on the weapon's own class ("Rifle") alone left out of every search.
  return modsForWeapon(snapshot, weapon).filter((mod) => {
    if (mod.conclave) return false;
    if (excluded.has(mod.name.toLowerCase())) return false;
    // Exilus mods only fit the Exilus slot, and nothing else does.
    if (Boolean(mod.isExilus) !== exilus) return false;
    if (!factionMods && isFactionMod(mod)) return false;
    // Cannonade mods lock the trigger to semi-auto, so they only fit weapons that have one.
    if (mod.effects.some((effect) => effect.target === 'requiresSemiTrigger') && weapon.trigger !== 'Semi') return false;
    // A set piece counts towards its set bonus even when its own line does nothing for damage
    // (Vigilante Supplies: enhanced crits), so it is worth searching too.
    if (mod.set && DAMAGE_SETS.has(mod.set)) return true;
    return mod.effects.some((effect) => DAMAGE_TARGETS.has(String(effect.target)));
  });
}

/**
 * Minimum Forma needed for a set of mods to fit, and the drain once spent.
 *
 * Slot rules (wiki: Polarity): a mod costs `baseDrain + rank`, halved (rounded up) in a slot of
 * its polarity, and 25% more (rounded up) in a slot of another polarity. The weapon's polarised
 * slots are filled with matching mods first, then the unpolarised slots; whatever is left has to
 * sit in a mismatched slot. Forma re-polarises one slot each and is spent where it saves the most
 * drain until the capacity fits.
 */
export function fitMods(
  mods: { mod: ModData; rank: number }[],
  weapon: WeaponData,
  capacity: number,
  slots = SEARCH_SLOTS,
): { drain: number; formaNeeded: number; entries: SearchBuild['mods'] } {
  const free = [...weapon.polarities];
  const neutralSlots = Math.max(0, slots - weapon.polarities.length);
  interface Pending { mod: ModData; rank: number; full: number; state: 'matched' | 'neutral' | 'mismatched'; formaed: boolean }
  const pending: Pending[] = [];

  for (const { mod, rank } of mods) {
    const full = (mod.baseDrain) + rank;
    const matching = mod.polarity ? free.indexOf(mod.polarity) : -1;
    // A slot the weapon already has the right polarity on halves the cost for free.
    if (matching !== -1) {
      free.splice(matching, 1);
      pending.push({ mod, rank, full, state: 'matched', formaed: false });
    } else {
      pending.push({ mod, rank, full, state: 'neutral', formaed: false });
    }
  }
  // More unmatched mods than unpolarised slots: the cheapest-to-penalise ones take the leftover
  // polarised slots. A mod without a polarity pays no mismatch.
  const unmatched = pending.filter((entry) => entry.state === 'neutral');
  const overflow = Math.max(0, unmatched.length - neutralSlots);
  const penalty = (entry: Pending): number => (entry.mod.polarity ? Math.ceil(entry.full * 1.25) - entry.full : 0);
  for (const entry of [...unmatched].sort((a, b) => penalty(a) - penalty(b)).slice(0, overflow)) entry.state = 'mismatched';

  const cost = (entry: Pending): number => {
    if (entry.state === 'matched' || entry.formaed) return Math.ceil(entry.full / 2);
    if (entry.state === 'mismatched' && entry.mod.polarity) return Math.ceil(entry.full * 1.25);
    return entry.full;
  };
  let drain = pending.reduce((sum, entry) => sum + cost(entry), 0);
  let formaNeeded = 0;
  // Spend Forma on the remaining mods, biggest saving first, until the capacity fits.
  const candidates = pending
    .filter((entry) => entry.state !== 'matched' && entry.mod.polarity)
    .sort((a, b) => (cost(b) - Math.ceil(b.full / 2)) - (cost(a) - Math.ceil(a.full / 2)));
  for (const entry of candidates) {
    if (drain <= capacity) break;
    drain -= cost(entry) - Math.ceil(entry.full / 2);
    entry.formaed = true;
    formaNeeded++;
  }

  const entries: SearchBuild['mods'] = pending.map((entry) => ({
    name: entry.mod.name,
    rank: entry.rank,
    drain: cost(entry),
    polarity: entry.mod.polarity,
    halvedByPolarity: entry.state === 'matched' || entry.formaed,
  }));
  return { drain, formaNeeded, entries };
}

/**
 * Trying every order of the elemental mods matters: the game combines them in slot order, so
 * heat+cold+toxin can end up viral+heat or viral+cold depending on where each sits.
 */
function bestElementOrder(
  names: string[],
  evaluate: (order: string[]) => number,
): string[] {
  const elementPositions = names
    .map((name, index) => ({ name, index }))
    .filter((entry) => /Rounds$|Clip$|Fire$|Stormbringer|Charged Shell|Contagious Spread|Fever Strike|North Wind|Molten Impact|Infected Clip|Hellfire|Cryo Rounds/.test(entry.name));
  if (elementPositions.length < 2 || elementPositions.length > 5) return names;

  const slots = elementPositions.map((entry) => entry.index);
  const mods = elementPositions.map((entry) => entry.name);
  let best = names;
  let bestScore = evaluate(names);

  const permute = (rest: string[], chosen: string[]): void => {
    if (!rest.length) {
      const candidate = [...names];
      slots.forEach((slot, i) => { candidate[slot] = chosen[i]; });
      const score = evaluate(candidate);
      if (score > bestScore) { bestScore = score; best = candidate; }
      return;
    }
    for (let i = 0; i < rest.length; i++) {
      permute([...rest.slice(0, i), ...rest.slice(i + 1)], [...chosen, rest[i]]);
    }
  };
  permute(mods, []);
  return best;
}

type Objective = NonNullable<SearchRequest['objective']>;

/** A scored build, cached by its mods and Incarnon selection. */
interface Scored { score: number; build: Build; resolved: ResolvedBuild; hit: EnemyHit }

type Fit = ReturnType<typeof fitMods> & { ok: boolean };

/** The best RESTARTS swaps seen: a build that scores under `bar()` cannot be among them. */
export class BestSwaps {
  readonly top: { score: number; swap: Swap }[] = [];

  add(score: number, swap: Swap): void {
    // Every empty slot tries the same additions: one build is one place.
    if (score <= this.bar() || this.top.some((seen) => seen.swap.slot === swap.slot && seen.swap.name === swap.name)) return;
    this.top.push({ score, swap });
    this.top.sort((a, b) => b.score - a.score);
    if (this.top.length > RESTARTS) this.top.pop();
  }

  /** -Infinity while there is room for any build. */
  bar(): number {
    return this.top.length < RESTARTS ? -Infinity : this.top[RESTARTS - 1].score;
  }
}

/** A running best during the local search. */
interface Best { score: number; names: string[] }

/** A mod the search may add. */
interface Candidate { mod: ModData; rank: number }

/** `name` put in `slot`: one swap of a local search round. */
interface Swap { slot: number; name: string }

/** A build one swap away, and the swap that leads back (none when it filled an empty slot). */
interface Neighbour extends Best { back: Swap[] }

/**
 * What a round's trials are held against, from a few of them priced ahead of their turn (head
 * start). `best`: some trial of the round scores at least this. `few`: so many do that a build under
 * it is not among the restarts' starting points. Both -Infinity when nothing is known yet.
 */
interface RoundBar { best: number; few: number }

/**
 * How far under a trial known to come a build must be before it is skipped. The searches take a new
 * best only when it is better by 1e-9, so a build skipped a hair under the best could have kept
 * another from replacing it. More than twice that apart, the known trial replaces either.
 */
const HEAD_START_MARGIN = 4e-9;

/** The request checked against the snapshot, with every default filled in. */
interface SearchSetup {
  weapon: WeaponData;
  /** Says that faction mods were left out (factionModsAssumption), or nothing. */
  factionNote: string[];
  objective: Objective;
  /** The room of the `mission` objective. */
  mission: MissionOptions | undefined;
  level: number;
  capacity: number;
  maxForma: number | null;
  limit: number;
  budget: number;
  mustInclude: string[];
  /** A melee search assumes a 12x combo when the request left it open. */
  assumedCombo: boolean;
  /** The request gave a riven the weapon has no slot for. */
  rivenIgnored: boolean;
  base: Partial<Build>;
  /** A riven takes one of the eight slots and its card drain, as in brute force. */
  rivenMod: ModData | null;
  slots: number;
  /** Mods the search may use, plus the ones the player fixed. */
  pool: Map<string, ModData>;
  enemy: Snapshot['enemies'][string];
  /** The target does not change during the search, so it is scaled once. */
  scaled: ScaledEnemy;
  attenuation: ResolvedAttenuation | null;
}

/** The request's numbers with their defaults. */
function searchDefaults(request: SearchRequest): Pick<SearchSetup, 'objective' | 'mission' | 'level' | 'capacity' | 'maxForma' | 'limit' | 'budget' | 'mustInclude'> {
  return {
    objective: request.objective ?? 'ttk',
    mission: missionFrom(request, request.objective),
    level: request.level ?? 150,
    capacity: request.capacity ?? 60,
    maxForma: request.maxForma ?? null,
    limit: request.limit ?? 3,
    budget: request.budget ?? 12000,
    mustInclude: (request.mustInclude ?? []).filter(Boolean).map(currentModName),
  };
}

/**
 * Blood Rush and Weeping Wounds scale with the melee combo multiplier and are worth nothing at
 * 1x, so a melee search assumes the 12x a player actually fights at unless told otherwise. An
 * explicit --combo-hits 0 means "no combo", and is respected.
 */

function searchTarget(snapshot: Snapshot, request: SearchRequest, level: number): Pick<SearchSetup, 'enemy' | 'scaled' | 'attenuation'> {
  const enemyName = request.enemy ?? 'Bombard';
  const enemy = lookup(snapshot.enemies, enemyName);
  if (!enemy) throw new Error(`enemy not found: ${enemyName}`);
  const scaled = scaleEnemy(snapshot, enemy, level, { eximus: request.eximus, overguard: request.overguard, steelPath: request.steelPath });
  const profile = request.attenuation === undefined ? automaticAttenuation(enemy) : request.attenuation;
  return { enemy, scaled, attenuation: resolveAttenuation(profile, scaled.health) };
}

function searchSetup(snapshot: Snapshot, request: SearchRequest): SearchSetup {
  const weapon = lookup(snapshot.weapons, request.weapon);
  if (!weapon) throw new Error(`weapon not found: ${request.weapon}`);
  const defaults = searchDefaults(request);
  const { mustInclude } = defaults;
  const excluded = new Set((request.exclude ?? []).map((n) => currentModName(n).toLowerCase()));
  // Melee without a stated combo: assumed at 12x (220 hits).
  const assumedCombo = weapon.category === 'melee' && request.base?.comboHits === undefined;
  const given = hasRivenSlot(weapon) ? request.base ?? {} : { ...request.base, riven: undefined };
  const base = assumedCombo ? { ...given, comboHits: 220 } : given;
  const fitsWeapon = searchableMods(snapshot, weapon, excluded, { factionMods: request.factionMods });
  const rivenMod = base.riven ? rivenAsMod(base.riven) : null;
  const rivenSlots = rivenMod ? 1 : 0;
  const slots = SEARCH_SLOTS - rivenSlots;
  if (mustInclude.length > slots) throw new InputError(`too many fixed mods: ${String(mustInclude.length)} (+${String(rivenSlots)} riven) for ${String(SEARCH_SLOTS)} slots`, 'too_many_mods');
  const pool = new Map(fitsWeapon.map((mod) => [mod.name, mod]));
  for (const name of mustInclude) {
    const mod = lookup(snapshot.mods, name);
    if (mod) pool.set(name, mod);
  }
  const factionNote = factionModsAssumption(snapshot, weapon, request.factionMods);
  return { weapon, factionNote, ...defaults, assumedCombo, rivenIgnored: Boolean(request.base?.riven) && !hasRivenSlot(weapon), base, rivenMod, slots, pool, ...searchTarget(snapshot, request, defaults.level) };
}

/** The objective's score for one hit, higher is better. */
function hitScore(objective: Objective, hit: EnemyHit): number {
  if (objective === 'mission') return hit.mission && Number.isFinite(hit.mission.score) ? hit.mission.score : -1;
  if (objective === 'group') return hit.groupTimeToKill ? 1 / hit.groupTimeToKill : -1;
  if (objective === 'kpm') return hit.killsPerMinute || -1;
  if (objective === 'ttk') {
    if (hit.timeToKill === null) return -1;
    return (1 / Math.max(hit.timeToKill, 1e-6)) * (1 + 1e-4 * Math.min(1, Math.log10(1 + hit.damagePerShotHealth) / 10));
  }
  // totalDps is the damage against this target including status procs. sustainedDps alone
  // ignores them, which made the dps objective blind to Weeping Wounds and to every slash or
  // heat build: identical score for 33.6k and 17.9k real damage.
  return hit.totalDps;
}

/** The Incarnon perks the parser could turn into numbers (only those change a score), per tier. */
function incarnonTiersOf(snapshot: Snapshot, weaponName: string): { tier: string; options: { index: number; selection: string }[] }[] {
  const all = lookup(snapshot.incarnons, weaponName) ?? [];
  const tiers: { tier: string; options: { index: number; selection: string }[] }[] = [];
  for (const option of all.filter((entry) => entry.effects.length)) {
    const tierIndex = all.filter((entry) => entry.tier === option.tier).indexOf(option);
    const entry = { index: tierIndex, selection: `${option.tier}:${String(tierIndex)}` };
    const existing = tiers.find((tier) => tier.tier === option.tier);
    if (existing) existing.options.push(entry);
    else tiers.push({ tier: option.tier, options: [entry] });
  }
  return tiers;
}

/** Every combination of one perk per tier, each led by the form switch the player set. */
function incarnonCombinations(tiers: { options: { selection: string }[] }[], form: string[]): string[][] {
  let combinations: string[][] = [[]];
  for (const tier of tiers) {
    combinations = combinations.flatMap((prefix) => tier.options.map((option) => [...prefix, option.selection]));
  }
  return combinations.map((combination) => [...form, ...combination]);
}

/** Builds by the objective, best first. */
function compareBuilds(objective: Objective): (a: SearchBuild, b: SearchBuild) => number {
  if (objective === 'ttk') return (a, b) => (a.timeToKill ?? Infinity) - (b.timeToKill ?? Infinity);
  if (objective === 'mission') return (a, b) => (b.missionScore ?? -Infinity) - (a.missionScore ?? -Infinity);
  if (objective === 'group') return (a, b) => (a.groupTimeToKill ?? Infinity) - (b.groupTimeToKill ?? Infinity);
  if (objective === 'kpm') return (a, b) => b.killsPerMinute - a.killsPerMinute;
  return (a, b) => b.totalDps - a.totalDps;
}

const modNamesKey = (names: string[]): string => names.toSorted(byCodeUnit).join('|');

/**
 * One search: greedy fill plus local search over the mods, the Incarnon perks when asked, the
 * element order, then alternative builds. Holds what the steps share: the evaluation count
 * against the budget, the score cache and the current Incarnon selection.
 */
class ModSearch {
  evaluated = 0;
  /** Where overBudget stops: the whole budget, or less while the restarts run. */
  stopAt: number;
  readonly scoreCache = new Map<string, Scored>();
  /** Builds given up part-way (evaluateOrder), by the bar each is proven to be under. */
  readonly under = new Map<string, number>();
  /** Builds priced ahead of their turn (headStart): counted against the budget when it comes. */
  readonly uncounted = new Set<string>();
  /** Only the simulated model's runs of kills can be given up. */
  readonly prunes: boolean;
  /**
   * Incarnon evolutions are part of the build: the same mods score differently depending on
   * which perks are installed, so the selection is part of the cache key.
   */
  incarnonSelection: string[];
  readonly candidates: Candidate[];
  /** A mod that is another plus drawbacks (Heavy Caliber) only joins a build that has the other one. */
  readonly twins: Map<string, string>;
  /** The first greedy fill, in the order its mods were added, and every mod that was in a build the search stood on (otherElements). */
  path: string[] | null = null;
  readonly proven = new Set<string>();

  readonly snapshot: Snapshot;
  readonly request: SearchRequest;
  readonly setup: SearchSetup;

  constructor(snapshot: Snapshot, request: SearchRequest, setup: SearchSetup) {
    this.snapshot = snapshot;
    this.request = request;
    this.setup = setup;
    this.incarnonSelection = setup.base.incarnon ?? [];
    this.candidates = [...setup.pool.values()]
      .filter((mod) => !setup.mustInclude.includes(mod.name))
      .map((mod) => ({ mod, rank: mod.maxRank }));
    this.twins = drawbackTwins([...setup.pool.values()]);
    this.stopAt = setup.budget;
    this.prunes = Boolean(request.simulate) && request.prune !== false;
  }

  overBudget(): boolean {
    return this.evaluated >= this.stopAt;
  }

  keyOf(names: string[]): string {
    return `${this.incarnonSelection.join('+')}#${names.join('|')}`;
  }

  hitOptions(): HitOptions {
    return { attenuation: this.request.attenuation, kills: killsFor(this.setup.objective, this.request.kills, DEFAULT_KILLS), targets: this.setup.objective === 'group' ? GROUP_SIZE : undefined, mission: this.setup.mission };
  }

  /**
   * The score of the mods in this order. A build proven to score under `bar` comes back as -Infinity:
   * its run of kills is given up once it is too long to reach the bar (pruning.ts), so a caller that
   * only asks whether a build beats something decides exactly as with the full score. A build asked for
   * again under a lower bar is priced again but counts once, so the budget stops where it always did.
   */
  evaluateOrder(names: string[], quick = false, bar = -Infinity): number {
    // The empty build is scored too: an amp takes no mods, and its result is the build itself.
    if (!names.length && quick) return -1;
    const key = this.keyOf(names);
    const cached = this.scoreCache.get(key);
    if (this.uncounted.delete(key)) this.evaluated++;
    if (cached) return cached.score;
    const under = this.under.get(key);
    if (under !== undefined && under <= bar) return -Infinity;
    const build: Build = {
      ...this.setup.base,
      weapon: this.setup.weapon.name,
      mods: names.map((name) => ({ name })),
      incarnon: this.incarnonSelection.length ? this.incarnonSelection : undefined,
    };
    if (under === undefined) this.evaluated++;
    let scored: Scored;
    try {
      const resolved = resolveBuild(this.snapshot, build);
      const options: HitOptions = { ...this.hitOptions(), steadyStatus: this.request.simulate, input: build };
      const giveUpSeconds = this.prunes ? secondsAllowed(this.setup.objective, options.kills ?? 1, bar) : Infinity;
      if (Number.isFinite(giveUpSeconds) && pricedOnce(this.snapshot, build, resolved)) options.giveUpSeconds = giveUpSeconds;
      const hit = hitEnemy(this.snapshot, resolved, this.setup.scaled, options);
      if (hit.gaveUp) {
        this.under.set(key, bar);
        return -Infinity;
      }
      scored = { score: hitScore(this.setup.objective, hit), build, resolved, hit };
    } catch {
      return -1;
    }
    this.under.delete(key);
    this.scoreCache.set(key, scored);
    return scored.score;
  }

  /**
   * Prices a few trials of a round of `size` before the rest, so the others are held against a good
   * one from the start. Only trials the round is sure to reach may set the bar: near the end of the
   * budget nothing is priced ahead.
   */
  headStart(trials: string[][], size: number): RoundBar {
    if (!this.prunes || this.evaluated + size > this.stopAt) return { best: -Infinity, few: -Infinity };
    const scores = trials.map((trial) => {
      const key = this.keyOf(trial);
      const known = this.scoreCache.get(key);
      if (known) return known.score;
      const { evaluated } = this;
      const counted = this.under.has(key);
      const score = this.evaluateOrder(trial, true);
      this.evaluated = evaluated;
      if (!counted && this.scoreCache.has(key)) this.uncounted.add(key);
      return score;
    }).sort((a, b) => b - a);
    return { best: (scores.at(0) ?? -Infinity) - HEAD_START_MARGIN, few: scores.length >= RESTARTS ? scores[RESTARTS - 1] : -Infinity };
  }

  twinsOk(names: string[]): boolean {
    return names.every((name) => {
      const clean = this.twins.get(name);
      return !clean || this.setup.mustInclude.includes(name) || names.includes(clean);
    });
  }

  /** Feasibility: the build must fit, spending no more Forma than allowed. */
  fits(names: string[]): Fit {
    const { pool, rivenMod, weapon, capacity, maxForma } = this.setup;
    const mods = names
      .map((name) => pool.get(name) ?? lookup(this.snapshot.mods, name))
      .filter((mod): mod is ModData => Boolean(mod))
      .map((mod) => ({ mod, rank: mod.maxRank }));
    const fitted = fitMods(rivenMod ? [...mods, { mod: rivenMod, rank: 0 }] : mods, weapon, capacity);
    const result = { ...fitted, entries: fitted.entries.filter((entry) => entry.name !== rivenMod?.name) };
    // Two mods of the same family cannot be equipped together: Pressure Point and Primed
    // Pressure Point are the classic pair, and the data carries the incompatibility list.
    const chosen = new Set(names);
    const conflict = mods.some((entry) => entry.mod.incompatible.some((other) => chosen.has(other)));
    const ok = !conflict && this.twinsOk(names) && result.drain <= capacity && (maxForma === null || result.formaNeeded <= maxForma);
    return { ok, ...result };
  }

  /** The candidate that improves most on `floor` when added to `names`, if any. `hint`: the one to price first (headStart). */
  bestAddition(names: string[], skip: (name: string) => boolean, floor: number, { respectBudget, hint = null, among = this.candidates }: { respectBudget: boolean; hint?: string | null; among?: Candidate[] }): { name: string | null; score: number; next: string | null } {
    let best: { name: string | null; score: number } = { name: null, score: floor };
    // The best addition but the one taken: a good first try for the next slot.
    let next: string | null = hint;
    const ahead = hint !== null && !skip(hint) && this.fits([...names, hint]).ok ? [[...names, hint]] : [];
    const bar = this.headStart(ahead, among.length).best;
    for (const { mod } of among) {
      if (skip(mod.name)) continue;
      if (respectBudget && this.overBudget()) break;
      const trial = [...names, mod.name];
      if (!this.fits(trial).ok) continue;
      const score = this.evaluateOrder(trial, true, Math.max(best.score, bar));
      if (score > best.score + 1e-9) {
        next = best.name ?? next;
        best = { name: mod.name, score };
      }
    }
    return { ...best, next };
  }

  greedyFill(seed: string[], among = this.candidates): Best {
    let names = [...seed];
    let score = this.evaluateOrder(names);
    let hint: string | null = null;
    while (names.length < this.setup.slots && !this.overBudget()) {
      const taken = new Set(names);
      const best = this.bestAddition(names, (name) => taken.has(name), score, { respectBudget: true, hint, among });
      if (!best.name) break;
      names = [...names, best.name];
      score = best.score;
      hint = best.next;
    }
    this.path ??= names;
    return { names, score };
  }

  /** `names` with `name` in `slot` (or added, past the end), when that is a valid build. */
  replaced(names: string[], slot: number, name: string): string[] | null {
    if (names[slot] === name || names.includes(name)) return null;
    const trial = [...names];
    if (slot < trial.length) trial[slot] = name;
    else trial.push(name);
    return this.fits(trial).ok ? trial : null;
  }

  /** Every candidate in `slot`, and the slot emptied: the best of those and `best`. The swaps' scores go to `round.found`. */
  improveSlot(names: string[], slot: number, best: Best, round: { bar: RoundBar; found: BestSwaps; restarts: boolean }): Best {
    let result = best;
    const consider = (trial: string[], swap?: Swap): void => {
      const best = Math.max(result.score, round.bar.best);
      const score = this.evaluateOrder(trial, true, round.restarts ? Math.min(best, Math.max(round.bar.few, round.found.bar())) : best);
      if (swap) round.found.add(score, swap);
      if (score > result.score + 1e-9) result = { score, names: trial };
    };
    for (const { mod } of this.candidates) {
      if (this.overBudget()) break;
      const trial = this.replaced(names, slot, mod.name);
      if (trial) consider(trial, { slot: Math.min(slot, names.length), name: mod.name });
    }
    // Removing a mod is allowed too: sometimes seven mods beat eight.
    if (slot < names.length && !this.overBudget()) {
      const trial = names.filter((_, index) => index !== slot);
      if (this.twinsOk(trial)) consider(trial);
    }
    return result;
  }

  /**
   * Swaps one mod at a time, keeping the best swap of each round, until none helps. `restarts`: the
   * best few swaps of the last round are wanted too (neighbours), so they get their full score.
   * `hints`: swaps worth pricing first; later rounds take the best swaps of the one before.
   */
  localSearch(start: Best, { restarts = false, hints = [] }: { restarts?: boolean; hints?: Swap[] } = {}): Best {
    let current = start;
    let ahead = hints;
    let improved = true;
    while (improved && !this.overBudget()) {
      let best = current;
      const { names } = current;
      // Only swaps this round tries itself: not on a fixed mod, and valid from here.
      const trials = ahead.filter(({ slot }) => !this.setup.mustInclude.includes(names[slot] ?? '')).map(({ slot, name }) => this.replaced(names, slot, name)).filter((trial) => trial !== null);
      const round = { bar: this.headStart(trials, (this.candidates.length + 1) * this.setup.slots), found: new BestSwaps(), restarts };
      for (let slot = 0; slot < this.setup.slots; slot++) {
        // A mod the player already has equipped is not the search's to remove.
        if (this.setup.mustInclude.includes(current.names[slot] ?? '')) continue;
        best = this.improveSlot(current.names, slot, best, round);
      }
      ahead = round.found.top.map(({ swap }) => swap);
      improved = best.names !== current.names;
      current = best;
      for (const name of current.names) this.proven.add(name);
    }
    return current;
  }

  /** Greedy fill plus local search for the current Incarnon selection. */
  optimizeMods(seed: string[]): string[] {
    return this.climb(this.greedyFill(seed)).names;
  }

  /** The local search from `start`, and again from the best few builds next to where it ends. */
  climb(start: Best): Best {
    let best = this.localSearch(start, { restarts: true });
    // Time to kill moves in reload-sized steps, so two swaps can win where each alone loses
    // (#200): the local search runs again from the best few builds one swap away.
    // The restarts stop early enough to leave the alternative builds part of the budget.
    this.stopAt = Math.floor(this.setup.budget * RESTART_SHARE);
    for (const neighbour of this.neighbours(best.names)) {
      if (this.overBudget()) break;
      const found = this.localSearch(neighbour, { hints: neighbour.back });
      if (found.score > best.score + 1e-9) best = found;
    }
    this.stopAt = this.setup.budget;
    return best;
  }

  /**
   * The greedy fill follows the first element that pays, and single swaps rarely lead from one element
   * pair to another (#401: Shocking Touch taken before Molten Impact, and the search ended three swaps
   * from the Blast build). So each base element `names` does without gets the slot of that first element
   * once, filled up from the element mods and the mods that were in some build already. The best fill is
   * searched on from when it beats `names`, or comes near it (UNPAIRED_NEAR) when `names` has no element
   * pair. Null when nothing better comes of it. Runs last, on what is left of the budget.
   */
  otherElements(names: string[]): string[] | null {
    const elementOf = (name: string): BaseElement | null => modElement(this.setup.pool.get(name));
    const path = this.path ?? names;
    const fixed = this.setup.mustInclude.length;
    const first = path.findIndex((name, index) => index >= fixed && elementOf(name) !== null);
    // Without an element on the way: two slots for a pair.
    const before = path.slice(0, first < 0 ? Math.max(fixed, this.setup.slots - 2) : first);
    const has = new Set(names.map(elementOf));
    const among = this.candidates.filter(({ mod }) => this.proven.has(mod.name) || modElement(mod) !== null);
    const score = this.evaluateOrder(names);
    has.delete(null);
    let best: Best = { names, score: has.size < 2 && score > 0 ? UNPAIRED_NEAR * score : score };
    for (const element of BASE_ELEMENTS.filter((candidate) => !has.has(candidate))) {
      const lead = this.bestAddition(before, (name) => before.includes(name) || elementOf(name) !== element, -Infinity, { respectBudget: true, among }).name;
      if (!lead) continue;
      const filled = this.greedyFill([...before, lead], among);
      if (filled.score > best.score + 1e-9) best = filled;
    }
    if (best.names === names) return null;
    const found = this.climb(best);
    return found.score > score + 1e-9 ? this.finished(found.names) : null;
  }

  /** The best RESTARTS builds one swap away from `names`, best first. */
  neighbours(names: string[]): Neighbour[] {
    const found = new Map<string, Neighbour>();
    const swaps = new BestSwaps();
    for (let slot = 0; slot < this.setup.slots; slot++) {
      if (this.setup.mustInclude.includes(names[slot] ?? '')) continue;
      for (const { mod } of this.candidates) {
        if (this.overBudget()) break;
        const trial = this.replaced(names, slot, mod.name);
        if (!trial) continue;
        const score = this.evaluateOrder(trial, true, swaps.bar());
        swaps.add(score, { slot: Math.min(slot, names.length), name: mod.name });
        found.set(modNamesKey(trial), { names: trial, score, back: slot < names.length ? [{ slot, name: names[slot] }] : [] });
      }
    }
    return [...found.values()].sort((a, b) => b.score - a.score).slice(0, RESTARTS);
  }

  /**
   * Tries every combination of perks and keeps the best. A greedy tier-by-tier walk is not
   * enough: the perks interact (the Incarnon profile alone can score worse than the base
   * weapon, and only the full set overtakes it). Trees are small — the largest is 18
   * combinations — so exhausting them is both affordable and exact.
   */
  chooseIncarnon(tiers: ReturnType<typeof incarnonTiersOf>, mods: string[]): void {
    // The form is the player's choice (base.incarnon carries "form"), never the search's.
    const form = this.incarnonSelection.filter((choice) => choice.toLowerCase() === 'form');
    let best = this.incarnonSelection;
    let bestScore = -Infinity;
    for (const combination of incarnonCombinations(tiers, form)) {
      if (this.overBudget()) break;
      this.incarnonSelection = combination;
      const score = this.evaluateOrder(mods, true);
      if (score > bestScore + 1e-9) { bestScore = score; best = combination; }
    }
    this.incarnonSelection = best;
  }

  hasAccuracyPenalty(name: string): boolean {
    return (lookup(this.snapshot.mods, name)?.effects ?? []).some((effect) => effect.target === 'accuracy' && effect.value < 0);
  }

  burden(names: string[]): number {
    return names.filter((name) => this.hasAccuracyPenalty(name)).length;
  }

  /** The mod at `index` swapped for one with less accuracy penalty that scores as well, if any. */
  lessBurdened(current: string[], index: number): string[] {
    const baseline = this.evaluateOrder(current, true);
    let best = { names: current, burden: this.burden(current) };
    for (const { mod: candidate } of this.candidates) {
      if (current.includes(candidate.name)) continue;
      const trial = [...current];
      trial[index] = candidate.name;
      if (!this.fits(trial).ok) continue;
      const score = this.evaluateOrder(trial, true);
      const burden = this.burden(trial);
      if (burden < best.burden && score >= baseline - 1e-9) best = { names: trial, burden };
    }
    return best.names;
  }

  /**
   * Accuracy is not priced by the damage model, so Heavy Caliber can tie with Serration and win
   * on iteration order. When two choices score the same, prefer the one without an unmodelled
   * accuracy penalty; a real DPS loss is never traded for this.
   */
  preferAccurate(names: string[]): string[] {
    let current = names;
    for (let index = 0; index < current.length; index++) {
      // A pinned mod (Heavy Caliber the player asked for) is not the search's to swap out.
      if (this.hasAccuracyPenalty(current[index]) && !this.setup.mustInclude.includes(current[index])) current = this.lessBurdened(current, index);
    }
    return current;
  }

  scored(names: string[]): Scored {
    if (!this.scoreCache.get(this.keyOf(names))) this.evaluateOrder(names);
    const cached = this.scoreCache.get(this.keyOf(names));
    if (!cached) throw new Error(`build could not be scored: ${names.join(', ')}`);
    // What is reported comes from the fight simulation when asked for; the search itself ran on
    // the fast build-up estimate.
    if (!this.request.simulate) return cached;
    return { ...cached, hit: hitEnemy(this.snapshot, cached.resolved, this.setup.scaled, { ...this.hitOptions(), simulate: true, input: cached.build }) };
  }

  incarnonNames(): string[] {
    const all = lookup(this.snapshot.incarnons, this.setup.weapon.name) ?? [];
    return this.incarnonSelection.map((selection) => {
      const [tier, index] = selection.split(':');
      const option = lookup(all.filter((entry) => entry.tier === tier), Number(index));
      return `${tier} ${option?.name ?? selection}`;
    });
  }

  /** Mods of the build with a conditional effect that counts for nothing: off now and not earned by the run's kills (#357). */
  offConditionMods(names: string[], { build, resolved }: Scored): string[] {
    const earned = new Set((this.hitOptions().kills ?? 1) > 1 ? runKillSources(this.snapshot, build, resolved).map((source) => source.name) : []);
    const off = (name: string, raw: string): boolean => resolved.inactiveConditions.some((line) => line.startsWith(`${name}: ${raw}`));
    return names.filter((name) => !earned.has(name)
      && (lookup(this.snapshot.mods, name)?.effects ?? []).some((effect) => effect.condition && !isMovementEffect(effect) && off(name, effect.raw)));
  }

  buildFrom(names: string[]): SearchBuild {
    const scored = this.scored(names);
    const { resolved, hit } = scored;
    const fit = this.fits(names);
    const modOf = (name: string): ModData | undefined => lookup(this.snapshot.mods, name);
    return {
      mods: fit.entries,
      capacityUsed: fit.drain,
      capacity: this.setup.capacity,
      formaNeeded: fit.formaNeeded,
      fits: fit.ok,
      damagePerShot: resolved.averageShotDamage,
      burstDps: resolved.burstDps,
      sustainedDps: resolved.sustainedDps,
      totalDps: hit.totalDps,
      timeToKill: hit.timeToKill,
      shotsToKill: hit.shotsToKill,
      killsPerMinute: hit.killsPerMinute,
      groupTimeToKill: hit.groupTimeToKill,
      ...(this.setup.mission ? { mission: missionRow(hit.mission), missionScore: missionScoreOf(hit.mission) } : {}),
      critChance: resolved.critChance,
      critMultiplier: resolved.critMultiplier,
      statusChance: resolved.statusChance,
      multishot: resolved.multishot,
      warnings: [...resolved.warnings, ...hit.warnings],
      arcanes: (this.setup.base.arcanes ?? []).map((entry) => (typeof entry === 'string' ? { name: entry } : { name: entry.name, rank: entry.rank })),
      conditionalMods: this.offConditionMods(names, scored),
      incarnon: [...this.incarnonSelection],
      incarnonNames: this.incarnonNames(),
      partialMods: names.filter((name) => modOf(name)?.partial),
    };
  }

  /** The build without `banned`, refilled for two rounds from the other candidates. */
  variantWithout(current: string[], banned: string): string[] {
    let variant = current.filter((name) => name !== banned);
    const seen = new Set(variant);
    let score = this.evaluateOrder(variant, true);
    for (let round = 0; round < 2 && variant.length < this.setup.slots; round++) {
      const best = this.bestAddition(variant, (name) => seen.has(name) || name === banned, score, { respectBudget: false });
      if (!best.name) break;
      variant = [...variant, best.name];
      seen.add(best.name);
      score = best.score;
    }
    return bestElementOrder(variant, (order) => this.evaluateOrder(order, true));
  }

  /**
   * Alternative builds: force each of the strongest few mods out and re-optimise, and keep the
   * results that are genuinely different, so the player sees a real choice rather than clones.
   */
  alternatives(current: string[]): SearchBuild[] {
    const builds: SearchBuild[] = [this.buildFrom(current)];
    if (this.setup.limit <= 1) return builds;
    const leaders = this.candidates
      .map(({ mod }) => ({ name: mod.name, score: this.evaluateOrder([...current.slice(0, this.setup.slots - 1), mod.name], true) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 4);
    for (const banned of leaders) {
      if (builds.length >= this.setup.limit || this.overBudget()) break;
      const variant = this.variantWithout(current, banned.name);
      const signature = modNamesKey(variant);
      if (builds.some((existing) => modNamesKey(existing.mods.map((m) => m.name)) === signature)) continue;
      builds.push(this.buildFrom(variant));
    }
    return builds.sort(compareBuilds(this.setup.objective));
  }

  /** The mods, with the Incarnon perks chosen (and the mods searched again) when asked for. */
  bestMods(tiers: ReturnType<typeof incarnonTiersOf>): string[] {
    let current = this.optimizeMods([...this.setup.mustInclude]);
    const formOnly = (this.setup.base.incarnon ?? []).every((choice) => choice.toLowerCase() === 'form');
    if (tiers.length && this.request.chooseIncarnon && formOnly) {
      const beforeChoice = this.incarnonSelection.join('+');
      this.chooseIncarnon(tiers, current);
      // A different set of perks can favour different mods, so the mods are searched again.
      if (this.incarnonSelection.join('+') !== beforeChoice) current = this.optimizeMods(current);
    }
    return this.finished(current);
  }

  /** The last touches: element order is free to change without touching capacity, and equal builds differ in accuracy. */
  finished(names: string[]): string[] {
    return this.preferAccurate(bestElementOrder(names, (order) => this.evaluateOrder(order, true)));
  }
}

/** "name" or "name R3" for each arcane of the build. */
function arcaneLabels(arcanes: NonNullable<Build['arcanes']>): string {
  return arcanes.map((entry) => {
    if (typeof entry === 'string') return entry;
    const rank = entry.rank === undefined ? '' : ` R${String(entry.rank)}`;
    return `${entry.name}${rank}`;
  }).join(', ');
}

function objectiveAssumption(setup: SearchSetup): string {
  const { enemy, level } = setup;
  if (setup.mission) return missionAssumption(enemy.name, level, setup.mission);
  return {
    ttk: `Objective: kill ${enemy.name} at level ${String(level)} in the fewest shots`,
    dps: `Objective: highest damage per second against ${enemy.name} at level ${String(level)}, status damage included`,
    group: `Objective: fastest clear of ${String(GROUP_SIZE)} ${enemy.name} at level ${String(level)} in range of each other (Electricity, Gas and Blast spread to the others)`,
    kpm: `Objective: most kills per minute of ${enemy.name} at level ${String(level)}, one after the other (reloads between kills count)`,
  }[setup.objective as Exclude<Objective, 'mission'>];
}

/** What the build itself brings: conditions, combo, arcanes. */
function buildAssumptions(setup: SearchSetup): string[] {
  const { base } = setup;
  const assumptions: string[] = [];
  if (base.conditions && Object.keys(base.conditions).length) {
    const conditions = Object.entries(base.conditions).map(([k, v]) => `${k}=${String(v)}`).join(', ');
    assumptions.push(`Conditions: ${conditions}`);
  }
  if (setup.assumedCombo) assumptions.push('Melee combo assumed at 12x (220 hits)');
  if (setup.rivenIgnored) assumptions.push(`${setup.weapon.name} has no riven slot; riven ignored`);
  if (base.arcanes?.length) {
    assumptions.push(`Arcane: ${arcaneLabels(base.arcanes)}`);
    if (needsAiming(base)) assumptions.push(COMPRESSION_NOT_AIMING);
  }
  return assumptions;
}

/** The target and the buffs around the build. */
/** The Ability Strength the buffs used, and whether the frame mods gave it. */
type UsedStrength = { abilityStrength: number; strengthFromFrame: boolean } | undefined;

function contextAssumptions(setup: SearchSetup, request: SearchRequest, strength: UsedStrength): string[] {
  const { base, scaled, attenuation } = setup;
  const assumptions: string[] = [];
  if (request.steelPath) assumptions.push('Steel Path: target health and shields x2.5');
  assumptions.push(...setup.factionNote);
  if (scaled.overguard > 0) assumptions.push(`Target Overguard: ${String(Math.round(scaled.overguard))}`);
  if (attenuation) assumptions.push(`Damage attenuation: ${attenuation.id} (${String(Math.round(attenuation.mdpi))} per hit, ${String(Math.round(attenuation.mdps))} per second)`);
  if (base.buffs?.length) assumptions.push(`Buffs: ${base.buffs.join(', ')}`);
  if (base.frame) assumptions.push(`Warframe: ${base.frame}`);
  // Ability Strength decides how much a Roar or Eclipse is worth, so it is stated, not implied.
  if (base.buffs?.length && strength) {
    assumptions.push(`Ability Strength: ${strength.abilityStrength.toFixed(0)}%${strength.strengthFromFrame ? ' (from the frame mods)' : ''}`);
  }
  return assumptions;
}

function searchAssumptions(snapshot: Snapshot, setup: SearchSetup, request: SearchRequest, strength: UsedStrength): string[] {
  const { capacity, mission, base, weapon } = setup;
  const swing = mission ? swingAssumption(resolveBuild(snapshot, { ...base, weapon: weapon.name, mods: [] })) : null;
  return [
    `All mods at max rank, ${String(capacity)} capacity${capacity === 60 ? ' (Orokin Catalyst)' : ''}`,
    objectiveAssumption(setup),
    ...(swing ? [swing] : []),
    ...buildAssumptions(setup),
    ...contextAssumptions(setup, request, strength),
  ];
}

function searchNotes(search: ModSearch, tiers: number, builds: SearchBuild[]): string[] {
  const { weapon, base, maxForma } = search.setup;
  const notes: string[] = [
    'The Exilus and stance slots are not searched; an Exilus mod is never worth a standard slot.',
  ];
  if (tiers && base.incarnon === undefined) {
    notes.push(
      `Incarnon evolutions are not assumed: ${weapon.name} has ${String(tiers)} tier(s) of perks, `
      + 'and the transformed profile plus those perks is modelled. Ask for them with --incarnon auto, '
      + 'or pick them with --incarnon "EVO2:0".',
    );
  }
  if (weapon.category === 'melee') {
    notes.push('Melee stance is not searched, so its extra capacity is not counted.');
  }
  const burdened = [...new Set(builds.flatMap((build) => build.mods.map((mod) => mod.name)).filter((name) => search.hasAccuracyPenalty(name)))];
  if (burdened.length) {
    notes.push(`Unmodelled accuracy penalty: ${burdened.join(', ')}; the search prefers an equal alternative when one fits.`);
  }
  if (builds.some((build) => build.partialMods.length)) {
    const names = [...new Set(builds.flatMap((build) => build.partialMods))];
    notes.push(`Lower bound: ${names.join(', ')} have lines this calculator does not model.`);
  }
  if (maxForma !== null) notes.push(`At most ${String(maxForma)} Forma assumed.`);
  const room = builds.at(0)?.mission;
  if (room && builds.every((build) => build.missionScore === null)) notes.push(noScoreReason(room));
  return notes;
}

/** The builds past `builds` that a better first element leads to (otherElements), best first; none when no other element is better. */
function otherStartBuilds(search: ModSearch, current: string[], builds: SearchBuild[]): SearchBuild[] {
  const other = search.otherElements(current);
  if (!other) return [];
  const known = new Set(builds.map((build) => modNamesKey(build.mods.map((mod) => mod.name))));
  return search.alternatives(other).filter((build) => !known.has(modNamesKey(build.mods.map((mod) => mod.name))));
}

/** Without the simulation the starts from other elements only ever found better mission builds (0 of 26 other searches), for about 20% more evaluations. */
const otherStartsPay = (request: SearchRequest, objective: Objective): boolean => Boolean(request.simulate) || objective === 'mission';

function searchOnce(snapshot: Snapshot, request: SearchRequest): SearchResult {
  const started = performance.now();
  const setup = searchSetup(snapshot, request);
  const search = new ModSearch(snapshot, request, setup);
  // Incarnon perks are chosen per tier, greedily, and re-chosen once the mods are known: the
  // best crit perk and the best base-damage perk swap places depending on the rest of the build.
  const tiers = incarnonTiersOf(snapshot, setup.weapon.name);
  const current = search.bestMods(tiers);
  const own = search.alternatives(current);
  // Last, so nothing before them can depend on them.
  const others = request.otherStarts !== false && otherStartsPay(request, setup.objective) ? otherStartBuilds(search, current, own) : [];
  const apart = request.otherStarts === 'apart';
  const builds = apart ? own : [...own, ...others].sort(compareBuilds(setup.objective));
  // Looked up by the bare mod list, which is not how the cache is keyed (see keyOf).
  const strength = search.scoreCache.get(current.join('|'))?.resolved;
  return {
    weapon: setup.weapon.name,
    objective: setup.objective,
    enemy: setup.enemy.name,
    level: setup.level,
    capacity: setup.capacity,
    evaluated: search.evaluated,
    elapsedMs: Math.round(performance.now() - started),
    overguard: setup.scaled.overguard,
    attenuation: setup.attenuation,
    builds: builds.slice(0, setup.limit),
    ...(apart ? { otherStarts: others } : {}),
    assumptions: searchAssumptions(snapshot, setup, request, strength),
    notes: searchNotes(search, tiers.length, builds),
  };
}

/**
 * Search with or without an automatic arcane choice.
 *
 * An arcane is a 2-3x multiplier that the mod optimiser cannot see, so `--arcane auto` runs the
 * same search once per arcane whose slot fits and keeps the best answer (~20 arcanes at ~55 ms
 * each). Weapons with more than one arcane slot (arch-guns, kitguns, zaws, amps) fill every free
 * slot: each slot's arcanes are ranked alone first, then the best `shortlist` per slot group are
 * combined and searched again. Arcanes the player already chose stay; only free slots are filled.
 */
export function search(snapshot: Snapshot, request: SearchRequest, shortlist = 3): SearchResult {
  const modes = request.bestMode ? fireModeChoices(lookup(snapshot.weapons, request.weapon), request.base) : [];
  if (modes.length > 1) {
    const tries = modes.map((mode) => ({ mode, result: search(snapshot, { ...request, bestMode: false, base: { ...request.base, mode } }, shortlist) }));
    return pickFireMode(tries, (result) => objectiveScore(result.builds[0], result.objective));
  }
  return request.chooseArcane ? rankArcaneSets(snapshot, request, shortlist)[0].result : searchOnce(snapshot, request);
}

/**
 * The best of one search per fire mode (fireModeChoices), naming the mode that won.
 * Every try is the same search with another `base.mode`, so their scores compare directly.
 */
export function pickFireMode<R extends { mode?: string | null; notes?: string[]; assumptions?: string[] }>(tries: { mode: string | undefined; result: R }[], score: (result: R) => number): R {
  const scored = tries.map((entry) => ({ ...entry, score: score(entry.result) }));
  const first = lookup(scored, 0);
  if (!first) throw new Error('no fire mode was searched');
  const best = scored.reduce((a, b) => (b.score > a.score + 1e-9 ? b : a), first);
  const label = (mode: string | undefined): string => mode ?? 'arsenal';
  const note = `Best fire mode: ${label(best.mode)} (tried ${scored.map((entry) => label(entry.mode)).join(', ')}).`;
  const { result } = best;
  return { ...result, mode: best.mode ?? null, ...(result.notes ? { notes: [note, ...result.notes] } : { assumptions: [note, ...(result.assumptions ?? [])] }) };
}

/** How a build scores on the objective, higher is better (search and brute-force builds alike). */
export function objectiveScore(build: { totalDps: number; timeToKill: number | null; killsPerMinute: number; groupTimeToKill?: number | null; missionScore?: number | null } | undefined, objective?: string): number {
  if (!build) return -Infinity;
  if (objective === 'mission') return build.missionScore ?? -Infinity;
  if (objective === 'kpm') return build.killsPerMinute || -Infinity;
  if (objective === 'group') return build.groupTimeToKill ? -build.groupTimeToKill : -Infinity;
  if (objective === 'dps') return build.totalDps;
  return build.timeToKill === null ? -Infinity : -build.timeToKill;
}

type ArcaneData = Snapshot['arcanes'][string];
interface ArcaneTrial { arcanes: { name: string; rank?: number }[]; score: number; result: SearchResult }

/** Arcane effects that can change damage. */
const RELEVANT_ARCANE_TARGETS = new Set([
  'baseDamage', 'multishot', 'critChance', 'critDamage', 'statusChance', 'fireRate',
  'element', 'directDamage', 'factionDamage', 'headshotMultiplier', 'reloadSpeed',
  'statusDamage', 'weakPointOverride', 'weakPointCritChance', 'damageMultiplier', 'doughty', 'duplicateChance',
  'elementMultiplier', 'platedRound', 'enervateResets', 'overguardDamage', 'procDamage', 'debilitate', 'encumber', 'cryogenic', 'exodiaForce', 'influence', 'irradiate',
  'weakPointDamage', 'scourge',
]);

/** The slot group of an arcane that fits the weapon. */
function arcaneGroup(weapon: WeaponData, arcane: ArcaneData): string {
  if (!arcane.slot) throw new Error(`arcane without a slot: ${arcane.name}`);
  return arcaneGroupOf(weapon, arcane.slot).group;
}

/** Free places per slot group, after the arcanes the player chose. */
function freeArcanePlaces(snapshot: Snapshot, weapon: WeaponData, given: { name: string }[]): Map<string, number> {
  const free = new Map<string, number>();
  for (const slot of arcaneSlotsOf(weapon)) {
    const { group, size } = arcaneGroupOf(weapon, slot);
    free.set(group, size);
  }
  for (const entry of given) {
    const slot = byExactName(snapshot.arcanes, entry.name)?.slot;
    if (!slot) continue;
    const { group } = arcaneGroupOf(weapon, slot);
    const places = free.get(group);
    if (places !== undefined) free.set(group, Math.max(0, places - 1));
  }
  return free;
}

/** Arcanes that fit a free slot and can change damage. */
function arcaneCandidates(snapshot: Snapshot, request: SearchRequest, { weapon, free, given }: { weapon: WeaponData; free: Map<string, number>; given: { name: string }[] }): ArcaneData[] {
  const allowed = arcaneSlotsOf(weapon);
  // A Residual arcane only matters through the Theorem Demulcent it feeds; its zone sets the element.
  const theorem = (request.base?.warframeArcanes ?? []).some((entry) => (typeof entry === 'string' ? entry : entry.name) === 'Theorem Demulcent')
    && request.base?.residualElement === undefined;
  const givenNames = new Set(given.map((entry) => entry.name));
  const heavyAttack = Boolean(request.base?.heavyAttack);
  // Malodor's and Viremia's zone damage is too small to pick them for (at most 96 per kill per neighbour).
  const useful = (arcane: ArcaneData): boolean => (arcane.name in RESIDUAL_ARCANE_ELEMENT
    ? theorem
    : arcaneEffectsAt(arcane, arcane.maxRank, { heavyAttack, pellets: weapon.stats.multishot }).some((effect) => RELEVANT_ARCANE_TARGETS.has(String(effect.target))));
  return Object.values(snapshot.arcanes).filter(
    (arcane) => arcane.slot && allowed.includes(arcane.slot) && !givenNames.has(arcane.name)
      && (free.get(arcaneGroupOf(weapon, arcane.slot).group) ?? 0) > 0 && useful(arcane),
  );
}

/** Every way to take `size` items of the list, in order. */
function subsets<T>(items: T[], size: number): T[][] {
  if (size === 0) return [[]];
  return items.flatMap((item, index) => subsets(items.slice(index + 1), size - 1).map((rest) => [item, ...rest]));
}

/** Runs searches with arcane sets added to the build and records each one. */
class ArcaneTrials {
  readonly tried: ArcaneTrial[] = [];
  readonly snapshot: Snapshot;
  readonly request: SearchRequest;
  readonly given: { name: string; rank?: number }[];
  readonly weapon: WeaponData;
  readonly free: Map<string, number>;

  constructor(snapshot: Snapshot, request: SearchRequest, { given, weapon, free }: { given: { name: string; rank?: number }[]; weapon: WeaponData; free: Map<string, number> }) {
    this.snapshot = snapshot;
    this.request = request;
    this.given = given;
    this.weapon = weapon;
    this.free = free;
  }

  run(picked: ArcaneData[]): number {
    const arcanes = [...this.given, ...picked.map((arcane) => ({ name: arcane.name, rank: arcane.maxRank }))];
    const result = searchOnce(this.snapshot, { ...this.request, chooseArcane: false, base: { ...(this.request.base ?? {}), arcanes } });
    const trial = { arcanes, score: objectiveScore(result.builds[0], this.request.objective), result };
    this.tried.push(trial);
    return trial.score;
  }

  placesIn(group: string): number {
    return this.free.get(group) ?? 0;
  }

  /** The best arcane added to `set` that fits a free place, when it beats `score`. */
  bestAddition(set: ArcaneData[], candidates: ArcaneData[], score: number): { set: ArcaneData[] | null; score: number } {
    const used = (group: string): number => set.filter((arcane) => arcaneGroup(this.weapon, arcane) === group).length;
    let best: { set: ArcaneData[] | null; score: number } = { set: null, score };
    for (const arcane of candidates) {
      const group = arcaneGroup(this.weapon, arcane);
      if (set.includes(arcane) || used(group) >= this.placesIn(group)) continue;
      const trial = this.run([...set, arcane]);
      if (trial > best.score + 1e-9) best = { set: [...set, arcane], score: trial };
    }
    return best;
  }

  /** Every arcane alone, ranked per slot group; only those that beat the baseline go on (`idle`: the rest). */
  rankSingles(candidates: ArcaneData[], baseline: number): { idle: ArcaneData[]; ranked: Map<string, { arcane: ArcaneData; score: number }[]> } {
    const idle: ArcaneData[] = [];
    const ranked = new Map<string, { arcane: ArcaneData; score: number }[]>();
    for (const arcane of candidates) {
      const score = this.run([arcane]);
      if (score <= baseline + 1e-9) { idle.push(arcane); continue; }
      const group = arcaneGroup(this.weapon, arcane);
      ranked.set(group, [...(ranked.get(group) ?? []), { arcane, score }]);
    }
    return { idle, ranked };
  }

  /** The best few per group combined: each group fills all its free places from its shortlist. */
  combinations(ranked: Map<string, { arcane: ArcaneData; score: number }[]>, shortlist: number): ArcaneData[][] {
    let combos: ArcaneData[][] = [[]];
    for (const [group, list] of ranked) {
      const top = list.toSorted((a, b) => b.score - a.score).slice(0, shortlist).map((entry) => entry.arcane);
      const options = subsets(top, Math.min(this.placesIn(group), top.length));
      combos = combos.flatMap((combo) => options.map((option) => [...combo, ...option]));
    }
    return combos;
  }

  /** Grows a set from `seed`, adding the best arcane that fits every round. */
  grow(seed: ArcaneData, candidates: ArcaneData[], baseline: number): void {
    let current = { set: [seed], score: baseline };
    for (;;) {
      const next = this.bestAddition(current.set, candidates, current.score);
      if (!next.set) break;
      current = { set: next.set, score: next.score };
    }
  }
}

/**
 * The arcane sets `search` tried, best first, each with its search result. The first entry is
 * what `search` returns; the brute force (bruteforce.ts) runs its mod search for the best few.
 */
export function rankArcaneSets(snapshot: Snapshot, request: SearchRequest, shortlist = 3): ArcaneTrial[] {
  const weapon = lookup(snapshot.weapons, request.weapon);
  if (!weapon) throw new Error(`weapon not found: ${request.weapon}`);
  const given = (request.base?.arcanes ?? []).map((entry) => (typeof entry === 'string' ? { name: entry } : entry));
  const free = freeArcanePlaces(snapshot, weapon, given);
  const candidates = arcaneCandidates(snapshot, request, { weapon, free, given });
  const trials = new ArcaneTrials(snapshot, request, { given, weapon, free });
  // A baseline with no new arcane first: an arcane whose conditions are not active must not win a
  // tie just because it was iterated first (Fractalized Reset with no --stacks onAbilityCast).
  const baseline = trials.run([]);
  if (!candidates.length) return trials.tried;

  const { idle, ranked } = trials.rankSingles(candidates, baseline);
  // Singles were searched above.
  for (const combo of trials.combinations(ranked, shortlist).filter((entry) => entry.length > 1)) trials.run(combo);
  // An arcane that multiplies another's effect does nothing alone (Magus Melt needs the Heat of
  // Virtuos Forge). Grow a set from each such arcane, adding the best arcane that fits every round.
  // shortcut: amps only (the one weapon with a two-arcane group); on arch-guns and kitguns it costs 8x the time and found nothing.
  const growable = arcaneSlotsOf(weapon).some((slot) => arcaneGroupOf(weapon, slot).size > 1);
  for (const seed of growable ? idle : []) trials.grow(seed, candidates, baseline);
  // Stable: on a tie the earlier (fewer arcanes, baseline first) stays ahead.
  return trials.tried.sort((a, b) => (a.score === b.score || Math.abs(b.score - a.score) <= 1e-9 ? 0 : b.score - a.score));
}
