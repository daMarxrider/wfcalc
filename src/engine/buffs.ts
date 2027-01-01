/**
 * Warframe buffs that change weapon damage.
 *
 * The **numbers** come from the wiki (data/raw/ability-stats.json → snapshot.abilities):
 * max-rank value, scaled by Ability Strength.
 *
 * The **mechanics** — whether a buff multiplies all damage or adds a damage type,
 * and how it interacts with mods — are curated here, because the wikitext describes
 * them in prose. Each entry cites the wiki page it was taken from and the sentence
 * that justifies the modelling choice.
 *
 * Ability Strength is a percentage: 100 = unmodded, 284 = a typical Intensify build.
 */
import type { AbilityData, DamageType, Effect, Faction, Snapshot } from '../types.ts';
import type { Conditions, ResolvedBuild } from './build.ts';
import { arcaneEffectsAt, slingVulnerability } from './arcanes.ts';
import { byExactName, normalizeName } from '../data.ts';
import { lookup } from '../lookup.ts';

/** Extra context a buff needs: buff stacks plus whether the shot is a weak-point hit. */
export interface BuffContext {
  conditions?: Record<string, number | boolean | undefined>;
  headshot?: boolean;
  /** A melee weapon: abilities that speed up melee and guns differently (Haste Mote). */
  melee?: boolean;
  /** The chosen Warframe; another frame's ability comes through the Helminth. */
  frame?: string;
  /** The weapon is an amp (buffs with an `amp` value). */
  amp?: boolean;
  /** Who wields this ability weapon (the build's frame, else the exalted weapon's own); absent for other weapons. */
  exaltedFrame?: string;
  /** A sniper rifle (Resupply gives it twice as much). */
  sniper?: boolean;
  /** Share of the shot's damage that is its direct hit; the rest is an explosion, which never hits a weak point. Absent: all of it. */
  directShare?: number;
  /** The element of Resupply's extra hit (default Heat). */
  resupplyElement?: ResupplyElement;
}

/** The elements Cyte-09 can pick for Resupply (wiki). */
export const RESUPPLY_ELEMENTS = ['heat', 'cold', 'electricity', 'toxin', 'blast', 'radiation', 'gas', 'magnetic', 'viral', 'corrosive'] as const satisfies readonly DamageType[];
export type ResupplyElement = typeof RESUPPLY_ELEMENTS[number];

export type BuffKind =
  | 'damage' // multiplies total weapon damage (same bucket as Serration)
  | 'multiplier' // separate final damage multiplier (wiki: Eclipse is multiplicative with Serration)
  | 'faction' // faction damage bonus: multiplicative with damage mods
  | 'element' // adds a damage type worth N% of base damage; scaled by Ability Strength it combines with nothing
  | 'speed' // attack / fire rate
  | 'weakPoint' // multiplies weak-point damage
  | 'flatCrit' // flat critical chance added after mods
  | 'ammoEfficiencyAdd' // adds to the ammo efficiency sources, capped with them (Void Fuel)
  | 'ammoEfficiency' // multiplies the ammo per shot (Energized Munitions)
  | 'maduraiPhysical' // Phoenix Talons: physical damage worth N% of the whole base damage
  | 'typeMultiplier' // multiplies each of `elements` in the final damage (Fornax Ante: +25% Cold & Radiation)
  | 'vulnerability' // each of `elements` hurts the target more, per Void Sling (Magus Accelerant)
  | 'overguardDamage' // multiplies damage to Overguard (Fornax Ante Over-Under: +50%)
  | 'multishot' // adds to the multishot mods
  | 'extraHit'; // a second hit worth N% of each hit, of `element` or the one the caster picked (Resupply), with a status of its own

