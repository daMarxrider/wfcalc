/**
 * The JSON API as a plain function, (method, url, body) -> reply: the Node server (server.ts) and
 * the GitHub Pages build (a Web Worker, src/pages/api-worker.ts) both answer through it, so the
 * two cannot drift apart. See docs/api.md for the endpoints.
 */
import { findEnemy, findWeapon, loadSnapshot, modsForWeapon } from './data.ts';
import { arcaneSlotsOf, attackModes, fireModeChoices, hasBonusElement, resolveBuild, type Build, type BuildMod } from './engine/build.ts';
import { enemyWarnings, scaleEnemy } from './engine/enemy.ts';
import type { AttenuationProfile } from './engine/attenuation.ts';
import { hitEnemy, statusProcs } from './engine/damage.ts';
import { availableBuffs } from './engine/buffs.ts';
import { isMovementEffect } from './engine/frame-stats.ts';
import { search, type SearchRequest } from './engine/search.ts';
import { modularParts } from './engine/modular.ts';
import { partSearch } from './engine/part-search.ts';
import type { ModularKind, WeaponData } from './types.ts';
import { arcaneSetsFor, bruteForce, bruteForceFromCombinations, warmExactPool, type BruteForcePhase, type BruteForceRequest } from './engine/bruteforce.ts';
import { gpuModel } from './engine/gpu-model.ts';
import { ALL_ROUNDER_ENEMIES, type Aggregate, type EnemyEntry } from './engine/enemy-set.ts';
import { rivenGpuModel, rivenPicker, type RivenPickerRequest } from './engine/riven-picker.ts';
import { SHARD_BONUSES } from './engine/shards.ts';
import { RIVEN_ATTRIBUTES } from './engine/riven.ts';
import { abilityCast } from './engine/ability.ts';
import { asBody, buildFromJson, isList, text, type JsonBody } from './request.ts';
import { InputError } from './errors.ts';
import { capacityOf } from './engine/capacity.ts';
import { exaltedInfo } from './engine/exalted.ts';
import { handleDropsApi } from './drops/api.ts';
import { lookup } from './lookup.ts';
import { hitWithRoom, missionAsked, type MissionFields, type Objective } from './engine/mission.ts';
import { MISSION_MOVES, type MissionMove } from './engine/room.ts';

export const snapshot = loadSnapshot();

/** Artwork the snapshot lacks, filled in by server.ts from the raw exports when they are present. */
export const art = { mod: new Map<string, string>(), weapon: new Map<string, string>(), stance: new Map<string, string>() };
const imageNameOf = (modName: string): string | null => lookup(snapshot.mods, modName)?.image ?? art.mod.get(modName) ?? null;

export interface ApiReply {
  status: number;
  body: unknown;
  /** The last line of an NDJSON stream whose progress lines went through ApiIo.progress. */
  stream?: boolean;
}
export interface ApiIo {
  /** Aborted when the caller goes away (closed connection, stop button). */
  signal?: AbortSignal;
  progress?: (line: unknown) => void;
}
const reply = (status: number, body: unknown): ApiReply => ({ status, body });
/** The caller stopped the request: nothing to send. */
const GONE: ApiReply = { status: 0, body: null };

const pick = <T extends object, K extends keyof T>(value: T, keys: K[]): Pick<T, K> => Object.fromEntries(keys.map((key) => [key, value[key]])) as Pick<T, K>;
const objectiveOf = (value: unknown): Objective => (value === 'dps' || value === 'kpm' || value === 'group' || value === 'mission' ? value : 'ttk');

/** The Riven tab's objectives: the room is priced per build by the searches, not per riven. */
const rivenObjectiveOf = (value: unknown): 'ttk' | 'dps' | 'kpm' | 'group' => {
  const objective = objectiveOf(value);
  if (objective === 'mission') throw new InputError('the riven picker does not support the mission objective (use ttk, dps, kpm or group)', 'invalid_argument');
  return objective;
};

/**
 * The mission fields of a body: `missionCount`, `missionRespawn` (a number of seconds, or null for no respawns) and
 * `missionSeed`, `missionMove` (auto, on or off), `missionPack` and `missionPackRadius` (#378). Absent or an empty string is "not given"; anything else is checked later (InputError `invalid_argument`).
 */
function missionFieldsFrom(body: JsonBody): MissionFields {
  const given = (value: unknown): boolean => value !== undefined && value !== '';
  // A number, or a string that is one: a boolean or a list is not "1".
  const number = (value: unknown, name: string): number | undefined => {
    if (!given(value) || value === null) return undefined;
    if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) return Number(value);
    throw new InputError(`${name} must be a number`, 'invalid_argument');
  };
  const moveOf = (value: unknown): MissionMove => {
    if (typeof value === 'string' && (MISSION_MOVES as readonly string[]).includes(value)) return value as MissionMove;
    throw new InputError('missionMove must be auto, on or off', 'invalid_argument');
  };
  return {
    missionCount: number(body.missionCount, 'missionCount'),
    // null is no respawns, absent is the default (3 s).
    missionRespawn: body.missionRespawn === null ? null : number(body.missionRespawn, 'missionRespawn'),
    missionSeed: number(body.missionSeed, 'missionSeed'),
    missionMove: given(body.missionMove) ? moveOf(body.missionMove) : undefined,
    missionPack: number(body.missionPack, 'missionPack'),
    missionPackRadius: number(body.missionPackRadius, 'missionPackRadius'),
  };
}

