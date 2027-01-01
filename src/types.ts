/** Core types shared by the data pipeline, the engine and the UIs. */

export const DAMAGE_TYPES = [
  'impact',
  'puncture',
  'slash',
  'heat',
  'cold',
  'electricity',
  'toxin',
  'blast',
  'corrosive',
  'gas',
  'magnetic',
  'radiation',
  'viral',
  'true',
  'void',
  'tau',
  // Update 45: a Tau mod (Sensate) and an Impact / Puncture / Slash mod combine (build.ts pairTau).
  'bind',
  'marrow',
  'rend',
] as const;

export type DamageType = (typeof DAMAGE_TYPES)[number];

/** The three physical (IPS) damage types. */
export const PHYSICAL_TYPES = ['impact', 'puncture', 'slash'] as const;
export type PhysicalType = (typeof PHYSICAL_TYPES)[number];

/** Single elements that pair up into combined elements. */
export const BASE_ELEMENTS = ['heat', 'cold', 'electricity', 'toxin'] as const;
export type BaseElement = (typeof BASE_ELEMENTS)[number];

/** Which two base elements make each combined element. */
export const ELEMENT_COMBINATIONS: Record<string, [BaseElement, BaseElement]> = {
  blast: ['heat', 'cold'],
  corrosive: ['electricity', 'toxin'],
  gas: ['heat', 'toxin'],
  magnetic: ['cold', 'electricity'],
  radiation: ['heat', 'electricity'],
  viral: ['cold', 'toxin'],
};

/**
 * Update 45 (patch notes 45.0, "Tau Damage Expansion"): a mod's Tau and a mod's physical damage
 * combine. The combined type each physical type makes.
 */
export const TAU_COMBINATIONS = { impact: 'bind', puncture: 'marrow', slash: 'rend' } as const satisfies Record<PhysicalType, DamageType>;

/** Stats where a negative value helps (less recoil): a drawback there is a positive value. */
export const LOWER_IS_BETTER = new Set(['recoil', 'spread']);

export const FACTIONS = ['grineer', 'corpus', 'infested', 'orokin', 'murmur', 'sentient', 'narmer', 'tenno', 'scaldra', 'techrot'] as const;
export type Faction = (typeof FACTIONS)[number];

/**
 * Damage-type modifiers: percentage points, e.g. +50 or -50.
 * Indexed `modifiers[damageType][healthClass]`, using the Damage 3.0 health classes
 * (Grineer, Corpus, Orokin, Overguard, ...) that replaced the Damage 2.0 health types
 * in Update 36.
 */
export type ModifierTable = Record<string, Record<string, number>>;

export interface HealthPool {
  /**
   * Pool name from the data export, e.g. "Cloned Flesh" or "Alloy Armor".
   * Since Damage 3.0 these no longer select a damage modifier: the enemy's
   * `healthClass` does. They still say which pools exist and how big they are.
   */
  type: string;
  /** Wiki category: health, armor or shield (each is modified differently). */
  category: 'health' | 'armor' | 'shield' | 'object';
  amount: number;
}

export interface EnemyData {
  id: string;
  name: string;
  faction: string | null;
  /**
   * Damage 3.0 health class (Grineer, Kuva Grineer, Corpus, Orokin, Sentient, ...).
   * Every pool of the enemy takes the same modifier, which is the whole point of the
   * simplified faction resistances introduced in Update 36.
   */
  healthClass: string;
  kind: string | null;
  /** Base level as used by the scaling curves (1 for almost every enemy). */
  baseLevel: number;
  health: number;
  shield: number;
  armor: number;
  pools: HealthPool[];
  /** True when Toxin damage bypasses this enemy's shields. */
  toxinBypassesShields: boolean;
  /** A boss (wiki categories Boss, Boss Enemies): at most 4 Cold stacks, never frozen. */
  boss?: boolean;
  /** Added to the base health on the Steel Path, before level scaling and the x2.5 (Juggernaut: 1,800). */
  steelPathHealthBonus?: number;
  /** Base Overguard the unit always has, scaled by level (Nox: 5). A request's `overguard: 0` switches it off. */
  overguard?: number;
  /** Base Overguard as an Eximus, when it is not the usual 12 (Scaldra Dedicant: 24). */
  eximusOverguard?: number;
  /** Innate damage reduction of the shields alone (Treasurer: 0.99). */
  shieldDamageReduction?: number;
  /** Damage types that do nothing to the shields (and do not bypass them either). */
  shieldIgnores?: DamageType[];
  /** A stand-in for a faction with no unit data yet (#191): the real enemy whose stats it borrows. */
  proxyOf?: string;
  /** Where the numbers come from, when they are not the game's own (a proxy's borrowed stats). */
  note?: string;
}

