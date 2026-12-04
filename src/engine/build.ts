/**
 * Resolves a build (weapon + mods + conditions) into modded weapon stats.
 *
 * Order of operations follows the arsenal formula documented at
 * wiki.warframe.com/w/Damage/Calculation:
 *
 *   total = base × [1 + elemental bonuses + Σ physical share × physical bonus]
 *                 × (1 + damage bonuses)
 *                 × multishot
 *
 * which, per damage type, means:
 *   physical type  = base_type × (1 + physicalBonus) × (1 + damageBonus)
 *   element        = (innate + base_total × elementBonus) × (1 + damageBonus)
 *
 * Elemental mods are combined into secondary elements in mod-slot order, exactly
 * like the game: Heat + Cold = Blast, Toxin + Electricity = Corrosive, ...
 */
import {
  BASE_ELEMENTS,
  DAMAGE_TYPES,
  ELEMENT_COMBINATIONS,
  PHYSICAL_TYPES,
  type BaseElement,
  type DamageType,
  type Effect,
  type ModData,
  type Snapshot,
  type WeaponData,
  type WeaponMode,
  type WeaponStats,
} from '../types.ts';
import { augmentFits, byExactName, findWarframe, normalizeName } from '../data.ts';
import { abilityStrengthFromMods, buffById, buffEffects } from './buffs.ts';
import { shardEffects, type ShardSpec } from './shards.ts';
import { rivenEffects, type RivenSpec } from './riven.ts';
import { arcaneEffectsAt, arcaneScopeMiss, energyDepletedUptime, enervateCritChance, enervateHitsPerShot, isDualPistols, reloadConditionUptime, RESIDUAL_ARCANE_ELEMENT, type ResidualElement } from './arcanes.ts';
import { ammoCost, incarnonAmmoEffects, modAmmoEffects, weaponAmmoEffects, type AmmoBuff } from './ammo.ts';
import { COMBO, NEXT_SHOT, necrophagicVigor, shellReload, spoolSeconds, weaponTraitEffects } from './traits.ts';
import { arcaneProcRates, procRates, sustainedPulls } from './dot.ts';
import { hitProfile } from './hit.ts';
import { InputError } from '../errors.ts';
import { overloadMultiplies } from './overload.ts';
import { EXALTED, exaltedDefaultMode, exaltedSetup, type ChromaticElement } from './exalted.ts';
import { lookup } from '../lookup.ts';

export interface BuildMod {
  name: string;
  /** Mod rank, 0..maxRank. Defaults to max. */
  rank?: number;
}

export type HitZone = 'head' | 'body';
export type StackMode = 'custom' | 'none' | 'max';

/** Head or body, from either spelling of the option. */
export const hitZoneOf = (build: Pick<Build, 'hit' | 'headshot'>): HitZone =>
  build.hit ?? (build.headshot ? 'head' : 'body');

/** Lowest modded fire rate (wiki: Fire Rate): one shot every 20 seconds. */
const MIN_FIRE_RATE = 0.05;
/** Conditions that only a weak-point or headshot hit can trigger. */
const WEAK_POINT_CONDITION = /weakpoint|weak_point|headshot/i;
/** Conditions that describe how the player plays: "max" stacks never assume them, the switch decides. */
const PLAYED_CONDITIONS = ['aiming', 'surgeShot', 'sliding', 'airborne', 'sprinting', 'throwing'];

/** The throw a glaive fires with the "throwing" switch on: the charged one on a heavy attack. */
export function throwModeOf(weapon: WeaponData, heavyAttack: boolean): string | undefined {
  const throws = weapon.modes.filter((mode) => mode.trigger === 'Thrown').map((mode) => mode.name);
  return heavyAttack ? throws.find((name) => /charged/i.test(name)) ?? throws[0] : throws.find((name) => !/charged/i.test(name)) ?? throws[0];
}

export const COMPRESSION_NOT_AIMING = 'Primary Compression does nothing while not aiming: tick "aiming" (CLI: --stacks aiming=1)';

/** True when the build carries Primary Compression but does not aim, so the arcane is dead. */
export function needsAiming(build: Partial<Build>): boolean {
  const aiming = build.stackMode !== 'none' && Boolean(build.conditions?.aiming);
  return !aiming && (build.arcanes ?? []).some((entry) => (typeof entry === 'string' ? entry : entry.name) === 'Primary Compression');
}

/** Buff/condition toggles: `{ onKill: 5 }` means the on-kill effect has 5 stacks. */
export type Conditions = Record<string, number | boolean>;

export interface Build {
  weapon: string;
  mods: (string | BuildMod)[];
  /** Weapon arcanes (Primary Merciless, Melee Exposure...). */
  arcanes?: (string | BuildMod)[];
  /** Active Warframe buffs by registry id (roar, eclipse, toxic-lash...). */
  buffs?: string[];
  /** Caster's Ability Strength as a percentage (100 = unmodded). */
  abilityStrength?: number;
  /** Caster's Warframe mods; Ability Strength is derived from them when given. */
  frameMods?: (string | BuildMod)[];
  /** Caster's Warframe arcanes (Arcane Avenger, Molt Augmented...). */
  warframeArcanes?: (string | BuildMod)[];
  /** Caster's Warframe name, used to validate which buffs it can actually bring. */
  frame?: string;
  /**
   * Kuva/Tenet/Coda bonus element: the element and its share of base damage (25-60%). It is
   * innate damage, so it joins the elemental combination after every mod (wiki: innate elements
   * are last in the hierarchy). Left out on such a weapon: 60% Heat (see `weaponElementBonus`);
   * a value of 0 means none.
   */
  elementBonus?: { type: DamageType; value: number };
  /** Round each damage type to 1/32 of the modded base damage and the base crit multiplier to 32/4095 steps, as the game does. Default true. */
  quantize?: boolean;
  /** Riven mod stats for this weapon. */
  riven?: RivenSpec;
  /** The riven's position among the mods (0 = first slot), which decides where its elements pair; default after them. */
  rivenSlot?: number;
  /** Status debuffs on the target, in DotContext terms (viralStacks, corrosiveStacks). */
  debuffs?: {
    viralStacks?: number; corrosiveStacks?: number; armorStrip?: number;
    armorStripFlat?: number; armorStripBaseFlat?: number;
  };
  /**
   * Distance to the centre of the blast, in metres, for AoE weapons. The arsenal stat
   * block counts the radial hit at its centre, so this replaces that portion with the
   * falloff-reduced one.
   */
  aoeDistance?: number;
  /** Melee combo counter (hits), which drives the combo multiplier. */
  comboHits?: number;
  /** True when the attack is a heavy attack (the combo multiplier applies to damage). */
  heavyAttack?: boolean;
  /** Element of the Residual zone the Theorem arcanes draw on (default Toxin). */
  residualElement?: ResidualElement;
  /** The frame's augment mods (Chromatic Blade, Rubble Heap...); they change its exalted weapon. */
  augments?: BuildMod[];
  /** Element Chromatic Blade turns Exalted Blade's physical damage into (Excalibur's emissive colour; default Heat). */
  chromaticElement?: ChromaticElement;
  /**
   * Chosen Incarnon evolutions, as `"EVO2:Final Fusillade"`, `"evo4:1"` or just the
   * option name. Tiers that are not listed stay unselected.
   */
  incarnon?: string[];
  /** Which fire mode to use; defaults to the arsenal mode. */
  mode?: string;
  /** Active conditions for conditional mods. */
  conditions?: Conditions;
  /** Assume weak-point (headshot) hits. Same as `hit: 'head'`. */
  headshot?: boolean;
  /** Where the shots land: `head` (weak point, headshot, head crits) or `body` (default). */
  hit?: HitZone;
  /**
   * How conditional effects (on kill, on weak point hit, while aiming...) are counted:
   *   custom  `conditions` decides, condition by condition (default)
   *   none    every conditional effect is off
   *   max     every conditional effect is on at its cap; weak-point ones only on head hits
   */
  stackMode?: StackMode;
  /** Stacks per source (mod, arcane or buff name), over the mode: 0 turns that source's conditions off. */
  sourceStacks?: Record<string, number>;
  /** Archon Shards on the Warframe (up to 5). */
  shards?: ShardSpec[];
  /** Status types other sources keep on the target, added to the build's own for per-status-type bonuses. */
  extraStatusTypes?: number;
  /** Sniper rifles: zoom level while scoped (1 = first step, 0 = unscoped) and its buff. */
  zoom?: number;
  /** Sniper rifles: the Shot Combo Counter (hits in a row while scoped). */
  sniperCombo?: number;
}

export interface ResolvedDamage {
  /** Damage per projectile/pellet, per type, after elemental combination. */
  perProjectile: Partial<Record<DamageType, number>>;
  /** Total damage per projectile (sum of the above). */
  projectileTotal: number;
}