/** A list field: a JSON list, or a comma-separated string. */
function asList(value: unknown): string[] {
  if (isList(value)) return value.map(String);
  return typeof value === 'string' ? value.split(',').map((v) => v.trim()).filter(Boolean) : [];
}

const numberOr = <T>(value: unknown, fallback: T): number | T => (value !== undefined ? Number(value) : fallback);
const isObject = (value: unknown): value is object => Boolean(value) && typeof value === 'object';
/** A Build's fields: under `base` when the body has one, else the body itself (the shape /api/calc accepts). */
const baseSourceOf = (body: JsonBody): unknown => (isObject(body.base) ? body.base : body);
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The player's Incarnon perks with the form switch the body asks for. The form is never chosen
 * for the player: a weapon that has one needs form "normal" or "incarnon" in the request.
 */
function incarnonWithForm(weapon: WeaponData, body: JsonBody, perks: string[]): string[] {
  const picks = perks.filter((choice) => choice.toLowerCase() !== 'form');
  if (!weapon.incarnonForm) return picks;
  if (body.form !== 'normal' && body.form !== 'incarnon') {
    throw new InputError(`${weapon.name} has an Incarnon form: send form "normal" or "incarnon"`, 'choose_form');
  }
  return body.form === 'incarnon' ? [...picks, 'form'] : picks;
}

/** A custom attenuation profile from the body's mdpt/mdps fields, when it has either. */
function customAttenuation(body: JsonBody): AttenuationProfile | undefined {
  if (body.mdpt === undefined && body.mdps === undefined) return undefined;
  const percent = (value: unknown): number | undefined => (value !== undefined ? Number(value) / 100 : undefined);
  return {
    id: 'custom',
    mdpi: numberOr(body.mdpt, undefined),
    mdps: numberOr(body.mdps, undefined),
    flatDr: percent(body.flatDr),
    statusDr: percent(body.statusDr),
  };
}

/** Boss attenuation: the body's own, or a custom profile from its mdpt/mdps fields. */
const attenuationFrom = (body: JsonBody): SearchRequest['attenuation'] =>
  (body.attenuation !== undefined ? (body.attenuation as SearchRequest['attenuation']) : customAttenuation(body));

/** The target a request describes, read the same way by Calc, Search, Find and Riven. */
function enemyFrom(body: JsonBody) {
  return {
    enemy: (body.enemy ?? 'Bombard') as string,
    level: numberOr(body.level, 150),
    steelPath: Boolean(body.steelPath),
    eximus: Boolean(body.eximus),
    overguard: numberOr(body.overguard, undefined),
    attenuation: attenuationFrom(body),
  };
}

interface NotFound { error: string; suggestions: string[] }

/** One enemy of an all-rounder set: a name, or an entry with its own level, Steel Path, weight and known best. */
function enemyEntryFrom(value: unknown): EnemyEntry {
  if (typeof value === 'string') return { enemy: value };
  const entry = asBody(value);
  const best = isObject(entry.best) ? asBody(entry.best) : null;
  return {
    enemy: text(entry.enemy),
    level: numberOr(entry.level, undefined),
    steelPath: entry.steelPath === undefined ? undefined : Boolean(entry.steelPath),
    weight: numberOr(entry.weight, undefined),
    best: best ? { ranking: Number(best.ranking), final: Number(best.final) } : undefined,
  };
}

/** The all-rounder fields of a brute-force body (#139). */
function enemySetFrom(body: JsonBody): Pick<BruteForceRequest, 'enemies' | 'allRounder' | 'weights' | 'aggregate'> {
  return {
    enemies: isList(body.enemies) ? body.enemies.map(enemyEntryFrom) : asList(body.enemies),
    allRounder: body.allRounder === true,
    weights: body.weights === undefined ? undefined : asList(body.weights).map(Number),
    aggregate: body.aggregate === undefined ? undefined : text(body.aggregate) as Aggregate,
  };
}