/** Weapon stat block: unmodded values used as the engine's input. */
export interface WeaponStats {
  impact: number;
  puncture: number;
  slash: number;
  heat: number;
  cold: number;
  electricity: number;
  toxin: number;
  blast: number;
  corrosive: number;
  gas: number;
  magnetic: number;
  radiation: number;
  viral: number;
  true: number;
  void: number;
  tau: number;
  /** Combined Tau types: no weapon has them as base damage yet (DE's export has the slots, #180). */
  bind?: number;
  marrow?: number;
  rend?: number;
  critChance: number;
  critMultiplier: number;
  statusChance: number;
  /** Shots (or pellets) per second, as the arsenal displays it. */
  fireRate: number;
  /** Projectiles per trigger pull. For shotguns this is the pellet count. */
  multishot: number;
  magazineSize: number;
  reloadTime: number;
  /** Part of reloadTime that Reload Speed does not shorten: an amp's recharge delay (Virtuos Null raises the rate only). */
  reloadDelay?: number;
  /** An amp's energy pool, for the share of the cycle spent below the energy-depleted threshold (energyDepletedUptime). */
  energyPool?: number;
  /** Kitgun only: rounds per second a Pax Charge battery refills at (not changed by mods). */
  rechargeRate?: number;
}

export interface WeaponMode {
  name: string;
  stats: WeaponStats;
  /** How this mode is triggered: Auto, Semi, Charge, Burst, Held... */
  trigger: string | null;
  /** Average area-of-effect radius in meters, when the mode explodes. */
  aoeRadius?: number;
  /**
   * Damage falloff for an AoE attack: full damage inside `start` metres, dropping
   * linearly by `reduction` (fraction) until `end` metres.
   */
  falloff?: { start: number; end: number; reduction: number };
  /** Farthest target this attack reaches, in metres (mission, #261/#265): a hit-scan beam's wiki Range below 300 m, a melee swing's MeleeRange. Unset: unlimited. Reach mods are not modelled. */
  range?: number;
  /** Share of the damage each further enemy hit by one melee swing takes (mission, #396; wiki FollowThrough). Unset: not a swing of the blade. */
  followThrough?: number;
  /** Damage of the AoE part, kept separately from the direct hit. */
  aoeDamage?: number;
  /** The attack this AoE hangs off (wiki AttackParentIndex): fired by the same trigger pull. */
  parent?: string;
  /** Rounds one shot of this attack spends, when not 1 (wiki AmmoCost: Stahlta's alt-fire 20). */
  ammoCost?: number;
  /** Seconds the shot charges before it fires (wiki ChargeTime); `stats.fireRate` leaves it out. */
  chargeTime?: number;
  /** Shots per burst and seconds between them (wiki BurstCount, BurstDelay); `stats.fireRate` counts bursts. */
  burstCount?: number;
  burstDelay?: number;
}

/**
 * A beam that chains (#334, #380): up to `maxTargets` more enemies within `range` m. Hop to hop, each link at `falloff`
 * of the one before (Amprex: 0.5); `star`: each straight from the main target at `falloff` of it (Kuva Nukor). `sphere`:
 * the impact's radius whose enemies start chains of their own (Torid's Incarnon form).
 */
export interface WeaponChain { maxTargets: number; falloff: number; range?: number; sphere?: number; star?: boolean; mode?: string }