export interface BuffDefinition {
  /** Stable id used by the CLI/UI. */
  id: string;
  /** Ability name as it appears in the snapshot. */
  ability: string;
  kind: BuffKind;
  /** Which damage type the buff adds, when relevant. */
  element?: DamageType;
  /** The damage types a `typeMultiplier` or `vulnerability` buff is for. */
  elements?: DamageType[];
  /** The faction a fixed `faction` buff is against (Heavy Metal: Sentients). */
  faction?: Faction;
  /** Weapon categories the buff works on (snapshot `category`); every weapon when absent. */
  categories?: string[];
  /** Weapon categories the buff does not work on. */
  notCategories?: string[];
  /** The buff does not work on exalted weapons. Garuda's Talons are none: they take it (patch notes 45.0). */
  notExalted?: boolean;
  /** Ends when the weapon reloads: not for battery weapons and Incarnon forms (wiki: Resupply, Extra Hit). */
  untilReload?: boolean;
  /** Picks the right number when the infobox lists several stats. */
  pick?: (ability: AbilityData, context: BuffContext) => number | null;
  /** The lower max-rank value on another Warframe (wiki, "Helminth" section of the ability's page); absent when it is not reduced. */
  helminth?: number;
  /**
   * How to read the number: `percent` means the stat is a bonus ("50%" -> +0.5),
   * `multiplier` means it is a factor ("2.5x" -> x2.5).
   */
  unit?: 'percent' | 'multiplier';
  /** Weaker version of the ability (augment-only, ally-only, ramp-up...). */
  note?: string;
  /** True for augments: only available if that augment mod is equipped. */
  augment?: boolean;
  /**
   * The buff builds up in a fight instead of applying at once (Vex Armor's Fury grows with damage
   * taken). Its effects carry the `buffRamp` condition, so a stack mode of `none` starts it at
   * zero and `max` at its cap; by default it is counted at its maximum.
   */
  ramps?: boolean;
  /** A ramping buff that stacks: its value is per stack, up to this many (the stack picker's cap). */
  stacks?: number;
  /**
   * A buff the ability data does not carry: its value (not scaled by Ability Strength) and
   * whose ability it is, for the picker.
   */
  fixed?: {
    value: number;
    frame: string;
    /** The value on amps when it differs; a buff with `value` 0 works on amps only. */
    amp?: number;
    /** Fire rate it adds on amps (Vikla-Safor). */
    ampFireRate?: number;
    /** `value` x Ability Strength up to this cap, for an ability the wiki has no numbers for yet (Blood Gambit). */
    strengthCap?: number;
  };
  /** Only the frame's own ability weapons take it ("Ability Attacks gain..."): an exalted weapon wielded by `fixed.frame`. */
  exaltedOnly?: boolean;
}

/** Reads the first segment whose label contains all the given words. */
const byLabel =
  (...words: string[]) =>
  (ability: AbilityData): number | null => {
    const segment = ability.segments.find((entry) => words.every((word) => entry.label.includes(word)));
    return segment?.max ?? ability.value ?? null;
  };