/** A brute-force request from a JSON body (the Find tab's shape), or the weapon-not-found reply. */
function bruteForceRequestFrom(body: JsonBody): BruteForceRequest | NotFound {
  const { item: weapon, suggestions } = findWeapon(snapshot, text(body.weapon));
  if (!weapon) return { error: `weapon not found: ${text(body.weapon)}`, suggestions };
  // Mods are searched; everything else (buffs, Incarnon, arcanes, riven) is the player's input.
  const base = { ...buildFromJson(snapshot, baseSourceOf(body), weapon.name), mods: [] };
  const fixed = isList(body.fixed)
    ? body.fixed.map((entry) => (typeof entry === 'string' ? { name: entry } : entry)) as BuildMod[]
    : asList(body.fixed).map((name) => ({ name }));
  if (weapon.incarnonForm) base.incarnon = incarnonWithForm(weapon, body, base.incarnon ?? []);
  return {
    weapon: weapon.name,
    objective: objectiveOf(body.objective),
    ...missionFieldsFrom(body),
    ...enemyFrom(body),
    capacity: numberOr(body.capacity, 60),
    maxForma: body.maxForma === null ? null : numberOr(body.maxForma, null),
    fixed,
    exclude: asList(body.exclude),
    requireStatus: asList(body.requireStatus),
    factionMods: body.factionMods === true,
    ...enemySetFrom(body),
    pool: clamp(body.pool, 1, 40),
    maxEvaluations: clamp(body.maxEvaluations, 1, 50_000_000),
    allCombinations: body.allCombinations === true,
    ...(body.riven === 'search' ? { riven: 'search' as const, rivenRuns: clamp(body.rivenRuns, 1, 64), rivenRounds: clamp(body.rivenRounds, 1, 10), ...rivenExclusionFrom(body) } : {}),
    simulate: body.simulate !== false,
    kills: numberOr(body.kills, undefined),
    limit: clamp(body.limit, 1, 1000) ?? 5,
    chooseArcane: body.chooseArcane === true,
    bestMode: body.bestMode === true,
    base,
  };
}

/** The riven stats a request leaves out (#351 point 5): `rivenExclude` as positives, `rivenExcludeMalus` as the negative. */
const rivenExclusionFrom = (body: JsonBody): { rivenExclude?: string[]; rivenExcludeMalus?: string[] } => ({
  ...(isList(body.rivenExclude) ? { rivenExclude: body.rivenExclude.map(String) } : {}),
  ...(isList(body.rivenExcludeMalus) ? { rivenExcludeMalus: body.rivenExcludeMalus.map(String) } : {}),
});

/** The mods a riven may not replace, as sent by the Riven tab: entries with a name. */
const fixedModsFrom = (value: unknown): BuildMod[] =>
  (isList(value) ? value : []).map(asBody).filter((mod) => typeof mod.name === 'string')
    .map((mod) => ({ name: mod.name as string, rank: mod.rank as number | undefined }));

/** A riven-picker request from the Riven tab's body (the Build tab's state), or the weapon-not-found reply. */
function rivenRequestFrom(body: JsonBody): RivenPickerRequest | NotFound {
  const { item: weapon, suggestions } = findWeapon(snapshot, text(body.weapon));
  if (!weapon) return { error: `weapon not found: ${text(body.weapon)}`, suggestions };
  const build = buildFromJson(snapshot, body, weapon.name);
  const incarnon = incarnonWithForm(weapon, body, build.incarnon ?? []);
  const mods = build.mods.map((mod) => (typeof mod === 'string' ? { name: mod } : mod));
  return {
    weapon: weapon.name,
    mods: mods.filter((mod) => mod.name && mod.name !== 'Riven'),
    // A weapon takes one riven: with one in the build, the new riven can only take its slot (#358).
    replaceRiven: body.replaceRiven === true || mods.some((mod) => mod.name === 'Riven'),
    fixed: fixedModsFrom(body.fixed),
    base: { ...build, incarnon, mods: [] },
    ...pick(enemyFrom(body), ['enemy', 'level', 'steelPath', 'eximus']),
    objective: rivenObjectiveOf(body.objective),
    limit: body.limit !== undefined ? Math.max(1, Math.min(1000, Number(body.limit))) : 200,
    stats: isList(body.stats) ? body.stats.map(String).slice(0, 3) : undefined,
    malus: typeof body.malus === 'string' && body.malus ? body.malus : undefined,
    ...rivenExclusionFrom(body),
    bestMode: body.bestMode === true,
  };
}

/** A numeric request field held inside [min, max]; undefined when absent or not a number. Keeps one request from freezing the server. */
function clamp(value: unknown, min: number, max: number): number | undefined {
  if (value === undefined || value === null) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.floor(number))) : undefined;
}

type Resolved = ReturnType<typeof resolveBuild>;