export interface WeaponData {
  id: string;
  name: string;
  /** Broad bucket: primary, secondary, melee, archgun, archmelee, sentinel weapon. */
  category: string;
  /** Narrow in-game class, decides which mods fit: Rifle, Shotgun, Bow, Sniper, Pistol, ... */
  type: string;
  masteryRank: number;
  /** Riven disposition as stars, 1 to 5 (for display). */
  disposition: number;
  /** The game's disposition multiplier for riven stat values (0.5 - 1.55). */
  dispositionMultiplier: number;
  polarities: string[];
  exilusPolarity: string | null;
  /** Which mod-compatibility class this weapon accepts. */
  modClasses: string[];
  /** Firing trigger from the game data: Auto, Semi, Charge, Held... */
  trigger?: string;
  /** WFCD artwork filename, so a snapshot-only install still shows the weapon. */
  image?: string | null;
  /** Melee stance polarity, which decides the stance slot's capacity bonus. */
  stancePolarity?: string | null;
  /**
   * The Incarnon form's own stats, when the weapon has one. WFCD does not export it; it comes
   * from the wiki's weapon database. Mods apply on top of these, as in the game.
   */
  incarnonForm?: WeaponStats;
  /**
   * Extra hits the transformed weapon fires on the same shot ("Incarnon Form AoE", the melee
   * forms' "Spectral Axe Explosion"). The single-profile model adds only the direct hit, so
   * they are kept here to be reported instead of silently dropped.
   */
  incarnonFormExtra?: {
    name: string;
    damage: Partial<Record<DamageType, number>>;
    falloff?: { start: number; end: number; reduction: number };
  }[];
  /**
   * Share of the transformed profile's base damage that comes from the direct hit (0..1).
   * Direct-only multipliers (Condition Overload, Galvanized Aptitude) scale by it, because the
   * wiki says the radial hit does not take them.
   */
  incarnonFormDirectShare?: number;
  /**
   * The form chains to nearby enemies (Torid: 5 links at 75% of the previous link). `range`: metres
   * between two links; `sphere`: the damage radius at the impact point, each enemy in it starting
   * a chain of its own (wiki Torid Incarnon Genesis). The room uses both; without them it chains nothing.
   */
  incarnonFormChain?: WeaponChain | null;
  /** The normal attack's beam chain (#380, Amprex); `mode`: only in that mode (Basmu's Held). */
  chain?: WeaponChain | null;
  /**
   * The form's own trigger when it differs from the weapon's (wiki attack Trigger): Torid's and
   * Boar's forms are held beams, Atomos's and Gammacor's fire semi-auto projectiles.
   */
  incarnonFormTrigger?: string;
  /**
   * On a semi-auto weapon that can also fire another way, which no Cannonade mod takes (data.ts takesCannonade): with an attack
   * of its own (Argonak's automatic mode, Phenmor's innate form), or only in the form of an Incarnon Genesis (Torid's beam).
   */
  alsoFires?: 'attack' | 'genesis';
  /**
   * The form fires a spectral projectile instead of swinging the weapon. The wiki states that
   * those hits ignore melee damage bonuses (Pressure Point, Arcane Fury, the stance and the
   * combo multiplier) while still taking elemental, faction, crit, status and Condition
   * Overload bonuses.
   */
  incarnonFormSpectral?: boolean;
  /** Flavour text from the game data, shown under the weapon name. */
  description?: string;
  /** The arsenal stat block: what the game shows as the weapon's damage. */
  stats: WeaponStats;
  /** Alternative fire modes (alt-fire, charged, Incarnon) when the game exposes them. */
  modes: WeaponMode[];
  /** Riven mod capacity: most weapons have 1 slot. */
  hasRivenSlot: boolean;
  /**
   * Melee: the heavy attack's total base damage (wiki HeavyAttack; zaws: the class multiple of the
   * total). It deals the normal attack's damage split. Absent when the wiki gives none or 0 (glaives).
   */
  heavyAttack?: number;
  /** Melee: seconds a heavy attack winds up before it strikes (wiki WindUp). */
  windUp?: number;
  /** Melee: why the heavy attack figure is doubtful or not modelled (tools/lib/heavy-attacks.ts), shown on a heavy attack. */
  heavyAttackNote?: string;
  /** Shotgun sidearm (wiki tag SECONDARYSHOTGUN): its pellets count as one hit for on-hit effects. */
  shotgunSidearm?: boolean;
  /** The wiki's CompatibilityTags (AOE, SINGLESHOT, ASSAULT_AMMO...); absent when the wiki has no entry. */
  tags?: string[];
  /** Assembled from modular parts (src/engine/modular.ts), never stored in the snapshot file. */
  modular?: { kind: ModularKind; parts: string[] };
  /**
   * Summoned by a Warframe ability (tools/build-exalted.ts). Stats are the ability's max rank at
   * 100% Ability Strength; src/engine/exalted.ts scales them. `fixedRate`: attack speed mods do nothing.
   */
  exalted?: { frames: string[]; family: string; fixedRate?: boolean };
  /** Entered by hand from these sources until a data source has the weapon (data/curated-weapons.json). */
  curated?: string;
}

