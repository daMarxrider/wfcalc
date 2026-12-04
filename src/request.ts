/**
 * Turn a JSON request into a Build.
 *
 * The HTTP API, `wfcalc batch` and any future front end share this: one definition of the
 * field names means a payload that works over HTTP works in a batch file, and vice versa.
 */
import type { Build, BuildMod } from './engine/build.ts';
import { RESIDUAL_ELEMENTS } from './engine/arcanes.ts';
import { CHROMATIC_ELEMENTS } from './engine/exalted.ts';
import { resolveStrip, type StripOptions } from './engine/strip.ts';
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
/** A set field as a number; an empty one (0, "", null, missing) is not set. */
const setNumber = (value: unknown): number | undefined => (value ? Number(value) : undefined);
/** A number where only null and missing mean "not set": 0 is a value. */
const givenNumber = (value: unknown): number | undefined => (value === null || value === undefined ? undefined : Number(value));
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
const oneOf = <T extends string>(options: readonly T[], value: unknown): T | undefined => options.find((option) => option === value);

function elementBonusFrom(value: unknown): Build['elementBonus'] {
  if (!value) return undefined;
  const bonus = asBody(value);
  const type = bonus.type as NonNullable<Build['elementBonus']>['type'];
  if (bonus.type === 'none') return { type, value: 0 };
  const percent = Number(bonus.value ?? 60);
  return { type, value: percent > 1 ? percent / 100 : Number(bonus.value) };
}

function shardsFrom(value: unknown): Build['shards'] {
  if (!isList(value)) return undefined;
  // A shard without a colour (missing, not text, empty) is an empty slot.
  return value.filter((shard) => { const { color } = asBody(shard); return typeof color === 'string' && color !== ''; }).slice(0, 5)
    .map((shard) => {
      const { color, bonus, tauforged } = asBody(shard);
      return { color: String(color).toLowerCase() as NonNullable<Build['shards']>[number]['color'], bonus: text(bonus, 'other'), tauforged: Boolean(tauforged) };
    });
}

function sourceStacksFrom(value: unknown): Build['sourceStacks'] {
  if (!value || typeof value !== 'object') return undefined;
  // null or "" is "not set" (as everywhere else here), not 0 stacks that switch the source off.
  return Object.fromEntries(Object.entries(value).filter(([, stacks]) => stacks !== null && stacks !== '')
    .map(([name, stacks]): [string, number] => [name, Number(stacks)]).filter(([, stacks]) => Number.isFinite(stacks)));
}

export function buildFromJson(snapshot: Snapshot, input: unknown, weaponName: string): Build {
  const body = asBody(input);
  // `strength` is the flag name; `abilityStrength` is the API field. Accept both so a batch
  // record can mirror the CLI without a translation table.
  const strength = body.abilityStrength ?? body.strength;
  // The semantic strip fields are resolved here so a caller can say "2 Corrosive Projections
  // and Avalanche at 200% strength" instead of pre-computing the debuff.
  const strip = resolveStrip(snapshot, {
    corrosiveProjections: body.corrosiveProjections,
    armorStripPercent: body.armorStripPercent,
    stripFrom: body.stripFrom,
    shatteringImpactHits: body.shatteringImpactHits,
    strength: setNumber(strength),
  } as StripOptions);
  return {
    weapon: weaponName,
    mods: modListFrom(body.mods),
    // "auto" is a search instruction, not an arcane name: the server strips it before the
    // search chooses the arcane itself.
    arcanes: modListFrom(body.arcanes).filter((entry) => typeof entry !== 'string' || entry.toLowerCase() !== 'auto'),
    buffs: list(body.buffs),
    abilityStrength: setNumber(strength),
    frameMods: modListFrom(body.frameMods),
    frame: setText(body.frame),
    augments: modListFrom(body.augments).map((entry) => (typeof entry === 'string' ? { name: entry } : entry)),
    chromaticElement: oneOf(CHROMATIC_ELEMENTS, body.chromaticElement),
    warframeArcanes: modListFrom(body.warframeArcanes),
    incarnon: list(body.incarnon),
    // Kuva/Tenet/Coda element: null means "not set" (60% Heat on such a weapon); "none" or 0 means none.
    elementBonus: elementBonusFrom(body.elementBonus),
    // null means "not set" (the UI's default), not a distance of 0 m.
    aoeDistance: givenNumber(body.aoeDistance),
    comboHits: setNumber(body.comboHits),
    heavyAttack: Boolean(body.heavyAttack),
    residualElement: oneOf(RESIDUAL_ELEMENTS, body.residualElement),
    riven: (body.riven ?? undefined) as Build['riven'],
    debuffs: { ...(body.debuffs ?? {}), ...strip },
    mode: setText(body.mode),
    conditions: (body.conditions ?? {}) as Build['conditions'],
    headshot: Boolean(body.headshot),
    hit: oneOf(['head', 'body'], body.hit),
    stackMode: oneOf(['none', 'max', 'custom'], body.stackMode),
    zoom: givenNumber(body.zoom),
    extraStatusTypes: setNumber(body.extraStatusTypes),
    sniperCombo: setNumber(body.sniperCombo),
    shards: shardsFrom(body.shards),
    sourceStacks: sourceStacksFrom(body.sourceStacks),
  };
}