/** The build against the body's enemy: null without one, the enemy-not-found reply for an unknown one. */
function targetOf(body: JsonBody, build: Build, resolved: Resolved) {
  if (!body.enemy) return { target: null, warnings: [] };
  const { item: enemy, suggestions } = findEnemy(snapshot, body.enemy as string);
  if (!enemy) return { error: `enemy not found: ${text(body.enemy)}`, suggestions };
  const { level, eximus, overguard, steelPath, attenuation } = enemyFrom(body);
  const scaled = scaleEnemy(snapshot, enemy, level, { eximus, overguard, steelPath });
  const mission = missionAsked(missionFieldsFrom(body));
  // The room is priced over at least 10 kills, as the searches price it; the rest of the reply keeps the kills asked for.
  const hit = hitWithRoom((priced) => hitEnemy(snapshot, resolved, scaled, {
    attenuation,
    targets: numberOr(body.targets, undefined),
    simulate: body.simulate !== false,
    input: build,
    ...priced,
  }), numberOr(body.kills, undefined), mission);
  hit.warnings.push(...enemyWarnings(enemy));
  return { target: { name: enemy.name, faction: enemy.faction, pools: scaled.pools, ...hit }, warnings: hit.warnings };
}

/** What each mod actually contributes: resolve without it and measure the drop. */
function contributionsOf(build: Build, resolved: Resolved) {
  const mods = build.mods;
  return mods.map((entry, index) => {
    const name = typeof entry === 'string' ? entry : entry.name;
    const without = resolveBuild(snapshot, {
      ...build,
      mods: mods.filter((_, position) => position !== index),
    });
    const delta = resolved.burstDps - without.burstDps;
    // A mod whose only effects are conditional is worth 0 until its condition is active;
    // flagging it avoids it looking like a bug.
    const conditional = lookup(snapshot.mods, name)?.effects.filter((effect) => !isMovementEffect(effect)).every((effect) => effect.condition) ?? false;
    return {
      name,
      deltaDps: delta,
      deltaPct: resolved.burstDps > 0 ? delta / resolved.burstDps : 0,
      conditional,
    };
  });
}

/** The build, resolved, as the input error reply on bad input. */
function resolveFromBody(body: JsonBody, weapon: WeaponData): { build: Build; resolved: Resolved } | { error: string; code?: string } {
  let build: Build;
  try {
    build = buildFromJson(snapshot, body, weapon.name);
  } catch (error) {
    return { error: messageOf(error) };
  }
  try {
    // `form` reads the same as on the search endpoints (#142); without it the incarnon list decides,
    // which is what the Calculator tab sends.
    if (weapon.incarnonForm && body.form !== undefined) build.incarnon = incarnonWithForm(weapon, body, build.incarnon ?? []);
    return { build, resolved: resolveBuild(snapshot, build) };
  } catch (error) {
    const code = error instanceof InputError ? error.code : undefined;
    return { error: messageOf(error), ...(code ? { code } : {}) };
  }
}

/** Runs a build and returns everything the UI needs to render a report. */
function calculate(body: JsonBody) {
  const weaponQuery = text(body.weapon);
  const { item: weapon, suggestions } = findWeapon(snapshot, weaponQuery);
  if (!weapon) return { error: `weapon not found: ${weaponQuery}`, suggestions };
  const built = resolveFromBody(body, weapon);
  if ('error' in built) return built;
  const { build, resolved } = built;
  const capacity = capacityOf(snapshot, weapon, build.mods, { capacity: numberOr(body.capacity, 60), riven: build.riven });
  const against = targetOf(body, build, resolved);
  if ('error' in against) return against;

  return {
    weapon: {
      name: weapon.name,
      type: weapon.type,
      category: weapon.category,
      masteryRank: weapon.masteryRank,
      disposition: weapon.disposition,
      modClasses: weapon.modClasses,
      mode: resolved.mode?.name ?? null,
      modes: attackModes(weapon).map((m) => m.name),
      hasBonusElement: hasBonusElement(weapon),
    },
    elementBonus: resolved.elementBonus,
    build,
    damage: resolved.damage.perProjectile,
    projectileTotal: resolved.damage.projectileTotal,
    shotDamage: resolved.shotDamage,
    averageShotDamage: resolved.averageShotDamage,
    critChance: resolved.critChance,
    critMultiplier: resolved.critMultiplier,
    statusChance: resolved.statusChance,
    multishot: resolved.multishot,
    fireRate: resolved.fireRate,
    reloadTime: resolved.reloadTime,
    magazineSize: resolved.magazineSize,
    burstDps: resolved.burstDps,
    factionBonus: resolved.factionBonus,
    activeBuffs: resolved.activeBuffs,
    abilityStrength: resolved.abilityStrength,
    ...(resolved.frameStats ? { frameStats: resolved.frameStats } : {}),
    riven: resolved.rivenLines,
    traits: resolved.traitLines,
    incarnon: resolved.incarnonLines,
    comboMultiplier: resolved.comboMultiplier,
    critVariance: resolved.critVariance,
    sustainedDps: resolved.sustainedDps,
    arcanes: (build.arcanes ?? []).map((entry) => (typeof entry === 'string' ? { name: entry } : { name: entry.name, rank: entry.rank })),
    capacityUsed: capacity.capacityUsed,
    capacity: capacity.capacity,
    formaNeeded: capacity.formaNeeded,
    // A mod the weapon cannot take makes a build no player can put together, whatever the capacity (#144).
    fits: capacity.fits && resolved.modsThatDoNotFit.length === 0,
    modsThatDoNotFit: resolved.modsThatDoNotFit,
    elements: resolved.elements,
    procs: statusProcs(resolved),
    contributions: body.contributions ? contributionsOf(build, resolved) : null,
    warnings: [...resolved.warnings, ...against.warnings],
    unsupportedMods: resolved.unsupportedMods,
    inactiveConditions: resolved.inactiveConditions,
    conditionalSources: resolved.conditionalSources,
    hitZone: resolved.hitZone,
    target: against.target,
  };
}