export type ModularKind = 'zaw' | 'kitgun-primary' | 'kitgun-secondary' | 'amp';

/** Damage by type as the wiki writes it (Impact, Heat, ...). */
export type WikiDamage = Record<string, number>;

/** Wiki Module:Modular/data parts (field names as the wiki writes them). */
export interface ZawStrike {
  Name: string;
  Damage: WikiDamage;
  CritChance: number;
  CritMultiplier: number;
  StatusChance: number;
  Speed: number;
  /** Per hand type (OneHanded, TwoHanded): the damage multiplier and the Slide multiplier. */
  Multi: Record<string, { Base: number; Slide: number }>;
  /** The weapon type per hand type (Dagger, Staff...). */
  Type: Record<string, string>;
}
export interface ZawGrip { Name: string; Damage: number; Speed: number; Type: string }
export interface ZawLink { Name: string; Damage: number; Speed: number; CritChance?: number; CritMultiplier?: number; StatusChance?: number }
export interface KitgunChamber {
  Name: string;
  /** Per grip, and `Base` for a grip the table does not list. */
  Damage: Record<string, WikiDamage>;
  FireRate: Record<string, number>;
  /** Per loader magazine class (Med, GigaHighest...). */
  Magazine: Record<string, number>;
  CritChance: number;
  CritMultiplier: number;
  StatusChance: number;
  Multishot?: number;
  Trigger: string;
  ShotType?: string;
  Falloff?: { StartRange: number; EndRange: number; Reduction: number };
  ChargeTime?: Record<string, number>;
  ForcedProcs?: string[];
  /** Rounds per shot: a beam's 0.5 a tick (Gaze, Vermisplicer; #464), 1 for the others. */
  AmmoCost?: number;
}
export interface KitgunGrip { Name: string }
export interface KitgunLoader { Name: string; CritChance: number; CritMultiplier: number; StatusChance: number; Magazine: string; Reload: number }
/** One attack of a Module:Weapons/data entry. */
export interface WikiAttack {
  AttackName?: string;
  Damage: WikiDamage;
  CritChance: number;
  CritMultiplier: number;
  StatusChance: number;
  FireRate: number;
  Multishot?: number;
  ShotType?: string;
  AmmoCost?: number;
  /** Seconds, shots and seconds between shots; amps only (modular.ts ampMode), other weapons have them on WeaponMode. */
  ChargeTime?: number;
  BurstCount?: number;
  BurstDelay?: number;
  ForcedProcs?: string[];
}
/** An amp part's Module:Weapons/data entry. */
export interface AmpPart {
  Name: string;
  Attacks: WikiAttack[];
  Trigger: string;
  Magazine?: number;
  Reload?: number;
  ReloadDelay?: number;
  ReloadRate?: number;
}

