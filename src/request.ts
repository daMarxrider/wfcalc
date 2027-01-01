/**
 * Turn a JSON request into a Build.
 *
 * The HTTP API, `wfcalc batch` and any future front end share this: one definition of the
 * field names means a payload that works over HTTP works in a batch file, and vice versa.
 */
import type { Build, BuildMod } from './engine/build.ts';
import { attenuationProfile, withOverrides, type AttenuationProfile } from './engine/attenuation.ts';
import { RESIDUAL_ELEMENTS } from './engine/arcanes.ts';
import { RESUPPLY_ELEMENTS } from './engine/buffs.ts';
import { CHROMATIC_ELEMENTS } from './engine/exalted.ts';
import { resolveStrip, type StripOptions } from './engine/strip.ts';
import { InputError } from './errors.ts';
import type { Snapshot } from './types.ts';

/** A parsed JSON request body: every field is untrusted until it is read. */
export type JsonBody = Record<string, unknown>;

/** The body as an object of fields; anything else (null, a list, a string) has no fields. */
export const asBody = (value: unknown): JsonBody =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as JsonBody) : {};

export const isList = (value: unknown): value is unknown[] => Array.isArray(value);

const list = (value: unknown): string[] => (isList(value) ? value.map(String) : []);

/** A string, number or boolean as text; `fallback` for anything else (missing, null, an object). */
export const text = (value: unknown, fallback = ''): string =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : fallback;
const isMissing = (value: unknown): boolean => value === undefined || value === null || value === '';
const invalid = (message: string): InputError => new InputError(message, 'invalid_argument');

/** `value` as a number; anything that is not one is the caller's mistake. */
function numberFrom(value: unknown, name: string): number {
  const number = typeof value === 'number' || (typeof value === 'string' && value.trim() !== '') ? Number(value) : NaN;
  if (Number.isNaN(number)) throw invalid(`${name} must be a number`);
  return number;
}

/** A number field; `fallback` when it is missing, null or "". */
export const numberField = <T>(body: JsonBody, name: string, fallback: T): number | T => (isMissing(body[name]) ? fallback : numberFrom(body[name], name));

/** A yes/no field: a boolean, or one written as text or as 1 and 0 ("false" is not true). */
export function flagField(body: JsonBody, name: string, fallback = false): boolean {
  const value = body[name];
  if (isMissing(value)) return fallback;
  if (value === true || value === 1 || value === 'true' || value === '1') return true;
  if (value === false || value === 0 || value === 'false' || value === '0') return false;
  throw invalid(`${name} must be true or false`);
}

/** A field with a fixed list of values. */
function choiceField<T extends string>(body: JsonBody, name: string, options: readonly T[]): T | undefined {
  const value = body[name];
  if (isMissing(value)) return undefined;
  const found = options.find((option) => option === value);
  if (found === undefined) throw invalid(`${name} must be one of ${options.join(', ')}`);
  return found;
}

/** A set field as a number; an empty one (0, "", null, missing) is not set. */
const setNumber = (body: JsonBody, name: string): number | undefined => {
  const number = numberField(body, name, undefined);
  return number === 0 ? undefined : number;
};
const setText = (value: unknown): string | undefined => (value ? text(value) || undefined : undefined);
/**
 * A list of mods as names or { name, rank }. Entries are passed on as sent, except that an entry
 * without a text name gets name '' (an unknown mod), so every reader can rely on `name`.
 */
const namedEntry = (entry: unknown): BuildMod => {
  const fields = asBody(entry);
  return { ...fields, name: text(fields.name) };
};
const modListFrom = (value: unknown): (string | BuildMod)[] =>
  (isList(value) ? value : []).map((entry) => (typeof entry === 'string' ? entry : namedEntry(entry)));

function elementBonusFrom(value: unknown): Build['elementBonus'] {
  if (!value) return undefined;
  const bonus = asBody(value);
  const type = bonus.type as NonNullable<Build['elementBonus']>['type'];
  if (bonus.type === 'none') return { type, value: 0 };
  const percent = Number(bonus.value ?? 60);
  return { type, value: percent > 1 ? percent / 100 : Number(bonus.value) };
}

export function shardsFrom(value: unknown): Build['shards'] {
  if (!isList(value)) return undefined;
  // A shard without a colour (missing, not text, empty) is an empty slot.
  return value.filter((shard) => { const { color } = asBody(shard); return typeof color === 'string' && color !== ''; }).slice(0, 5)
    .map((shard) => {
      const fields = asBody(shard);
      const { color, bonus } = fields;
      return { color: String(color).toLowerCase() as NonNullable<Build['shards']>[number]['color'], bonus: text(bonus, 'other'), tauforged: flagField(fields, 'tauforged') };
    });
}

function sourceStacksFrom(value: unknown): Build['sourceStacks'] {
  if (!value || typeof value !== 'object') return undefined;
  // null or "" is "not set" (as everywhere else here), not 0 stacks that switch the source off.
  return Object.fromEntries(Object.entries(value).filter(([, stacks]) => stacks !== null && stacks !== '')
    .map(([name, stacks]): [string, number] => [name, Number(stacks)]).filter(([, stacks]) => Number.isFinite(stacks)));
}