/** What the client keeps per weapon (/api/weapons, /api/weapon). */
const weaponSummary = (w: WeaponData) => ({
  name: w.name, category: w.category, type: w.type, masteryRank: w.masteryRank,
  // Needed by the client to work out mod capacity and polarity matches.
  polarities: w.polarities, exilusPolarity: w.exilusPolarity, modClasses: w.modClasses,
  trigger: w.trigger ?? null,
  // The Find tab asks for normal or Incarnon form before a search on these.
  incarnonForm: Boolean(w.incarnonForm),
  stancePolarity: w.stancePolarity ?? art.stance.get(w.name) ?? null,
  image: w.image ?? art.weapon.get(w.name) ?? null,
  description: w.description ?? '',
  modular: w.modular ?? null,
  // Exalted weapons: the ability and frame they come from, and the augments the UI offers.
  exalted: w.exalted ? exaltedInfo(w) : null,
  // The other attacks a "best fire mode" search tries besides the arsenal profile.
  fireModes: fireModeChoices(w).filter((mode) => mode !== undefined),
});

/** Everything of a /api/search body except the weapon; /api/part-search takes the same. */
function searchOptions(body: JsonBody, base: Build): Omit<SearchRequest, 'weapon'> {
  const chooseIncarnon = Boolean(body.chooseIncarnon) || body.incarnon === 'auto';
  return {
    objective: objectiveOf(body.objective),
    ...missionFieldsFrom(body),
    ...enemyFrom(body),
    capacity: numberOr(body.capacity, 60),
    maxForma: body.maxForma === null ? null : numberOr(body.maxForma, undefined),
    exclude: asList(body.exclude),
    factionMods: body.factionMods === true,
    mustInclude: asList(body.mustInclude ?? body.must),
    limit: clamp(body.limit, 1, 1000) ?? 3,
    budget: clamp(body.budget, 1, 1_000_000),
    chooseIncarnon,
    chooseArcane: Boolean(body.chooseArcane) || body.arcane === 'auto',
    bestMode: body.bestMode === true,
    simulate: body.simulate !== false,
    kills: numberOr(body.kills, undefined),
    // Choosing perks keeps the player's form switch.
    base: chooseIncarnon ? { ...base, incarnon: (base.incarnon ?? []).filter((choice) => choice.toLowerCase() === 'form') } : base,
  };
}

interface ApiRequest { method: string; url: URL; body: JsonBody; io: ApiIo }
type Route = (request: ApiRequest) => ApiReply | null | Promise<ApiReply | null>;

/** A route that only answers POST; other methods fall through to "not an endpoint". */
const post = (route: Route): Route => (request) => (request.method === 'POST' ? route(request) : null);
/** A route whose caller may press Stop: the stopped request's error is dropped, nothing is sent (status 0). */
const stoppable = (route: Route): Route => async (request) => {
  try {
    return await route(request);
  } catch (error) {
    if (request.io.signal?.aborted) return GONE;
    throw error;
  }
};
const sortedByName = <T extends { name: string }>(list: T[]): T[] => list.toSorted((a, b) => a.name.localeCompare(b.name));
const weaponParam = (url: URL) => {
  const name = url.searchParams.get('weapon') ?? '';
  return { name, weapon: findWeapon(snapshot, name).item };
};

function modsRoute({ url }: ApiRequest): ApiReply {
  const { name, weapon } = weaponParam(url);
  if (!weapon) return reply(404, { error: `weapon not found: ${name}` });
  return reply(200, sortedByName(modsForWeapon(snapshot, weapon)
    .filter((m) => !m.conclave)
    .map((m) => ({
      name: m.name,
      maxRank: m.maxRank,
      polarity: m.polarity,
      description: m.description,
      levels: m.levels,
      partial: m.partial,
      baseDrain: m.baseDrain,
      isExilus: Boolean(m.isExilus),
      rarity: m.rarity,
      set: m.set,
      classes: m.classes,
      conclave: m.conclave,
      image: imageNameOf(m.name),
      card: m.cardImage,
    }))));
}