/**
 * Modular weapon parts, kept in the wiki's own layout (tools/fetch-modular.ts):
 * Module:Modular/data for zaws and kitguns, Module:Weapons/data/modular entries for amp parts.
 */
export interface KitgunParts { Chamber: Record<string, KitgunChamber>; Grip: Record<string, KitgunGrip>; Loader: Record<string, KitgunLoader> }

export interface ModularSource {
  Zaw: { Strike: Record<string, ZawStrike>; Grip: Record<string, ZawGrip>; Link: Record<string, ZawLink> };
  KitgunPrimary: KitgunParts;
  KitgunSecondary: KitgunParts;
  Amp: Record<string, AmpPart>;
}

/**
 * One modifier produced by a mod: a number applied to a stat axis.
 * `target` narrows the axis (which element, which physical type, which faction).
 */
export type EffectTarget =
  | 'baseDamage'
  /** Only the first shot of a magazine, or a slam: build.ts ATTACK_ONLY. */
  | 'firstShotDamage'
  | 'slamAttackDamage'
  | 'multishot'
  | 'critChance'
  | 'critDamage'
  | 'statusChance'
  | 'statusDuration'
  | 'statusDamage'
  | 'fireRate'
  | 'reloadSpeed'
  | 'magazine'
  | 'ammoMax'
  | 'punchThrough'
  | 'accuracy'
  | 'recoil'
  | 'zoom'
  | 'heavyAttackSpeed'
  | 'comboDuration'
  | 'headshotMultiplier'
  // Any other axis by name; the intersection keeps the names above as editor suggestions.
  | (string & Record<never, never>);

/** What the effect multiplies into. `add` accumulates in a (1 + Σ) bucket. */
export type EffectOp = 'add' | 'mult' | 'convert' | 'flat';

export interface Effect {
  /** Stat axis this effect touches. */
  target: EffectTarget;
  /** Damage type, when the target is an element ('heat', 'viral'...) or a physical type. */
  element?: DamageType;
  /** Faction, when the target is a faction damage bonus. `all` = every faction (Roar). */
  faction?: Faction | 'all';
  op: EffectOp;
  /** Fraction, e.g. 1.65 for +165%. Faction bonuses store x-1. */
  value: number;
  /** Condition that must be met for the effect to apply, if any. */
  condition?: string;
  /** True when the effect scales with the number of status types on the target. */
  perStatusType?: boolean;
  /** Joins the Condition Overload bucket (adds or multiplies per attack, overload.ts) without counting status types: Secondary Shiver. */
  overloadBucket?: boolean;
  /** True when the value multiplies by the melee combo multiplier (Blood Rush, Weeping Wounds). */
  scalesWithCombo?: boolean;
  /** True when the mod's text says "(x2 for Bows)": the value doubles on bows. */
  doublesForBows?: boolean;
  /** True when the value is a flat amount (e.g. ``+1.2 Punch Through``), not a fraction. */
  flat?: boolean;
  /** True when only the explosion gets it, not the direct hit (Volatile Variant). */
  explosionOnly?: boolean;
  /** The shot has to have this many pellets, multishot mods included (Shotgun Chipflip). */
  minPellets?: number;
  /** Maximum stacks of a stacking effect. */
  maxStacks?: number;
  /** Converted-into damage type, for `convert` effects. */
  convertsTo?: DamageType;
  /** Incarnon "Increase Base X by +N": added to the weapon's base stat, before mods multiply it. */
  base?: boolean;
  /** Incarnon perks that work only in the Incarnon form, or only outside it. */
  form?: 'incarnon' | 'normal';
  /** "With Critical Chance Below 50%": applies only while the build's crit chance is under this. */
  critChanceBelow?: number;
  /** "Enemies suffering from fewer than 3 Status Effects": applies only while the target has fewer status types. */
  statusTypesBelow?: number;
  /** A timed ammo buff (target `ammoBuff`): the value is its chance per event (engine/ammo.ts). */
  ammoBuff?: AmmoBuffSpec;
  /** A buff that runs for a while after its trigger (Athodai's Overdrive): hitEnemy counts it by uptime. */
  timed?: Pick<AmmoBuffSpec, 'seconds' | 'trigger' | 'refresh'>;
  /** Original text, for display. */
  raw: string;
}