/**
 * Registry of supported buffs.
 *
 * | Ability | Effect on weapons | Source |
 * |---|---|---|
 * | Roar | +50% damage to all factions (Helminth 30%), "considered Faction Damage Bonus" | Rhino/Roar |
 * | Eclipse | +200% weapon damage (day side; Helminth 30%), its own multiplier | Mirage/Eclipse |
 * | Vex Armor | up to +275% weapon damage (Fury, fully charged) | Chroma/Vex_Armor |
 * | Xata's Whisper | extra hit of 26% Void, with the weapon's status chance; a weak point counts twice | Xaku/Xata's_Whisper, Extra_Hit |
 * | Toxic Lash | extra hit of 30% Toxin (melee 60%) with a guaranteed status | Saryn/Toxic_Lash, Extra_Hit |
 * | Nourish | adds Viral damage worth 75% of base (Helminth 45%) | Grendel/Nourish |
 * | Shock Trooper | adds 100% Electricity | Volt/Shock_Trooper (augment) |
 * | Freeze Force | adds 100% Cold | Frost/Freeze_Force (augment) |
 * | Fireball Frenzy | adds 100% Heat | Ember/Fireball_Frenzy (augment) |
 * | Smite Infusion | adds 100% Radiation | Oberon/Smite_Infusion (augment) |
 * | Venom Dose | adds 100% Corrosive | Saryn/Venom_Dose (augment) |
 * | (these five) | "does not combine with other elements, and is additive with elemental mods"; not on exalted weapons, Shock Trooper not on archguns | their pages |
 * | Warcry | +50% melee attack speed (Helminth 30%) | Valkyr/Warcry |
 * | Haste Mote | +30% fire rate, +20% melee attack speed | Wisp/Reservoirs |
 * | Sonar | weak points take ×5 damage | Banshee/Sonar |
 * | Resupply | extra hit of 25% (sniper rifles 50%) with a guaranteed status | Cyte-09/Resupply |
 * | Energized Munitions | 75% Ammo Efficiency, multiplicative with other sources | Helminth/Energized_Munitions |
 * | Phoenix Talons | physical damage worth 30% of the whole base, after physical mods | Focus/Madurai |
 * | Void Strike | +1000% weapon damage at full energy, additive with the base damage bonuses; not on archguns | Focus/Madurai |
 * | Void Fuel | +40% Ammo Efficiency while Void Strike is active, adds to the other sources | Focus/Madurai |
 * | Zid-An Haras | +48% Ammo Efficiency to Warframe weapons for 30 s after Tauron Strike; +18% to amps, always | Zid-An_Haras |
 * | Vikla-Safor | +30% Amp Ammo Efficiency and +30% Amp Fire Rate | Vikla-Safor |
 * | Astral Bond | +30% Amp Efficiency for 5 s after the companion deals Void damage | Astral_Bond |
 * | Lethal Levitation | +50% weapon damage per Lifted enemy, 4 stacks (+200%) | Focus/Naramon |
 * | Blood Gambit | +150% x Ability Strength Multishot on ability attacks (Corecracker), up to +400%, additive with multishot mods | Overframe (ninjase, build 1097210), wiki "?" (#202) |
 * | Blazing Glory | +10% Melee Heat per Glory on High kill, for 25 s after Glory ends | Update 45.0 patch notes (augment) |
 * | Undying Rampage | +20% Melee Damage per melee kill, 40 stacks (+800%) | Update 45.0 patch notes (augment), player reports |
 * | Fornax Ante (see below) | Fornax missions only, the upgrades the player picked | Update 45.0 patch notes, "The Fornax Ante" |
 *
 * Fornax Ante: of the 33 upgrades only these change weapon kill speed and have a number:
 * Rain Soaked ("Deal +25% Cold & Radiation Damage in Fornax"), Street Thug ("Inflict +25% more physical
 * damage in Fornax"), Heavy Metal ("Heavy weapons deal +25% more damage to Sentients") and Over-Under
 * ("Deal +50% damage to Overguard"). Assumptions (#192, not measured in game):
 *   - Rain Soaked and Street Thug multiply the final Cold/Radiation and Impact/Puncture/Slash damage,
 *     rather than adding to the elemental/IPS mods. The weaker of the two readings: "+25% Cold &
 *     Radiation Damage" is mod wording, so adding like an elemental/IPS mod is at least as likely.
 *     Bind/Marrow/Rend are not "physical".
 *   - "Heavy weapons" are archguns: the game's Heavy Ammo (Loaded Limos, the sibling upgrade) is archgun
 *     ammo. The bonus joins the faction pool (additive with Roar), like Kinbound's x1.33 to Sentients.
 *   - Over-Under multiplies the other Overguard multipliers (Secondary Fortifier).
 * Left out: Blasted Rain / Rain Sick (30 s Blast / Viral Elemental Ammo) and the Parazon mod Essence Siphon
 * (10 s random Elemental Ammo on Eximus Mercy Kills): elemental ammo is an Extra Hit (wiki: Resupply)
 * whose percentage neither the patch notes nor the wiki give yet. Protracted Power (+15% Ability Duration)
 * and Striking Stamina (+5 s combo duration): the engine models neither. Big Bind (+2 max Bind stacks)
 * and Marrow Contagion: Bind pulls and Marrow redirects, neither changes the damage model (#182, #183).
 */