export interface ResolvedBuild {
  weapon: WeaponData;
  mode: WeaponMode | null;
  /** True when these stats come from the Incarnon form. */
  incarnonFormActive: boolean;
  /** Blast-centre distance used for AoE falloff, if any. */
  aoeDistance: number | null;
  damage: ResolvedDamage;
  critChance: number;
  critMultiplier: number;
  statusChance: number;
  multishot: number;
  fireRate: number;
  reloadTime: number;
  magazineSize: number;
  /** Damage of a full trigger pull (all projectiles), before crit and faction. */
  shotDamage: number;
  /** Average damage per trigger pull including crit expectation. */
  averageShotDamage: number;
  /** Sustained DPS across reloads. */
  sustainedDps: number;
  /** Burst DPS (no reload). */
  burstDps: number;
  /** Faction damage multipliers by faction key, plus `all` for Roar-style bonuses. */
  factionBonus: Record<string, number>;
  /** Active buffs, for display. */
  activeBuffs: string[];
  /** Riven stat lines as rolled, for display. */
  rivenLines: string[];
  /** The weapon's traits in effect (traits.ts) and its guaranteed procs, for display. */
  traitLines: string[];
  /** Multiplier on headshot damage from multiplicative sources (Cernos Prime), 1 when none. */
  headshotFactor: number;
  /** Seconds a magazine loses to spool-up (traits.ts), 0 for weapons without one. */
  spoolSeconds: number;
  /** Seconds into its magazine cycle the trigger is when the fight starts (a later kill of a run; 0: a fresh magazine). */
  startPhase?: number;
  /** Unmodded split of a shell-by-shell reload (traits.ts), null for magazine reloads. */
  shellReload: { delay: number; perShell: number } | null;
  /** Chosen Incarnon evolutions, for display. */
  incarnonLines: string[];
  /** Melee combo multiplier in effect (1 when no combo). */
  comboMultiplier: number;
  /** Flat punch-through in metres. */
  punchThrough: number;
  /** Per-shot crit spread, useful for shotguns where the average hides a wide range. */
  critVariance: { pellets: number; expectedCrits: number; atLeastOneCrit: number };
  /** Hit location and its bonuses; hit.ts turns them into a multiplier for a given enemy. */
  hitZone: HitZone;
  /** Σ "weak point damage" (Primary Acuity), added to the weak-point multiplier at 1.5x on heads. */
  weakPointDamageBonus: number;
  /** Σ "headshot multiplier" (Deadhead, Meticulous Aim), multiplying the weak-point multiplier. */
  headshotMultiplierBonus: number;
  /** Σ "bodyshot damage" (Meticulous Aim -45%), on body hits only. */
  bodyshotMultiplierBonus: number;
  /** Crit chance added on weak points: base crit x Σ "weak point critical chance". */
  weakPointCritChance: number;
  /** A replacement weak-point multiplier (Sonar), 0 when none. */
  weakPointOverride: number;
  /** Total Status Damage bonus (multiplies DoT ticks). */
  statusDamageBonus: number;
  /** Total Status Duration bonus (Continuous Misery): stretches status timers. */
  statusDurationBonus: number;
  /** Status types counted for per-status-type bonuses, and whether any such bonus was active. */
  statusTypes: number;
  usesStatusTypes: boolean;
  /** Sniper Shot Combo multiplier in effect (1 when none). */
  sniperComboMultiplier: number;
  /** Extra damage of Toxin status ticks only (Emerald Archon Shard). */
  toxinStatusDamageBonus: number;
  /** Corrosion stacks allowed above the usual 10 (Emerald Archon Shard). */
  corrosiveCapBonus: number;
  /**
   * Seed of a status tick from this weapon (wiki: Damage/Calculation, Damage Over Time): the
   * hit's modded base damage, all types, before physical and elemental mods and quantization.
   */
  dotSeed: number;
  /** Kuva/Tenet/Coda bonus element in effect (the player's pick or the 60% default), null when none. */
  elementBonus: { type: DamageType; value: number } | null;
  /** Primary Debilitate's chance to add a base status on 10+ combined stacks, 0 when none. */
  debilitateChance: number;
  /** Secondary Encumber's chance for a second random status, 0 when none. */
  encumberChance: number;
  /** Secondary Cryogenic's Cold stacks per Puncture proc, 0 when none. */
  cryogenicStacks: number;
  /** Archon Continuity on an exalted weapon's frame: a Corrosive proc per Toxin proc. */
  archonContinuity: boolean;
  /** Archon Vitality on an exalted weapon's frame: a second Heat proc per Heat proc. */
  archonVitality: boolean;
  /** Internal Bleeding / Hemorrhage (Slash), Magnetic Welt (Magnetic): chance of that proc per Impact proc, doubled below 2.5 fire rate (wiki). */
  impactProcs: Partial<Record<DamageType, number>>;
  /** Secondary Irradiate's share of a hit dealt to nearby enemies (on 10 Radiation stacks), 0 when none. */
  irradiateShare: number;
  /** Exodia Force's share of the weapon's damage a status event deals to enemies within 6m (50% chance), 0 when none. */
  exodiaForceShare: number;
  /**
   * Ammo (engine/ammo.ts): the always-on Ammo Efficiency (summed, uncapped), the multiplicative
   * sources (Energized Munitions), the timed buffs, and the ammo per shot from the always-on part.
   * The Incarnon form ignores it all: cost 1, no buffs.
   */
  ammo: { efficiency: number; multipliers: number[]; buffs: AmmoBuff[]; cost: number };
  /** A timed trait buff counted as on (Athodai's Overdrive); `off` is the build without it, for hitEnemy's uptime. */
  timedBuff?: TimedBuff;
  /** The weapon's stats this build starts from (mode, Incarnon form, bonus element and AoE falloff applied). */
  baseStats: WeaponStats;
  /** Every summed bonus by target ("baseDamage", "critChance", "element:viral"...), for the GPU search's mod vectors. */
  bonusTotals: Record<string, number>;
  /** Chance a critical hit gains one more tier (Vigilante Set: 5% per piece), 0 when none. */
  critTierBonus: number;
  /** Extra damage on non-critical hits (Cull the Weak: +2.4), 0 when none. */
  nonCritBonus: number;
  /** Multiplier on damage to Overguard (Secondary Fortifier: x8), 1 when none. */
  overguardDamageMultiplier: number;
  /** Flat damage per status proc, of the proc's own type (Cascadia Empowered: 750), 0 when none. */
  procDamage: number;
  /**
   * Elemental bonus per base element (e.g. Heat 0.9 for Hellfire). The DoT layer needs it
   * to separate the seed from the elemental multiplier, which is what the wiki's worked
   * examples do: (seed + 1) × C × (1 + element bonus).
   */
  elementBonuses: Partial<Record<BaseElement, number>>;
  /** Status effects forced by mods (Hunter Munitions and friends). */
  forcedProcs: { type: DamageType; chance: number; requiresCrit: boolean }[];
  /** Ability Strength used for buffs (from frame mods when provided). */
  abilityStrength: number;
  /** Status debuffs kept up on the target (viral/corrosive stacks). */
  debuffs: {
    viralStacks?: number; corrosiveStacks?: number; armorStrip?: number;
    armorStripFlat?: number; armorStripBaseFlat?: number;
  };
  /** Elemental bonuses as they were combined, for display. */
  elements: { type: DamageType; share: number }[];
  /** Mods whose effects are not fully understood, so the result is a lower bound. */
  unsupportedMods: string[];
  /** Conditional effects that were not active and therefore ignored. */
  inactiveConditions: string[];
  /**
   * Every source in the build with conditional effects, its stack cap (DE's "Stacks up to Nx",
   * 1 when it does not stack) and the stacks counted now: what a stack picker needs.
   */
  conditionalSources: { name: string; kind: string; cap: number; stacks: number; conditions: string[] }[];
  /** Non-fatal problems (mod does not fit, incompatible pair, rank out of range). */
  warnings: string[];
}

/**
 * How many stacks of a conditional effect are active.
 *
 * A compound condition such as "onWeakPointKill+aiming" gates on *both* parts, but only
 * the stackable one carries a count: aiming is a boolean (1), onWeakPointKill can be 3.
 * Taking the minimum would silently cap the stacks at 1.
 */
export interface StackContext {
  mode: StackMode;
  /** Stacks the player set for this effect's source, if any. */
  override?: number;
  hit: HitZone;
}

function conditionStacks(effect: Effect, conditions: Conditions, context: StackContext = { mode: 'custom', hit: 'body' }): number {
  let stacks = 1;
  // An effect whose text gives no "Stacks up to Nx" does not stack: it refreshes. DE's export
  // states a cap for every effect that has one (checked by tools/public-export.ts), so a missing
  // cap means 1, not "as many as the condition counter says".
  const cap = effect.maxStacks ?? 1;
  // Condition Overload has no condition of its own: it scales with the statuses on the
  // target, so it must reach the perStatusType step below instead of returning early.
  if (effect.condition) {
    if (context.override !== undefined) {
      stacks = context.override;
    } else if (context.mode === 'none') {
      stacks = 0;
    } else if (context.mode === 'max') {
      // Aiming is how the player plays, not a stack to max out: like head hits, it needs the switch.
      // So are Secondary Surge's single empowered shot after a cast, sliding and being airborne.
      const parts = effect.condition.split('+');
      const playedOff = PLAYED_CONDITIONS.some((played) => parts.includes(played) && !conditions[played]);
      stacks = (WEAK_POINT_CONDITION.test(effect.condition) && context.hit !== 'head') || playedOff ? 0 : cap;
      if (parts.includes('surgeShot') && typeof conditions.surgeShot === 'number') stacks = Math.min(stacks, conditions.surgeShot);
    } else {
      for (const part of effect.condition.split('+')) {
        // A ramping buff the player picked counts as fully built unless they say otherwise.
        const raw = part === 'buffRamp' ? (conditions[part] ?? 1) : conditions[part];
        if (!raw) return 0; // undefined, false or 0 -> effect inactive
        if (typeof raw === 'number' && raw > stacks) stacks = raw;
        // Secondary Surge counts Energy: a plain "on" means a fully charged shot.
        if (raw === true && part === 'surgeShot') stacks = cap;
      }
    }
    if (stacks <= 0) return 0;
  }
  stacks = Math.min(stacks, cap);
  if (effect.perStatusType) stacks *= Math.max(1, Number(conditions.statusTypes ?? 1));
  return Number.isFinite(stacks) ? stacks : 1;
}

/**
 * The frame's maximum Health: its rank 30 Health plus the "+N% Health" of equipped frame mods
 * (Vitality and its variants add to the base). 300 with no frame.
 * shortcut: percent mods only, no flat Health, Health Conversion or arcanes.
 */
export function maxHealth(snapshot: Snapshot, build: Pick<Build, 'frame' | 'frameMods'>): number {
  const base = (build.frame && findWarframe(snapshot, build.frame).item?.health) || 300;
  let percent = 0;
  for (const entry of build.frameMods ?? []) {
    const mod = byExactName(snapshot.mods, typeof entry === 'string' ? entry : entry.name);
    if (!mod) continue;
    const rank = Math.min(mod.maxRank, typeof entry === 'string' ? mod.maxRank : (entry.rank ?? mod.maxRank));
    percent += Number(/^\+(\d+(?:\.\d+)?)% Health$/.exec(mod.levels?.[rank] ?? '')?.[1] ?? 0) / 100;
  }
  return base * (1 + percent);
}

/**
 * Scales an effect value from max rank down to the equipped rank.
 * Mods have `maxRank + 1` steps of equal size, so rank 0 is already 1/(maxRank+1)
 * of the max value: Serration R0 is +15%, R9 is +150%, R10 is +165%.
 */
function rankScale(mod: ModData, rank: number | undefined): number {
  if (rank === undefined || mod.maxRank <= 0) return 1;
  return Math.max(0, Math.min(1, (rank + 1) / (mod.maxRank + 1)));
}

function effectValue(effect: Effect, mod: ModData, rank: number | undefined): number {
  return effect.value * rankScale(mod, rank);
}

export type TimedBuff = NonNullable<Effect['timed']> & { name: string; off?: ResolvedBuild };

interface Collected {
  byTarget: Map<string, number>;
  elementBonuses: { element: BaseElement; amount: number }[];
  faction: Map<string, number>;
  elementMultipliers: Map<DamageType, number>;
  forcedProcs: { type: DamageType; chance: number; requiresCrit: boolean }[];
  ammoBuffs: AmmoBuff[];
  ammoMultipliers: number[];
  timed: TimedBuff | null;
  conversions: { from: BaseElement; to: DamageType; share: number }[];
  /** Incarnon "Increase Base X" bonuses, and bonuses gated on the build's own crit chance. */
  baseAdds: { target: string; value: number; base: boolean; critChanceBelow?: number; label: string }[];
  inactive: string[];
  unsupported: string[];
  warnings: string[];
}

/**
 * The AoE explosion the arsenal block adds to the direct hit (Kuva Zarr: 50 impact + 673 blast),
 * or null when the block is the direct hit alone (an alt-fire explosion, shotgun falloff).
 */
function summedRadial(weapon: WeaponData): WeaponMode | null {
  const [direct, ...rest] = weapon.modes;
  const radial = rest.find((candidate) => candidate.trigger === 'AoE' && candidate.falloff);
  if (!direct || !radial || direct.trigger === 'AoE') return null;
  const total = DAMAGE_TYPES.reduce((sum, type) => sum + (lookup(weapon.stats, type) ?? 0), 0);
  return DAMAGE_TYPES.every((type) => Math.abs((lookup(weapon.stats, type) ?? 0) - (lookup(direct.stats, type) ?? 0) - (lookup(radial.stats, type) ?? 0)) <= 0.01 * total + 0.01)
    ? radial
    : null;
}

/** Damage multiplier at `distance` metres from the blast centre (wiki: Damage Falloff). */
export function falloffFactor(falloff: { start: number; end: number; reduction: number }, distance: number): number {
  if (distance <= falloff.start) return 1;
  if (distance >= falloff.end) return Math.max(0, 1 - falloff.reduction);
  return 1 - falloff.reduction * ((distance - falloff.start) / (falloff.end - falloff.start));
}

/** Reads a weapon mode's stats, falling back to the arsenal block. */
/** Arcane slot types each weapon category accepts. Arch-guns take a Primary and a Secondary arcane. */
/** Elements a Kuva, Tenet or Coda weapon can carry, switchable with an Elemental Vice (wiki: Coda Weapons). */
export const BONUS_ELEMENTS = ['impact', 'heat', 'cold', 'electricity', 'toxin', 'magnetic', 'radiation'] as const;
/** What the model assumes when the player did not pick one: the in-game maximum, 60%. */
export const DEFAULT_ELEMENT_BONUS = { type: 'heat' as DamageType, value: 0.6 };