/** Infinite Ammo or an Ammo Efficiency bonus for a while after an event. */
export interface AmmoBuffSpec {
  seconds: number;
  /** The event: every hit, every weak-point hit, or a weak-point kill. */
  trigger: 'hit' | 'headshot' | 'weakPointKill';
  /** Whether a proc while it runs restarts the timer. */
  refresh: boolean;
  /** Ammo Efficiency while up; 1 is Infinite Ammo. */
  efficiency: number;
  /** Events needed for one proc (Perigale: four headshots). */
  every?: number;
}

export interface ModData {
  id: string;
  name: string;
  /** WFCD type: "Primary Mod", "Melee Mod", "Warframe Mod", ... */
  category: string;
  /** In-game compatibility class from the wiki: Rifle, Shotgun, Bow, Aura, WARFRAME... */
  classes: string[];
  polarity: string | null;
  rarity: string | null;
  baseDrain: number;
  maxRank: number;
  /** Max-rank description text (wiki). */
  description: string;
  /**
   * The headline stat of every rank, e.g. ["+10% Damage", "+20% Damage", ...]. Optional so
   * older snapshots still load; when present the card shows the value at the equipped rank
   * instead of the max-rank text.
   */
  levels?: string[];
  /** Effects at max rank. Per-rank scaling is `value * rank / maxRank` for linear mods. */
  effects: Effect[];
  /** Wiki filename of the full in-game card (frame, name, stat), e.g. "SerrationMod.png". */
  cardImage: string | null;
  /** WFCD artwork filename, served by /img when the export is not present locally. */
  image?: string | null;
  /** True when some lines could not be mapped and are not known utility. */
  partial: boolean;
  /** Lines that are real effects this model cannot use (movement, healing, slide attacks). */
  outOfScopeLines: string[];
  /** Mods that cannot be equipped together with this one. */
  incompatible: string[];
  /** Mod set this mod belongs to, if any. */
  set: string | null;
  /** Wiki upgrade-type constants, useful for debugging and for the long tail. */
  upgradeTypes: string[];
  isAugment: boolean;
  isRiven: boolean;
  /** Exilus mods only fit the Exilus slot; the wiki category is the only source for this. */
  isExilus?: boolean;
  /** Conclave (PvP) mods are excluded from PvE builds. */
  conclave: boolean;
  /** Wiki CompatibilityTags: the weapon needs one of these (Rifle Ammo Mutation: ASSAULT_AMMO). */
  compatibilityTags?: string[];
  /** Wiki IncompatibilityTags: no weapon with one of these (Tactical Reload: AOE). */
  incompatibilityTags?: string[];
}

export interface ArcaneData {
  id: string;
  name: string;
  category: string;
  rarity: string | null;
  maxRank: number;
  description: string;
  /** Full text of every rank, rank 0 first: values do not always scale linearly with rank. */
  levels?: string[];
  effects: Effect[];
  /** Where it goes: 'warframe', 'primary', 'secondary', 'melee', 'operator'... */
  slot: string | null;
}

export interface WarframeData {
  id: string;
  name: string;
  health: number;
  shield: number;
  armor: number;
  energy: number;
  sprintSpeed: number;
  abilities: string[];
}

/** One labelled stat from an ability or augment infobox, at max rank. */
export interface AbilityStat {
  label: string;
  max: number | null;
}

/** Numbers for an ability that can buff a weapon. Mechanics live in src/engine/buffs.ts. */
export interface AbilityData {
  ability: string;
  frame: string;
  page: string;
  kind: 'ability' | 'augment';
  /** Max-rank buff value (first stat of the infobox). */
  value: number | null;
  segments: AbilityStat[];
  duration: number | null;
  range: number | null;
  /** True when the Helminth can transfer this ability to another Warframe. */
  subsumable: boolean;
}