export const BUFFS: BuffDefinition[] = [
  { id: 'roar', ability: 'Roar', kind: 'faction', helminth: 30 },
  { id: 'eclipse', ability: 'Eclipse', kind: 'multiplier', pick: byLabel('damage', 'bonus'), helminth: 30, note: 'day side' },
  { id: 'vex-armor', ability: 'Vex Armor', kind: 'damage', pick: byLabel('fury', 'max'), note: 'Fury at maximum', ramps: true },
  { id: 'xatas-whisper', ability: "Xata's Whisper", kind: 'extraHit', element: 'void', note: 'extra hit of 26% of the whole hit' },
  { id: 'toxic-lash', ability: 'Toxic Lash', kind: 'extraHit', element: 'toxin', pick: (ability, { melee }) => byLabel(melee ? 'melee' : 'gun')(ability), note: 'extra hit of 30% of the whole hit (melee 60%) with a guaranteed Toxin status' },
  { id: 'nourish', ability: 'Nourish', kind: 'element', element: 'viral', pick: byLabel('damage buff'), helminth: 45 },
  { id: 'shock-trooper', ability: 'Shock Trooper', kind: 'element', element: 'electricity', augment: true, notExalted: true, notCategories: ['archgun'], pick: byLabel('damage') },
  { id: 'freeze-force', ability: 'Freeze Force', kind: 'element', element: 'cold', augment: true, notExalted: true, pick: byLabel('damage') },
  { id: 'fireball-frenzy', ability: 'Fireball Frenzy', kind: 'element', element: 'heat', augment: true, notExalted: true, pick: byLabel('damage') },
  { id: 'smite-infusion', ability: 'Smite Infusion', kind: 'element', element: 'radiation', augment: true, notExalted: true, pick: byLabel('damage') },
  { id: 'venom-dose', ability: 'Venom Dose', kind: 'element', element: 'corrosive', augment: true, notExalted: true, pick: byLabel('damage') },
  { id: 'warcry', ability: 'Warcry', kind: 'speed', categories: ['melee'], pick: byLabel('attack', 'speed'), helminth: 30, note: 'melee attack speed only' },
  { id: 'sonar', ability: 'Sonar', kind: 'weakPoint', unit: 'multiplier' },
  { id: 'resupply', ability: 'Resupply', kind: 'extraHit', categories: ['primary', 'secondary'], untilReload: true, pick: (ability, { sniper }) => byLabel(sniper ? 'sniper' : 'weapon', 'damage')(ability), note: 'extra hit of 25% (sniper rifles 50%) with a guaranteed status, until you reload; counted as always up' },
  { id: 'amp', ability: 'Amp', kind: 'damage', note: 'minimum roll' },
  { id: 'haste-mote', ability: 'Reservoirs', kind: 'speed', pick: (ability, { melee }) => byLabel(melee ? 'attack speed' : 'fire rate')(ability), note: "Wisp's Haste Mote: +30% fire rate, +20% melee attack speed" },
  { id: 'covenant', ability: 'Covenant', kind: 'flatCrit', pick: byLabel('base', 'critical'), note: 'Retaliation: needs the damage prevented' },
  { id: 'phoenix-talons', ability: 'Phoenix Talons', kind: 'maduraiPhysical', fixed: { value: 0.3, frame: 'Madurai Focus' }, note: 'passive, max rank' },
  { id: 'energized-munitions', ability: 'Energized Munitions', kind: 'ammoEfficiency', fixed: { value: 0.75, frame: 'Helminth' }, note: 'recast every 3-5 s' },
  { id: 'void-strike', ability: 'Void Strike', kind: 'damage', notCategories: ['archgun'], fixed: { value: 10, frame: 'Madurai Focus' }, note: 'max rank, full energy, 8 s every 40 s; not on archguns' },
  { id: 'void-fuel', ability: 'Void Fuel', kind: 'ammoEfficiencyAdd', fixed: { value: 0.4, frame: 'Madurai Focus' }, note: 'max rank, only while Void Strike is active' },
  // Tektolyst Artifact arcane and mod, companion mod: no slot for them in a build, so the player picks them here (max rank).
  { id: 'zid-an-haras', ability: 'Zid-An Haras', kind: 'ammoEfficiencyAdd', fixed: { value: 0.48, amp: 0.18, frame: 'Tektolyst Artifact' }, note: 'max rank; Warframe weapons only for 30 s after Tauron Strike, amps always' },
  { id: 'vikla-safor', ability: 'Vikla-Safor', kind: 'ammoEfficiencyAdd', fixed: { value: 0, amp: 0.3, ampFireRate: 0.3, frame: 'Tektolyst Artifact' }, note: 'max rank, amps only' },
  { id: 'astral-bond', ability: 'Astral Bond', kind: 'ammoEfficiencyAdd', fixed: { value: 0, amp: 0.3, frame: 'Companion' }, note: 'max rank, amps only, 5 s after the companion deals Void damage' },
  { id: 'lethal-levitation', ability: 'Lethal Levitation', kind: 'damage', fixed: { value: 2, frame: 'Naramon Focus' }, note: 'max rank, 4 stacks of 50%, 60 s' },
  // Assumed until the wiki has numbers (its infobox: Strength N/A): ninjase's Overframe guide, overframe.gg/build/1097210
  // ("267% strength to hit the maximum cap of 400% multishot from 3"), and its sheet's 150% x Strength. In-game checks: #202.
  { id: 'blood-gambit', ability: 'Blood Gambit', kind: 'multishot', fixed: { value: 1.5, frame: 'Brysko', strengthCap: 4 }, exaltedOnly: true, note: 'ability attacks only (Corecracker); numbers assumed' },
  // Update 45 augments (max rank, mod text; not scaled by Ability Strength).
  // Blazing Glory: "Glory on High kills add 10% Melee Heat" reads per kill, cap not stated: counted once.
  { id: 'blazing-glory', ability: 'Blazing Glory', kind: 'element', element: 'heat', augment: true, categories: ['melee'], fixed: { value: 0.1, frame: 'Jade' }, note: 'max rank, per Glory kill, counted once (may stack); 25 s after Glory on High ends' },
  // Undying Rampage: +20% additive melee damage per melee kill for 2% max Health each, up to 800% at -80%
  // Health (reddit.com/r/Warframe/comments/1yh9c03). Bug report after hotfix 45.0.1: the buff applies only
  // once for now (forums.warframe.com/topic/1535055); counted at the intended 40 stacks, lower it in the stack picker.
  { id: 'undying-rampage', ability: 'Undying Rampage', kind: 'damage', augment: true, categories: ['melee'], ramps: true, stacks: 40, fixed: { value: 0.2, frame: 'Inaros' }, note: 'max rank, +20% per melee kill, 40 stacks (+800%); reported bugged to 1 stack since 45.0.1' },
  // Fornax Ante upgrades: Fornax missions only (see the table above).
  { id: 'fornax-rain-soaked', ability: 'Rain Soaked', kind: 'typeMultiplier', elements: ['cold', 'radiation'], fixed: { value: 0.25, frame: 'Fornax Ante' }, note: 'Fornax missions only' },
  { id: 'fornax-street-thug', ability: 'Street Thug', kind: 'typeMultiplier', elements: ['impact', 'puncture', 'slash'], fixed: { value: 0.25, frame: 'Fornax Ante' }, note: 'Fornax missions only' },
  { id: 'fornax-heavy-metal', ability: 'Heavy Metal', kind: 'faction', faction: 'sentient', categories: ['archgun'], fixed: { value: 0.25, frame: 'Fornax Ante' }, note: 'Fornax missions only, archguns vs Sentients' },
  { id: 'fornax-over-under', ability: 'Over-Under', kind: 'overguardDamage', fixed: { value: 0.5, frame: 'Fornax Ante' }, note: 'Fornax missions only' },
  // The Operator's arcanes: on an amp they can be equipped, for every other weapon they are picked here.
  { id: 'magus-accelerant', ability: 'Magus Accelerant', kind: 'vulnerability', elements: ['heat'], fixed: { value: 0.65, frame: 'Operator' }, note: 'max rank, +65% Heat damage taken per Void Sling at the target, without a limit; not on Eidolons. One sling counts, set more under Stacks' },
  { id: 'magus-destruct', ability: 'Magus Destruct', kind: 'vulnerability', elements: ['puncture'], fixed: { value: 0.65, frame: 'Operator' }, note: 'max rank, +65% Puncture damage taken per Void Sling at the target, without a limit; not on Eidolons. One sling counts, set more under Stacks' },
];