function arcanesRoute({ url }: ApiRequest): ApiReply {
  const { weapon } = weaponParam(url);
  const allowed = weapon ? arcaneSlotsOf(weapon) : ['primary', 'secondary', 'melee', 'bow', 'shotgun'];
  return reply(200, sortedByName(Object.values(snapshot.arcanes)
    .filter((arcane) => arcane.slot && allowed.includes(arcane.slot))
    .map((arcane) => ({ name: arcane.name, slot: arcane.slot, maxRank: arcane.maxRank, description: arcane.description }))));
}

function searchRoute({ body }: ApiRequest): ApiReply {
  const query = text(body.weapon);
  const { item: weapon, suggestions } = findWeapon(snapshot, query);
  if (!weapon) return reply(404, { error: `weapon not found: ${query}`, suggestions });
  // The search picks the mods; everything else about the build can still be fixed, either
  // under `base` or at the top level (the shape /api/calc accepts).
  let base: Build;
  try {
    base = { ...buildFromJson(snapshot, baseSourceOf(body), weapon.name), mods: [] };
  } catch (error) {
    return reply(400, { error: messageOf(error) });
  }
  return reply(200, search(snapshot, { weapon: weapon.name, ...searchOptions(body, base) }));
}

function partSearchRoute({ body }: ApiRequest): ApiReply {
  const kind = body.kind as ModularKind;
  const lists = snapshot.modular ? (modularParts(snapshot.modular)[kind] as string[][] | undefined) : undefined;
  if (!lists) return reply(400, { error: `kind must be one of zaw, kitgun-primary, kitgun-secondary, amp` });
  const parts = isList(body.parts) ? body.parts.slice(0, 3).map((list) => (isList(list) ? list.map(String) : null)) : undefined;
  // Any combination of the kind stands in for buildFromJson's weapon checks (arcane slots...).
  const base = { ...buildFromJson(snapshot, baseSourceOf(body), lists.map((list) => list[0]).join(' / ')), mods: [] };
  const top = body.top !== undefined ? Math.max(1, Math.min(20, Number(body.top) || 5)) : undefined;
  return reply(200, partSearch(snapshot, { ...searchOptions(body, base), kind, parts, top }));
}

/** Runs `route` on the body's brute-force request, or answers weapon-not-found. */
const withBruteForce = (route: (request: BruteForceRequest, api: ApiRequest) => ApiReply | Promise<ApiReply>): Route => post((api) => {
  const request = bruteForceRequestFrom(api.body);
  return 'error' in request ? reply(404, request) : route(request, api);
});

const isCombinationList = (value: unknown): value is string[][] =>
  isList(value) && value.length <= 100_000
  && value.every((combo) => isList(combo) && combo.every((name) => typeof name === 'string'));

/** The browser's GPU run summary in a finish request. */
const gpuRunOf = (body: JsonBody) => {
  const gpu = asBody(body.gpu);
  return { gpu, elapsedMs: Number(gpu.elapsedMs) || 0, adapter: typeof gpu.adapter === 'string' ? gpu.adapter.slice(0, 80) : undefined };
};

async function gpuFinishRoute(api: ApiRequest): Promise<ApiReply> {
  const { body, io } = api;
  if (!isCombinationList(body.combinations)) {
    return reply(400, { error: 'combinations: a list of up to 100,000 lists of mod names', code: 'invalid_argument' });
  }
  const request = bruteForceRequestFrom(body);
  if ('error' in request) return reply(404, request);
  const { gpu, elapsedMs, adapter } = gpuRunOf(body);
  const { combinations } = body;
  return streamable(api, (onProgress) => bruteForceFromCombinations(snapshot, { ...request, signal: io.signal, onProgress }, combinations, {
    combinations: Number(gpu.combinations) || 0,
    elapsedMs,
    adapter,
    drift: numberOr(gpu.drift, undefined),
  }));
}

/** The rivens the GPU found best, as { stats, malus? }. */
const rivensFrom = (list: unknown[]) => list.map(asBody).map((riven) => ({
  stats: isList(riven.stats) ? riven.stats.map(String) : [],
  malus: text(riven.malus) || undefined,
}));

/** Riven tab: which build mod each possible riven should replace. The GPU variant fetches a model,
 * scores every riven in the browser, and sends the best back for the exact pass. */
async function rivenPickerRoute({ url, body, io }: ApiRequest): Promise<ApiReply> {
  const request = rivenRequestFrom(body);
  if ('error' in request) return reply(404, request);
  if (url.pathname === '/api/riven-picker/gpu-model') {
    warmExactPool();
    // The browser rebuilds a riven from its four indices and the vector names ("+viral", "-zoom").
    return reply(200, { ...rivenGpuModel(snapshot, request), rivenSpecs: undefined });
  }
  if (url.pathname === '/api/riven-picker/gpu-finish') {
    if (!isList(body.rivens) || body.rivens.length > 20_000) {
      return reply(400, { error: 'rivens: a list of up to 20,000 { stats, malus? }', code: 'invalid_argument' });
    }
    const { gpu, elapsedMs, adapter } = gpuRunOf(body);
    return reply(200, await rivenPicker(snapshot, {
      ...request,
      signal: io.signal,
      bestMode: false,
      rivens: rivensFrom(body.rivens),
      gpu: {
        rivens: Number(gpu.rivens) || 0,
        elapsedMs,
        adapter,
        replacedCounts: Object.fromEntries(Object.entries(asBody(gpu.replacedCounts)).map(([name, count]) => [name, Number(count) || 0])),
      },
    }));
  }
  if (url.pathname !== '/api/riven-picker') return reply(404, { error: 'not found' });
  return reply(200, await rivenPicker(snapshot, { ...request, signal: io.signal }));
}