/** One choice inside an Incarnon evolution tier. */
export interface AbilityComponent { type: DamageType; amount: number; within?: number }

/** An ability that deals damage on its own, from the wiki's infobox. */
export interface AbilityModeData {
  damageType: DamageType | null;
  baseDamage: number | null;
  damageComponents?: AbilityComponent[] | null;
  statusProcs?: { type: DamageType; stacks: number; seedFraction?: number; seed?: number }[] | null;
  /** Alternative modes (Thermal Sunder tap/hold), keyed by the mode name. */
  modes?: Record<string, AbilityModeData> | null;
  /** A status that ramps over the cast (Spores' Corrosive), with expected procs per second. */
  statusRamp?: { type: DamageType; procsPerSecond: number; maxStacks: number } | null;
  /** Damage falloff with distance from the cast point (Discharge: 50% at max range). */
  distanceFalloff?: { start: number; end: number; reduction: number } | null;
  perSecond?: boolean;
  durationSeconds?: number | null;
  extraDot?: { perSecond: number; damageType: string | null; seconds: number } | null;
}

export interface DamageAbilityData {
  frame: string;
  ability: string;
  /** Null for an ability kept only for its armour strip. */
  damageType: DamageType | null;
  /** Damage at 100% Ability Strength, max rank. Null when the ability deals none. */
  baseDamage: number | null;
  /** Direct damage split across types or hits (Inferno, Fireball); `within`: only that close to the cast point, in metres (Rhino Stomp). */
  damageComponents?: AbilityComponent[] | null;
  radius: number | null;
  /**
   * Armour strip at 100% Ability Strength: a fraction of the total, or a flat number of points.
   * Ability Strength scales both, and it is the weapon that benefits, not the ability. `shields`: shields lose the same percentage.
   */
  armorStrip?: { mode: 'percent' | 'flat'; value: number; shields?: boolean } | null;
  /** True when the base damage is per second rather than per cast (Miasma, Thermal Sunder). */
  perSecond?: boolean;
  /** How long the effect lasts, in seconds: ticks for a per-second ability, ring lifetime. */
  durationSeconds?: number | null;
  /** A second, ticking component alongside the direct hit (Inferno's ring of fire). */
  extraDot?: { perSecond: number; damageType: string | null; seconds: number } | null;
  /**
   * Status effects the ability guarantees on cast. `seedFraction` is the share of the ability's
   * damage that seeds the DoT (Inferno's meteorite is half Heat); omitted means all of it.
   * Viral has no DoT: it amplifies health damage instead.
   */
  statusProcs?: { type: DamageType; stacks: number; seedFraction?: number; seed?: number }[] | null;
  /** Alternative modes (Thermal Sunder tap/hold), keyed by the mode name. */
  modes?: Record<string, AbilityModeData> | null;
  /** A status that ramps over the cast (Spores' Corrosive), with expected procs per second. */
  statusRamp?: { type: DamageType; procsPerSecond: number; maxStacks: number } | null;
  /** Damage falloff with distance from the cast point (Discharge: 50% at max range); `duration`: the seconds fall off alike. */
  distanceFalloff?: { start: number; end: number; reduction: number; duration?: boolean } | null;
  /** Hits one cast lands on one target (Aquablades 3, Shuriken 5); of a per-second ability, the copies ticking at once (3 spores). */
  hits?: number;
  /** Share of the first hit that each further hit (each further second of a per-second ability) deals on top (Blaze Artillery 1, Spores 0.2). */
  hitGrowth?: number;
  /** The hits seek targets one by one, so more targets share them instead of each taking all (Shuriken, Null Star). */
  hitsShared?: boolean;
  /** Damage is multiplied by the enemy's level (Grasp of Lohk). */
  perEnemyLevel?: boolean;
  /** Damage is multiplied by 1 + Nidus's Mutation stacks (Virulence). */
  perMutation?: boolean;
  /** Seconds before a target with no other enemy near takes damage (Discharge). */
  loneDelaySeconds?: number;
  /** The damage is what the cast drains: no more than the target's shields, or its armour once they are gone (Polarize). */
  drainsDefenses?: boolean;
  /** What the numbers count or leave out, shown with every cast. */
  note?: string;
}