export const buffById = (id: string): BuffDefinition | undefined =>
  BUFFS.find((buff) => buff.id === id) ?? BUFFS.find((buff) => buff.ability.toLowerCase() === id.toLowerCase());

/** Buffs with a fixed value (no Ability Strength), by kind: `value` is a fraction. */
const FIXED_BUFFS: Partial<Record<BuffKind, (definition: BuffDefinition, value: number) => Effect[]>> = {
  ammoEfficiency: ({ ability }, value) => [{ target: 'ammoEfficiencyMult', op: 'add', value, raw: `${ability}: ${String(value * 100)}% Ammo Efficiency, multiplicative` }],
  ammoEfficiencyAdd: ({ ability }, value) => [{ target: 'ammoEfficiency', op: 'add', value, raw: `${ability}: +${String(value * 100)}% Ammo Efficiency` }],
  damage: ({ ability }, value) => [{ target: 'baseDamage', op: 'add', value, raw: `${ability}: +${String(value * 100)}% weapon damage` }],
  maduraiPhysical: ({ ability }, value) => [{ target: 'maduraiPhysical', op: 'add', value, raw: `${ability}: +${String(value * 100)}% of base damage as physical` }],
  element: ({ ability, element }, value) => [{ target: 'element', element, op: 'add', value, raw: `${ability}: +${String(value * 100)}% ${String(element)}` }],
  faction: ({ ability, faction }, value) => [{ target: 'factionDamage', faction, op: 'add', value, raw: `${ability}: +${String(value * 100)}% damage to ${String(faction)}` }],
  // The engine applies (1 + value) to each type in the final damage.
  typeMultiplier: ({ ability, elements = [] }, value) => elements.map((element) => ({ target: 'elementMultiplier', element, op: 'mult' as const, value, raw: `${ability}: +${String(value * 100)}% ${element} damage` })),
  vulnerability: ({ elements = [] }) => elements.map((element) => slingVulnerability(element)),
  overguardDamage: ({ ability }, value) => [{ target: 'overguardDamageMult', op: 'mult', value, raw: `${ability}: +${String(value * 100)}% damage to Overguard` }],
  multishot: ({ ability }, value) => [{ target: 'multishot', op: 'add', value, raw: `${ability}: +${(value * 100).toFixed(0)}% Multishot` }],
};