function rivenFrom(value: unknown): Build['riven'] {
  if (isMissing(value)) return undefined;
  if (typeof value !== 'object' || isList(value)) throw invalid('riven must be an object: { stats, malus? }');
  return value as Build['riven'];
}

/**
 * Boss attenuation: the body's profile (a name or an object) with the caps and reductions sent beside it on top, as the
 * CLI's flags do. undefined: the enemy's own; null: none.
 */
function attenuationFrom(body: JsonBody): AttenuationProfile | null | undefined {
  const { attenuation } = body;
  const percent = (name: string): number | undefined => { const value = numberField(body, name, undefined); return value === undefined ? undefined : value / 100; };
  const overrides = { mdpi: numberField(body, 'mdpt', undefined), mdps: numberField(body, 'mdps', undefined), flatDr: percent('flatDr'), statusDr: percent('statusDr') };
  const custom = Object.values(overrides).some((value) => value !== undefined);
  let preset: AttenuationProfile | null = null;
  if (typeof attenuation === 'string' && attenuation !== '') {
    const name = attenuation.trim().toLowerCase();
    if (name === 'none' || name === 'off') return null;
    preset = attenuationProfile(name);
    if (!preset && name !== 'custom') throw invalid(`unknown attenuation: ${attenuation} (use archon, eidolon, none or a custom object)`);
  } else if (!isMissing(attenuation)) {
    if (typeof attenuation !== 'object' || isList(attenuation)) throw invalid('attenuation must be a name or an object');
    preset = attenuation as AttenuationProfile;
  }
  if (preset || custom) return withOverrides(preset, overrides);
  return attenuation === null ? null : undefined;
}

/** The target a request describes, read the same way by every endpoint and by `wfcalc batch`, whose level defaults to the CLI's. */
export function enemyFrom(body: JsonBody, level = 150) {
  return {
    enemy: (body.enemy ?? 'Bombard') as string,
    level: numberField(body, 'level', level),
    steelPath: flagField(body, 'steelPath'),
    eximus: flagField(body, 'eximus'),
    overguard: numberField(body, 'overguard', undefined),
    attenuation: attenuationFrom(body),
  };
}

export function buildFromJson(snapshot: Snapshot, input: unknown, weaponName: string): Build {
  const body = asBody(input);
  // `strength` is the flag name; `abilityStrength` is the API field. Accept both so a batch
  // record can mirror the CLI without a translation table.
  const strength = setNumber(body, isMissing(body.abilityStrength) ? 'strength' : 'abilityStrength');
  // The semantic strip fields are resolved here so a caller can say "2 Corrosive Projections
  // and Avalanche at 200% strength" instead of pre-computing the debuff.
  const strip = resolveStrip(snapshot, {
    corrosiveProjections: body.corrosiveProjections,
    armorStripPercent: body.armorStripPercent,
    stripFrom: body.stripFrom,
    shatteringImpactHits: body.shatteringImpactHits,
    strength,
  } as StripOptions);
  return {
    weapon: weaponName,
    mods: modListFrom(body.mods),
    // "auto" is a search instruction, not an arcane name: the server strips it before the
    // search chooses the arcane itself.
    arcanes: modListFrom(body.arcanes).filter((entry) => typeof entry !== 'string' || entry.toLowerCase() !== 'auto'),
    buffs: list(body.buffs),
    abilityStrength: strength,
    frameMods: modListFrom(body.frameMods),
    frame: setText(body.frame),
    augments: modListFrom(body.augments).map((entry) => (typeof entry === 'string' ? { name: entry } : entry)),
    chromaticElement: choiceField(body, 'chromaticElement', CHROMATIC_ELEMENTS),
    warframeArcanes: modListFrom(body.warframeArcanes),
    incarnon: list(body.incarnon),
    // Kuva/Tenet/Coda element: null means "not set" (60% Heat on such a weapon); "none" or 0 means none.
    elementBonus: elementBonusFrom(body.elementBonus),
    // null means "not set" (the UI's default), not a distance of 0 m.
    aoeDistance: numberField(body, 'aoeDistance', undefined),
    comboHits: setNumber(body, 'comboHits'),
    heavyAttack: flagField(body, 'heavyAttack'),
    residualElement: choiceField(body, 'residualElement', RESIDUAL_ELEMENTS),
    resupplyElement: choiceField(body, 'resupplyElement', RESUPPLY_ELEMENTS),
    riven: rivenFrom(body.riven),
    debuffs: { ...(body.debuffs ?? {}), ...strip },
    mode: setText(body.mode),
    conditions: (body.conditions ?? {}) as Build['conditions'],
    headshot: flagField(body, 'headshot'),
    hit: choiceField(body, 'hit', ['head', 'body']),
    stackMode: choiceField(body, 'stackMode', ['none', 'max', 'custom']),
    zoom: numberField(body, 'zoom', undefined),
    extraStatusTypes: setNumber(body, 'extraStatusTypes'),
    sniperCombo: setNumber(body, 'sniperCombo'),
    shards: shardsFrom(body.shards),
    sourceStacks: sourceStacksFrom(body.sourceStacks),
  };
}