export interface IncarnonOption {
  tier: string;
  name: string;
  /** The perk's icon file on the wiki, served through /card/. */
  image?: string;
  /** Effects the parser could map; perks that are mechanics keep their text only. */
  effects: {
    target: string;
    element?: DamageType;
    faction?: Faction;
    op: string;
    value: number;
    raw: string;
    flat?: boolean;
    condition?: string;
    base?: boolean;
    form?: 'incarnon' | 'normal';
    critChanceBelow?: number;
    statusTypesBelow?: number;
  }[];
  /** Perk text as the wiki writes it, for display. */
  text: string[];
}

/** Set Mod bonus: either scales the set's own mods, or is an effect per pieces equipped. */
export interface SetBonus {
  set: string;
  kind: 'amplify' | 'table';
  /** amplify: pieces equipped -> mod name, `target:<effect target>` or "*" -> percentage bonus. */
  amplify?: Record<string, Record<string, number>>;
  /** table: pieces equipped -> value (fraction). */
  table?: Record<string, number>;
  description: string;
}

export interface Snapshot {
  version: number;
  generatedAt: string;
  gameVersion: string;
  weapons: Record<string, WeaponData>;
  mods: Record<string, ModData>;
  arcanes: Record<string, ArcaneData>;
  warframes: Record<string, WarframeData>;
  /** Ability numbers used by the buff registry (Roar, Eclipse, elemental augments...). */
  abilities: Record<string, AbilityData>;
  /**
   * Riven base values per weapon class (`rifle`, `shotgun`, `pistol`, `archgun`, `melee`),
   * keyed by attribute label as the wiki writes it ("Critical Chance", "Damage vs. Grineer").
   * Percentages are already fractions; multipliers and flat values are as written.
   */
  rivenStats: Record<string, Record<string, number>>;
  /** Incarnon evolution trees by weapon name. */
  incarnons: Record<string, IncarnonOption[]>;
  /** Damage-dealing abilities, keyed by ability name. Optional: older snapshots lack it. */
  damageAbilities?: Record<string, DamageAbilityData>;
  /** Set Mod bonuses, keyed by set name. */
  setBonuses: Record<string, SetBonus>;
  /**
   * Primary Compression per weapon attack (wiki table: radius, how well the arcane reads it, and
   * whether its bonus multiplies or adds to other damage bonuses). Optional: older snapshots lack it.
   */
  compression?: Record<string, CompressionEntry[]>;
  /** Guaranteed damage procs per weapon attack (wiki ForcedProcs); `''` is the default profile. tools/fetch-forced-procs.ts */
  forcedProcs?: Record<string, Record<string, DamageType[]>>;
  /** Sniper rifles: zoom levels with their scoped buff, and the Shot Combo minimum (wiki table). */
  snipers?: Record<string, SniperData>;
  /** Modular weapon parts (zaws, kitguns, amps). Optional: older snapshots lack it. */
  modular?: ModularSource;
  enemies: Record<string, EnemyData>;
  /** damage type -> health class -> percentage points */
  modifiers: ModifierTable;
  /** Pool type -> category, so enemies can reference types without repeating them. */
  healthTypes: Record<string, 'health' | 'armor' | 'shield' | 'object'>;
}

export interface CompressionEntry {
  attack: string;
  /** Share of the radius loss the arcane actually credits (1 = as intended). */
  effectiveness: number;
  /** How the bonus combines with other damage bonuses. */
  stacking: 'multiplies' | 'adds';
  /** Base explosion radius in metres. */
  radius: number;
}

export interface SniperData {
  /** Hits needed for the first combo step; the multiplier grows every 3x more hits. */
  minimumCombo: number;
  /** Zoom levels in the game's order, each with its scoped buff. */
  zooms: { zoom: number; text: string; effects: Effect[] }[];
}