/** Buffs scaled by Ability Strength, by kind: `value` is the scaled bonus or factor. */
const SCALED_BUFFS: Partial<Record<BuffKind, (value: number, raw: string, definition: BuffDefinition) => Effect>> = {
  damage: (value, raw) => ({ target: 'baseDamage', op: 'add', value, raw }),
  multiplier: (value, raw) => ({ target: 'damageMultiplier', op: 'mult', value, raw }),
  // Roar is explicitly a faction damage bonus: multiplicative with damage mods.
  faction: (value, raw) => ({ target: 'factionDamage', faction: 'all', op: 'add', value, raw }),
  element: (value, raw, definition) => ({ target: 'element', element: definition.element, separate: true, op: 'add', value, raw }),
  speed: (value, raw) => ({ target: 'fireRate', op: 'add', value, raw }),
  // Sonar replaces the weak-point multiplier (default x2) with its scaled value.
  weakPoint: (value, raw) => ({ target: 'weakPointOverride', op: 'add', value, raw }),
};

/**
 * Harrow's Retaliation: 5% base plus 1.5% per 100 damage prevented, x strength, as a FLAT crit
 * chance added after mods. The whole bonus is multiplied by 4 on weak point hits. Caps: 50% on body
 * shots, 200% on weak points (wiki: Covenant). A shot at the head that also explodes has both: the explosion the body's, and
 * the direct hit the rest on top, as weak point crit chance.
 */
function covenantCrit(ability: AbilityData, base: number, strength: number, context: BuffContext): Effect[] {
  const perHundred = ability.segments.find((entry) => entry.label.includes('per 100'))?.max ?? 1.5;
  const damagePrevented = Number(context.conditions?.covenantDamage ?? 0);
  const bonus = (base + perHundred * (damagePrevented / 100)) * (strength / 100);
  const body = Math.min(50, bonus);
  const head = Math.min(200, 4 * bonus);
  const note = (percent: number, cap: number): string => `Covenant ${percent.toFixed(0)}% flat crit chance (${String(damagePrevented)} damage prevented, cap ${String(cap)}%)`;
  const everywhere = (percent: number, cap: number): Effect => ({ target: 'critChance', op: 'flat', value: percent / 100, raw: note(percent, cap) });
  if (!context.headshot) return [everywhere(body, 50)];
  if ((context.directShare ?? 1) >= 1) return [everywhere(head, 200)];
  return [everywhere(body, 50), { target: 'weakPointCritChance', op: 'flat', value: (head - body) / 100, raw: `${note(head, 200)} on the direct hit` }];
}

/**
 * Turns an active buff into effects, given the caster's Ability Strength.
 * `strength` is a percentage: 100 means unmodded.
 */