/** A stream quiet for this long (ms) repeats its last line, so a step that cannot count still shows that the server is there (#300). */
const HEARTBEAT_MS = 5000;

/**
 * Brute force progress for `stream: true`: at most every 200 ms, a new phase at once, and the walk's
 * final count once. `stop` ends the heartbeat: nothing may follow the result.
 */
function progressReporter(io: ApiIo) {
  let lastSent = 0;
  let lastPhase: BruteForcePhase | undefined;
  let finalSent = false;
  let heartbeat: NodeJS.Timeout | undefined;
  const send = (line: object): void => {
    io.progress?.(line);
    clearTimeout(heartbeat);
    heartbeat = setTimeout(() => { send(line); }, HEARTBEAT_MS);
  };
  const report = (done: number, total: number, phase?: BruteForcePhase): void => {
    const now = Date.now();
    const finished = done >= total && !phase;
    if (finished ? finalSent : phase === lastPhase && now - lastSent < 200) return;
    finalSent ||= finished;
    lastSent = now;
    lastPhase = phase;
    send(phase ? { progress: done, total, phase } : { progress: done, total });
  };
  return { report, stop: (): void => { clearTimeout(heartbeat); } };
}

/**
 * A search's answer, streamed when the body asks for it. `stream: true`: {"progress","total"} lines
 * through io.progress while the builds are scored (with "phase": "planning" while the shortlist is
 * planned, "simulating" while the best builds are), then {"result"} or {"error"} as the last line.
 */
async function streamable({ body, io }: ApiRequest, search: (onProgress: BruteForceRequest['onProgress']) => Promise<object>): Promise<ApiReply> {
  const stream = body.stream === true;
  const progress = stream ? progressReporter(io) : undefined;
  try {
    const result = await search(progress?.report);
    return stream ? { status: 200, body: { result }, stream } : reply(200, result);
  } catch (error) {
    if (io.signal?.aborted) return GONE;
    if (!stream) throw error;
    return { status: 200, body: { error: messageOf(error), ...(error instanceof InputError ? { code: error.code } : {}) }, stream };
  } finally {
    progress?.stop();
  }
}

// The Find tab's stop button drops the request: the signal stops the worker threads with it.
const bruteForceRoute = (request: BruteForceRequest, api: ApiRequest): Promise<ApiReply> => (
  streamable(api, (onProgress) => bruteForce(snapshot, { ...request, signal: api.io.signal, onProgress })));

/** Everything the ability tab and the strip picker need in one list. */
const abilitiesRoute = (): ApiReply => reply(200, Object.values(snapshot.damageAbilities ?? {})
  .map((ability) => ({
    ability: ability.ability,
    frame: ability.frame,
    damageType: ability.damageType,
    baseDamage: ability.baseDamage,
    perSecond: Boolean(ability.perSecond),
    durationSeconds: ability.durationSeconds ?? null,
    radius: ability.radius,
    armorStrip: ability.armorStrip ?? null,
  }))
  .sort((a, b) => a.frame.localeCompare(b.frame) || a.ability.localeCompare(b.ability)));

function abilityRoute({ url }: ApiRequest): ApiReply {
  const param = (key: string) => url.searchParams.get(key);
  const numberParam = (key: string) => (param(key) ? Number(param(key)) : undefined);
  const flag = (key: string) => ['1', 'true'].includes(param(key) ?? '');
  const name = param('name') ?? '';
  if (!name) return reply(400, { error: 'name is required, e.g. /api/ability?name=Miasma' });
  try {
    return reply(200, abilityCast(snapshot, name, {
      strength: numberParam('strength'),
      enemy: param('enemy') ?? undefined,
      level: numberParam('level'),
      eximus: flag('eximus'),
      overguard: numberParam('overguard'),
      steelPath: flag('steelPath'),
      viralStacks: numberParam('viral'),
      targets: numberParam('targets'),
      mode: param('mode') ?? undefined,
      distance: numberParam('distance'),
    }));
  } catch (error) {
    return reply(404, { error: messageOf(error) });
  }
}

function calcRoute({ body }: ApiRequest): ApiReply {
  const result = calculate(body);
  if (!('error' in result)) return reply(200, result);
  return reply('code' in result && result.code ? 400 : 404, result);
}