/** Kuva, Tenet and Coda weapons roll a bonus element of 25-60% of base damage. */
export const hasBonusElement = (weapon: WeaponData): boolean => /^(Kuva|Tenet|Coda|Dual Coda) /.test(weapon.name);

/**
 * The bonus element a build fires with: the player's pick, else the default on weapons that carry
 * one. Only what the game allows counts: a Kuva/Tenet/Coda weapon, one of its elements, at most 60%.
 */
export function weaponElementBonus(weapon: WeaponData, requested: Build['elementBonus']): { type: DamageType; value: number } | null {
  if (!hasBonusElement(weapon)) return null;
  if (!requested) return DEFAULT_ELEMENT_BONUS;
  if (!(requested.value > 0) || !(BONUS_ELEMENTS as readonly string[]).includes(requested.type)) return null;
  return { type: requested.type, value: Math.min(0.6, requested.value) };
}

export const ARCANE_SLOTS: Record<string, string[]> = {
  primary: ['primary', 'bow', 'shotgun'],
  secondary: ['secondary'],
  melee: ['melee'],
  archgun: ['primary', 'secondary'],
  archmelee: ['melee'],
  amp: ['amp', 'operator'],
};

/** Arcane slots of a weapon: zaws and kitguns add a slot of their own (wiki: Arcane Enhancement). */
export function arcaneSlotsOf(weapon: WeaponData): string[] {
  // Exalted weapons take no arcanes (wiki: Exalted Weapon), except Regulators.
  if (weapon.exalted && !lookup(EXALTED, weapon.exalted.family)?.arcanes) return [];
  // The Arquebex is an Archgun without Arcane Enhancement slots (wiki: Arquebex).
  if (weapon.name === 'Arquebex') return [];
  const own = ARCANE_SLOTS[weapon.category] ?? [];
  const kind = weapon.modular?.kind;
  return kind === 'zaw' ? [...own, 'zaw'] : kind?.startsWith('kitgun') ? [...own, 'kitgun'] : own;
}

/**
 * The slot group an arcane fills on this weapon and how many arcanes that group holds: arch-guns
 * hold one Primary and one Secondary arcane, zaws and kitguns one in a slot of their own, amps
 * two amp arcanes and the Operator two of their own (wiki: Arcane Enhancement).
 */
export function arcaneGroupOf(weapon: WeaponData, slot: string): { group: string; size: number } {
  const group = weapon.category === 'archgun' ? (slot === 'secondary' ? 'secondary' : 'primary')
    : slot === 'zaw' || slot === 'kitgun' ? 'modular' : slot === 'amp' || slot === 'operator' ? slot : 'weapon';
  return { group, size: group === 'amp' || group === 'operator' ? 2 : 1 };
}

export function statsForMode(weapon: WeaponData, modeName?: string): { stats: WeaponData['stats']; mode: WeaponMode | null } {
  if (modeName) {
    const wanted = normalizeName(modeName);
    const mode = weapon.modes.find((m) => normalizeName(m.name) === wanted) ?? weapon.modes.find((m) => normalizeName(m.name).includes(wanted));
    if (mode) return { stats: mode.stats, mode };
  }
  return { stats: weapon.stats, mode: null };
}

/** Where an Incarnon "Increase Base X" bonus lands in the weapon's stats. */
/**
 * The base critical multiplier, plus effects that add to the base (Incarnon), is stored as a 12-bit
 * code over 0..32 before mods multiply it (wiki: Critical Hit): 2.2 becomes 2.2037.
 */
export const quantizeCritBase = (x: number): number =>
  Math.fround((Math.floor((Math.min(32, Math.max(0, x)) * 4095) / 32 + 0.5) * 32) / 4095);

const BASE_STAT: Record<string, keyof WeaponStats> = {
  critChance: 'critChance', statusChance: 'statusChance', critDamage: 'critMultiplier',
  multishot: 'multishot', magazine: 'magazineSize', fireRate: 'fireRate',
};

/**
 * The Incarnon form is on when the player switches it on ("form") or picks the weapon's Incarnon
 * fire mode. Evolutions alone do not transform the weapon: in game they also work untransformed.
 */
export function incarnonFormOn(weapon: WeaponData, build: Pick<Build, 'incarnon' | 'mode'>): boolean {
  if (!weapon.incarnonForm) return false;
  if ((build.incarnon ?? []).some((choice) => normalizeName(choice) === 'form')) return true;
  return /incarnon/i.test(statsForMode(weapon, build.mode).mode?.name ?? '');
}

/** Status types this build itself puts on a target: the types it procs, forced procs included. */
function ownStatusTypes(resolved: ResolvedBuild): number {
  const types = new Set(resolved.statusChance > 0
    ? Object.entries(resolved.damage.perProjectile).filter(([type, amount]) => amount > 0 && type !== 'true').map(([type]) => type)
    : []);
  for (const proc of resolved.forcedProcs ?? []) types.add(proc.type);
  // Arcane procs (Debilitate, Encumber, Cryogenic) count once they are up more often than not.
  const durationScale = 1 + Math.max(-0.9, resolved.statusDurationBonus ?? 0);
  for (const [type, extra] of Object.entries(arcaneExtraProcs(resolved))) {
    if (1 - Math.exp(-(extra ?? 0) * 6 * durationScale) >= 0.5) types.add(type);
  }
  return types.size;
}

/** Procs per second arcanes add to the build's own (dot.ts arcaneProcRates). */
function arcaneExtraProcs(resolved: ResolvedBuild): Partial<Record<DamageType, number>> {
  // Crit-only forced procs land at the crit chance of where the shots hit (head: weak-point bonus).
  const pulls = sustainedPulls(resolved);
  const rates = procRates(resolved, pulls, hitProfile(resolved, null).critChance);
  return arcaneProcRates(resolved, pulls, (type) => rates(type).natural + rates(type).forced);
}

/**
 * Resolves a build. "Per status type" bonuses (Galvanized Aptitude, Condition Overload) count
 * the status types on the target: unless the caller gives that total (`conditions.statusTypes`),
 * it is the build's own types plus `extraStatusTypes` from other sources, so every build in a
 * search is valued with its own elements. A second pass runs only when such a bonus is active.
 */
export function resolveBuild(snapshot: Snapshot, build: Build): ResolvedBuild {
  const resolved = resolveGated(snapshot, build);
  const timed = resolved.timedBuff;
  if (!timed) return resolved;
  // shortcut: turning the source off drops all its conditional effects; fine while a timed trait is its weapon's only one.
  const off = resolveGated(snapshot, { ...build, sourceStacks: { ...(build.sourceStacks ?? {}), [timed.name]: 0 } });
  return { ...withoutPistoleer(resolved, timed.name), timedBuff: { ...timed, off: withoutPistoleer(off, timed.name) } };
}

/**
 * Overdrive takes precedence over Arcane Pistoleer (wiki: Athodai): every weak-point kill starts
 * Overdrive or lands while it runs, so Pistoleer never triggers.
 */
function withoutPistoleer(resolved: ResolvedBuild, weapon: string): ResolvedBuild {
  const buffs = resolved.ammo.buffs.filter((buff) => buff.name !== 'Arcane Pistoleer');
  if (buffs.length === resolved.ammo.buffs.length) return resolved;
  return { ...resolved, ammo: { ...resolved.ammo, buffs }, warnings: [...resolved.warnings, `Arcane Pistoleer: never triggers, ${weapon}'s Overdrive takes precedence`] };
}

function resolveGated(snapshot: Snapshot, build: Build): ResolvedBuild {
  const first = resolveCounted(snapshot, build);
  // "On Heat Status Effect" (Cascadia Flare, Primary Blight...) needs that status from this
  // weapon, so a search does not credit it to builds that never proc it. A stack count the
  // player sets for the source is kept: the wiki says other weapons and abilities feed it too.
  const procs = (type: string | undefined): boolean => (type
    ? (first.statusChance > 0 && (first.damage.perProjectile[type as DamageType] ?? 0) > 0) || first.forcedProcs.some((proc) => proc.type === type)
      || (arcaneExtraProcs(first)[type as DamageType] ?? 0) > 0
    : ownStatusTypes(first) > 0);
  // Why a source can never trigger on this build, or null when it can (#112).
  const never = (condition: string): string | null => {
    if (condition === 'on_critical_hit') return hitProfile(first, null).critChance > 0 ? null : 'this build never crits';
    const match = /^on_(?:(\w+)_)?status_effect$/.exec(condition);
    return match !== null && !procs(match[1]) ? `this build never procs ${lookup(match, 1) ?? 'a status'}` : null;
  };
  const idle = new Map(first.conditionalSources.filter((source) => source.stacks > 0 && build.sourceStacks?.[source.name] === undefined)
    .map((source) => [source.name, source.conditions.map(never).find(Boolean)] as const)
    .filter((entry): entry is readonly [string, string] => Boolean(entry[1])));
  if (!idle.size) return first;
  const sourceStacks = { ...(build.sourceStacks ?? {}), ...Object.fromEntries([...idle.keys()].map((name) => [name, 0])) };
  const gated = resolveCounted(snapshot, { ...build, sourceStacks });
  const inactiveConditions = gated.inactiveConditions.map((line) => {
    const reason = idle.get(line.slice(0, line.indexOf(': ')));
    return reason ? `${line} (${reason})` : line;
  });
  return { ...gated, inactiveConditions };
}

function resolveCounted(snapshot: Snapshot, build: Build): ResolvedBuild {
  if (build.conditions?.statusTypes !== undefined) return resolveOnce(snapshot, build);
  const extra = Math.max(0, Number(build.extraStatusTypes ?? 0));
  const withCount = (count: number): Build => ({ ...build, conditions: { ...(build.conditions ?? {}), statusTypes: Math.max(1, count) } });
  const first = resolveOnce(snapshot, withCount(1 + extra));
  if (!first.usesStatusTypes) return first;
  const total = ownStatusTypes(first) + extra;
  return total === first.statusTypes ? first : resolveOnce(snapshot, withCount(total));
}