export function buffEffects(
  snapshot: Snapshot,
  definition: BuffDefinition,
  strength = 100,
  context: BuffContext = {},
): Effect[] {
  if (definition.exaltedOnly && !ownAbilityWeapon(definition, context)) return [];
  const fixed = definition.fixed ? lookup(FIXED_BUFFS, definition.kind) : undefined;
  if (fixed && definition.fixed) return fixedBuff(definition, fixed, definition.fixed, { amp: Boolean(context.amp), strength });
  const ability = lookup(snapshot.abilities, definition.ability);
  return ability ? scaledBuff(ability, definition, strength, context) : [];
}

/** The Warframe has the ability itself, Prime and Umbra variants included; any other needs the Helminth. */
export const ownsAbility = (frame: string, ability: AbilityData): boolean => normalizeName(frame).startsWith(normalizeName(ability.frame));

/** The weapon is an ability weapon of the buff's own frame (Blood Gambit: Brysko's Corecracker, not Mesa's Regulators). */
export function ownAbilityWeapon(definition: BuffDefinition, context: BuffContext): boolean {
  const frame = definition.fixed?.frame.toLowerCase();
  return Boolean(frame && context.exaltedFrame?.toLowerCase().startsWith(frame));
}

/** A fixed-value buff: its amp value on amps, nothing off them for an amp-only one (value 0). */
function fixedBuff(definition: BuffDefinition, make: (definition: BuffDefinition, value: number) => Effect[], fixed: NonNullable<BuffDefinition['fixed']>, { amp, strength }: { amp: boolean; strength: number }): Effect[] {
  const plain = amp ? (fixed.amp ?? fixed.value) : fixed.value;
  const value = fixed.strengthCap === undefined ? plain : Math.min(fixed.strengthCap, plain * strength / 100);
  if (!value) return [];
  const fireRate = amp && fixed.ampFireRate ? [{ target: 'fireRate', op: 'add' as const, value: fixed.ampFireRate, raw: `${definition.ability}: +${String(fixed.ampFireRate * 100)}% Fire Rate` }] : [];
  return [...make(definition, value), ...fireRate];
}

/** A buff whose number comes from the ability data, scaled by Ability Strength. */
function scaledBuff(ability: AbilityData, definition: BuffDefinition, strength: number, context: BuffContext): Effect[] {
  const own = definition.pick ? definition.pick(ability, context) : ability.value;
  const base = context.frame && !ownsAbility(context.frame, ability) ? definition.helminth ?? own : own;
  if (base === null) return [];
  if (definition.kind === 'flatCrit') return covenantCrit(ability, base, strength, context);

  const isMultiplier = definition.unit === 'multiplier';
  const raw = `${definition.ability} ${String(base)}${isMultiplier ? 'x' : '%'} × ${String(strength)}% strength`;
  // Bonuses are fractions (+50% -> 0.5); multipliers are factors (x2.5 -> 2.5).
  const scale = strength / 100;
  const value = isMultiplier ? base * scale : (base / 100) * scale;
  if (definition.kind === 'extraHit') return [{ target: 'extraHit', element: definition.element ?? context.resupplyElement ?? 'heat', op: 'add', value, raw: `${raw}, as an extra hit` }];
  const effect = lookup(SCALED_BUFFS, definition.kind);
  return effect ? [effect(value, raw, definition)] : [];
}

/**
 * Ability Strength from the caster's Warframe mods.
 *
 * Mods add percentages to a base of 100%: Intensify +30% -> 130% strength.
 * Ranks scale like any other mod: `value × (rank+1) / (maxRank+1)`.
 *
 * Not modelled: Umbral set bonuses, Archon Shards, and Helminth invigorations.
 */
export function abilityStrengthFromMods(
  snapshot: Snapshot,
  mods: (string | { name: string; rank?: number })[],
  arcanes: (string | { name: string; rank?: number })[] = [],
  { conditions = {}, pinned = {} }: Partial<StrengthStacks> = {},
): { strength: number; bonus: number; mods: string[]; warnings: string[]; hasStrengthSource: boolean; sources: StrengthTotal['sources'] } {
  const total: StrengthTotal = { bonus: 0, used: [], warnings: [], hasStrengthSource: false, sources: [] };
  addArcaneStrength(snapshot, arcanes, { conditions, pinned }, total);
  addModStrength(snapshot, mods, total);
  return { strength: 100 * (1 + total.bonus), bonus: total.bonus, mods: total.used, warnings: total.warnings, hasStrengthSource: total.hasStrengthSource, sources: total.sources };
}