const ROUTES: Record<string, Route> = {
  '/api/weapons': () => reply(200, sortedByName(Object.values(snapshot.weapons).map(weaponSummary))),
  // One weapon, modular ones included (they are not in /api/weapons: ~3,300 combinations).
  '/api/weapon': ({ url }) => {
    const query = url.searchParams.get('name') ?? '';
    const { item, suggestions } = findWeapon(snapshot, query);
    return item ? reply(200, weaponSummary(item)) : reply(404, { error: `weapon not found: ${query}`, suggestions });
  },
  '/api/enemies': () => reply(200, sortedByName(Object.values(snapshot.enemies)
    .map((e) => ({ name: e.name, faction: e.faction, healthClass: e.healthClass, health: e.health, shield: e.shield, armor: e.armor, ...(e.proxyOf ? { proxyOf: e.proxyOf } : {}) })))),
  '/api/mods': modsRoute,
  '/api/incarnons': ({ url }) => {
    const { name, weapon } = weaponParam(url);
    return weapon ? reply(200, snapshot.incarnons[weapon.name] ?? []) : reply(404, { error: `weapon not found: ${name}` });
  },
  '/api/warframes': () => reply(200, sortedByName(Object.values(snapshot.warframes).map((frame) => ({ name: frame.name })))),
  '/api/buffs': () => reply(200, availableBuffs(snapshot)),
  '/api/arcanes': arcanesRoute,
  '/api/search': post(searchRoute),
  '/api/modular': () => reply(200, snapshot.modular ? modularParts(snapshot.modular) : {}),
  '/api/part-search': post(partSearchRoute),
  '/api/shards': () => reply(200, SHARD_BONUSES),
  // The frame-mods field counts Ability Strength mods, and auras that buff the weapon (build.ts
  // addAuraSources: Elemental Focus, Worthy Comradery). `strength`: the mod sets Ability Strength.
  '/api/frame-mods': () => reply(200, Object.values(snapshot.mods)
    .map((mod) => ({ name: mod.name, strength: mod.effects.some((effect) => effect.target === 'abilityStrength'), aura: mod.classes.includes('Aura') && mod.effects.some((effect) => !isMovementEffect(effect)) }))
    .filter((mod) => mod.strength || mod.aura)
    .map(({ name, strength }) => ({ name, strength }))
    .sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)))),
  '/api/riven-stats': () => reply(200, RIVEN_ATTRIBUTES.map(({ id, label }) => ({ id, label }))),
  '/api/snipers': () => reply(200, Object.fromEntries(Object.entries(snapshot.snipers ?? {}).map(([name, data]) => [name, {
    minimumCombo: data.minimumCombo,
    zooms: data.zooms.map((zoom) => ({ zoom: zoom.zoom, text: zoom.text })),
  }]))),
  // Arcanes chosen with the mods: the sets the Find tab runs one brute force each for (CPU or GPU).
  '/api/bruteforce/arcane-sets': withBruteForce((request) => reply(200, { sets: arcaneSetsFor(snapshot, request) })),
  // GPU brute force: the model for the browser's pre-filter, then the exact pass on its shortlist.
  '/api/bruteforce/gpu-model': withBruteForce((request, { body }) => {
    // The exact pass follows in a few seconds: load its threads while the GPU works.
    warmExactPool();
    return reply(200, gpuModel(snapshot, request, body.keep !== undefined ? Math.max(1, Math.min(100_000, Number(body.keep))) : undefined, { reloadTiming: body.reloadTiming === true }));
  }),
  '/api/bruteforce/gpu-finish': post(stoppable(gpuFinishRoute)),
  // The default all-rounder set (#139), for the Find tab's enemy list and its GPU path.
  '/api/bruteforce/all-rounder': () => reply(200, { enemies: ALL_ROUNDER_ENEMIES }),
  '/api/bruteforce': withBruteForce(bruteForceRoute),
  '/api/abilities': abilitiesRoute,
  '/api/ability': abilityRoute,
  '/api/calc': post(calcRoute),
};

/** The route for a path: an exact match, or the riven picker for anything under /api/riven-picker. */
function routeFor(pathname: string): Route | null {
  if (pathname.startsWith('/api/riven-picker')) return post(stoppable(rivenPickerRoute));
  return Object.hasOwn(ROUTES, pathname) ? ROUTES[pathname] : null;
}

/** Answers one API request; null when `url` is not an API endpoint (or not for this method). */
export async function handleApi(method: string, url: URL, body: unknown, io: ApiIo = {}): Promise<ApiReply | null> {
  try {
    const drops = await handleDropsApi(url);
    if (drops) return drops;
    const route = routeFor(url.pathname);
    return route ? await route({ method, url, body: asBody(body), io }) : null;
  } catch (error) {
    // Bad input from any route (a level of "abc") is the caller's mistake, not a server fault.
    if (error instanceof InputError) return reply(400, { error: error.message, code: error.code });
    throw error;
  }
}