function resolveOnce(snapshot: Snapshot, build: Build): ResolvedBuild {
  const weapon = lookup(snapshot.weapons, build.weapon);
  if (!weapon) throw new InputError(`unknown weapon: ${build.weapon}`, 'unknown_weapon');

  // The game equips one copy of a mod, so a repeated name is a bad request and not a build
  // with double Serration. Compare on the resolved name so "serration" and an under-ranked
  // copy of the same mod collide too.
  const named = new Set<string>();
  for (const entry of build.mods ?? []) {
    const wanted = String(typeof entry === 'string' ? entry : entry.name ?? '').trim();
    if (!wanted) continue;
    const mod = byExactName(snapshot.mods, wanted);
    const key = mod?.name ?? normalizeName(wanted);
    const label = mod?.name ?? wanted;
    if (named.has(key)) {
      throw new InputError(`duplicate mod: ${label} (a build can only carry one copy of a mod)`, 'duplicate_mod');
    }
    named.add(key);
  }

  let aoeWarning: string | null = null;
  // The "throwing" switch fires the glaive's throw unless the build names an attack itself.
  const throwing = Boolean(build.conditions?.throwing);
  const throwMode = throwing && !build.mode ? throwModeOf(weapon, Boolean(build.heavyAttack)) : undefined;
  const resolvedMode = statsForMode(weapon, build.mode ?? throwMode ?? exaltedDefaultMode(weapon, [...(build.frameMods ?? []), ...(build.augments ?? [])]));
  const conditions = build.conditions ?? {};
  let stats = resolvedMode.stats;
  const mode = resolvedMode.mode;
  // The Incarnon form replaces the weapon's stats outright, and mods apply on top of it, which
  // is what the game does. Applying perks to the base profile was an approximation.
  const incarnonLines: string[] = [];
  const incarnonFormActive = incarnonFormOn(weapon, build);
  const spectralForm = Boolean(incarnonFormActive && weapon.incarnonFormSpectral);
  if (incarnonFormActive && weapon.incarnonForm) {
    stats = { ...weapon.incarnonForm };
    incarnonLines.push('Incarnon form profile');
    if (weapon.incarnonFormSpectral) {
      incarnonLines.push('spectral hits ignore melee damage mods, stance and combo multiplier (wiki)');
    }
    // The form fires a second hit on the same shot ("Incarnon Form AoE", the melee forms'
    // spectral explosion). It is part of the shot at the blast centre; with --aoe-distance it
    // keeps only the falloff-reduced share. Mods apply to both, as in the game.
    for (const extra of weapon.incarnonFormExtra ?? []) {
      const distance = build.aoeDistance ?? 0;
      const factor = extra.falloff ? falloffFactor(extra.falloff, distance) : 1;
      for (const [type, value] of Object.entries(extra.damage)) {
        const key = type.toLowerCase() as DamageType;
        if (!(key in stats) || typeof value !== 'number') continue;
        stats[key] = (lookup(stats, key) ?? 0) + value * factor;
      }
      incarnonLines.push(`${extra.name} included${build.aoeDistance !== undefined ? ` at ${String(build.aoeDistance)} m` : ' at the blast centre'}`);
    }
  }

  // Kuva/Tenet/Coda bonus element: worth 25-60% of base damage, baked in before anything else
  // so it combines like innate damage, and counts as base damage for mods and status seeds.
  let elementBonusWarning: string | null = null;
  const elementBonus = weaponElementBonus(weapon, build.elementBonus);
  const asked = build.elementBonus;
  if (asked && asked.value > 0) {
    if (!hasBonusElement(weapon)) elementBonusWarning = `${weapon.name} is not a Kuva, Tenet or Coda weapon and has no bonus element; ignored`;
    else if (!(BONUS_ELEMENTS as readonly string[]).includes(asked.type)) elementBonusWarning = `${asked.type} is not a bonus element (the game offers ${BONUS_ELEMENTS.join(', ')}); ignored`;
    else if (asked.value > 0.6) elementBonusWarning = `element bonus ${(asked.value * 100).toFixed(0)}% is above the 60% maximum; 60% used`;
    else if (asked.value < 0.25) elementBonusWarning = `element bonus ${(asked.value * 100).toFixed(0)}% is below the 25% minimum`;
  }
  if (elementBonus) {
    const { type, value } = elementBonus;
    const rawTotal = DAMAGE_TYPES.reduce((sum, candidate) => sum + (lookup(stats, candidate) ?? 0), 0);
    stats = { ...stats, [type]: (lookup(stats, type) ?? 0) + rawTotal * value };
  }

  // AoE: the arsenal block counts the radial hit at the blast centre. Swap that portion
  // for the falloff-reduced value at the requested distance.
  const aoeDistance = build.aoeDistance;
  // The Incarnon form carries its own radial second hit with its own falloff; the base
  // weapon's radial mode must not be applied on top of it.
  const incarnonForm = incarnonFormActive;
  const radial = incarnonForm ? null : mode ? (mode.trigger === 'AoE' ? mode : null) : summedRadial(weapon);
  const radialFactor = radial?.falloff && aoeDistance !== undefined && aoeDistance >= 0 ? falloffFactor(radial.falloff, aoeDistance) : 1;
  if (aoeDistance !== undefined && aoeDistance >= 0 && !incarnonForm) {
    if (radial?.falloff) {
      const factor = radialFactor;
      const adjusted: WeaponStats = { ...stats };
      for (const type of DAMAGE_TYPES) {
        const component = lookup(radial.stats, type) ?? 0;
        if (component === 0) continue;
        adjusted[type] = (lookup(stats, type) ?? 0) - component + component * factor;
      }
      stats = adjusted;
    } else {
      aoeWarning = `no AoE falloff data for ${weapon.name}`;
    }
  }

  // Direct-only multipliers (Condition Overload, Galvanized Aptitude) must not scale the
  // radial hit (wiki: "never worked on AoE"). They are linear, so scaling the bonus by the
  // direct share of base damage gives the exact total.
  const baseSum = (block: WeaponStats): number => DAMAGE_TYPES.reduce((sum, type) => sum + (lookup(block, type) ?? 0), 0);
  const radialLeft = radial ? baseSum(radial.stats) * radialFactor : 0;
  const directPart = radial ? Math.max(0, baseSum(resolvedMode.stats) - baseSum(radial.stats)) : 0;
  const directShare = incarnonForm
    ? (weapon.incarnonFormExtra?.length ? weapon.incarnonFormDirectShare ?? 1 : 1)
    : radialLeft > 0 ? directPart / (directPart + radialLeft) : 1;

  // ------------------------------------------------------------ gather effects
  const collected: Collected = {
    byTarget: new Map(),
    elementBonuses: [],
    faction: new Map(),
    elementMultipliers: new Map(),
    forcedProcs: [],
    ammoBuffs: [],
    ammoMultipliers: [],
    timed: null,
    conversions: [],
    baseAdds: [],
    inactive: [],
    unsupported: [],
    warnings: [],
  };

  // Guaranteed procs of the attack fired (wiki ForcedProcs): one per hit, on top of the rolls.
  const procsByAttack = snapshot.forcedProcs?.[weapon.name] ?? {};
  const innateProcs = incarnonFormActive
    ? Object.entries(procsByAttack).filter(([attack]) => /^Incarnon Form( AoE| Radial Attack)?$/.test(attack)).flatMap(([, procs]) => procs)
    : procsByAttack[mode?.name ?? ''] ?? [];
  for (const type of innateProcs) collected.forcedProcs.push({ type, chance: 1, requiresCrit: false });

  // One uniform view of every effect source: mods, weapon arcanes and Warframe buffs.
  // Buff values are already resolved at the caster's Ability Strength, so they have
  // maxRank 0 and never get rank-scaled.
  interface Source {
    name: string;
    maxRank: number;
    rank?: number;
    effects: Effect[];
    partial: boolean;
    incompatible: string[];
    set?: string | null;
    /** Where the bonus comes from: a melee form treats them differently. */
    kind: 'mod' | 'weaponArcane' | 'incarnon' | 'riven' | 'warframeArcane' | 'buff' | 'shard' | 'zoom' | 'weapon';
  }
  const sources: Source[] = [];
  if (aoeWarning) collected.warnings.push(aoeWarning);
  if (throwing && !build.mode && !throwMode) collected.warnings.push(`${weapon.name} has no throw attack; "throwing" ignored`);
  if (elementBonusWarning) collected.warnings.push(elementBonusWarning);
  const equipped: string[] = [];
  const rivenLines: string[] = [];

  // Melee combo multiplier: 1x below 20 hits, then 2x at 20 and +1x every 20 hits, capped at 12x.
  // Per the wiki it does NOT scale normal attacks; it scales heavy attacks and
  // combo-scaling mods (Blood Rush, Weeping Wounds).
  const comboHits = Math.max(0, build.comboHits ?? 0);
  // Venka Prime reaches 13x, Dex Nikana steps every 11 hits up to 11x (traits.ts).
  const combo = COMBO[weapon.name] ?? { hitsPerStep: 20, max: 12 };
  const comboMultiplier = comboHits < combo.hitsPerStep ? 1 : Math.min(combo.max, 2 + Math.floor((comboHits - combo.hitsPerStep) / combo.hitsPerStep));

  const resolveMod = (wanted: string) => byExactName(snapshot.mods, wanted);

  for (const entry of build.mods) {
    const wanted = typeof entry === 'string' ? entry : entry.name;
    const rank = typeof entry === 'string' ? undefined : entry.rank;
    const mod = resolveMod(wanted);
    if (!mod) {
      collected.warnings.push(`mod not found: ${wanted}`);
      continue;
    }
    const fits = mod.classes.some((c) => weapon.modClasses.some((w) => w.toLowerCase() === c.toLowerCase()) || augmentFits(weapon, c))
      || mod.classes.some((c) => ['Mod', 'Antique', 'Primary', 'Secondary'].includes(c));
    if (!fits) collected.warnings.push(`${mod.name} does not fit a ${weapon.type} (${weapon.modClasses.join('/')})`);
    if (mod.incompatible.some((other) => equipped.includes(other))) {
      collected.warnings.push(`${mod.name} cannot be equipped with ${mod.incompatible.filter((o) => equipped.includes(o)).join(', ')}`);
    }
    equipped.push(mod.name);
    // Necrophagic Vigor does not scale linearly with rank and depends on the frame's health.
    const vigor = mod.name === 'Necrophagic Vigor';
    const health = vigor ? maxHealth(snapshot, build) : 0;
    sources.push({
      name: mod.name, maxRank: vigor ? 0 : mod.maxRank, rank, effects: vigor ? necrophagicVigor(rank ?? mod.maxRank, health, build.stackMode === 'max') : mod.effects,
      partial: mod.partial, incompatible: mod.incompatible, set: mod.set, kind: 'mod',
    });
    // Ammo lines the card text does not give (ammo.ts), already at the equipped rank.
    const ammo = modAmmoEffects(mod.name, rank ?? mod.maxRank, mod.maxRank);
    if (ammo.length) sources.push({ name: mod.name, maxRank: 0, effects: ammo, partial: false, incompatible: [], kind: 'mod' });
  }
  // Weapon traits (traits.ts) and those that touch ammo (ammo.ts: Chamber Cascade, Velox).
  const weaponTraits = [...weaponTraitEffects(weapon, { frame: build.frame }), ...weaponAmmoEffects(weapon, build.frame, Boolean(conditions.aiming))];
  if (weaponTraits.length) sources.push({ name: weapon.name, maxRank: 0, effects: weaponTraits, partial: false, incompatible: [], kind: 'weapon' });

  // The riven can sit between the mods (rivenSlot): its elements then pair in that slot's place.
  const modSourceCount = sources.length;

  // Weapon arcanes: the slot has to match the weapon (Primary/Secondary/Melee/Bow/Shotgun), and
  // a weapon holds one arcane per slot type. Arch-guns are the exception with two: one Primary
  // and one Secondary arcane, each unlocked by an Archgun Arcane Adapter (wiki: Arcane Enhancement).
  // Zaw and kitgun arcanes sit in a slot of their own; an amp holds two amp arcanes, and the
  // Operator two of their own.
  const allowedArcanes = arcaneSlotsOf(weapon);
  const usedArcaneGroups = new Map<string, string[]>();
  let compressionRank: number | null = null;
  for (const entry of build.arcanes ?? []) {
    const wanted = typeof entry === 'string' ? entry : entry.name;
    const rank = typeof entry === 'string' ? undefined : entry.rank;
    const arcane = byExactName(snapshot.arcanes, wanted);
    if (!arcane) {
      collected.warnings.push(`arcane not found: ${wanted}`);
      continue;
    }
    if (!allowedArcanes.length) {
      collected.warnings.push(`${weapon.name} takes no arcanes; ${arcane.name} ignored`);
      continue;
    }
    // The game will not equip an arcane in the wrong slot, so it adds nothing.
    if (arcane.slot && !allowedArcanes.includes(arcane.slot)) {
      collected.warnings.push(`${arcane.name} is a ${arcane.slot} arcane and does not fit a ${weapon.category} weapon; ignored`);
      continue;
    } else if ((arcane.slot === 'bow' && weapon.type !== 'Bow') || (arcane.slot === 'shotgun' && weapon.type !== 'Shotgun')) {
      collected.warnings.push(`${arcane.name} is a ${arcane.slot} arcane and does not fit a ${weapon.type}; ignored`);
      continue;
    }
    const { group, size } = arcaneGroupOf(weapon, arcane.slot ?? '');
    const taken = usedArcaneGroups.get(group) ?? [];
    if (taken.length >= size) {
      collected.warnings.push(weapon.category === 'archgun'
        ? `${arcane.name}: an arch-gun holds one ${group} arcane, and ${taken[0]} already fills it`
        : size > 1
          ? `${arcane.name}: only two ${group} arcanes fit, and ${taken.join(' and ')} already fill them`
          : `${arcane.name}: a weapon holds one ${group === 'modular' ? `${String(arcane.slot)} ` : ''}arcane, and ${taken[0]} already fills the slot`);
    }
    usedArcaneGroups.set(group, [...taken, arcane.name]);
    if (arcane.name === 'Primary Compression') compressionRank = Math.min(rank ?? arcane.maxRank, arcane.maxRank);
    // Values come at the equipped rank already (arcanes.ts), so no further rank scaling.
    const effects = arcaneEffectsAt(arcane, rank, { heavyAttack: Boolean(build.heavyAttack), dualPistols: isDualPistols(weapon) });
    sources.push({ name: arcane.name, maxRank: 0, effects, partial: false, incompatible: [], kind: 'weaponArcane' });
  }

  // Incarnon evolutions: only weapons with a tree in the dataset have options.
  if (build.incarnon?.length) {
    const options = snapshot.incarnons[weapon.name] ?? [];
    if (!options.length) collected.warnings.push(`no Incarnon data for ${weapon.name}`);
    for (const choice of build.incarnon) {
      // "form" uses the transformed profile with no evolution perks, for weapons whose tree is
      // not in the dataset (Okina Prime shares Okina's on the wiki but has no page of its own).
      // "form" is the transformation switch (Evo 1), not a perk.
      if (normalizeName(choice) === 'form') {
        if (build.incarnon.length === 1) incarnonLines.push('form only, no evolution perks');
        continue;
      }
      // Accepts "EVO2", "EVO2:1" (option index) and "EVO2:Lone Blade" (option name).
      const separator = choice.indexOf(':');
      const tierPart = separator >= 0 ? choice.slice(0, separator) : null;
      const restPart = separator >= 0 ? choice.slice(separator + 1) : choice;
      const sameTier = options.filter((option) => !tierPart || normalizeName(option.tier) === normalizeName(tierPart));

      let chosen = sameTier.find((option) => normalizeName(option.name) === normalizeName(restPart));
      if (!chosen && /^\d+$/.test(restPart)) chosen = sameTier[Number(restPart)];
      if (!chosen && !tierPart) chosen = options.find((option) => normalizeName(option.name) === normalizeName(choice));
      if (!chosen) {
        collected.warnings.push(`unknown Incarnon option: ${choice}`);
        continue;
      }
      incarnonLines.push(`${chosen.tier} ${chosen.name}`);
      sources.push({
        name: `Incarnon: ${chosen.name}`,
        maxRank: 0,
        effects: [...(chosen.effects as Effect[]), ...incarnonAmmoEffects(weapon, chosen.name)],
        partial: false,
        incompatible: [],
        kind: 'incarnon',
      });
    }
  }

  // Riven: values depend on the weapon's disposition, so it is resolved per weapon.
  if (build.riven && weapon.exalted) collected.warnings.push(`${weapon.name} is an exalted weapon and has no riven slot; riven ignored`);
  if (build.riven && !weapon.exalted) {
    const riven = rivenEffects(snapshot, weapon, build.riven);
    for (const warning of riven.warnings) collected.warnings.push(`riven: ${warning}`);
    const source: (typeof sources)[number] = { name: 'Riven', maxRank: 0, effects: riven.effects, partial: false, incompatible: [], kind: 'riven' };
    if (build.rivenSlot !== undefined) sources.splice(Math.max(0, Math.min(build.rivenSlot, modSourceCount)), 0, source);
    else sources.push(source);
    rivenLines.push(...riven.lines);
  }

  // Ability Strength comes from the frame's mods and arcanes when they are provided.
  const frameStrength = build.frameMods?.length || build.warframeArcanes?.length
    ? abilityStrengthFromMods(snapshot, build.frameMods ?? [], build.warframeArcanes ?? [], conditions)
    : null;
  if (frameStrength) for (const warning of frameStrength.warnings) collected.warnings.push(`frame: ${warning}`);
  // Archon Shards: weapon bonuses join the mod pools below; Crimson strength only adds to a
  // strength derived from frame mods (a typed-in strength is the frame's final figure).
  const shards = shardEffects(build.shards, weapon.category);
  for (const warning of shards.warnings) collected.warnings.push(warning);
  const abilityStrength = frameStrength ? frameStrength.strength + shards.abilityStrength : build.abilityStrength ?? 100;
  // Exalted weapons: Ability Strength scales the damage, the frame's augments add their part.
  const exalted = exaltedSetup(weapon, {
    strength: abilityStrength, frameMods: [...(build.frameMods ?? []), ...(build.augments ?? [])], frame: build.frame,
    modeName: mode?.name ?? weapon.modes[0]?.name, chromaticElement: build.chromaticElement, stackMode: build.stackMode,
  });
  if (exalted) {
    collected.warnings.push(...exalted.warnings);
    for (const source of exalted.sources) sources.push({ ...source, maxRank: 0, partial: false, incompatible: [], kind: 'buff' });
    if (weapon.exalted?.fixedRate) sources.push({ name: weapon.name, maxRank: 0, effects: [{ target: 'fireRateLock', op: 'add', value: 1, raw: 'Attack speed cannot be modified' }], partial: false, incompatible: [], kind: 'weapon' });
    if (exalted.scale !== 1) stats = { ...stats, ...Object.fromEntries(DAMAGE_TYPES.map((type) => [type, (lookup(stats, type) ?? 0) * exalted.scale])) };
    if (exalted.element) {
      const physical = PHYSICAL_TYPES.reduce((sum, type) => sum + (lookup(stats, type) ?? 0), 0);
      stats = { ...stats, impact: 0, puncture: 0, slash: 0, [exalted.element]: (lookup(stats, exalted.element) ?? 0) + physical };
    }
  }
  if (shards.effects.length) {
    sources.push({ name: 'Archon Shards', maxRank: 0, effects: shards.effects, partial: false, incompatible: [], kind: 'shard' });
  }
  // Sniper zoom (wiki: Sniper Rifle): each zoom level carries a scoped buff of its own.
  const sniper = snapshot.snipers?.[weapon.name];
  if (build.zoom && build.zoom > 0) {
    const level = sniper?.zooms[Math.min(build.zoom, sniper.zooms.length) - 1];
    if (!level) collected.warnings.push(`${weapon.name} has no zoom levels in the data; zoom ignored`);
    else sources.push({ name: `Zoom ${String(level.zoom)}x`, maxRank: 0, effects: level.effects, partial: false, incompatible: [], kind: 'zoom' });
  }

  // The Residual arcane on the weapon decides the zone's element unless one is given.
  const residualZone = (build.arcanes ?? []).map((entry) => RESIDUAL_ARCANE_ELEMENT[typeof entry === 'string' ? entry : entry.name]).find(Boolean);
  // Warframe arcanes also buff the weapon directly (Arcane Avenger: +45% crit chance).
  for (const entry of build.warframeArcanes ?? []) {
    const wanted = typeof entry === 'string' ? entry : entry.name;
    const rank = typeof entry === 'string' ? undefined : entry.rank;
    const arcane = byExactName(snapshot.arcanes, wanted);
    if (!arcane) {
      collected.warnings.push(`warframe arcane not found: ${wanted}`);
      continue;
    }
    if (arcane.slot !== 'warframe') {
      collected.warnings.push(`${arcane.name} is a ${String(arcane.slot)} arcane, not a Warframe arcane`);
      continue;
    }
    const outOfScope = arcaneScopeMiss(arcane.name, weapon);
    if (outOfScope) {
      collected.inactive.push(`${arcane.name}: only buffs ${outOfScope}`);
      continue;
    }
    sources.push({
      name: arcane.name,
      maxRank: 0,
      // Ability Strength is already handled by the strength calculation above.
      effects: arcaneEffectsAt(arcane, rank, { heavyAttack: Boolean(build.heavyAttack), residualElement: build.residualElement ?? residualZone }).filter((effect) => effect.target !== 'abilityStrength'),
      partial: false,
      incompatible: [],
      kind: 'warframeArcane',
    });
  }

  // Warframe buffs from the registry.
  const activeBuffs: string[] = [];
  for (const id of build.buffs ?? []) {
    const definition = buffById(id);
    if (!definition) {
      collected.warnings.push(`unknown buff: ${id}`);
      continue;
    }
    // Helminth: a buff is only available if the frame has it natively or can subsume it.
    const ability = lookup(snapshot.abilities, definition.ability);
    if (build.frame && ability && normalizeName(ability.frame) !== normalizeName(build.frame) && !ability.subsumable && !definition.augment) {
      collected.warnings.push(
        `${definition.ability} belongs to ${ability.frame} and is not subsumable; ${build.frame} cannot use it`,
      );
    }
    const effects = buffEffects(snapshot, definition, abilityStrength, { conditions, headshot: build.headshot });
    if (!effects.length) {
      collected.warnings.push(`${definition.ability}: no numbers in the dataset, buff ignored`);
      continue;
    }
    activeBuffs.push(definition.ability);
    const gated = definition.ramps ? effects.map((effect) => ({ ...effect, condition: effect.condition ?? 'buffRamp' })) : effects;
    sources.push({ name: definition.ability, maxRank: 0, effects: gated, partial: false, incompatible: [], kind: 'buff' });
  }

  // Set Mods: count equipped pieces per set. Sets whose bonus "enhances the mods in this
  // set" (Umbral, Sacrificial) scale those mods' own effect values, so the factor has to be
  // known while effects are collected.
  const setPieces = new Map<string, number>();
  for (const source of sources) {
    if (source.set) setPieces.set(source.set, (setPieces.get(source.set) ?? 0) + 1);
  }
  const amplifyFor = (set: string | null | undefined, modName: string): number => {
    if (!set) return 0;
    const bonus = lookup(snapshot.setBonuses, set);
    const pieces = setPieces.get(set) ?? 0;
    if (bonus?.kind !== 'amplify' || pieces < 2) return 0;
    // Highest threshold that the equipped count reaches.
    const thresholds = Object.keys(bonus.amplify ?? {}).map(Number).filter((value) => value <= pieces).sort((a, b) => b - a);
    if (!thresholds.length) return 0;
    const targets = bonus.amplify?.[String(thresholds[0])] ?? {};
    return lookup(targets, modName) ?? targets['*'] ?? 0;
  };

  const conditional = new Map<string, { name: string; kind: string; cap: number; stacks: number; conditions: Set<string> }>();
  let usesStatusTypes = false;
  for (const source of sources) {
    if (source.partial) collected.unsupported.push(source.name);
    for (const effect of source.effects) {
      if (effect.condition) {
        const entry = conditional.get(source.name) ?? { name: source.name, kind: source.kind, cap: 1, stacks: 0, conditions: new Set<string>() };
        entry.cap = Math.max(entry.cap, effect.maxStacks ?? 1);
        entry.conditions.add(effect.condition);
        conditional.set(source.name, entry);
      }
      // Eternal Onslaught: switched on, it is up for the share of the amp's energy cycle spent depleted.
      const stacks = conditionStacks(effect, conditions, {
        mode: build.stackMode ?? 'custom',
        override: build.sourceStacks?.[source.name],
        hit: hitZoneOf(build),
      }) * (effect.condition === 'on_energy_depleted' ? energyDepletedUptime(stats) : 1)
        // Plated Round counts the shots inside its own window (platedRound), so it only needs the never-reloads gate.
        * (/\bonReload(Empty)?\b/.test(effect.condition ?? '') ? (effect.target === 'platedRound' ? Math.sign(reloadConditionUptime(stats, '')) : reloadConditionUptime(stats, effect.raw)) : 1)
        // Primed Chamber: only the first shot of each magazine gets it, so a shot averages 1/magazine of the bonus.
        // shortcut: unmodded magazine, magazine mods over-credit it slightly; read the modded one if a sniper build ever cares.
        * (effect.condition === 'firstShot' ? 1 / Math.max(1, stats.magazineSize ?? 1) : 1);
      if (effect.condition) {
        const entry = conditional.get(source.name)!;
        entry.stacks = Math.max(entry.stacks, effect.perStatusType ? stacks / Math.max(1, Number(conditions.statusTypes ?? 1)) : stacks);
      }
      if (stacks === 0) {
        const neverReloads = /\bonReload(Empty)?\b/.test(effect.condition ?? '') && reloadConditionUptime(stats, '') === 0;
        collected.inactive.push(`${source.name}: ${effect.raw}${neverReloads ? ' (this weapon never reloads in a fight)' : ''}`);
        continue;
      }
      // Incarnon perks scoped to one form (wiki: "for Incarnon Form", "does not apply to the Incarnon form").
      if (effect.form && (effect.form === 'incarnon') !== incarnonFormActive) {
        collected.inactive.push(`${source.name}: ${effect.raw} (${effect.form === 'incarnon' ? 'Incarnon form only' : 'not in the Incarnon form'})`);
        continue;
      }
      if (effect.perStatusType) usesStatusTypes = true;
      if (effect.timed) collected.timed ??= { name: source.name, ...effect.timed };
      // A melee Incarnon form fires spectral projectiles, and the wiki states those hits take
      // no melee damage bonus: Pressure Point, Arcane Fury, the stance and the combo
      // multiplier do nothing. Elemental, faction, crit, status and Condition Overload still
      // apply, so only plain "melee damage" rolls are dropped.
      if (spectralForm && effect.target === 'baseDamage' && !effect.flat && !effect.perStatusType && !effect.overloadBucket
        && (source.kind === 'riven' || /melee damage/i.test(effect.raw))) {
        collected.inactive.push(`${source.name}: ${effect.raw} (spectral hits ignore melee damage)`);
        continue;
      }
      const rankFraction = source.maxRank > 0 ? rankScale({ maxRank: source.maxRank } as ModData, source.rank) : 1;
      // Combo-scaling mods scale with (multiplier - 1): at 12x, Blood Rush is +40% x 11.
      const comboFactor = effect.scalesWithCombo ? Math.max(0, comboMultiplier - 1) : 1;
      // "(x2 for Bows)": the mod text doubles the effect on bows.
      const bowFactor = effect.doublesForBows && /bow/i.test(weapon.type) ? 2 : 1;
      const setFactor = 1 + amplifyFor(source.set, source.name);
      const directOnly = effect.perStatusType || effect.overloadBucket ? directShare : 1;
      // Coda Motovore (wiki): Impact, Puncture and Slash mods are six times as strong.
      const motovore = weapon.name === 'Coda Motovore' && source.kind === 'mod' && effect.target === 'element'
        && (PHYSICAL_TYPES as readonly string[]).includes(effect.element ?? '') ? 6 : 1;
      const value = effect.value * rankFraction * stacks * comboFactor * bowFactor * setFactor * directOnly * motovore;
      // Timed ammo buffs keep their spec; their value is the chance per event (ammo.ts).
      // "Throw Damage" (Power Throw) counts on the thrown glaive only, like any other damage bonus there.
      // shortcut: the bounce and recall explosions are left out; the wiki only names the thrown hit.
      if (effect.target === 'throwDamage') {
        if (mode?.trigger !== 'Thrown') {
          collected.inactive.push(`${source.name}: ${effect.raw} (throws only: tick "throwing")`);
          continue;
        }
        collected.byTarget.set('baseDamage', (collected.byTarget.get('baseDamage') ?? 0) + value);
        continue;
      }
      if (effect.target === 'ammoBuff' && effect.ammoBuff) {
        if (value > 0) collected.ammoBuffs.push({ ...effect.ammoBuff, name: source.name, chance: value });
        continue;
      }
      if (effect.target === 'ammoEfficiencyMult') {
        collected.ammoMultipliers.push(value);
        continue;
      }
      // Incarnon "Increase Base Critical Chance by +16%": the weapon's base stat grows before mods
      // multiply it. A crit-chance gate ("With Critical Chance Below 50%") waits for the final crit.
      if (effect.base || effect.critChanceBelow !== undefined) {
        collected.baseAdds.push({ target: effect.target, value, base: Boolean(effect.base), critChanceBelow: effect.critChanceBelow, label: `${source.name}: ${effect.raw}` });
        continue;
      }
      // Per-status-type damage: on most attacks it joins the Serration bucket and skips the final
      // multipliers (wiki: Condition Overload (Mechanic), "Adding"); listed attacks multiply.
      if ((effect.perStatusType || effect.overloadBucket) && effect.op === 'add' && (effect.target === 'directDamage' || effect.target === 'baseDamage')) {
        const target = overloadMultiplies(weapon.name, mode?.name ?? null, incarnonForm) ? 'directDamage' : 'baseDamage';
        collected.byTarget.set(target, (collected.byTarget.get(target) ?? 0) + value);
        if (target === 'baseDamage') collected.byTarget.set('overloadAdd', (collected.byTarget.get('overloadAdd') ?? 0) + value);
        continue;
      }
      if (effect.op === 'mult' && effect.target === 'elementMultiplier' && effect.element) {
        // "x2.5 Heat damage" (Accelerant): multiplies that damage type only.
        collected.elementMultipliers.set(effect.element, (collected.elementMultipliers.get(effect.element) ?? 1) * (1 + value));
        continue;
      }
      switch (effect.op) {
        case 'flat':
          // Flat additions (Arcane Avenger: +45% crit chance) are not scaled by the base stat.
          collected.byTarget.set(`${effect.target}Flat`, (collected.byTarget.get(`${effect.target}Flat`) ?? 0) + value);
          break;
        case 'convert':
          if (effect.convertsTo && effect.element) {
            collected.conversions.push({ from: effect.element as BaseElement, to: effect.convertsTo, share: value });
          }
          break;
        case 'mult':
          collected.byTarget.set(effect.target, (collected.byTarget.get(effect.target) ?? 1) * (1 + value));
          break;
        default: {
          if (effect.target === 'element' && effect.element) {
            if ((BASE_ELEMENTS as readonly string[]).includes(effect.element)) {
              collected.elementBonuses.push({ element: effect.element as BaseElement, amount: value });
            } else if ((PHYSICAL_TYPES as readonly string[]).includes(effect.element)) {
              // "+60% Impact" boosts that physical type alone, not the whole base.
              collected.byTarget.set(effect.element, (collected.byTarget.get(effect.element) ?? 0) + value);
            } else {
              // An element the weapon may not have innately (e.g. "+90% Radiation",
              // Xata's Whisper's Void, Nourish's Viral): adds on top of the total.
              const key = `element:${effect.element}`;
              collected.byTarget.set(key, (collected.byTarget.get(key) ?? 0) + value);
            }
          } else if (effect.target === 'baseDamage' && effect.flat) {
            // Incarnon-style flat base damage: "+51 Base Damage".
            collected.byTarget.set('baseDamageFlat', (collected.byTarget.get('baseDamageFlat') ?? 0) + value);
          } else if (effect.target === 'forcedProc' && effect.element) {
            // Hunter Munitions wording: the proc only happens on critical hits.
            collected.forcedProcs.push({
              type: effect.element,
              chance: value,
              requiresCrit: /critical|crit/i.test(effect.raw),
            });
          } else if (effect.target === 'impactProc' && effect.element) {
            collected.byTarget.set(`impactProc:${effect.element}`, (collected.byTarget.get(`impactProc:${effect.element}`) ?? 0) + value);
          } else if (effect.target === 'factionDamage' && effect.faction) {
            collected.faction.set(effect.faction, (collected.faction.get(effect.faction) ?? 0) + value);
          } else {
            collected.byTarget.set(effect.target, (collected.byTarget.get(effect.target) ?? 0) + value);
          }
          break;
        }
      }
    }
  }

  const bonus = (target: string): number => collected.byTarget.get(target) ?? 0;
  // Coda Motovore: the strongest physical bonus picks the wheel. Impact: +40% Attack Speed;
  // Slash: +100% Status Chance; Puncture: +1.5 m range (no damage).
  let motovoreLine: string | null = null;
  if (weapon.name === 'Coda Motovore') {
    const strongest = (['impact', 'puncture', 'slash'] as const).reduce<'impact' | 'puncture' | 'slash'>((best, type) => (bonus(type) > bonus(best) ? type : best), 'impact');
    if (bonus(strongest) > 0 && strongest !== 'puncture') {
      const [target, value] = strongest === 'impact' ? ['fireRate', 0.4] : ['statusChance', 1];
      collected.byTarget.set(target, bonus(target) + value);
      motovoreLine = `${strongest[0].toUpperCase()}${strongest.slice(1)} wheel (strongest physical mod): +${String(value * 100)}% ${strongest === 'impact' ? 'Attack Speed' : 'Status Chance'}`;
    }
  }
  // Base-stat bonuses (Incarnon) go into the profile the mods then multiply.
  for (const add of collected.baseAdds) {
    const key = lookup(BASE_STAT, add.target);
    if (!add.base || add.critChanceBelow !== undefined || !key) continue;
    stats = { ...stats, [key]: (stats[key] ?? 0) + add.value };
  }
  if (build.quantize !== false) stats = { ...stats, critMultiplier: quantizeCritBase(stats.critMultiplier ?? 1) };


  // ---------------------------------------------------------------- base damage
  const baseTotal = DAMAGE_TYPES.reduce((sum, type) => sum + (lookup(stats, type) ?? 0), 0);
  // Primary Compression (wiki): while aiming the explosion radius shrinks to 20%, and every
  // metre lost adds +50% damage, +10% per rank (+100% at rank 5). The radius is the modded one
  // (Firestorm), read through the wiki's per-attack table; on most weapons the bonus multiplies
  // with Serration-type bonuses, on a few it adds to them.
  let compressionMultiplier = 1;
  let compressionAdd = 0;
  if (compressionRank !== null) {
    const aiming: Effect = { target: 'baseDamage', op: 'add', value: 0, condition: 'aiming', raw: 'Primary Compression: on aim' };
    const active = conditionStacks(aiming, conditions, {
      mode: build.stackMode ?? 'custom',
      override: build.sourceStacks?.['Primary Compression'],
      hit: hitZoneOf(build),
    }) > 0;
    const entries = snapshot.compression?.[weapon.name] ?? [];
    const wanted = normalizeName(mode?.name ?? '');
    const entry = (wanted ? entries.find((candidate) => normalizeName(candidate.attack).includes(wanted)) : undefined) ?? entries[0];
    if (!entry) {
      collected.warnings.push(`Primary Compression: no explosion radius known for ${weapon.name}, so no damage bonus`);
    } else if (!active) {
      collected.inactive.push('Primary Compression: active while aiming');
      collected.warnings.push(COMPRESSION_NOT_AIMING);
    } else {
      const radius = entry.radius * (1 + bonus('blastRadius'));
      const value = (0.5 + 0.1 * compressionRank) * 0.8 * radius * entry.effectiveness;
      // +3% Ammo Efficiency per metre lost, +0.5% per rank, whatever the damage bonus does (wiki).
      collected.byTarget.set('ammoEfficiency', bonus('ammoEfficiency') + (0.03 + 0.005 * compressionRank) * 0.8 * radius);
      if (entry.stacking === 'adds') compressionAdd = value;
      else compressionMultiplier = 1 + value;
    }
  }
  // "Fire Rate cannot be modified" (Cannonade mods) locks the rate to the weapon's own.
  const fireRateLocked = (collected.byTarget.get('fireRateLock') ?? 0) > 0;
  // Multiplicative fire rate traits (Dual Toxocyst's Frenzy) apply on top of the additive bucket.
  // Floor (wiki: Fire Rate): "cannot drop below 0.05 rounds per second". A riven's negative on a
  // bow (doubled) passes -100%, which would otherwise turn the rate and every DPS figure negative.
  const fireRate = fireRateLocked ? stats.fireRate ?? 1
    : Math.max(MIN_FIRE_RATE, (stats.fireRate ?? 1) * (1 + bonus('fireRate')) * (collected.byTarget.get('fireRateMult') ?? 1));
  // Magazine is an integer in game: 6 x 2.1 shows as 13, not 12.6.
  const magazineSize = Math.max(1, Math.round((stats.magazineSize ?? 1) * (1 + bonus('magazine'))));
  // The Incarnon forms fire from their own charges, not the shell tube.
  const shells = incarnonFormActive ? null : shellReload(weapon.name, stats.reloadTime ?? 0, stats.magazineSize ?? 1);
  const reloadDelay = shells ? 0 : stats.reloadDelay ?? 0;
  // Not floored (wiki: Reload gives time / (1 + bonus) and no limit): the worst real sum is -97.5%, a
  // rifle riven's -49.5% with Tainted Mag and Maximum Capacity; at -100% the formula has no answer.
  const reloadTime = reloadDelay + ((shells ? shells.delay + shells.perShell * magazineSize : stats.reloadTime ?? 0) - reloadDelay) / (1 + bonus('reloadSpeed'));
  // Primary Plated Round (wiki): a full reload adds 15 x sqrt(5 x magazine) % base damage for the
  // buff's duration; averaged over the shots, only those fired before it runs out get it.
  const platedDuration = weapon.type === 'Bow' ? 0 : bonus('platedRound');
  const platedRound = platedDuration > 0
    ? 0.15 * Math.sqrt(5 * magazineSize) * Math.min(1, (platedDuration * fireRate) / magazineSize)
    : 0;
  // Not below zero: a riven's negative Damage reaches -163.4% on a rifle and -217.4% on a pistol (wiki:
  // Riven Mods). Below -100% the hit deals nothing (wiki: Riven Mods/Patch History, Update 19.5.4:
  // "Fixed negative Damage Rivens healing enemies"; 25.0.4: enemies "properly take 0 Damage from a
  // negative Critical Multiplier weapon"). The 19.5.4 note does not say what replaced the healing; zero
  // is read from the 25.0.4 one, and is not measured in game.
  const damageBonus = Math.max(0, 1 + bonus('baseDamage') + platedRound + compressionAdd) * compressionMultiplier;
  // Flat base damage (Incarnon perks: "Increase Base Damage by +51") is spread over the
  // weapon's existing damage distribution, like any other base damage.
  const flatBase = collected.byTarget.get('baseDamageFlat') ?? 0;

  // Physical types keep their distribution and get their own bonuses.
  const damage: Partial<Record<DamageType, number>> = {};
  for (const type of PHYSICAL_TYPES) {
    const base = lookup(stats, type) ?? 0;
    if (base <= 0) continue;
    damage[type] = base * (1 + bonus(type)) * damageBonus;
  }
  // Madurai Phoenix Talons (wiki: Focus/Madurai): 30% of the whole base damage, elements included,
  // added after physical mods and split over the physical types by their modded weight.
  const physicalTotal = PHYSICAL_TYPES.reduce((sum, type) => sum + (damage[type] ?? 0), 0);
  if (bonus('maduraiPhysical') > 0 && physicalTotal > 0) {
    const added = baseTotal * bonus('maduraiPhysical') * damageBonus;
    for (const type of PHYSICAL_TYPES) if (damage[type]) damage[type] += (added * damage[type]) / physicalTotal;
  }

  // Non-combinable damage the weapon already has (true, void, tau, or innate combined elements),
  // plus mods that grant such a type outright ("+90% Radiation" on a weapon without it).
  const innateCombined: DamageType[] = ['blast', 'corrosive', 'gas', 'magnetic', 'radiation', 'viral', 'true', 'void', 'tau'];
  for (const type of innateCombined) {
    const base = lookup(stats, type) ?? 0;
    const added = baseTotal * bonus(`element:${type}`) * damageBonus;
    if (base > 0 || added > 0) damage[type] = base * damageBonus + added;
  }

  // ------------------------------------------------- elemental combination phase
  // Hierarchy (wiki: Damage → Elemental Damage Combinations): mods in slot order, each element
  // placed where it first appears and every later source of it merged there; innate elements go
  // last, in Heat > Cold > Electricity > Toxin order, unless a mod already placed that element.
  // Consecutive elements in the hierarchy then pair up into combined elements.
  const modContributions: { element: BaseElement; amount: number }[] = [];
  const innateContributions: { element: BaseElement; amount: number }[] = [];

  // "X% of Damage converted into <element>" (rare, mostly augments): that share of the
  // total stops being physical damage and becomes the target element instead.
  const conversions = collected.conversions.filter((c) => c.share > 0);
  const convertedShare = Math.min(1, conversions.reduce((sum, c) => sum + c.share, 0));
  if (convertedShare > 0) {
    for (const key of Object.keys(damage) as DamageType[]) damage[key] = (damage[key] ?? 0) * (1 - convertedShare);
  }

  for (const element of BASE_ELEMENTS) {
    // Violet shard Electricity is added like an innate element: last in the hierarchy, HCET order.
    const fromShards = element === 'electricity' ? baseTotal * shards.electricity : 0;
    const innate = (lookup(stats, element) ?? 0) * (1 - convertedShare) + fromShards;
    if (innate > 0) innateContributions.push({ element, amount: innate * damageBonus });
  }
  for (const conversion of conversions) {
    if ((BASE_ELEMENTS as readonly string[]).includes(conversion.to)) {
      modContributions.push({ element: conversion.to as BaseElement, amount: baseTotal * conversion.share * damageBonus });
    } else {
      damage[conversion.to] = (damage[conversion.to] ?? 0) + baseTotal * conversion.share * damageBonus;
    }
  }
  for (const entry of collected.elementBonuses) {
    modContributions.push({ element: entry.element, amount: baseTotal * entry.amount * damageBonus });
  }

  const hierarchy: BaseElement[] = [];
  const elementTotals = new Map<BaseElement, number>();
  for (const { element, amount } of [...modContributions, ...innateContributions]) {
    if (amount <= 0) continue;
    if (!hierarchy.includes(element)) hierarchy.push(element);
    elementTotals.set(element, (elementTotals.get(element) ?? 0) + amount);
  }
  for (let index = 0; index < hierarchy.length; index += 2) {
    const first = hierarchy[index];
    const second = lookup(hierarchy, index + 1);
    if (!second) {
      damage[first] = (damage[first] ?? 0) + (elementTotals.get(first) ?? 0);
      continue;
    }
    const [result] = Object.entries(ELEMENT_COMBINATIONS).find(([, pair]) => pair.includes(first) && pair.includes(second))!;
    damage[result as DamageType] = (damage[result as DamageType] ?? 0)
      + (elementTotals.get(first) ?? 0) + (elementTotals.get(second) ?? 0);
  }

  // Quantization (wiki: Damage/Calculation): each type rounds to the nearest 1/32 of the
  // modded base damage. Serration scales the value and the scale alike, so this is the same
  // as rounding against baseTotal × damageBonus. Later multipliers act on quantized values.
  const quantum = (baseTotal * damageBonus) / 32;
  if (build.quantize !== false && quantum > 0) {
    for (const key of Object.keys(damage) as DamageType[]) {
      damage[key] = Math.floor((damage[key] ?? 0) / quantum + 0.5) * quantum;
    }
  }

  // Sniper Shot Combo (wiki: Sniper Rifle): 1.5x at the minimum combo, +0.5x every 3x more hits.
  // It multiplies the shot's total damage, and status ticks inherit it (wiki: Damage over Time).
  const sniperHits = Number(build.sniperCombo ?? 0);
  const sniperComboMultiplier = sniper && sniperHits >= sniper.minimumCombo
    ? 1.5 + 0.5 * Math.floor(Math.log(sniperHits / sniper.minimumCombo) / Math.log(3) + 1e-9)
    : 1;
  if (sniperHits > 0 && !sniper) collected.warnings.push(`${weapon.name} is not a sniper rifle; the shot combo does nothing`);
  if (sniperComboMultiplier !== 1) {
    for (const key of Object.keys(damage) as DamageType[]) damage[key] = (damage[key] ?? 0) * sniperComboMultiplier;
  }

  // Direct Damage bonuses (Galvanized Aptitude) multiply the finished damage, so they are
  // applied after the elemental combination like faction damage.
  // A separate multiplier ("x2.5 Melee Damage against Frozen enemies", Melee Careen) rides along.
  // Additive per-status damage is left out of the final multiplier (Eclipse...): only the rest
  // of the base-damage bucket takes it. Status ticks inherit the final multiplier (wiki: Damage over Time).
  const overloadShare = bonus('overloadAdd') / (1 + bonus('baseDamage') + platedRound + compressionAdd);
  const finalFactor = (1 - overloadShare) * (collected.byTarget.get('damageMultiplier') ?? 1) + overloadShare;
  const directDamageBonus = (1 + (collected.byTarget.get('directDamage') ?? 0)) * finalFactor;
  if (directDamageBonus !== 1) {
    for (const key of Object.keys(damage) as DamageType[]) damage[key] = (damage[key] ?? 0) * directDamageBonus;
  }

  // Flat base damage is added on top, spread over the weapon's damage distribution.
  if (flatBase > 0) {
    const distributed = flatBase * damageBonus;
    const weights = Object.entries(damage).filter(([, amount]) => (amount ?? 0) > 0);
    const weightTotal = weights.reduce((sum, [, amount]) => sum + (amount ?? 0), 0);
    if (weightTotal > 0) {
      for (const [type, amount] of weights) {
        damage[type as DamageType] = (amount ?? 0) + distributed * ((amount ?? 0) / weightTotal);
      }
    }
  }

  // Elemental multipliers (Accelerant's "x2.5 Heat damage") act on the finished types.
  for (const [element, multiplier] of collected.elementMultipliers) {
    if (multiplier !== 1 && (damage[element] ?? 0) > 0) damage[element] = (damage[element] ?? 0) * multiplier;
  }

  const projectileTotal = Object.values(damage).reduce((sum, value) => sum + (value ?? 0), 0);

  // ------------------------------------------------------------------- crit etc.
  const baseCritChance = (stats.critChance ?? 0) * (1 + bonus('critChance')) + bonus('critChanceFlat');

  // Table-style set bonuses. Gladiator adds crit chance per combo step (like Blood Rush);
  // Vigilante rolls a chance to upgrade a hit to the next crit tier.
  const setValue = (set: string): number => {
    const bonus = lookup(snapshot.setBonuses, set);
    const pieces = setPieces.get(set) ?? 0;
    if (bonus?.kind !== 'table' || pieces < 1 || !bonus.table) return 0;
    const thresholds = Object.keys(bonus.table).map(Number).filter((value) => value <= pieces).sort((a, b) => b - a);
    return thresholds.length ? bonus.table[String(thresholds[0])] ?? 0 : 0;
  };
  const gladiatorCrit = setValue('Gladiator Set') * Math.max(0, comboMultiplier - 1);
  const vigilante = setValue('Vigilante Set');
  // Wiki (Multishot): "When affected by a Multishot curse, Multishot can no longer go below 1". The
  // same sentence lists beam weapons among those a curse still affects, read here as: a held beam
  // has no floor of 1 (its multishot scales the beam), only the floor of 0. Unconfirmed: #129.
  const multishotFloor = weapon.trigger === 'Held' ? 0 : Math.min(1, stats.multishot ?? 1);
  const baseMultishot = Math.max(multishotFloor, (stats.multishot ?? 1) * (1 + bonus('multishot')));
  const enervateResets = bonus('enervateResets');
  const critChanceRaw = enervateResets > 0
    ? enervateCritChance(baseCritChance + gladiatorCrit, enervateResets, baseMultishot,
      enervateHitsPerShot(weapon, mode?.trigger ?? weapon.modes[0]?.trigger, baseMultishot, fireRate))
    : baseCritChance + gladiatorCrit;
  // Not clamped to 1: the game allows above-100% status, which means a guaranteed proc plus
  // a chance of another. Clamping threw that information away.
  const statusChanceRaw = (stats.statusChance ?? 0) * (1 + bonus('statusChance')) + bonus('statusChanceFlat');
  // "Next shot" traits (traits.ts): after a crit or a status, a share of shots gets a set value.
  const nextShot = lookup(NEXT_SHOT, weapon.name);
  const nextShare = nextShot ? nextShot.chance * Math.min(1, nextShot.trigger === 'crit' ? critChanceRaw : statusChanceRaw) : 0;
  const blend = (raw: number, stat: 'critChance' | 'statusChance'): number => (nextShot?.sets === stat ? (1 - nextShare) * raw + nextShare * nextShot.value : raw);
  // Not below zero: a riven's negative reaches -148.5% Critical Chance (wiki: Riven Mods), and at
  // 0% or less "No hit can crit" (wiki: Critical Hit, tier table). The wiki states no floor for
  // status chance: a riven's worst is -89.1% and no mod lowers it, so the real data never gets there;
  // the 0 only keeps the proc counts from turning negative.
  const critChance = Math.max(0, blend(critChanceRaw, 'critChance'));
  const statusChance = Math.max(0, blend(statusChanceRaw, 'statusChance'));
  // Venato Prime (wiki): every hit that applies a status also applies Tau.
  if (weapon.name === 'Venato Prime' && statusChance > 0) collected.forcedProcs.push({ type: 'tau', chance: Math.min(1, statusChance), requiresCrit: false });
  // Melee Doughty (wiki): +bonus x per 10% of status chance that is Puncture's damage share,
  // rounded to one decimal, at most +50x. "Final" bonuses (Arcane Crepuscular) add after mods too.
  const punctureShare = projectileTotal > 0 ? (damage.puncture ?? 0) / projectileTotal : 0;
  const doughty = Math.min(50, Math.round(punctureShare * statusChance * 100 * 0.1 * bonus('doughty') * 10) / 10);
  // Prelude of Might: "With Critical Chance Below 50%: +3x base critical multiplier", read against
  // the build's own crit chance (wiki: affected by mods and Puncture alike).
  let gatedCritBase = 0;
  let gatedCritBonus = 0;
  for (const add of collected.baseAdds) {
    if (add.critChanceBelow === undefined || add.target !== 'critDamage') continue;
    if (critChance >= add.critChanceBelow) {
      collected.inactive.push(`${add.label} (crit chance ${(critChance * 100).toFixed(0)}% is not below ${(add.critChanceBelow * 100).toFixed(0)}%)`);
      continue;
    }
    if (add.base) gatedCritBase += add.value;
    else gatedCritBonus += add.value;
  }
  const critBase = (stats.critMultiplier ?? 1) + gatedCritBase;
  const critMultiplier = (build.quantize !== false ? quantizeCritBase(critBase) : critBase) * (1 + bonus('critDamage') + gatedCritBonus) + bonus('critDamageFlat') + doughty;
  // Melee Duplicate (wiki): a base (yellow, tier 1) crit strikes again, rerolling crit and status,
  // which is one more pellet on that share of hits.
  const yellowCrit = critChance < 1 ? critChance : Math.max(0, 2 - critChance);
  const multishot = baseMultishot * (1 + Math.min(1, bonus('duplicateChance')) * yellowCrit);

  // Not below zero, and not held at 1: a riven's negative Critical Damage reaches -118.8% on a rifle
  // (wiki: Riven Mods). Under 1x a critical hit deals less than a plain one (wiki: Critical Hit, the
  // tier formula 1 + tier x (multiplier - 1) has no minimum), and from 0 down it deals nothing (wiki:
  // Riven Mods/Patch History, Update 25.0.4: enemies "properly take 0 Damage from a negative Critical
  // Multiplier weapon"). Not measured in game.
  const crit = Math.max(0, critMultiplier);
  // Expectation over the two cases. "Non-critical hits deal +240%" (Cull the Weak) weights
  // the non-crit branch. Vigilante (wiki: Critical Hit) raises a critical hit's tier by 1 at
  // 5% per piece, so it adds `vigilante` tiers on the share of hits that crit, red crits included.
  const nonCritBonus = bonus('nonCritDamage');
  const averageCritMultiplier = critChance >= 1
    ? Math.max(0, 1 + (critChance + vigilante) * (crit - 1))
    : (1 - critChance) * (1 + nonCritBonus) + critChance * Math.max(0, crit + vigilante * (crit - 1));
  // Hit location (wiki: Enemy Body Parts). The arsenal figure assumes the usual 3x head; the
  // target's own faction multiplier is applied in hit.ts.
  const hitZone = hitZoneOf(build);
  const weakPointOverride = collected.byTarget.get('weakPointOverride') ?? 0;
  const weakPointCritChance = (stats.critChance ?? 0) * bonus('weakPointCritChance');
  const headshotMultiplier = hitZone === 'head'
    ? ((weakPointOverride || 3) + 1.5 * bonus('weakPointDamage')) * (1 + bonus('headshotMultiplier'))
    : Math.max(0, 1 + bonus('bodyshotMultiplier'));

  // Heavy attacks spend the combo counter for a damage multiplier (wiki: Melee Combo).
  const heavyMultiplier = build.heavyAttack && !spectralForm ? comboMultiplier : 1;
  const shotDamage = projectileTotal * multishot * headshotMultiplier * heavyMultiplier;
  // Head crits double the critical multiplier (wiki: Critical Headshots), weak point crit chance included.
  const shownCritMultiplier = hitZone === 'head'
    ? Math.max(1 - Math.min(1, critChance + weakPointCritChance), 1 + (critChance + weakPointCritChance) * (2 * crit - 1)) + (1 - Math.min(1, critChance + weakPointCritChance)) * nonCritBonus
    : averageCritMultiplier;
  const averageShotDamage = shotDamage * shownCritMultiplier;

  // How many of the pellets crit: with 10 pellets at 35% you get ~3.5 crits, and the
  // chance of a shot with no crit at all is (1 - 0.35)^10 ≈ 1.3%.
  const pellets = multishot;
  const critVariance = {
    pellets,
    expectedCrits: pellets * critChance,
    atLeastOneCrit: critChance >= 1 ? 1 : 1 - Math.pow(1 - Math.min(1, critChance), pellets),
  };

  const burstDps = averageShotDamage * fireRate;
  // Ammo per shot (ammo.ts); the Incarnon form keeps its own ammo. Timed buffs need the kill
  // time, so hitEnemy counts them; the sustained figure here has the always-on sources only.
  const ammo = incarnonFormActive
    ? { efficiency: 0, multipliers: [], buffs: [], cost: 1 }
    : { efficiency: bonus('ammoEfficiency'), multipliers: collected.ammoMultipliers, buffs: collected.ammoBuffs, cost: ammoCost(bonus('ammoEfficiency'), collected.ammoMultipliers) };
  const spool = spoolSeconds(weapon.name, magazineSize, fireRate);
  const sustainedDps = averageShotDamage * sustainedPulls({ magazineSize, fireRate, reloadTime, ammo, spoolSeconds: spool });

  const elements = (Object.entries(damage) as [DamageType, number][])
    .filter(([, amount]) => amount > 0)
    .map(([type, amount]) => ({ type, share: projectileTotal > 0 ? amount / projectileTotal : 0 }));

  return {
    weapon,
    mode,
    incarnonFormActive,
    aoeDistance: build.aoeDistance ?? null,
    damage: { perProjectile: damage, projectileTotal },
    critChance,
    critMultiplier: crit,
    statusChance,
    multishot,
    fireRate,
    reloadTime,
    magazineSize,
    shotDamage,
    averageShotDamage,
    burstDps,
    sustainedDps,
    factionBonus: Object.fromEntries(collected.faction),
    activeBuffs,
    rivenLines,
    traitLines: [
      ...(innateProcs.length ? [`Guaranteed ${innateProcs.join(' and ')} proc on every hit`] : []),
      ...weaponTraits.filter((effect) => !collected.inactive.includes(`${weapon.name}: ${effect.raw}`)).map((effect) => effect.raw),
      ...(motovoreLine ? ['Impact, Puncture and Slash mods x6', motovoreLine] : []),
      ...(spool > 0 ? [`Spool-up: ${spool.toFixed(2)}s lost per magazine`] : []),
      ...(exalted?.lines ?? []),
    ],
    spoolSeconds: spool,
    shellReload: shells,
    incarnonLines,
    comboMultiplier,
    punchThrough: bonus('punchThrough'),
    critVariance,
    hitZone,
    weakPointDamageBonus: bonus('weakPointDamage'),
    headshotMultiplierBonus: bonus('headshotMultiplier'),
    headshotFactor: collected.byTarget.get('headshotMultiplierMult') ?? 1,
    bodyshotMultiplierBonus: bonus('bodyshotMultiplier'),
    weakPointCritChance,
    weakPointOverride,
    statusDamageBonus: bonus('statusDamage'),
    statusDurationBonus: bonus('statusDuration'),
    sniperComboMultiplier,
    statusTypes: Math.max(1, Number(conditions.statusTypes ?? 1)),
    usesStatusTypes,
    toxinStatusDamageBonus: shards.toxinStatusDamage,
    corrosiveCapBonus: shards.corrosiveStacks,
    dotSeed: (baseTotal + flatBase) * damageBonus * sniperComboMultiplier * finalFactor,
    elementBonus,
    debilitateChance: bonus('debilitate'),
    encumberChance: bonus('encumber'),
    cryogenicStacks: bonus('cryogenic'),
    archonContinuity: exalted?.continuity ?? false,
    archonVitality: exalted?.vitality ?? false,
    // A hit lands one proc of a type however many sources roll it (wiki: Internal Bleeding with Hunter Munitions),
    // so only the hits no forced proc of that type already covers count: chance x P(no other forced proc).
    // shortcut: body-shot crit chance; head hits crit more often, so a crit-gated overlap is slightly larger there.
    impactProcs: Object.fromEntries(DAMAGE_TYPES.filter((type) => bonus(`impactProc:${type}`) > 0)
      .map((type) => [type, Math.min(1, bonus(`impactProc:${type}`) * (fireRate < 2.5 ? 2 : 1))
        * collected.forcedProcs.filter((proc) => proc.type === type)
          .reduce((none, proc) => none * (1 - Math.min(1, proc.chance * (proc.requiresCrit ? Math.min(1, Math.max(0, critChance)) : 1))), 1)])),
    irradiateShare: bonus('irradiate'),
    exodiaForceShare: bonus('exodiaForce'),
    ammo,
    timedBuff: collected.timed ?? undefined,
    critTierBonus: vigilante,
    nonCritBonus,
    bonusTotals: Object.fromEntries(collected.byTarget),
    baseStats: stats,
    overguardDamageMultiplier: bonus('overguardDamage') || 1,
    procDamage: bonus('procDamage'),
    elementBonuses: collected.elementBonuses.reduce<Partial<Record<BaseElement, number>>>((acc, entry) => {
      acc[entry.element] = (acc[entry.element] ?? 0) + entry.amount;
      return acc;
    }, {}),
    forcedProcs: collected.forcedProcs,
    abilityStrength,
    debuffs: build.debuffs ?? {},
    elements,
    unsupportedMods: collected.unsupported,
    inactiveConditions: collected.inactive,
    conditionalSources: [...conditional.values()].map((entry) => ({ ...entry, conditions: [...entry.conditions] })),
    warnings: collected.warnings,
  };
}