type ModEntry = string | { name: string; rank?: number };
const entryName = (entry: ModEntry): string => (typeof entry === 'string' ? entry : entry.name);
const entryRank = (entry: ModEntry): number | undefined => (typeof entry === 'string' ? undefined : entry.rank);
/**
 * The Ability Strength bonus summed so far, with the sources used and what was skipped.
 * `hasStrengthSource`: a mod or arcane that carries Ability Strength at all (an aura alone does not).
 */
interface StrengthTotal { bonus: number; used: string[]; warnings: string[]; hasStrengthSource: boolean; sources: ResolvedBuild['strengthSources'] }
/** What decides an arcane's stacks: the player's count for the arcane itself, else the conditions. */
interface StrengthStacks { conditions: Conditions; pinned: Record<string, number> }

/** Ability Strength from Warframe arcanes (Molt Augmented: +0.24% per kill x250), at their stacks. */
function addArcaneStrength(snapshot: Snapshot, arcanes: ModEntry[], stacks: StrengthStacks, total: StrengthTotal): void {
  for (const entry of arcanes) {
    const wanted = entryName(entry);
    const arcane = byExactName(snapshot.arcanes, wanted);
    if (!arcane) {
      total.warnings.push(`warframe arcane not found: ${wanted}`);
      continue;
    }
    if (arcane.slot !== 'warframe') {
      total.warnings.push(`${arcane.name} is a ${String(arcane.slot)} arcane, not a Warframe arcane`);
      continue;
    }
    addArcaneEffectsStrength(arcane.name, arcaneEffectsAt(arcane, entryRank(entry)), stacks, total);
    total.used.push(arcane.name);
  }
}

/** One Warframe arcane's Ability Strength effects at their stacks. */
function addArcaneEffectsStrength(name: string, effects: Effect[], { conditions, pinned }: StrengthStacks, total: StrengthTotal): void {
  for (const effect of effects) {
    if (effect.target !== 'abilityStrength') continue;
    total.hasStrengthSource = true;
    const stacks = effect.condition ? pinned[name] ?? Number(conditions[effect.condition] ?? 0) : 1;
    const counted = Math.min(stacks, effect.maxStacks ?? stacks);
    if (effect.condition) total.sources.push({ name, kind: 'warframeArcane', cap: effect.maxStacks ?? 1, stacks: Math.round(counted), conditions: [effect.condition] });
    // Bellicose is rounded to whole percent (wiki).
    if (stacks > 0) total.bonus += effect.condition === 'maxHealth' ? Math.round(100 * effect.value * counted) / 100 : effect.value * counted;
  }
}

/** Ability Strength from Warframe mods, each scaled to its rank. */
function addModStrength(snapshot: Snapshot, mods: ModEntry[], total: StrengthTotal): void {
  for (const entry of mods) {
    const wanted = entryName(entry);
    const rank = entryRank(entry);
    const mod = byExactName(snapshot.mods, wanted);
    if (!mod) {
      total.warnings.push(`warframe mod not found: ${wanted}`);
      continue;
    }
    const rankFraction = rank === undefined || mod.maxRank <= 0 ? 1 : Math.max(0, Math.min(1, (rank + 1) / (mod.maxRank + 1)));
    for (const effect of mod.effects) {
      if (effect.target !== 'abilityStrength') continue;
      total.bonus += effect.value * rankFraction;
      total.hasStrengthSource = true;
    }
    total.used.push(mod.name);
  }
}

/** Every buff that is currently available, for CLI/UI listings. */
export function availableBuffs(
  snapshot: Snapshot,
): { id: string; ability: string; frame: string; augments: boolean; subsumable: boolean; note?: string }[] {
  return BUFFS.filter((buff) => buff.fixed !== undefined || lookup(snapshot.abilities, buff.ability) !== undefined).map((buff) => ({
    id: buff.id,
    ability: buff.ability,
    frame: buff.fixed?.frame ?? snapshot.abilities[buff.ability].frame,
    augments: Boolean(buff.augment),
    // Helminth: a subsumable ability can be carried by any frame.
    subsumable: Boolean(buff.fixed?.frame === 'Helminth' || lookup(snapshot.abilities, buff.ability)?.subsumable),
    note: buff.note,
  }));
}
