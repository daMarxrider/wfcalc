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
  TAU_COMBINATIONS,
  type BaseElement,
  type DamageType,
  type Effect,
  type ModData,
  type PhysicalType,
  type Snapshot,
  type WeaponData,
  type WeaponMode,
  type WeaponStats,
} from '../types.ts';
import { byExactName, findWarframe, modFitter, normalizeName } from '../data.ts';
import { frameStatsOf, isMovementEffect, type FrameStats } from './frame-stats.ts';
import { abilityStrengthFromMods, buffById, buffEffects, ownAbilityWeapon, ownsAbility, type BuffContext, type BuffDefinition, type ResupplyElement } from './buffs.ts';
import { shardEffects, type ShardSpec } from './shards.ts';
import { hasRivenSlot, rivenEffects, type RivenSpec } from './riven.ts';
import { arcaneEffectsAt, arcaneScopeMiss, energyDepletedUptime, enervateCritChance, enervateHitsPerShot, takesSlipShot, noEffectWarning, reloadBuffSeconds, reloadConditionUptime, reloadUptimeIn, RESIDUAL_ARCANE_ELEMENT, type ResidualElement } from './arcanes.ts';
import { ammoCost, incarnonAmmoEffects, modAmmoEffects, roundsPerTick, weaponAmmoEffects, type AmmoBuff } from './ammo.ts';
import { COMBO, HIDDEN_STATUS, ignoresMultishot, isBatteryWeapon, necrophagicVigor, NEXT_SHOT, shellReload, spoolSeconds, weaponTraitEffects } from './traits.ts';
import { arcaneProcRates, ENCUMBER_TYPES, procRates, sustainedPulls } from './dot.ts';
import { critTierAverage, hitProfile } from './hit.ts';
import { InputError } from '../errors.ts';
import { overloadMultiplies, overloadShare } from './overload.ts';
import { EXALTED, exaltedDefaultMode, exaltedSetup, hasAbilityCombo, hasFixedRate, type ChromaticElement } from './exalted.ts';
import { lookup } from '../lookup.ts';
import { explosionsOf, arsenalAttack, attackModes, attackTrigger, baseSum, clusterNote, explosionProfile, incarnonFormRate, isFireMode, plainHeadshots, radialChildren, radialOf, statsForMode, type ExplosionAttack } from './attacks.ts';

export { attackModes, pairedRadial, radialOf, statsForMode } from './attacks.ts';
import { isPositive } from '../numbers.ts';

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
/**
 * Weak-point conditions that head hits trigger by themselves: every shot at the head is one
 * (Dual Toxocyst's Frenzy, Arcane Rage, Primary Crux, Headcracker, Sequential Skullbuster).
 * Not the kill ones (a head hit is not a kill).
 */
const isHeadHitTrigger = (part: string): boolean => WEAK_POINT_CONDITION.test(part) && !/kill|split/i.test(part);
/**
 * Conditions that describe how the player plays: "max" stacks never assume them, the switch decides.
 * mercyOpen (Update 45's Exploitation, Death Sender, Final Mercy): the target is open to a Mercy
 * Kill, which only low-health enemies of mercy-capable factions are.
 * Also the Update 45 arcanes that need a rare setup: invisible vs an Overguard target (Primary
 * Darkshot), the player's own Overguard (Secondary Dauntless). enemyLifted: Enduring Affliction's target; wallLatched:
 * a 2 s Wall Latch in the last 20 s (Proton Snap).
 */
const PLAYED_CONDITIONS = ['aiming', 'surgeShot', 'sliding', 'airborne', 'sprinting', 'throwing', 'mercyOpen', 'invisibleOverguard', 'playerOverguard', 'enemyLifted', 'wallLatched'];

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
  /** Caster's Warframe mods; Ability Strength is derived from them when given. Aura mods among them also buff the weapon (addAuraSources). */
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
  /**
   * Internal: the share of an explosion that ignores multishot counted on each pellet (traits.ts ignoresMultishot). resolveOnce sets
   * it to 1 / multishot bonus, so all pellets together deal it once; the GPU model asks for 1 and does that itself.
   */
  explosionPerPellet?: number;
  /** Melee combo counter (hits), which drives the combo multiplier. */
  comboHits?: number;
  /** True when the attack is a heavy attack (the combo multiplier applies to damage). */
  heavyAttack?: boolean;
  /** Element of the Residual zone the Theorem arcanes draw on (default Toxin). */
  residualElement?: ResidualElement;
  /** Element of Resupply's extra hit (default Heat). */
  resupplyElement?: ResupplyElement;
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
  /**
   * On-reload buffs at one moment of a fight (#127, the simulation): seconds since the last reload
   * ended, Infinity before the first. Each buff is on or off. Wins over `reloadFight`.
   */
  reloadedAgo?: number;
  /**
   * On-reload buffs averaged over the first `seconds` of a fight that starts on a full magazine
   * (#127, the steady estimate): the first reload ends at `first`, the next ones every `cycle`
   * seconds. Neither set: the long-fight share (reloadConditionUptime).
   */
  reloadFight?: { seconds: number; first: number; cycle: number };
}

export interface ResolvedDamage {
  /** Damage per projectile/pellet, per type, after elemental combination. */
  perProjectile: Partial<Record<DamageType, number>>;
  /** Total damage per projectile (sum of the above). */
  projectileTotal: number;
}

/** A guaranteed status; `extraHit`: the share of the extra hit that brings it, whose ticks that hit seeds (dot.ts). */
export interface ForcedProc { type: DamageType; chance: number; requiresCrit: boolean; extraHit?: number }
/** An extra hit on every hit (Resupply, Toxic Lash, Xata's Whisper; wiki: Extra Hit): its element and its share of the hit's damage. Its status is in forcedProcs. */
export interface ExtraHit { type: DamageType; share: number }

export interface ResolvedBuild {
  /** The build as it was resolved, status types and stacks settled: what its explosions are resolved from (resolveExplosion). */
  from: Build;
  weapon: WeaponData;
  mode: WeaponMode | null;
  /** True when these stats come from the Incarnon form. */
  incarnonFormActive: boolean;
  /** Blast-centre distance used for AoE falloff, if any. */
  aoeDistance: number | null;
  /** The radial part of the shot that multishot does not repeat, or null: every pellet's profile holds an equal part of it (traits.ts). */
  singleExplosion: WeaponStats | null;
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
  /** Share of the damage a headshot multiplies: the direct hit's, the rest is radial and lands as a body hit (Update 32). */
  headShare: number;
  /** What a per-status bonus (Condition Overload) counts for on the whole shot: the direct hit's share, times the attack's own (overload.ts). */
  overloadScale: number;
  /** The direct hit's share of the base damage; the rest is the explosion's. */
  directShare: number;
  /** How much more damage of a type the target takes, whatever deals it (Magus Accelerant); not an Eidolon (dot.ts vulnerability). */
  vulnerable: Partial<Record<DamageType, number>>;
  /** Seconds a magazine loses to spool-up (traits.ts), 0 for weapons without one. */
  spoolSeconds: number;
  /** Durations of the on-reload buffs counted in this build (Infinity: until the next reload); empty when none (#127). */
  reloadBuffSeconds: number[];
  /** Seconds into its magazine cycle the trigger is when the fight starts (a later kill of a run; 0: a fresh magazine). */
  startPhase?: number;
  /** Unmodded split of a shell-by-shell reload (traits.ts), null for magazine reloads. */
  shellReload: { delay: number; perShell: number } | null;
  /** Chosen Incarnon evolutions, for display. */
  incarnonLines: string[];
  /** Melee combo multiplier in effect (1 when no combo). */
  comboMultiplier: number;
  /** Heavy attack wind-up in seconds before Wind Up Speed, 0 when the attack has none (firingOf). */
  windUp: number;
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
  /** The shot deals no extra damage on headshots (traits.ts PLAIN_HEADS): 1x, no weak point damage, no doubled crits. */
  plainHeadshots: boolean;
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
  /** Primary Compression's damage: added to the base damage bucket or multiplied with it (0 and 1 without it), and its Ammo Efficiency. */
  compression: { add: number; multiplier: number; ammo: number };
  /** Critical multiplier bonuses that need a crit chance below a limit (Prelude of Might), whether they hold or not. */
  gatedCrit: { below: number; value: number; base: boolean }[];
  /** Kuva/Tenet/Coda bonus element in effect (the player's pick or the 60% default), null when none. */
  elementBonus: { type: DamageType; value: number } | null;
  /** Primary Debilitate's chance to add a base status on 10+ combined stacks, 0 when none. */
  debilitateChance: number;
  /** Secondary Encumber's chance for a second random status, 0 when none. */
  encumberChance: number;
  /** Melee Scourge's random statuses per hit, 0 when none. */
  scourgeProcs: number;
  /** Secondary Cryogenic's Cold stacks per Puncture proc, 0 when none. */
  cryogenicStacks: number;
  /** Puncture stacks allowed above the usual 5 (Update 45's Piercing Caliber family: +1 at every rank). */
  punctureCapBonus: number;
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
  /** The share of the hit's damage left without Condition Overload's bonus (1: none), for Exodia Force and Secondary Irradiate in the mission room (#389). */
  withoutOverload: number;
  /** The share of the hit's damage that comes from flat base damage (Incarnon evolutions): it ignores falloff (wiki, Damage Falloff, Bugs). */
  flatShare: number;
  /** The modded blast radius over the weapon's (Firestorm, Volatile Quick Return; Primary Compression while aiming): scales the explosion's radius and falloff in the mission room. */
  blastRadiusMultiplier: number;
  /** Residual Malodor/Viremia: the zone a kitgun kill leaves (20% chance), its damage type, damage per second and seconds; null when none. */
  residualZone: { type: DamageType; dps: number; seconds: number } | null;
  /** Melee Influence (#389): metres its statuses reach and seconds it lasts; null when none, on a glaive, or when the attack fired is no direct strike. */
  influence: { radius: number; seconds: number } | null;
  /** Share of the damage each further enemy one swing of the blade hits takes (#396, mission room only); null when the attack fired is no swing. */
  followThrough: number | null;
  /**
   * Ammo (engine/ammo.ts): the always-on Ammo Efficiency (summed, uncapped), the multiplicative
   * sources (Energized Munitions), the timed buffs, and the ammo per shot from the always-on part.
   * The Incarnon form ignores it all: cost 1, no buffs.
   */
  ammo: { efficiency: number; multipliers: number[]; buffs: AmmoBuff[]; cost: number; /** Rounds a shot costs before all of these: a beam's 0.5 a tick (among the multipliers), else 1. */ perShot: number };
  /** A timed trait buff counted as on (Athodai's Overdrive); `off` is the build without it, for hitEnemy's uptime. */
  timedBuff?: TimedBuff;
  /** The weapon's stats this build starts from (mode, Incarnon form, bonus element and AoE falloff applied). */
  baseStats: WeaponStats;
  /** Every summed bonus by target ("baseDamage", "critChance", "element:viral"...), for the GPU search's mod vectors. */
  bonusTotals: Record<string, number>;
  /** Mods and the riven that can pair with Tau, in slot order (Collected.physicalLeads): the GPU model's pairings. */
  physicalLeads: PhysicalLead[];
  /** Chance a critical hit gains one more tier (Vigilante Set: 5% per piece), 0 when none. */
  critTierBonus: number;
  /** Extra damage on non-critical hits (Cull the Weak: +2.4), 0 when none. */
  nonCritBonus: number;
  /** Multiplier on damage to Overguard (Secondary Fortifier: x8, times Over-Under's x1.5), 1 when none. */
  overguardDamageMultiplier: number;
  /** Multipliers on single damage types in the final damage (Magus Melt, Fornax Ante), for the GPU model. */
  elementMultipliers: Partial<Record<DamageType, number>>;
  /** Flat damage per status proc, of the proc's own type (Cascadia Empowered: 750), 0 when none. */
  procDamage: number;
  /**
   * Elemental bonus per base element (e.g. Heat 0.9 for Hellfire). The DoT layer needs it
   * to separate the seed from the elemental multiplier, which is what the wiki's worked
   * examples do: (seed + 1) × C × (1 + element bonus).
   */
  elementBonuses: Partial<Record<BaseElement, number>>;
  /** What of elementBonuses combines with nothing (Effect.separate). */
  separateElements: Partial<Record<BaseElement, number>>;
  /** Status effects forced by mods (Hunter Munitions and friends). */
  forcedProcs: ForcedProc[];
  extraHits: ExtraHit[];
  /** Ability Strength used for buffs (from frame mods when one carries Ability Strength). */
  abilityStrength: number;
  /** True when abilityStrength came from the frame mods and arcanes, not the typed-in figure. */
  strengthFromFrame: boolean;
  /** Sprint speed, Ability Range/Duration/Efficiency and Energy Max of `build.frame`; null without a known frame. Never feeds the weapon maths. */
  frameStats: FrameStats | null;
  /** Status debuffs kept up on the target (viral/corrosive stacks). */
  debuffs: {
    viralStacks?: number; corrosiveStacks?: number; armorStrip?: number;
    armorStripFlat?: number; armorStripBaseFlat?: number;
  };
  /** Elemental bonuses as they were combined, for display. */
  elements: { type: DamageType; share: number }[];
  /** Mods whose effects are not fully understood, so the result is a lower bound. */
  unsupportedMods: string[];
  /** Mods the weapon cannot take: left out of every number, with a warning (#144). */
  modsThatDoNotFit: string[];
  /** Conditional effects that were not active and therefore ignored. */
  inactiveConditions: string[];
  /**
   * Every source in the build with conditional effects, its stack cap (DE's "Stacks up to Nx",
   * 1 when it does not stack) and the stacks counted now: what a stack picker needs.
   */
  conditionalSources: { name: string; kind: string; cap: number; stacks: number; conditions: string[] }[];
  /** The Warframe arcanes whose Ability Strength has stacks, for the stack picker; they are not part of the fight. */
  strengthSources: { name: string; kind: string; cap: number; stacks: number; conditions: string[] }[];
  /** Non-fatal problems (mod does not fit, incompatible pair, rank out of range). */
  warnings: string[];
}

export interface StackContext {
  mode: StackMode;
  /** Stacks the player set for this effect's source, if any. */
  override?: number;
  hit: HitZone;
}

/**
 * How many stacks of a conditional effect are active: the player's own count for its source, none,
 * the cap, or what the conditions say.
 *
 * A compound condition such as "onWeakPointKill+aiming" gates on *both* parts, but only
 * the stackable one carries a count: aiming is a boolean (1), onWeakPointKill can be 3.
 * Taking the minimum would silently cap the stacks at 1.
 */
export function conditionStacks(effect: Effect, conditions: Conditions, context: StackContext = { mode: 'custom', hit: 'body' }): number {
  let stacks = 1;
  // An effect whose text gives no "Stacks up to Nx" does not stack: it refreshes. DE's export
  // states a cap for every effect that has one (checked by tools/public-export.ts), so a missing
  // cap means 1, not "as many as the condition counter says".
  const cap = effect.maxStacks ?? 1;
  // Condition Overload has no condition of its own: it scales with the statuses on the
  // target, so it must reach the perStatusType step below instead of returning early.
  if (effect.condition) {
    if (context.override !== undefined) stacks = context.override;
    else if (context.mode === 'none') stacks = 0;
    else if (context.mode === 'max') stacks = maxedStacks(effect.condition, conditions, context.hit, cap);
    else stacks = countedStacks(effect.condition, conditions, context.hit, cap);
    if (stacks <= 0) return 0;
  }
  stacks = Math.min(stacks, cap);
  if (effect.perStatusType) stacks *= statusTypesOf(conditions);
  return Number.isFinite(stacks) ? stacks : 1;
}

/** Whether a condition waits for a switch (PLAYED_CONDITIONS) the player left off. */
export const switchedOff = (condition: string | undefined, conditions: Conditions): boolean => (condition ?? '').split('+').some((part) => PLAYED_CONDITIONS.includes(part) && !conditions[part]);

/**
 * Stack mode "max": the cap. Aiming is how the player plays, not a stack to max out: like head
 * hits, it needs the switch. So are Secondary Surge's single empowered shot after a cast, sliding
 * and being airborne.
 */
function maxedStacks(condition: string, conditions: Conditions, hit: HitZone, cap: number): number {
  const parts = condition.split('+');
  const missed = (WEAK_POINT_CONDITION.test(condition) && hit !== 'head') || (condition === 'onBodyHit' && hit === 'head');
  const stacks = missed || switchedOff(condition, conditions) ? 0 : cap;
  // Void Slings add up without a limit: there is no cap to go to.
  if (parts.includes('voidSlings')) return Number(lookup(conditions, 'voidSlings') ?? 1);
  const { surgeShot } = conditions;
  return parts.includes('surgeShot') && typeof surgeShot === 'number' ? Math.min(stacks, surgeShot) : stacks;
}

/**
 * Stack mode "custom": every part has to be on; the stackable one carries the count. 0: inactive.
 * With head hits, a head-hit trigger the player left unset is on at its cap, as in "max": the
 * shots trigger it, so it should not need a switch too. A value they set (0 included) wins.
 */
function countedStacks(condition: string, conditions: Conditions, hit: HitZone, cap: number): number {
  let stacks = 1;
  for (const part of condition.split('+')) {
    // A ramping buff the player picked counts as fully built (all its stacks) unless they say otherwise.
    const assumed = part === 'buffRamp' || (hit === 'head' && isHeadHitTrigger(part)) || (hit === 'body' && part === 'onBodyHit') ? cap : undefined;
    const raw = lookup(conditions, part) ?? (part === 'voidSlings' ? 1 : assumed);
    if (!raw) return 0; // undefined, false or 0 -> effect inactive
    if (typeof raw === 'number' && raw > stacks) stacks = raw;
    // Secondary Surge counts Energy: a plain "on" means a fully charged shot.
    if (raw === true && part === 'surgeShot') stacks = cap;
  }
  return stacks;
}

const statusTypesOf = (conditions: Conditions): number => Math.max(1, Number(lookup(conditions, 'statusTypes') ?? 1));

/**
 * The frame's maximum Health: its rank 30 Health plus the "+N% Health" of equipped frame mods
 * (Vitality and its variants add to the base). 300 with no frame.
 * shortcut: percent mods only, no flat Health, Health Conversion or arcanes.
 */
export function maxHealth(snapshot: Snapshot, build: Pick<Build, 'frame' | 'frameMods'>): number {
  let percent = 0;
  for (const entry of build.frameMods ?? []) percent += healthPercentOf(snapshot, entry);
  const health = build.frame ? findWarframe(snapshot, build.frame).item?.health : undefined;
  // No frame, or a 0 health entry (the warframe list in the data also holds Helminth, which is
  // not a frame and has 0 health): the 300 of no frame.
  return (health === undefined || health === 0 ? 300 : health) * (1 + percent);
}

/** A frame mod's "+N% Health" at its rank, as a fraction (0 for other mods). */
function healthPercentOf(snapshot: Snapshot, entry: string | BuildMod): number {
  const mod = byExactName(snapshot.mods, typeof entry === 'string' ? entry : entry.name);
  if (!mod) return 0;
  const rank = Math.min(mod.maxRank, typeof entry === 'string' ? mod.maxRank : (entry.rank ?? mod.maxRank));
  return Number(/^\+(\d+(?:\.\d+)?)% Health$/.exec(mod.levels?.[rank] ?? '')?.[1] ?? 0) / 100;
}

/**
 * Extra Puncture stacks: "+1" at every rank of the mod, so a rank-scaled share still means a whole
 * stack per mod (one such mod fits per weapon class). Mirrored in src/web/gpu-search.js.
 */
export const punctureCapBonusOf = (summed: number): number => Math.ceil(Math.max(0, summed) - 1e-9);

/**
 * Scales an effect value from max rank down to the equipped rank.
 * Mods have `maxRank + 1` steps of equal size, so rank 0 is already 1/(maxRank+1)
 * of the max value: Serration R0 is +15%, R9 is +150%, R10 is +165%.
 */
function rankScale(mod: ModData, rank: number | undefined): number {
  if (rank === undefined || mod.maxRank <= 0) return 1;
  return Math.max(0, Math.min(1, (rank + 1) / (mod.maxRank + 1)));
}

/** A mod or the riven adding physical damage the attack has: the type a Tau mod would pair with if it came first. */
export interface PhysicalLead { source: string; kind: 'mod' | 'riven'; type: PhysicalType }

export type TimedBuff = NonNullable<Effect['timed']> & { name: string; off?: ResolvedBuild };

interface Collected {
  byTarget: Map<string, number>;
  elementBonuses: { element: BaseElement; amount: number; separate: boolean }[];
  /**
   * Each mod and the riven that adds physical damage, in slot order, with the first type it adds
   * that the attack has as base damage: the first one is what a Tau mod pairs with (pairTau).
   */
  physicalLeads: PhysicalLead[];
  faction: Map<string, number>;
  elementMultipliers: Map<DamageType, number>;
  forcedProcs: ForcedProc[];
  extraHits: ExtraHit[];
  ammoBuffs: AmmoBuff[];
  ammoMultipliers: number[];
  timed: TimedBuff | null;
  conversions: { from: BaseElement; to: DamageType; share: number }[];
  /** Incarnon "Increase Base X" bonuses, and bonuses gated on the build's own crit chance. */
  baseAdds: { target: string; value: number; base: boolean; critChanceBelow?: number; label: string }[];
  inactive: string[];
  unsupported: string[];
  modsThatDoNotFit: string[];
  warnings: string[];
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
  if (!isPositive(requested.value) || !(BONUS_ELEMENTS as readonly string[]).includes(requested.type)) return null;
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
  // The Arquebex is an Archgun without Arcane Enhancement slots (wiki: Arquebex).
  if (weapon.name === 'Arquebex') return [];
  const own = ARCANE_SLOTS[weapon.category] ?? [];
  const kind = weapon.modular?.kind;
  if (kind === 'zaw') return [...own, 'zaw'];
  if (kind?.startsWith('kitgun')) return [...own, 'kitgun'];
  return own;
}

/**
 * The slot group an arcane fills on this weapon and how many arcanes that group holds: arch-guns
 * hold one Primary and one Secondary arcane, zaws and kitguns one in a slot of their own, amps
 * two amp arcanes and the Operator two of their own (wiki: Arcane Enhancement).
 */
export function arcaneGroupOf(weapon: WeaponData, slot: string): { group: string; size: number } {
  const group = arcaneGroupName(weapon, slot);
  return { group, size: group === 'amp' || group === 'operator' ? 2 : 1 };
}

function arcaneGroupName(weapon: WeaponData, slot: string): string {
  if (weapon.category === 'archgun') return slot === 'secondary' ? 'secondary' : 'primary';
  if (slot === 'zaw' || slot === 'kitgun') return 'modular';
  if (slot === 'amp' || slot === 'operator') return slot;
  return 'weapon';
}


/**
 * The attacks a "best fire mode" search tries: the arsenal profile (undefined), then every attack
 * that is a way to fire the gun (isFireMode). The first attack is left out only when it resolves
 * to the arsenal's own stats (most guns); the arsenal is often a later charged attack (Nataruk,
 * Staticor) or leaves out the first attack's explosion, so it is no stand-in for it.
 * A mode the player picked stays, and so does the Incarnon form; melee (slams, throws) is not tried.
 */
export function fireModeChoices(weapon: WeaponData | undefined, base: Pick<Build, 'mode' | 'incarnon'> = {}): (string | undefined)[] {
  if (base.mode || !weapon || weapon.category.includes('melee') || incarnonFormOn(weapon, { incarnon: base.incarnon })) return [base.mode];
  const modes = attackModes(weapon).filter((mode, index) => isFireMode(weapon, mode) && !(index === 0 && sameAsArsenal(weapon, mode)));
  return [undefined, ...modes.map((mode) => mode.name)];
}

/** Whether naming `mode` resolves to the arsenal profile's stats (within 0.1%: the export's float noise, 8.7500002 vs 8.75). */
function sameAsArsenal(weapon: WeaponData, mode: WeaponMode): boolean {
  const [named, arsenal] = [statsForMode(weapon, mode.name).stats, statsForMode(weapon).stats];
  return (Object.keys({ ...named, ...arsenal }) as (keyof WeaponStats)[]).every((key) => {
    const [a, b] = [named[key] ?? 0, arsenal[key] ?? 0];
    return Math.abs(a - b) <= 1e-3 * Math.max(Math.abs(a), Math.abs(b));
  });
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
  for (const proc of resolved.forcedProcs) types.add(proc.type);
  // Arcane procs (Debilitate, Encumber, Cryogenic) count once they are up more often than not.
  const durationScale = 1 + Math.max(-0.9, resolved.statusDurationBonus);
  // Melee Scourge spreads its procs over 13 types: each counts by the share of time it is up
  // (gpu-search.js scourgeUpShare), so 13 rare types do not all count at once.
  const scourgeRate = (sustainedPulls(resolved) * resolved.scourgeProcs) / ENCUMBER_TYPES.length;
  for (const [type, extra] of Object.entries(arcaneExtraProcs(resolved)) as [DamageType, number][]) {
    const rest = extra - (ENCUMBER_TYPES.includes(type) ? scourgeRate : 0);
    if (1 - Math.exp(-rest * 6 * durationScale) >= 0.5) types.add(type);
  }
  const scourgeUp = 1 - Math.exp(-scourgeRate * 6 * durationScale);
  return types.size + ENCUMBER_TYPES.filter((type) => !types.has(type)).length * scourgeUp;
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

/** Status types on the target from other sources: the player's number, and the hidden one of the weapon's own (traits.ts HIDDEN_STATUS). */
export const extraStatusTypesOf = (build: Pick<Build, 'weapon' | 'extraStatusTypes'>): number => Math.max(0, build.extraStatusTypes ?? 0) + (HIDDEN_STATUS.has(build.weapon) ? 1 : 0);

/** resolveBuild without the gating of sources the build never triggers: what the build counts when they do. */
export function resolveCounted(snapshot: Snapshot, build: Build): ResolvedBuild {
  if (build.conditions?.statusTypes !== undefined) return resolveOnce(snapshot, build);
  const extra = extraStatusTypesOf(build);
  const withCount = (count: number): Build => ({ ...build, conditions: { ...(build.conditions ?? {}), statusTypes: Math.max(1, count) } });
  const first = resolveOnce(snapshot, withCount(1 + extra));
  if (!first.usesStatusTypes) return first;
  const total = ownStatusTypes(first) + extra;
  return total === first.statusTypes ? first : resolveOnce(snapshot, withCount(total));
}

/**
 * The game equips one copy of a mod, so a repeated name is a bad request and not a build with
 * double Serration. Compare on the resolved name so "serration" and an under-ranked copy of the
 * same mod collide too.
 */
function checkDuplicateMods(snapshot: Snapshot, build: Build): void {
  const named = new Set<string>();
  for (const entry of build.mods) {
    const wanted = (typeof entry === 'string' ? entry : entry.name).trim();
    if (!wanted) continue;
    const mod = byExactName(snapshot.mods, wanted);
    const key = mod?.name ?? normalizeName(wanted);
    if (named.has(key)) {
      throw new InputError(`duplicate mod: ${mod?.name ?? wanted} (a build can only carry one copy of a mod)`, 'duplicate_mod');
    }
    named.add(key);
  }
}

/** One effect source: a mod, an arcane, a Warframe buff. Buff values are already at the caster's strength (maxRank 0). */
interface Source {
  name: string;
  maxRank: number;
  rank?: number;
  effects: Effect[];
  partial: boolean;
  incompatible: string[];
  set?: string | null;
  /** Where the bonus comes from: a melee form treats them differently. */
  kind: 'mod' | 'weaponArcane' | 'incarnon' | 'riven' | 'warframeArcane' | 'buff' | 'shard' | 'zoom' | 'weapon' | 'aura';
}

/** A source with no rank scaling and nothing incompatible. */
const plainSource = (name: string, effects: Effect[], kind: Source['kind']): Source => ({ name, maxRank: 0, effects, partial: false, incompatible: [], kind });

interface ConditionalSource { name: string; kind: string; cap: number; stacks: number; conditions: Set<string> }

/** What the phases of resolveOnce share. */
interface Resolving {
  snapshot: Snapshot;
  build: Build;
  weapon: WeaponData;
  conditions: Conditions;
  /** The profile mods act on; the Incarnon form, bonus element, AoE distance, exalted scale and base adds replace it in turn. */
  stats: WeaponStats;
  mode: WeaponMode | null;
  incarnonFormActive: boolean;
  /** A melee Incarnon form's spectral hits: no melee damage bonus. */
  spectralForm: boolean;
  /** The shot deals no extra damage on headshots (attacks.ts plainHeadshots). */
  plainHeadshots: boolean;
  incarnonLines: string[];
  collected: Collected;
  sources: Source[];
  comboMultiplier: number;
  /** A heavy attack's wind-up in seconds (useHeavyAttack), 0 for any other attack. */
  windUp: number;
  /** Share of base damage in the direct hit: direct-only multipliers scale by it. */
  directShare: number;
  /** The combo multiplier in the attack's damage (useHeavyAttack), 1 when it has none. */
  attackCombo: number;
  /** ResolvedBuild.strengthSources. */
  strengthSources: ResolvedBuild['strengthSources'];
  /** ResolvedBuild.singleExplosion. */
  singleExplosion: WeaponStats | null;
  /** Equipped pieces per set. */
  setPieces: Map<string, number>;
  /** Durations of the on-reload buffs counted so far (reloadGate). */
  reloadBuffs: Set<number>;
}

/** The attack fired: the named mode, the glaive's throw with "throwing", or the exalted default. */
function attackOf(weapon: WeaponData, build: Build): { throwing: boolean; throwMode: string | undefined; resolved: ReturnType<typeof statsForMode> } {
  // The "throwing" switch fires the glaive's throw unless the build names an attack itself.
  const throwing = Boolean(build.conditions?.throwing);
  const throwMode = throwing && !build.mode ? throwModeOf(weapon, Boolean(build.heavyAttack)) : undefined;
  const modeName = build.mode ?? throwMode ?? exaltedDefaultMode(weapon, [...(build.frameMods ?? []), ...(build.augments ?? [])]);
  return { throwing, throwMode, resolved: statsForMode(weapon, modeName) };
}

/**
 * The form fires a second hit on the same shot ("Incarnon Form AoE", the melee forms' spectral
 * explosion). It is part of the shot at the blast centre; with --aoe-distance it keeps only the
 * falloff-reduced share. Mods apply to both, as in the game.
 */
function addIncarnonExtra(stats: WeaponStats, extra: NonNullable<WeaponData['incarnonFormExtra']>[number], aoeDistance: number | undefined): string {
  const factor = extra.falloff ? falloffFactor(extra.falloff, aoeDistance ?? 0) : 1;
  for (const [type, value] of Object.entries(extra.damage)) {
    const key = type.toLowerCase() as DamageType;
    if (!(key in stats) || typeof value !== 'number') continue;
    stats[key] = (lookup(stats, key) ?? 0) + value * factor;
  }
  const where = aoeDistance === undefined ? ' at the blast centre' : ` at ${String(aoeDistance)} m`;
  return `${extra.name} included${where}`;
}

/**
 * The Incarnon form replaces the weapon's stats outright, and mods apply on top of it, which is
 * what the game does. Applying perks to the base profile was an approximation.
 */
function useIncarnonProfile(r: Resolving): void {
  const { weapon } = r;
  if (!r.incarnonFormActive || !weapon.incarnonForm) return;
  const stats = { ...incarnonFormRate(weapon, weapon.incarnonForm) };
  r.incarnonLines.push('Incarnon form profile');
  if (stats.reloadTime === 0) {
    r.incarnonLines.push(`fires its ${String(stats.magazineSize)} charges without reloading; magazine and reload mods do not apply (wiki)`);
  }
  if (weapon.incarnonFormSpectral) {
    r.incarnonLines.push('spectral hits ignore melee damage mods, stance and combo multiplier (wiki)');
  }
  for (const extra of weapon.incarnonFormExtra ?? []) r.incarnonLines.push(addIncarnonExtra(stats, extra, r.build.aoeDistance));
  r.stats = stats;
}

/** Why the requested bonus element does not apply as asked, if it does not. */
function elementBonusWarning(weapon: WeaponData, asked: Build['elementBonus']): string | null {
  if (!asked || !isPositive(asked.value)) return null;
  if (!hasBonusElement(weapon)) return `${weapon.name} is not a Kuva, Tenet or Coda weapon and has no bonus element; ignored`;
  if (!(BONUS_ELEMENTS as readonly string[]).includes(asked.type)) return `${asked.type} is not a bonus element (the game offers ${BONUS_ELEMENTS.join(', ')}); ignored`;
  if (asked.value > 0.6) return `element bonus ${(asked.value * 100).toFixed(0)}% is above the 60% maximum; 60% used`;
  if (asked.value < 0.25) return `element bonus ${(asked.value * 100).toFixed(0)}% is below the 25% minimum`;
  return null;
}

/**
 * Kuva/Tenet/Coda bonus element: worth 25-60% of base damage, baked in before anything else so
 * it combines like innate damage, and counts as base damage for mods and status seeds.
 */
function useElementBonus(r: Resolving, elementBonus: { type: DamageType; value: number } | null): void {
  if (!elementBonus) return;
  const { type, value } = elementBonus;
  const rawTotal = DAMAGE_TYPES.reduce((sum, candidate) => sum + (lookup(r.stats, candidate) ?? 0), 0);
  r.stats = { ...r.stats, [type]: (lookup(r.stats, type) ?? 0) + rawTotal * value };
}

/** Guaranteed procs of the attack fired (wiki ForcedProcs): one per hit, on top of the rolls. */
function innateProcsOf(snapshot: Snapshot, weapon: WeaponData, mode: WeaponMode | null, incarnonFormActive: boolean): DamageType[] {
  const procsByAttack = snapshot.forcedProcs?.[weapon.name] ?? {};
  // With no mode named, a charged weapon fires its charged shot (Nataruk: only the quick shot forces an Impact proc, #455).
  const fired = mode ?? arsenalAttack(weapon);
  // A direct mode's explosion brings its own procs (the default profile '' already has them).
  if (!incarnonFormActive) return [fired, ...(fired ? radialChildren(weapon, fired) : [])].flatMap((part) => procsByAttack[part?.name ?? ''] ?? []);
  return Object.entries(procsByAttack).filter(([attack]) => /^Incarnon Form( AoE| Radial Attack)?$/.test(attack)).flatMap(([, procs]) => procs);
}

/**
 * Melee combo multiplier: 1x below 20 hits, then 2x at 20 and +1x every 20 hits, capped at 12x.
 * Per the wiki it does NOT scale normal attacks (except the ability combo, hasAbilityCombo); it scales heavy attacks and combo-scaling mods
 * (Blood Rush, Weeping Wounds). Venka Prime reaches 13x, Dex Nikana steps every 11 hits up to 11x (traits.ts).
 */
function comboMultiplierOf(snapshot: Snapshot, weapon: WeaponData, build: Build): number {
  const comboHits = Math.max(0, build.comboHits ?? 0, hasAbilityCombo(weapon) ? initialComboOf(snapshot, weapon, build) : 0);
  const combo = lookup(COMBO, weapon.name) ?? { hitsPerStep: 20, max: 12 };
  return comboHits < combo.hitsPerStep ? 1 : Math.min(combo.max, 2 + Math.floor((comboHits - combo.hitsPerStep) / combo.hitsPerStep));
}

/**
 * Initial Combo of the equipped mods (Corrupt Charge +30): the counter never stands below it. The ability combo
 * takes it (wiki: Whipclaw, "Initial Combo does provide the corresponding damage multiplier").
 * shortcut: ability combo weapons only; for other melee the player's combo count has to include it.
 */
function initialComboOf(snapshot: Snapshot, weapon: WeaponData, build: Build): number {
  const fits = modFitter(weapon);
  let hits = 0;
  for (const entry of build.mods) {
    const { name, rank } = typeof entry === 'string' ? { name: entry, rank: undefined } : entry;
    const mod = byExactName(snapshot.mods, name);
    if (!mod || !fits(mod)) continue;
    const context = { mode: build.stackMode ?? 'custom', override: build.sourceStacks?.[mod.name], hit: hitZoneOf(build) };
    for (const effect of mod.effects) {
      if (effect.target === 'initialCombo') hits += effect.value * rankScale(mod, rank) * conditionStacks(effect, build.conditions ?? {}, context);
    }
  }
  return hits;
}

/** The weapon's own swing: no named mode other than "Normal Attack", no Incarnon form. */
const isNormalAttack = (r: Resolving): boolean => !r.incarnonFormActive && (!r.mode || /^normal attack$/i.test(r.mode.name));

/** The heavy attack's total over the normal attack's (Ack & Brunt: 745 / 149 = 5x); 1 without data. */
function heavyMultiplierOf(weapon: WeaponData): number {
  const normalTotal = baseSum(weapon.stats);
  return weapon.heavyAttack && normalTotal > 0 ? weapon.heavyAttack / normalTotal : 1;
}

/**
 * Heavy attack (wiki: Melee, Heavy Attack Damage): the weapon's own heavy attack total (wiki
 * HeavyAttack, Ack & Brunt 745 for a 149 normal attack) in the normal attack's damage split, x the
 * combo multiplier it spends, and its wind-up (firingOf). Everything downstream (mods, crits, status,
 * kill time) then acts on that profile. A named mode or the glaive's charged throw takes the combo
 * multiplier alone; so does a normal attack the data gives no heavy attack, with a warning.
 * Melee Incarnon forms: their spectral hits take neither (wiki).
 */
function useHeavyAttack(r: Resolving, throwing: boolean): string | null {
  const { weapon } = r;
  // Whipclaw, Landslide Fists...: the ability combo multiplies every hit (wiki), no heavy attack needed.
  const abilityCombo = hasAbilityCombo(weapon);
  if ((!r.build.heavyAttack && !abilityCombo) || r.spectralForm) return null;
  const normalAttack = !throwing && isNormalAttack(r);
  const factor = (normalAttack && r.build.heavyAttack ? heavyMultiplierOf(weapon) : 1) * r.comboMultiplier;
  r.attackCombo = r.comboMultiplier;
  if (factor !== 1) r.stats = { ...r.stats, ...Object.fromEntries(DAMAGE_TYPES.map((type) => [type, (lookup(r.stats, type) ?? 0) * factor])) };
  if (!normalAttack || !r.build.heavyAttack) return null;
  r.windUp = weapon.windUp ?? 0;
  return weapon.heavyAttackNote ?? (weapon.heavyAttack ? null : `${weapon.name} has no heavy attack data: the heavy attack is the normal attack x the combo multiplier`);
}

function emptyCollected(): Collected {
  return {
    byTarget: new Map(), elementBonuses: [], physicalLeads: [], faction: new Map(), elementMultipliers: new Map(), forcedProcs: [], extraHits: [], ammoBuffs: [],
    ammoMultipliers: [], timed: null, conversions: [], baseAdds: [], inactive: [], unsupported: [], modsThatDoNotFit: [], warnings: [],
  };
}

/**
 * Update 32: "Radial damage no longer gains extra headshot damage or triggers headshot conditions".
 * A radial attack aimed at the head lands as a body hit: the mode fired, or with none named the
 * weapon's own first attack when that is radial (Talons, Glory: the arsenal block is the explosion).
 * The Incarnon form keeps its zone: an Incarnon AoE mode fires the whole form, direct hit included.
 * A direct hit with an explosion (a launcher's default, an Incarnon form) is split by headShareOf instead.
 */
function radialAsBody(build: Build, attack: { weapon: WeaponData; mode: WeaponMode | null; incarnonFormActive: boolean }): { build: Build; warning: string | null } {
  const radial = attack.mode ?? lookup(attack.weapon.modes, 0);
  if (attack.incarnonFormActive || radial?.trigger !== 'AoE' || hitZoneOf(build) !== 'head') return { build, warning: null };
  return { build: { ...build, hit: 'body', headshot: false }, warning: `${radial.name} is radial damage: no headshot bonus (Update 32), counted as a body hit` };
}

/** Share of the damage a headshot multiplies: the direct hit's (radial damage lands as a body hit, Update 32). Burston's Incarnon forms wait for the in-game check of #486. */
const headShareOf = (r: Resolving): number => (r.incarnonFormActive && r.weapon.name.startsWith('Burston') ? 1 : r.directShare);

/** The name of the explosion when the hit is nothing else: one resolved on its own, or an AoE mode. */
const explosionAlone = (mode: WeaponMode | null, explosion?: ExplosionAttack): string | undefined => explosion?.name ?? (mode?.trigger === 'AoE' ? mode.name : undefined);

/** The attack, the profile and its setup warnings: everything before the effect sources. */
function startResolving(snapshot: Snapshot, build: Build, weapon: WeaponData, explosion?: ExplosionAttack): { r: Resolving; innateProcs: DamageType[]; elementBonus: ReturnType<typeof weaponElementBonus> } {
  const { throwing, throwMode, resolved } = attackOf(weapon, build);
  const { mode } = resolved;
  const incarnonFormActive = incarnonFormOn(weapon, build);
  const radial = radialAsBody(build, { weapon, mode, incarnonFormActive });
  const r: Resolving = {
    snapshot, weapon, mode, incarnonFormActive,
    build: radial.build,
    conditions: build.conditions ?? {},
    stats: resolved.stats,
    spectralForm: Boolean(incarnonFormActive && weapon.incarnonFormSpectral),
    incarnonLines: [],
    collected: emptyCollected(),
    sources: [],
    plainHeadshots: plainHeadshots({ weapon, mode, incarnonFormActive }, Boolean(build.heavyAttack)),
    comboMultiplier: comboMultiplierOf(snapshot, weapon, build),
    windUp: 0,
    directShare: 1,
    attackCombo: 1,
    strengthSources: [],
    singleExplosion: null,
    setPieces: new Map(),
    reloadBuffs: new Set(),
  };
  useIncarnonProfile(r);
  if (explosion) r.stats = explosionProfile(r.stats, explosion.stats);
  const heavyWarning = useHeavyAttack(r, Boolean(throwMode));
  const elementBonus = weaponElementBonus(weapon, build.elementBonus);
  const bonusWarning = elementBonusWarning(weapon, build.elementBonus);
  useElementBonus(r, elementBonus);
  const aoeWarning = explosion ? null : useRadial(r, resolved.stats);
  if (explosion) r.directShare = 0;
  // The explosion alone is one hit a shot, whatever multishot the build has.
  if (ignoresMultishot(weapon.name, explosionAlone(mode, explosion))) addTo(r.collected.byTarget, 'multishotLock', 1);
  const innateProcs = explosion ? snapshot.forcedProcs?.[weapon.name]?.[explosion.name] ?? [] : innateProcsOf(snapshot, weapon, mode, incarnonFormActive);
  for (const type of innateProcs) r.collected.forcedProcs.push({ type, chance: 1, requiresCrit: false });
  if (perShotOf(r) < 1) r.collected.ammoMultipliers.push(1 - perShotOf(r));
  const noThrow = throwing && !build.mode && !throwMode ? `${weapon.name} has no throw attack; "throwing" ignored` : null;
  r.collected.warnings.push(...[aoeWarning, noThrow, bonusWarning, radial.warning, heavyWarning, explosion ? null : clusterNote(weapon, mode)].filter((warning) => warning !== null));
  return { r, innateProcs, elementBonus };
}


/** The Incarnon form's direct share: the data's at the blast centre, more where the falloff has taken part of its explosions (addIncarnonExtra). */
function formDirectShare({ incarnonFormExtra: extras = [], incarnonFormDirectShare: centre = 1 }: WeaponData, aoeDistance = 0): number {
  const total = (factor: (extra: (typeof extras)[number]) => number): number => extras.reduce((sum, extra) => sum + factor(extra) * Object.values(extra.damage).reduce((all, value) => all + value, 0), 0);
  const whole = total(() => 1);
  const left = whole > 0 ? total(({ falloff }) => (falloff ? falloffFactor(falloff, aoeDistance) : 1)) / whole : 0;
  return centre > 0 ? centre / (centre + (1 - centre) * left) : 0;
}

/**
 * The radial hit: the arsenal block's own, or the summed radial modes. The Incarnon form carries
 * its own radial second hit with its own falloff; the base weapon's must not be applied on top.
 * Sets the direct share and the profile at the requested AoE distance; returns a warning when
 * there is no falloff data for that distance.
 */
function useRadial(r: Resolving, modeStats: WeaponStats): string | null {
  const { weapon, mode } = r;
  if (r.incarnonFormActive) {
    r.directShare = formDirectShare(weapon, r.build.aoeDistance);
    return null;
  }
  const radial = radialOf(weapon, mode);
  const distance = r.build.aoeDistance;
  const atDistance = distance !== undefined && distance >= 0;
  const falloff = radial?.falloff && atDistance ? falloffFactor(radial.falloff, distance) : 1;
  const single = radial !== null && radial !== mode && mode !== null && ignoresMultishot(weapon.name, radial.name);
  const radialFactor = single ? falloff * (r.build.explosionPerPellet ?? 1) : falloff;
  if (single) r.singleExplosion = scaledRadial(radial.stats, radialFactor);
  r.directShare = radial ? directShareOf(radial, radialFactor, modeStats) : 1;
  if (radial && radialFactor !== 1) r.stats = radialAtFactor(r.stats, radial, radialFactor);
  return atDistance && !radial?.falloff ? `no AoE falloff data for ${weapon.name}` : null;
}

/** A radial hit's stats with its damage scaled. */
const scaledRadial = (stats: WeaponStats, factor: number): WeaponStats => ({ ...stats, ...Object.fromEntries(DAMAGE_TYPES.map((type) => [type, (lookup(stats, type) ?? 0) * factor])) });

/** The arsenal block counts the radial hit at the blast centre: its portion swapped for the falloff-reduced value. */
function radialAtFactor(stats: WeaponStats, radial: WeaponMode, radialFactor: number): WeaponStats {
  const adjusted: WeaponStats = { ...stats };
  for (const type of DAMAGE_TYPES) {
    const component = lookup(radial.stats, type) ?? 0;
    if (component !== 0) adjusted[type] = (lookup(stats, type) ?? 0) - component + component * radialFactor;
  }
  return adjusted;
}

/**
 * Direct-only multipliers (Condition Overload, Galvanized Aptitude) must not scale the radial hit
 * (wiki: "never worked on AoE"). They are linear, so scaling the bonus by the direct share of base
 * damage gives the exact total.
 */
function directShareOf(radial: WeaponMode, radialFactor: number, modeStats: WeaponStats): number {
  const radialLeft = baseSum(radial.stats) * radialFactor;
  const directPart = Math.max(0, baseSum(modeStats) - baseSum(radial.stats));
  return radialLeft > 0 ? directPart / (directPart + radialLeft) : 1;
}

/**
 * Whether a mod can go on the weapon, with a warning when it cannot: the game will not equip it, so
 * it adds nothing (#144). Also warns when it clashes with one already equipped.
 */
function checkModFits(r: Resolving, mod: ModData, fits: ReturnType<typeof modFitter>, equipped: string[]): boolean {
  const { weapon, collected } = r;
  if (!fits(mod)) {
    collected.warnings.push(`${mod.name} does not fit a ${weapon.type} (${weapon.modClasses.join('/')}); ignored`);
    collected.modsThatDoNotFit.push(mod.name);
    return false;
  }
  if (mod.incompatible.some((other) => equipped.includes(other))) {
    collected.warnings.push(`${mod.name} cannot be equipped with ${mod.incompatible.filter((o) => equipped.includes(o)).join(', ')}`);
  }
  return true;
}

/** A mod's effect sources: its card, and the ammo lines the card text does not give (ammo.ts), already at the equipped rank. */
function modSources(r: Resolving, mod: ModData, rank: number | undefined): Source[] {
  // Necrophagic Vigor does not scale linearly with rank and depends on the frame's health.
  const vigor = mod.name === 'Necrophagic Vigor';
  const effects = vigor ? necrophagicVigor(rank ?? mod.maxRank, maxHealth(r.snapshot, r.build), r.build.stackMode === 'max') : mod.effects;
  const sources: Source[] = [{
    name: mod.name, maxRank: vigor ? 0 : mod.maxRank, rank, effects,
    partial: mod.partial, incompatible: mod.incompatible, set: mod.set, kind: 'mod',
  }];
  const ammo = modAmmoEffects(mod.name, rank ?? mod.maxRank, mod.maxRank);
  if (ammo.length) sources.push(plainSource(mod.name, ammo, 'mod'));
  return sources;
}

function addModSources(r: Resolving): void {
  const fits = modFitter(r.weapon);
  const equipped: string[] = [];
  for (const entry of r.build.mods) {
    const wanted = typeof entry === 'string' ? entry : entry.name;
    const mod = byExactName(r.snapshot.mods, wanted);
    if (!mod) {
      r.collected.warnings.push(`mod not found: ${wanted}`);
      continue;
    }
    if (!checkModFits(r, mod, fits, equipped)) continue;
    equipped.push(mod.name);
    r.sources.push(...modSources(r, mod, typeof entry === 'string' ? undefined : entry.rank));
  }
}

/** The arcanes of its type an exalted weapon cannot equip (wiki: Akimbo Slip Shot, Whipclaw, Shattered Lash, Landslide, Blade Storm), and why. */
function exaltedArcaneMisfit(weapon: WeaponData, arcane: string): string | null {
  if (!weapon.exalted) return null;
  if (arcane === 'Akimbo Slip Shot') return 'an exalted weapon';
  if (arcane === 'Melee Animosity' && hasAbilityCombo(weapon)) return 'no heavy attacks';
  if (arcane === 'Melee Crescendo' && weapon.tags?.includes('NO_FINISHER')) return 'no finishers';
  return null;
}

/** Why a weapon arcane cannot go on this weapon, if it cannot: the game will not equip it, so it adds nothing. */
function arcaneMisfit(weapon: WeaponData, arcane: ArcaneData, allowed: string[]): string | null {
  if (!allowed.length) return `${weapon.name} takes no arcanes; ${arcane.name} ignored`;
  if (arcane.slot && !allowed.includes(arcane.slot)) return `${arcane.name} is a ${arcane.slot} arcane and does not fit a ${weapon.category} weapon; ignored`;
  if ((arcane.slot === 'bow' && weapon.type !== 'Bow') || (arcane.slot === 'shotgun' && weapon.type !== 'Shotgun')) {
    return `${arcane.name} is a ${arcane.slot} arcane and does not fit a ${weapon.type}; ignored`;
  }
  const barred = exaltedArcaneMisfit(weapon, arcane.name);
  if (barred) return `${arcane.name} cannot go on ${weapon.name} (${barred}); ignored`;
  // Update 45: "This Arcane cannot be equipped on battery weapons, such as the Haalvu."
  if (arcane.name === 'Primary Plated Round' && isBatteryWeapon(weapon.name)) return `${arcane.name} cannot go on a battery weapon (${weapon.name}); ignored`;
  return null;
}

function arcaneGroupFull(weapon: WeaponData, arcane: ArcaneData, { group, size, taken }: { group: string; size: number; taken: string[] }): string {
  if (weapon.category === 'archgun') return `${arcane.name}: an arch-gun holds one ${group} arcane, and ${taken[0]} already fills it`;
  if (size > 1) return `${arcane.name}: only two ${group} arcanes fit, and ${taken.join(' and ')} already fill them`;
  const slot = group === 'modular' ? `${String(arcane.slot)} ` : '';
  return `${arcane.name}: a weapon holds one ${slot}arcane, and ${taken[0]} already fills the slot`;
}

/**
 * Weapon arcanes: the slot has to match the weapon (Primary/Secondary/Melee/Bow/Shotgun), and a
 * weapon holds one arcane per slot type. Arch-guns are the exception with two: one Primary and
 * one Secondary arcane, each unlocked by an Archgun Arcane Adapter (wiki: Arcane Enhancement).
 * Zaw and kitgun arcanes sit in a slot of their own; an amp holds two amp arcanes, and the
 * Operator two of their own. Returns Primary Compression's rank when it is equipped.
 */
function addWeaponArcanes(r: Resolving): number | null {
  const { weapon, collected, build } = r;
  const allowed = arcaneSlotsOf(weapon);
  const usedGroups = new Map<string, string[]>();
  let compressionRank: number | null = null;
  for (const entry of build.arcanes ?? []) {
    const wanted = typeof entry === 'string' ? entry : entry.name;
    const rank = typeof entry === 'string' ? undefined : entry.rank;
    const arcane = byExactName(r.snapshot.arcanes, wanted);
    if (!arcane) {
      collected.warnings.push(`arcane not found: ${wanted}`);
      continue;
    }
    const misfit = arcaneMisfit(weapon, arcane, allowed);
    if (misfit) {
      collected.warnings.push(misfit);
      continue;
    }
    // Each arcane takes a place in its slot group; a warning when the group is already full.
    const { group, size } = arcaneGroupOf(weapon, arcane.slot ?? '');
    const taken = usedGroups.get(group) ?? [];
    if (taken.length >= size) collected.warnings.push(arcaneGroupFull(weapon, arcane, { group, size, taken }));
    usedGroups.set(group, [...taken, arcane.name]);
    if (arcane.name === 'Primary Compression') compressionRank = Math.min(rank ?? arcane.maxRank, arcane.maxRank);
    // Values come at the equipped rank already (arcanes.ts), so no further rank scaling.
    const effects = arcaneEffectsAt(arcane, rank, { heavyAttack: Boolean(build.heavyAttack), dualPistols: takesSlipShot(weapon), comboMultiplier: r.comboMultiplier });
    const without = effects.length ? null : noEffectWarning(arcane.name);
    if (without) collected.warnings.push(without);
    r.sources.push(plainSource(arcane.name, effects, 'weaponArcane'));
  }
  return compressionRank;
}

type IncarnonOption = Snapshot['incarnons'][string][number];

/** Accepts "EVO2", "EVO2:1" (option index) and "EVO2:Lone Blade" (option name). */
function incarnonChoice(options: IncarnonOption[], choice: string): IncarnonOption | undefined {
  const separator = choice.indexOf(':');
  const tierPart = separator >= 0 ? choice.slice(0, separator) : null;
  const restPart = separator >= 0 ? choice.slice(separator + 1) : choice;
  const sameTier = options.filter((option) => !tierPart || normalizeName(option.tier) === normalizeName(tierPart));
  let chosen = sameTier.find((option) => normalizeName(option.name) === normalizeName(restPart));
  if (!chosen && /^\d+$/.test(restPart)) chosen = lookup(sameTier, Number(restPart));
  if (!chosen && !tierPart) chosen = options.find((option) => normalizeName(option.name) === normalizeName(choice));
  return chosen;
}

/** Incarnon evolutions: only weapons with a tree in the dataset have options. */
function addIncarnonSources(r: Resolving): void {
  const choices = r.build.incarnon ?? [];
  if (!choices.length) return;
  const options = lookup(r.snapshot.incarnons, r.weapon.name) ?? [];
  if (!options.length) r.collected.warnings.push(`no Incarnon data for ${r.weapon.name}`);
  for (const choice of choices) {
    // "form" uses the transformed profile with no evolution perks, for weapons whose tree is
    // not in the dataset (Okina Prime shares Okina's on the wiki but has no page of its own).
    // "form" is the transformation switch (Evo 1), not a perk.
    if (normalizeName(choice) === 'form') {
      if (choices.length === 1) r.incarnonLines.push('form only, no evolution perks');
      continue;
    }
    const chosen = incarnonChoice(options, choice);
    if (!chosen) {
      r.collected.warnings.push(`unknown Incarnon option: ${choice}`);
      continue;
    }
    r.incarnonLines.push(`${chosen.tier} ${chosen.name}`);
    r.sources.push(plainSource(`Incarnon: ${chosen.name}`, [...(chosen.effects as Effect[]), ...incarnonAmmoEffects(r.weapon, chosen.name)], 'incarnon'));
  }
}

/**
 * Riven: values depend on the weapon's disposition, so it is resolved per weapon. It can sit
 * between the mods (rivenSlot): its elements then pair in that slot's place. Returns its lines.
 */
function addRivenSource(r: Resolving, modSourceCount: number): string[] {
  const { build, weapon, collected } = r;
  if (!build.riven) return [];
  if (!hasRivenSlot(weapon)) {
    collected.warnings.push(`${weapon.name} ${weapon.exalted ? 'is an exalted weapon and ' : ''}has no riven slot; riven ignored`);
    return [];
  }
  const riven = rivenEffects(r.snapshot, weapon, build.riven);
  for (const warning of riven.warnings) collected.warnings.push(`riven: ${warning}`);
  const source = plainSource('Riven', riven.effects, 'riven');
  if (build.rivenSlot === undefined) r.sources.push(source);
  else r.sources.splice(Math.max(0, Math.min(build.rivenSlot, modSourceCount)), 0, source);
  return riven.lines;
}

type ExaltedSetup = NonNullable<ReturnType<typeof exaltedSetup>>;

/** Exalted weapons: Ability Strength scales the damage, the frame's augments add their part. */
function useExalted(r: Resolving, exalted: ExaltedSetup): void {
  r.collected.warnings.push(...exalted.warnings);
  for (const source of exalted.sources) r.sources.push({ ...source, maxRank: 0, partial: false, incompatible: [], kind: 'buff' });
  if (exalted.scale !== 1) r.stats = { ...r.stats, ...Object.fromEntries(DAMAGE_TYPES.map((type) => [type, (lookup(r.stats, type) ?? 0) * exalted.scale])) };
  if (exalted.element) {
    const physical = PHYSICAL_TYPES.reduce((sum, type) => sum + (lookup(r.stats, type) ?? 0), 0);
    r.stats = { ...r.stats, impact: 0, puncture: 0, slash: 0, [exalted.element]: (lookup(r.stats, exalted.element) ?? 0) + physical };
  }
}

/** Pax Bolt on the kitgun: Ability Strength for an ability cast within 4 s of a headshot kill (wiki: additive with Intensify). */
function paxBoltStrength(r: Resolving): number {
  const equipped = r.weapon.type === 'Kitgun' || r.weapon.modular ? (r.build.arcanes ?? []).map((entry) => (typeof entry === 'string' ? { name: entry } : entry)) : [];
  const bolt = equipped.find((entry) => entry.name === 'Pax Bolt');
  const arcane = bolt && lookup(r.snapshot.arcanes, bolt.name);
  const up = r.build.sourceStacks?.['Pax Bolt'] ?? Number(lookup(r.conditions, 'onWeakPointKill') ?? 0);
  return arcane && up > 0 ? arcaneEffectsAt(arcane, bolt.rank)[0].value : 0;
}

/**
 * Ability Strength from the frame's mods and arcanes, when one of them carries it; null otherwise: an aura or Vitality alone
 * keeps the typed-in figure.
 */
function frameStrengthOf(r: Resolving): number | null {
  const { build } = r;
  if (!build.frameMods?.length && !build.warframeArcanes?.length) return null;
  const conditions = { maxHealth: maxHealth(r.snapshot, build), ...r.conditions };
  const derived = abilityStrengthFromMods(r.snapshot, build.frameMods ?? [], build.warframeArcanes ?? [], { conditions, pinned: build.sourceStacks });
  for (const warning of derived.warnings) r.collected.warnings.push(`frame: ${warning}`);
  r.strengthSources = derived.sources;
  return derived.hasStrengthSource ? derived.strength : null;
}

/**
 * Archon Shards and Ability Strength: shard weapon bonuses join the mod pools; Crimson strength
 * only adds to a strength derived from frame mods (a typed-in strength is the frame's final figure).
 * Pax Bolt adds to either: it is a buff in the mission, in no arsenal's figure.
 */
function addStrengthSources(r: Resolving): { abilityStrength: number; strengthFromFrame: boolean; shards: ReturnType<typeof shardEffects>; exalted: ReturnType<typeof exaltedSetup> } {
  const { build, collected, weapon } = r;
  const frameStrength = frameStrengthOf(r);
  const shards = shardEffects(build.shards, weapon.category);
  for (const warning of shards.warnings) collected.warnings.push(warning);
  const strengthFromFrame = frameStrength !== null;
  const abilityStrength = (frameStrength !== null ? frameStrength + shards.abilityStrength : build.abilityStrength ?? 100) + 100 * paxBoltStrength(r);
  const exalted = exaltedSetup(weapon, {
    strength: abilityStrength, frameMods: [...(build.frameMods ?? []), ...(build.augments ?? [])], frame: build.frame,
    modeName: r.mode?.name ?? weapon.modes[0]?.name, chromaticElement: build.chromaticElement, stackMode: build.stackMode,
  });
  if (exalted) useExalted(r, exalted);
  // Exalted weapons with NO_ATTACK_SPEED and Hound weapons (wiki Akaten: "Attack speed mods have no effect").
  if (hasFixedRate(weapon) || weapon.tags?.includes('HOUND_WEAPON')) r.sources.push(plainSource(weapon.name, [{ target: 'fireRateLock', op: 'add', value: 1, raw: 'Attack speed cannot be modified' }], 'weapon'));
  if (shards.effects.length) r.sources.push(plainSource('Archon Shards', shards.effects, 'shard'));
  return { abilityStrength, strengthFromFrame, shards, exalted };
}

type SniperData = NonNullable<Snapshot['snipers']>[string];

/** Sniper zoom (wiki: Sniper Rifle): each zoom level carries a scoped buff of its own. */
function addZoomSource(r: Resolving, sniper: SniperData | undefined): void {
  const { zoom } = r.build;
  if (!zoom || !isPositive(zoom)) return;
  const level = sniper?.zooms[Math.min(zoom, sniper.zooms.length) - 1];
  if (!level) r.collected.warnings.push(`${r.weapon.name} has no zoom levels in the data; zoom ignored`);
  else r.sources.push(plainSource(`Zoom ${String(level.zoom)}x`, level.effects, 'zoom'));
}

type ArcaneData = Snapshot['arcanes'][string];

/** Why a Warframe arcane adds nothing to this weapon (and whether that is a mistake or just out of scope). */
function warframeArcaneMiss(r: Resolving, wanted: string, arcane: ArcaneData | undefined): { warning?: string; inactive?: string } | null {
  if (!arcane) return { warning: `warframe arcane not found: ${wanted}` };
  if (arcane.slot !== 'warframe') return { warning: `${arcane.name} is a ${String(arcane.slot)} arcane, not a Warframe arcane` };
  const outOfScope = arcaneScopeMiss(arcane.name, r.weapon);
  return outOfScope ? { inactive: `${arcane.name}: only buffs ${outOfScope}` } : null;
}

/** Warframe arcanes also buff the weapon directly (Arcane Avenger: +45% crit chance). */
function addWarframeArcanes(r: Resolving): void {
  const { build, collected } = r;
  // The Residual arcane on the weapon decides the zone's element unless one is given.
  const residualZone = (build.arcanes ?? []).map((entry) => RESIDUAL_ARCANE_ELEMENT[typeof entry === 'string' ? entry : entry.name]).find(Boolean);
  const options = { heavyAttack: Boolean(build.heavyAttack), residualElement: build.residualElement ?? residualZone };
  for (const entry of build.warframeArcanes ?? []) {
    const named = typeof entry === 'string' ? { name: entry } : entry;
    const arcane = byExactName(r.snapshot.arcanes, named.name);
    const miss = warframeArcaneMiss(r, named.name, arcane);
    if (miss?.warning) collected.warnings.push(miss.warning);
    if (miss?.inactive) collected.inactive.push(miss.inactive);
    if (miss || !arcane) continue;
    // Ability Strength is already handled by the strength calculation, so that line is left out.
    const all = arcaneEffectsAt(arcane, named.rank, options);
    const without = all.length ? null : noEffectWarning(arcane.name);
    if (without) collected.warnings.push(without);
    const effects = all.filter((effect) => effect.target !== 'abilityStrength');
    r.sources.push(plainSource(arcane.name, effects, 'warframeArcane'));
  }
}

/** Why a buff gave no effects on this weapon. */
function whyNoBuff(definition: BuffDefinition, weapon: BuffContext & { amp: boolean }): string {
  if (definition.exaltedOnly && !ownAbilityWeapon(definition, weapon)) return `buffs ${String(definition.fixed?.frame)}'s ability weapons only`;
  return definition.fixed?.value === 0 && !weapon.amp ? 'works on amps only' : 'no numbers in the dataset';
}

/** Aura mods name a weapon class when their bonus is for that class only (Rifle Amp, Steel Charge). */
const CLASS_SCOPED_AURA = /\b(?:rifle|pistol|shotgun|sniper|melee|companion)\b/i;

/**
 * Aura mods among the frame mods buff the weapon like a mod of the same stat (Elemental Focus:
 * +12% Status Chance, Worthy Comradery). Melee auras (Steel Charge, Swift Momentum) count on melee
 * weapons only. shortcut: the other class-scoped auras (Rifle Amp, Pistol Amp, Shotgun Amp, Dead
 * Eye) are left out with a warning.
 */
function addAuraSources(r: Resolving): void {
  for (const entry of r.build.frameMods ?? []) {
    const named = typeof entry === 'string' ? { name: entry } : entry;
    const mod = byExactName(r.snapshot.mods, named.name);
    if (!mod?.classes.includes('Aura') || !mod.effects.length) continue;
    const scope = CLASS_SCOPED_AURA.exec(mod.description)?.[0].toLowerCase();
    if (scope === 'melee' && r.weapon.category !== 'melee') {
      r.collected.inactive.push(`${mod.name}: only buffs melee weapons`);
      continue;
    }
    if (scope && scope !== 'melee') {
      r.collected.warnings.push(`${mod.name}: weapon-class auras other than melee are not modelled yet; ignored`);
      continue;
    }
    r.sources.push({ name: mod.name, maxRank: mod.maxRank, rank: named.rank, effects: mod.effects, partial: mod.partial, incompatible: [], kind: 'aura' });
  }
}

/** Why a buff does not work on this weapon category, or null when it does. */
function buffCategoryMiss({ categories, notCategories }: BuffDefinition, category: string): string | null {
  if (categories && !categories.includes(category)) return `${categories.join(' and ')} only`;
  return notCategories?.includes(category) ? `does not work on ${category}s` : null;
}

/** Why a buff does not work on what the build fires (BuffDefinition.notExalted, untilReload), or null when it does. */
function buffWeaponMiss(r: Resolving, definition: BuffDefinition): string | null {
  if (definition.notExalted && r.weapon.exalted) return 'does not work on exalted weapons';
  if (!definition.untilReload) return null;
  if (hasBattery(r)) return 'does not work on battery weapons';
  return r.incarnonFormActive ? 'does not work on Incarnon forms' : null;
}

/** What the buffs read of the build: the weapon class, the hit and the Warframe. */
function buffContextOf(r: Resolving): BuffContext & { amp: boolean } {
  const { build, weapon } = r;
  // An empty field from the UI counts as no frame.
  const frame = build.frame?.trim();
  // The build's frame when it names one, else the weapon's own.
  const ownFrame = weapon.exalted ? lookup(EXALTED, weapon.exalted.family)?.frame : undefined;
  return {
    conditions: r.conditions,
    // An explosion has no direct share: never a weak point hit (Update 32).
    headshot: hitZoneOf(build) === 'head' && r.directShare > 0,
    amp: weapon.category === 'amp',
    melee: weapon.category.includes('melee'),
    frame,
    exaltedFrame: weapon.exalted ? [frame, ownFrame].find(Boolean) : undefined,
    sniper: weapon.type === 'Sniper',
    directShare: r.directShare,
    resupplyElement: build.resupplyElement,
  };
}

/** Warframe buffs from the registry; returns the abilities that apply. */
function addBuffSources(r: Resolving, abilityStrength: number): string[] {
  const { build, collected } = r;
  const activeBuffs: string[] = [];
  const context = buffContextOf(r);
  for (const id of build.buffs ?? []) {
    const definition = buffById(id);
    if (!definition) {
      collected.warnings.push(`unknown buff: ${id}`);
      continue;
    }
    warnNotSubsumable(r, definition);
    const wrongWeapon = buffCategoryMiss(definition, r.weapon.category) ?? buffWeaponMiss(r, definition);
    if (wrongWeapon) {
      collected.warnings.push(`${definition.ability}: ${wrongWeapon}, buff ignored`);
      continue;
    }
    const effects = buffEffects(r.snapshot, definition, abilityStrength, context);
    if (!effects.length) {
      collected.warnings.push(`${definition.ability}: ${whyNoBuff(definition, context)}, buff ignored`);
      continue;
    }
    if (definition.helminth !== undefined && !context.frame) collected.warnings.push(`${definition.ability}: no Warframe chosen, counted at ${r.snapshot.abilities[definition.ability].frame}'s full value (through the Helminth ${String(definition.helminth)}% at 100% Ability Strength)`);
    activeBuffs.push(definition.ability);
    const gated = definition.ramps ? effects.map((effect) => ({ ...effect, condition: effect.condition ?? 'buffRamp', maxStacks: definition.stacks ?? effect.maxStacks })) : effects;
    r.sources.push(plainSource(definition.ability, gated, 'buff'));
  }
  return activeBuffs;
}

/** Helminth: a buff is only available if the frame has it natively or can subsume it. */
function warnNotSubsumable(r: Resolving, definition: BuffDefinition): void {
  const ability = lookup(r.snapshot.abilities, definition.ability);
  const frame = r.build.frame?.trim();
  if (frame && ability && !ownsAbility(frame, ability) && !ability.subsumable && !definition.augment) {
    r.collected.warnings.push(`${definition.ability} belongs to ${ability.frame} and is not subsumable; ${frame} cannot use it`);
  }
}

/**
 * Set Mods: count equipped pieces per set. Sets whose bonus "enhances the mods in this set"
 * (Umbral, Sacrificial) scale those mods' own effect values, so the factor has to be known
 * while effects are collected.
 */
function setPiecesOf(sources: Source[]): Map<string, number> {
  const setPieces = new Map<string, number>();
  for (const source of sources) {
    if (source.set) setPieces.set(source.set, (setPieces.get(source.set) ?? 0) + 1);
  }
  return setPieces;
}

/**
 * An amplify set's factor for one of its mods' effects, at the highest threshold the equipped count
 * reaches: by mod name, else by effect target (`target:factionDamage`, the Kinbound Set), else `*`.
 */
function amplifyFor(r: Resolving, set: string | null | undefined, modName: string, target: string): number {
  if (!set) return 0;
  const bonus = lookup(r.snapshot.setBonuses, set);
  const pieces = r.setPieces.get(set) ?? 0;
  if (bonus?.kind !== 'amplify' || pieces < 2) return 0;
  const thresholds = Object.keys(bonus.amplify ?? {}).map(Number).filter((value) => value <= pieces).sort((a, b) => b - a);
  if (!thresholds.length) return 0;
  const targets = bonus.amplify?.[String(thresholds[0])] ?? {};
  return lookup(targets, modName) ?? lookup(targets, `target:${target}`) ?? lookup(targets, '*') ?? 0;
}

/** More slam damage for each piece; one is a whip mod, the others sit on the Warframe. */
export const NIRA_SET = 'Nira Set';

/** The set bonuses that pieces on the Warframe raise, and the weapons each works on (wiki: Gladiator Set "melee", Vigilante Set "Primary Weapons"). */
const FRAME_SETS: Record<string, string> = { 'Gladiator Set': 'melee', 'Vigilante Set': 'primary', [NIRA_SET]: 'melee' };

/** A set's pieces on the Warframe that count for this weapon (Vigilante Vigor, Gladiator Resolve). */
export function framePiecesOf(snapshot: Snapshot, build: Pick<Build, 'frameMods'>, weapon: Pick<WeaponData, 'category'>, set: string): number {
  if (lookup(FRAME_SETS, set) !== weapon.category) return 0;
  const names = (build.frameMods ?? []).map((entry) => (typeof entry === 'string' ? entry : entry.name));
  return names.filter((name) => byExactName(snapshot.mods, name)?.set === set).length;
}

/** Table-style set bonuses at the highest threshold reached (Gladiator, Vigilante), the Warframe's pieces included. */
function setValue(r: Resolving, set: string): number {
  const pieces = (r.setPieces.get(set) ?? 0) + framePiecesOf(r.snapshot, r.build, r.weapon, set);
  if (pieces < 1) return 0;
  const bonus = lookup(r.snapshot.setBonuses, set);
  if (bonus?.kind !== 'table' || !bonus.table) return 0;
  const thresholds = Object.keys(bonus.table).map(Number).filter((value) => value <= pieces).sort((a, b) => b - a);
  return thresholds.length ? lookup(bonus.table, String(thresholds[0])) ?? 0 : 0;
}

/** Shortest recharge delay of a battery weapon (wiki Reload). */
export const BATTERY_MIN_DELAY = 0.5;

const RELOAD_CONDITION = /\bonReload(Empty)?\b/;

/** Rounds one shot spends before Ammo Efficiency: a beam's 0.5 a tick (roundsPerTick); the Incarnon form has its own charges. */
const perShotOf = (r: Pick<Resolving, 'weapon' | 'mode' | 'incarnonFormActive'>): number => (r.incarnonFormActive ? 1 : roundsPerTick(r.weapon, r.mode));

/** reloadConditionUptime, 0 on a battery: it never reloads, so reload-triggered mods and arcanes never fire (wiki Pax Charge, Fulmin). */
const reloadUptime = (r: Resolving, seconds: number): number => (hasBattery(r) ? 0 : reloadConditionUptime({ ...r.stats, magazineSize: r.stats.magazineSize / perShotOf(r) }, seconds));

/** A built-in battery weapon (traits.ts), or Pax Charge on a kitgun. Read off the build, not the bonus pools: reload effects are gated before the arcanes are collected. */
const hasBattery = (r: Resolving): boolean => isBatteryWeapon(r.weapon.name)
  || (Boolean(r.weapon.modular?.kind.startsWith('kitgun')) && weaponArcaneNames(r.build).includes(normalizeName('Pax Charge')));

/** The build's weapon arcane names, normalized: arcane lookup ignores case. */
const weaponArcaneNames = (build: Build): string[] => (build.arcanes ?? []).map((entry) => normalizeName(typeof entry === 'string' ? entry : entry.name));

/**
 * On-reload effects: up for the share of the fight after a reload, or at the fight moment the build
 * names (Build.reloadedAgo, Build.reloadFight; #127). Plated Round counts the shots inside its own
 * window (platedRoundOf), so its gate is only whether a reload has happened.
 */
function reloadGate(r: Resolving, source: Source, effect: Effect, counted: number): number {
  if (!RELOAD_CONDITION.test(effect.condition ?? '')) return 1;
  const plated = effect.target === 'platedRound';
  const seconds = plated ? Infinity : reloadBuffSeconds(effect.raw);
  const { reloadedAgo, reloadFight } = r.build;
  // Wiki Arcane Awakening: a battery cannot trigger a Warframe arcane's reload buff, but keeps one
  // started by reloading another weapon, so only a fight moment the build names turns it on.
  // shortcut: held for the whole fight, not timed out by the simulation; time it if a build ever cares.
  if (counted > 0 && source.kind === 'warframeArcane' && hasBattery(r)) {
    if (reloadedAgo !== undefined) return reloadedAgo < seconds ? 1 : 0;
    return reloadFight ? reloadUptimeIn(reloadFight.seconds, reloadFight.first, reloadFight.cycle, seconds) : 0;
  }
  const steady = reloadUptime(r, seconds);
  if (steady === 0 || counted === 0) return 0;
  r.reloadBuffs.add(seconds);
  if (reloadedAgo !== undefined) return reloadedAgo < seconds ? 1 : 0;
  if (reloadFight) return reloadUptimeIn(reloadFight.seconds, reloadFight.first, reloadFight.cycle, seconds);
  return plated ? 1 : steady;
}

/** Pellets of a shot with the multishot gathered so far; the player (or a search that cannot know them yet) can give the number. */
const pelletsOf = (r: Resolving): number => Number(lookup(r.conditions, 'pelletsPerShot')
  ?? r.stats.multishot * (1 + (r.collected.byTarget.get('multishotLock') ? 0 : r.collected.byTarget.get('multishot') ?? 0)));

/**
 * Primed Chamber: only the first shot of each magazine gets it, so a shot averages 1/magazine of the bonus.
 * shortcut: unmodded magazine, magazine mods over-credit it slightly; read the modded one if a sniper build ever cares.
 */
export const firstShotShare = (stats: Pick<WeaponStats, 'magazineSize'>): number => 1 / Math.max(1, stats.magazineSize);

/** Stacks of an effect counted now, times the share of the fight its condition is up. */
function effectStacks(r: Resolving, source: Source, effect: Effect): number {
  const { build, stats } = r;
  if (effect.minPellets && pelletsOf(r) < effect.minPellets - 1e-9) return 0;
  const counted = conditionStacks(effect, r.conditions, { mode: build.stackMode ?? 'custom', override: build.sourceStacks?.[source.name], hit: hitZoneOf(build) });
  // Eternal Onslaught: switched on, it is up for the share of the amp's energy cycle spent depleted.
  // Ammo Efficiency stretches that cycle; collectEffects gathers it before this effect.
  return counted * (effect.condition === 'on_energy_depleted' ? energyDepletedUptime(stats, ammoCost(r.collected.byTarget.get('ammoEfficiency') ?? 0, r.collected.ammoMultipliers)) : 1)
    * reloadGate(r, source, effect, counted)
    * (effect.condition === 'firstShot' ? firstShotShare(stats) : 1);
}

/** Records a conditional effect's source for the stack picker: its cap, conditions and stacks counted now. */
function noteConditional(r: Resolving, conditional: Map<string, ConditionalSource>, source: Source, { effect, stacks }: { effect: Effect & { condition: string }; stacks: number }): void {
  const entry = conditional.get(source.name) ?? { name: source.name, kind: source.kind, cap: 1, stacks: 0, conditions: new Set<string>() };
  entry.cap = Math.max(entry.cap, effect.maxStacks ?? 1);
  entry.conditions.add(effect.condition);
  conditional.set(source.name, entry);
  entry.stacks = Math.max(entry.stacks, effect.perStatusType ? stacks / statusTypesOf(r.conditions) : stacks);
}

/** Why an effect counts for nothing now (no stacks, or the other Incarnon form), if it does not count. */
function inactiveReason(r: Resolving, source: Source, effect: Effect, stacks: number): string | null {
  if (stacks === 0) {
    const neverReloads = RELOAD_CONDITION.test(effect.condition ?? '') && reloadUptime(r, Infinity) === 0;
    const note = source.kind === 'warframeArcane' && hasBattery(r) ? ' (this weapon cannot trigger it itself; reload another weapon)' : ' (this weapon never reloads in a fight)';
    return `${source.name}: ${effect.raw}${neverReloads ? note : ''}`;
  }
  // Incarnon perks scoped to one form (wiki: "for Incarnon Form", "does not apply to the Incarnon form").
  if (effect.form && (effect.form === 'incarnon') !== r.incarnonFormActive) {
    return `${source.name}: ${effect.raw} (${effect.form === 'incarnon' ? 'Incarnon form only' : 'not in the Incarnon form'})`;
  }
  if (effect.statusTypesBelow !== undefined && statusTypesOf(r.conditions) >= effect.statusTypesBelow) {
    return `${source.name}: ${effect.raw} (the target has ${String(effect.statusTypesBelow)} or more status types)`;
  }
  return null;
}

/**
 * A melee Incarnon form fires spectral projectiles, and the wiki states those hits take no melee
 * damage bonus: Pressure Point, Arcane Fury, the stance and the combo multiplier do nothing.
 * Elemental, faction, crit, status and Condition Overload still apply, so only plain "melee
 * damage" rolls are dropped.
 */
function spectralIgnores(r: Resolving, source: Source, effect: Effect): boolean {
  return r.spectralForm && effect.target === 'baseDamage' && !effect.flat && !effect.perStatusType && !effect.overloadBucket
    && (source.kind === 'riven' || /melee damage/i.test(effect.raw));
}

/** Coda Motovore (wiki): Impact, Puncture and Slash mods are six times as strong. */
function motovoreFactor(r: Resolving, source: Source, effect: Effect): number {
  return r.weapon.name === 'Coda Motovore' && source.kind === 'mod' && effect.target === 'element'
    && (PHYSICAL_TYPES as readonly string[]).includes(effect.element ?? '') ? 6 : 1;
}

/** ResolvedBuild.vulnerable. */
function vulnerableTo(r: Resolving): ResolvedBuild['vulnerable'] {
  const more = DAMAGE_TYPES.map((type) => [type, r.collected.byTarget.get(`vulnerability:${type}`) ?? 0] as const);
  return Object.fromEntries(more.filter(([, value]) => value > 0));
}

/** ResolvedBuild.overloadScale. */
const overloadScaleOf = (r: Resolving): number => r.directShare * (r.incarnonFormActive ? 1 : overloadShare(r.weapon.name, r.mode?.name ?? null, r.attackCombo));

/** An effect's value with every scaling: rank, stacks, combo, bows, set, direct share, Motovore. */
function scaledEffectValue(r: Resolving, source: Source, effect: Effect, stacks: number): number {
  const rankFraction = source.maxRank > 0 ? rankScale({ maxRank: source.maxRank } as ModData, source.rank) : 1;
  // Combo-scaling mods scale with (multiplier - 1): at 12x, Blood Rush is +40% x 11.
  const comboFactor = effect.scalesWithCombo ? Math.max(0, r.comboMultiplier - 1) : 1;
  // "(x2 for Bows)": the mod text doubles the effect on bows.
  const bowFactor = effect.doublesForBows && /bow/i.test(r.weapon.type) ? 2 : 1;
  const setFactor = 1 + amplifyFor(r, source.set, source.name, effect.target);
  const directOnly = effect.perStatusType || effect.overloadBucket ? overloadScaleOf(r) : 1;
  // A hit that holds both counts it for the explosion's share of the damage, like the direct hit's bonuses for theirs.
  const explosionOnly = effect.explosionOnly ? 1 - r.directShare : 1;
  return effect.value * rankFraction * stacks * comboFactor * bowFactor * setFactor * directOnly * explosionOnly * motovoreFactor(r, source, effect) * heavyFactor(r, source, effect);
}

/**
 * On a heavy attack (wiki: Melee, Interactions with Heavy Attacks): True Steel's family ("x2 for
 * Heavy Attacks") and a melee riven's Critical Chance count twice. Incarnon flat base damage skips
 * the heavy attack multiplier but takes the combo one (useHeavyAttack scaled the profile before it).
 */
function heavyFactor(r: Resolving, source: Source, effect: Effect): number {
  if (!r.build.heavyAttack || r.spectralForm) return 1;
  if (effect.target === 'critChance' && (/x2 for heavy attacks/i.test(effect.raw) || (source.kind === 'riven' && r.weapon.category === 'melee'))) return 2;
  return effect.target === 'baseDamage' && effect.flat ? r.comboMultiplier : 1;
}

const addTo = (map: Map<string, number>, key: string, value: number): void => {
  map.set(key, (map.get(key) ?? 0) + value);
};

/** A melee slam, heavy or not, as an attack of its own. */
export const isSlam = (mode: Pick<WeaponMode, 'name'> | null | undefined): boolean => mode?.name.includes('Slam Attack') ?? false;

/**
 * Damage bonuses for one attack only: where each goes on it, and what the user is told on another. Most join the base damage
 * bucket; those of a magazine's first shot and of slams add to each other and multiply everything else, in a pool of their own.
 */
const ATTACK_ONLY: Record<string, { pool: 'baseDamage' | 'attackDamage'; counts: (r: Resolving) => boolean; otherwise: string }> = {
  // "Throw Damage" (Power Throw) counts on the thrown glaive only, like any other damage bonus there.
  // shortcut: the bounce and recall explosions are left out; the wiki only names the thrown hit.
  throwDamage: { pool: 'baseDamage', counts: (r) => r.mode?.trigger === 'Thrown', otherwise: 'throws only: tick "throwing"' },
  // Killing Blow: "Damage bonus is additive to mods such as Pressure Point" (wiki), on heavy attacks;
  // on a glaive only the explosion, it "will not affect the damage of the thrown weapon itself".
  heavyAttackDamage: { pool: 'baseDamage', counts: (r) => Boolean(r.build.heavyAttack) && r.mode?.trigger !== 'Thrown', otherwise: "heavy attacks only, not a glaive's thrown hit" },
  // Primed Chamber: "applied multiplicatively after all other modifiers from mods and abilities" (wiki).
  // Patch 43.5: "Fixed the Vectis Incarnon Form benefitting from Primed Chamber on every shot".
  firstShotDamage: { pool: 'attackDamage', counts: (r) => !r.incarnonFormActive, otherwise: 'not in the Incarnon form' },
  // Seismic Wave: "multiplicative to base damage" (wiki).
  slamAttackDamage: { pool: 'attackDamage', counts: (r) => isSlam(r.mode), otherwise: 'slam attacks only: pick one as the attack' },
};

/** One effect of ATTACK_ONLY into its pool, or onto the inactive list; false for any other effect. */
function routeAttackDamage(r: Resolving, source: Source, effect: Effect, value: number): boolean {
  const rule = lookup(ATTACK_ONLY, effect.target);
  if (!rule) return false;
  if (rule.counts(r)) addTo(r.collected.byTarget, rule.pool, value);
  else r.collected.inactive.push(`${source.name}: ${effect.raw} (${rule.otherwise})`);
  return true;
}

/**
 * Effects kept apart from the bonus pools: throw damage, timed ammo buffs (their value is the
 * chance per event, ammo.ts), ammo multipliers, extra hits, base-stat adds. False for any other effect.
 */
function routeSpecial(r: Resolving, source: Source, effect: Effect, value: number): boolean {
  const { collected } = r;
  if (routeAttackDamage(r, source, effect, value)) return true;
  if (effect.target === 'ammoBuff' && effect.ammoBuff) {
    if (value > 0) collected.ammoBuffs.push({ ...effect.ammoBuff, name: source.name, chance: value });
  } else if (effect.target === 'extraHit' && effect.element) {
    collected.extraHits.push({ type: effect.element, share: value });
    // Xata's Void rolls the weapon's status chance instead (shotOf).
    if (effect.element !== 'void') collected.forcedProcs.push({ type: effect.element, chance: 1, requiresCrit: false, extraHit: value });
  } else if (effect.target === 'ammoEfficiencyMult') {
    collected.ammoMultipliers.push(value);
  } else if (effect.base || effect.critChanceBelow !== undefined) {
    // Incarnon "Increase Base Critical Chance by +16%": the weapon's base stat grows before mods
    // multiply it. A crit-chance gate ("With Critical Chance Below 50%") waits for the final crit.
    collected.baseAdds.push({ target: effect.target, value, base: Boolean(effect.base), critChanceBelow: effect.critChanceBelow, label: `${source.name}: ${effect.raw}` });
  } else {
    return false;
  }
  return true;
}

/**
 * Per-status-type damage: on most attacks it joins the Serration bucket and skips the final
 * multipliers (wiki: Condition Overload (Mechanic), "Adding"); listed attacks multiply.
 */
function routeOverload(r: Resolving, effect: Effect, value: number): boolean {
  if (!(effect.perStatusType || effect.overloadBucket) || effect.op !== 'add') return false;
  if (effect.target !== 'directDamage' && effect.target !== 'baseDamage') return false;
  const target = overloadMultiplies(r.weapon.name, r.mode?.name ?? null, r.incarnonFormActive) ? 'directDamage' : 'baseDamage';
  addTo(r.collected.byTarget, target, value);
  addTo(r.collected.byTarget, target === 'baseDamage' ? 'overloadAdd' : 'overloadDirect', value);
  return true;
}

/** Targets whose flat values (no %) have a pool of their own: base damage, blast radius in metres (Volatile Quick Return, #264), rounds (Stinging Truth). */
const FLAT_POOLS = new Set<string>(['baseDamage', 'blastRadius', 'magazine']);
/** Targets with a pool for each damage type. */
const POOLS_BY_TYPE = new Set<string>(['impactProc', 'vulnerability']);

/**
 * An additive effect into its pool. A base element joins the elemental combination; "+60% Impact"
 * boosts that physical type alone, not the whole base; any other element (e.g. "+90% Radiation",
 * Nourish's Viral) adds on top of the total. Incarnon-style flat base
 * damage ("+51 Base Damage"), procs and faction bonuses have pools of their own.
 */
function routeAdd(collected: Collected, effect: Effect, value: number): void {
  const { element } = effect;
  if (effect.target === 'element' && element) {
    if ((BASE_ELEMENTS as readonly string[]).includes(element)) collected.elementBonuses.push({ element: element as BaseElement, amount: value, separate: effect.separate ?? false });
    else if ((PHYSICAL_TYPES as readonly string[]).includes(element)) addTo(collected.byTarget, element, value);
    else addTo(collected.byTarget, `element:${element}`, value);
  } else if (effect.flat && FLAT_POOLS.has(effect.target)) {
    addTo(collected.byTarget, `${effect.target}Flat`, value);
  } else if (effect.target === 'forcedProc' && element) {
    // Hunter Munitions wording: the proc only happens on critical hits.
    collected.forcedProcs.push({ type: element, chance: value, requiresCrit: /critical|crit/i.test(effect.raw) });
  } else if (POOLS_BY_TYPE.has(effect.target) && element) {
    addTo(collected.byTarget, `${effect.target}:${element}`, value);
  } else if (effect.target === 'factionDamage' && effect.faction) {
    addTo(collected.faction, effect.faction, value);
  } else {
    addTo(collected.byTarget, effect.target, value);
  }
}

/** One active effect's value into the pool its target and operation call for. */
function routeEffect(r: Resolving, source: Source, effect: Effect, value: number): void {
  if (routeSpecial(r, source, effect, value) || routeOverload(r, effect, value)) return;
  const { collected } = r;
  switch (effect.op) {
    case 'flat':
      // Flat additions (Arcane Avenger: +45% crit chance) are not scaled by the base stat.
      addTo(collected.byTarget, `${effect.target}Flat`, value);
      break;
    case 'convert':
      if (effect.convertsTo && effect.element) collected.conversions.push({ from: effect.element as BaseElement, to: effect.convertsTo, share: value });
      break;
    case 'mult':
      // "+30% Heat Damage" (Magus Melt) multiplies that damage type only.
      if (effect.target === 'elementMultiplier' && effect.element) {
        collected.elementMultipliers.set(effect.element, (collected.elementMultipliers.get(effect.element) ?? 1) * (1 + value));
      } else {
        collected.byTarget.set(effect.target, (collected.byTarget.get(effect.target) ?? 1) * (1 + value));
      }
      break;
    default:
      routeAdd(collected, effect, value);
      notePhysicalMod(r, source, effect, value);
  }
}

/**
 * A mod's (or the riven's) "+X% Impact/Puncture/Slash": kept apart as `physicalMod:<type>` too,
 * because only that share combines with Tau (pairTau); arcanes, Incarnon perks and the weapon's
 * base physical damage never do (patch notes 45.0).
 * Assumption (#181, not measured): a riven's physical stat counts as a mod, like its elements do.
 */
function notePhysicalMod(r: Resolving, source: Source, effect: Effect, value: number): void {
  const type = effect.element as PhysicalType | undefined;
  if (effect.target !== 'element' || !type || !(PHYSICAL_TYPES as readonly string[]).includes(type) || value <= 0) return;
  if (source.kind !== 'mod' && source.kind !== 'riven') return;
  const { collected } = r;
  addTo(collected.byTarget, `physicalMod:${type}`, value);
  const kind = source.kind;
  if ((lookup(r.stats, type) ?? 0) > 0 && !collected.physicalLeads.some((lead) => lead.source === source.name && lead.kind === kind)) {
    collected.physicalLeads.push({ source: source.name, kind, type });
  }
}

/** Every effect of every source into the bonus pools; the conditional sources and whether the status-type count matters. */
function collectEffects(r: Resolving): { conditional: Map<string, ConditionalSource>; usesStatusTypes: boolean } {
  const conditional = new Map<string, ConditionalSource>();
  let usesStatusTypes = false;
  for (const source of r.sources) if (source.partial) r.collected.unsupported.push(source.name);
  // Last: energy-depleted effects, whose uptime reads the Ammo Efficiency gathered from the rest, and those that count the modded pellets.
  const late: { source: Source; effect: Effect }[] = [];
  for (const source of r.sources) {
    for (const effect of source.effects) {
      if (effect.condition === 'on_energy_depleted' || effect.minPellets) late.push({ source, effect });
      else if (collectEffect(r, conditional, source, effect)) usesStatusTypes = true;
    }
  }
  for (const { source, effect } of late) if (collectEffect(r, conditional, source, effect)) usesStatusTypes = true;
  flatBlastRadius(r);
  // Wiki (Seismic Wave): the set's slam damage adds to the mod's.
  const slamSet = isSlam(r.mode) ? setValue(r, NIRA_SET) : 0;
  if (slamSet > 0) addTo(r.collected.byTarget, 'attackDamage', slamSet);
  return { conditional, usesStatusTypes };
}

/**
 * Flat blast radius (Volatile Quick Return: "+3 Blast Radius", metres; wiki, hotfix 29.5.3 changed it from +100%) as a
 * share of the fired attack's radius, so it widens the blast like a percentage bonus does (#176, #264).
 */
function flatBlastRadius(r: Resolving): void {
  const flat = r.collected.byTarget.get('blastRadiusFlat') ?? 0;
  const end = radialOf(r.weapon, r.mode)?.falloff?.end ?? 0;
  if (flat !== 0 && end > 0) addTo(r.collected.byTarget, 'blastRadius', flat / end);
}

/** One effect into the pools, or onto the inactive list; true when it reads the status-type count. */
function collectEffect(r: Resolving, conditional: Map<string, ConditionalSource>, source: Source, effect: Effect): boolean {
  // Sprint Speed and Energy Max belong to the Warframe (frame-stats.ts): not in the pools, and not in
  // the conditional or inactive lists either, so weapon-only output stays what it was.
  if (isMovementEffect(effect)) return false;
  const stacks = effectStacks(r, source, effect);
  const { condition } = effect;
  if (condition) noteConditional(r, conditional, source, { effect: { ...effect, condition }, stacks });
  const reason = inactiveReason(r, source, effect, stacks);
  // A status-type limit reads the count when it closes the gate too: the count decides again on the next pass.
  const readsStatusTypes = stacks > 0 && effect.statusTypesBelow !== undefined;
  if (reason !== null) {
    r.collected.inactive.push(reason);
    return readsStatusTypes;
  }
  if (effect.timed) r.collected.timed ??= { name: source.name, ...effect.timed };
  if (spectralIgnores(r, source, effect)) r.collected.inactive.push(`${source.name}: ${effect.raw} (spectral hits ignore melee damage)`);
  else if (r.plainHeadshots && effect.target === 'weakPointDamage') r.collected.inactive.push(`${source.name}: ${effect.raw} (this shot deals no extra damage on weak points)`);
  else routeEffect(r, source, effect, scaledEffectValue(r, source, effect, stacks));
  return Boolean(effect.perStatusType) || readsStatusTypes;
}

type Bonus = (target: string) => number;
const bonusReader = (collected: Collected): Bonus => (target) => collected.byTarget.get(target) ?? 0;

/**
 * Coda Motovore: the strongest physical bonus picks the wheel. Impact: +40% Attack Speed;
 * Slash: +100% Status Chance; Puncture: +1.5 m range (no damage). Returns the trait line.
 */
function motovoreWheel(r: Resolving, bonus: Bonus): string | null {
  if (r.weapon.name !== 'Coda Motovore') return null;
  const strongest = (['impact', 'puncture', 'slash'] as const).reduce<'impact' | 'puncture' | 'slash'>((best, type) => (bonus(type) > bonus(best) ? type : best), 'impact');
  if (bonus(strongest) > 0 && strongest !== 'puncture') {
    const [target, value] = strongest === 'impact' ? ['fireRate', 0.4] : ['statusChance', 1];
    r.collected.byTarget.set(target, bonus(target) + value);
    return `${strongest[0].toUpperCase()}${strongest.slice(1)} wheel (strongest physical mod): +${String(value * 100)}% ${strongest === 'impact' ? 'Attack Speed' : 'Status Chance'}`;
  }
  return null;
}

/** Base-stat bonuses (Incarnon) go into the profile the mods then multiply. */
function applyBaseAdds(r: Resolving): void {
  for (const add of r.collected.baseAdds) {
    const key = lookup(BASE_STAT, add.target);
    if (!add.base || add.critChanceBelow !== undefined || !key) continue;
    r.stats = { ...r.stats, [key]: (r.stats[key] ?? 0) + add.value };
  }
  if (r.build.quantize !== false) r.stats = { ...r.stats, critMultiplier: quantizeCritBase(r.stats.critMultiplier) };
}

/** Attacks the arcane's table names whose explosion the weapon data leave out or give another radius (Secura Penta: 6 m, the table 4 m). */
const COMPRESSED_ATTACKS: Record<string, RegExp> = {
  Alternox: /^Alt-Fire/, 'Alternox Prime': /^Alt-Fire/, Arbucep: /Attack/, 'Artemis Bow': /^Concentrated Arrow/, 'Artemis Bow Prime': /^Concentrated Arrow/,
  Komorex: /Attack/, Miter: /^Charged Shot/, Panthera: /^Normal Attack/, Quanta: /^Cube/, 'Quanta Vandal': /^Cube/, 'Tenet Quanta': /^Cube/,
  'Secura Penta': /^Grenade/, Simulor: /^Orb/, 'Synoid Simulor': /^Orb/,
};

/** The row of Primary Compression's table for the attack fired: the one with the radius of its explosion. An attack without a row gets nothing (#566). */
function compressionEntry(r: Resolving): NonNullable<Snapshot['compression']>[string][number] | undefined {
  const table = r.snapshot.compression ?? {};
  // Archguns are calculated for the ground (#470), where some explosions are smaller: the table's "(Atmosphere)" row.
  const rows = lookup(table, `${r.weapon.name} (Atmosphere)`) ?? lookup(table, r.weapon.name) ?? [];
  // The Incarnon form's attacks have rows of their own (Braton's "Incarnon Form + AoE"); Torid's form has none (wiki: 0%, Doesn't Work).
  const entries = rows.filter((entry) => /incarnon/i.test(entry.attack) === r.incarnonFormActive);
  const mode = r.mode ?? arsenalAttack(r.weapon);
  const radii = explosionsOf({ ...r, mode }).map(({ falloff }) => falloff.end);
  const fired = (mode ?? lookup(r.weapon.modes, 0))?.name ?? '';
  return entries.find((entry) => radii.some((radius) => Math.abs(radius - entry.radius) < 0.05))
    ?? (lookup(COMPRESSED_ATTACKS, r.weapon.name)?.test(fired) ? entries[0] : undefined);
}

/**
 * Primary Compression (wiki): while aiming the explosion radius shrinks to 20%, and every metre
 * lost adds +50% damage, +10% per rank (+100% at rank 5). The radius is the modded one
 * (Firestorm), read through the wiki's per-attack table; on most weapons the bonus multiplies
 * with Serration-type bonuses, on a few it adds to them.
 */
function compressionOf(r: Resolving, rank: number | null, bonus: Bonus): { multiplier: number; add: number; ammo: number; radius: number } {
  const none = { multiplier: 1, add: 0, ammo: 0, radius: 1 };
  if (rank === null) return none;
  const aiming: Effect = { target: 'baseDamage', op: 'add', value: 0, condition: 'aiming', raw: 'Primary Compression: on aim' };
  const active = conditionStacks(aiming, r.conditions, {
    mode: r.build.stackMode ?? 'custom',
    override: r.build.sourceStacks?.['Primary Compression'],
    hit: hitZoneOf(r.build),
  }) > 0;
  const entry = compressionEntry(r);
  if (!entry) {
    r.collected.warnings.push(`Primary Compression does nothing for this attack of ${r.weapon.name}: the wiki's table has no explosion for it`);
    return none;
  }
  if (!active) {
    r.collected.inactive.push('Primary Compression: active while aiming');
    r.collected.warnings.push(COMPRESSION_NOT_AIMING);
    return none;
  }
  const radius = entry.radius * (1 + bonus('blastRadius'));
  const value = (0.5 + 0.1 * rank) * 0.8 * radius * entry.effectiveness;
  // +3% Ammo Efficiency per metre lost, +0.5% per rank, whatever the damage bonus does (wiki).
  const ammo = (0.03 + 0.005 * rank) * 0.8 * radius;
  r.collected.byTarget.set('ammoEfficiency', bonus('ammoEfficiency') + ammo);
  if (entry.effectiveness === 0) {
    r.collected.warnings.push(`Primary Compression: no damage bonus on ${r.weapon.name} (bugged in the game), only Ammo Efficiency`);
    return { ...none, ammo };
  }
  return entry.stacking === 'adds' ? { multiplier: 1, add: value, ammo, radius: 0.2 } : { multiplier: 1 + value, add: 0, ammo, radius: 0.2 };
}

interface Firing { fireRate: number; magazineSize: number; reloadTime: number; shells: ReturnType<typeof shellReload> }

/**
 * Not floored (wiki: Reload gives time / (1 + bonus) and no limit): the worst real sum is -97.5%, a
 * rifle riven's -49.5% with Tainted Mag and Maximum Capacity; at -100% the formula has no answer.
 */
function reloadTimeOf(stats: WeaponStats, shells: Firing['shells'], magazineSize: number, bonus: Bonus): number {
  const reloadDelay = shells ? 0 : stats.reloadDelay ?? 0;
  return reloadDelay + ((shells ? shells.delay + shells.perShell * magazineSize : stats.reloadTime) - reloadDelay) / (1 + bonus('reloadSpeed'));
}

/**
 * Heavy attacks per second (wiki: Melee, Wind Up): the wind-up, which only Wind Up Speed shortens
 * (Killing Blow), then the swing at the modded attack speed. shortcut: the swing takes one normal
 * attack's time (no data on the heavy animation), and every heavy attack lands at the build's combo
 * (Initial Combo, Heavy Attack Efficiency and rebuilding the combo between heavies are not modelled).
 */
function heavyRateOf(windUp: number, swingRate: number, windUpSpeed: number): number {
  return windUp > 0 ? 1 / (windUp / Math.max(0.01, 1 + windUpSpeed) + 1 / swingRate) : swingRate;
}

function firingOf(r: Resolving, bonus: Bonus): Firing {
  const { stats, collected } = r;
  // "Fire Rate cannot be modified" (Cannonade mods) locks the rate to the weapon's own.
  const fireRateLocked = (collected.byTarget.get('fireRateLock') ?? 0) > 0;
  // Multiplicative fire rate traits (Dual Toxocyst's Frenzy) apply on top of the additive bucket.
  // Floor (wiki: Fire Rate): "cannot drop below 0.05 rounds per second". A riven's negative on a
  // bow (doubled) passes -100%, which would otherwise turn the rate and every DPS figure negative.
  const swingRate = fireRateLocked ? stats.fireRate
    : Math.max(MIN_FIRE_RATE, (stats.fireRate) * (1 + bonus('fireRate')) * (collected.byTarget.get('fireRateMult') ?? 1));
  const fireRate = heavyRateOf(r.windUp, swingRate, bonus('heavyAttackSpeed'));
  // Magazine is an integer in game: 6 x 2.1 shows as 13, not 12.6. The Incarnon form's charges are
  // not (wiki, Boar and Phenmor: "Incarnon Form's magazine is not affected by mods", #141).
  const magazineSize = r.incarnonFormActive
    ? Math.max(1, stats.magazineSize)
    : Math.max(1, Math.round((stats.magazineSize) * (1 + bonus('magazine')) + bonus('magazineFlat')));
  // The Incarnon forms fire from their own charges, not the shell tube.
  const shells = r.incarnonFormActive ? null : shellReload(r.weapon.name, stats.reloadTime, stats.magazineSize);
  return { fireRate, magazineSize, shells, reloadTime: batteryCycle(r, reloadTimeOf(stats, shells, magazineSize, bonus), magazineSize) };
}

/**
 * Pax Charge (arcanes.ts): the reload time is the recharge delay, at least 0.5 s (wiki Reload:
 * "Recharge Delay for battery weapons cannot go below 0.5s"); then the battery refills at the
 * chamber's own rate, which mods do not change.
 * shortcut: built-in batteries have no rechargeRate in the data, so they keep the listed reload
 * time; model their recharge once the data has a recharge-rate table.
 */
function batteryCycle(r: Resolving, reloadTime: number, magazineSize: number): number {
  const rate = r.stats.rechargeRate ?? 0;
  return hasBattery(r) && rate > 0 ? Math.max(BATTERY_MIN_DELAY, reloadTime) + magazineSize / rate : reloadTime;
}

/**
 * Primary Plated Round (wiki): a full reload adds 15 x sqrt(5 x magazine) % base damage for the
 * buff's duration; averaged over the shots, only those fired before it runs out get it.
 */
function platedRoundOf(r: Resolving, bonus: Bonus, firing: Firing): number {
  const platedDuration = r.weapon.type === 'Bow' ? 0 : bonus('platedRound');
  return platedDuration > 0 ? 0.15 * Math.sqrt(5 * firing.magazineSize) * Math.min(1, (platedDuration * firing.fireRate * perShotOf(r)) / firing.magazineSize) : 0;
}

type Damage = Partial<Record<DamageType, number>>;
/** The base the mods scale: the weapon's total base damage and the base damage multiplier. */
interface DamageScale { baseTotal: number; damageBonus: number }

/** Physical types keep their distribution and get their own bonuses. */
function physicalDamage(r: Resolving, bonus: Bonus, scale: DamageScale): Damage {
  const damage: Damage = {};
  for (const type of PHYSICAL_TYPES) {
    const base = lookup(r.stats, type) ?? 0;
    if (base <= 0) continue;
    // A malus (a -Impact riven) never takes a type below 0 (assumed, like the crit tiers of #136).
    damage[type] = Math.max(0, base * (1 + bonus(type)) * scale.damageBonus);
  }
  // Madurai Phoenix Talons (wiki: Focus/Madurai): 30% of the whole base damage, elements included,
  // added after physical mods and split over the physical types by their modded weight.
  const physicalTotal = PHYSICAL_TYPES.reduce((sum, type) => sum + (damage[type] ?? 0), 0);
  if (bonus('maduraiPhysical') > 0 && physicalTotal > 0) {
    const added = scale.baseTotal * bonus('maduraiPhysical') * scale.damageBonus;
    for (const type of PHYSICAL_TYPES) if (damage[type]) damage[type] += (added * damage[type]) / physicalTotal;
  }
  return damage;
}

/**
 * Non-combinable damage the weapon already has (true, void, tau, or innate combined elements),
 * plus mods that grant such a type outright ("+90% Radiation" on a weapon without it).
 */
const INNATE_COMBINED: DamageType[] = ['blast', 'corrosive', 'gas', 'magnetic', 'radiation', 'viral', 'true', 'void', 'tau'];
/** Their bonus pools (routeAdd), spelled out once: a name put together for each build has to be hashed again. */
const COMBINED_POOLS = INNATE_COMBINED.map((type) => ({ type, pool: `element:${type}` }));

function addInnateCombined(damage: Damage, r: Resolving, bonus: Bonus, scale: DamageScale): void {
  for (const { type, pool } of COMBINED_POOLS) {
    const base = lookup(r.stats, type) ?? 0;
    const added = scale.baseTotal * bonus(pool) * scale.damageBonus;
    if (base > 0 || added > 0) damage[type] = base * scale.damageBonus + added;
  }
}

/**
 * Update 45 (patch notes 45.0, "Tau Damage Expansion"): a mod's Tau and a mod's Impact, Puncture
 * or Slash combine into Bind, Marrow or Rend. Only the mod's share of the physical type moves (the
 * weapon's base physical damage stays), and a weapon without that base type gets nothing from the
 * mod, so nothing to pair. The Tau is all Tau the mods add; the weapon's own Tau stays Tau.
 * Assumptions (#181, Simulacrum checks listed there), read from the element rules (combineElements):
 * - Tau pairs once, with the physical type of the first such mod in slot order; later mods of that
 *   type merge into it, other physical mods stay physical (like an element pairs with one other).
 * - A mod with two physical types leads with its first that the weapon has (Rending Strike: Slash).
 * - Tau never combines with elements: the notes name Impact, Puncture and Slash only.
 * Faction modifiers of the combined types: none in the data, so neutral (wiki has them commented out).
 * Returns the line for the build's trait list, or null when nothing combined.
 */
function pairTau(damage: Damage, r: Resolving, bonus: Bonus, scale: DamageScale): string | null {
  const tau = scale.baseTotal * bonus('element:tau') * scale.damageBonus;
  const physical = r.collected.physicalLeads.at(0)?.type;
  if (!isPositive(tau) || !physical) return null;
  // Only positive physical mods are noted, so a riven's negative stat on that type can leave less
  // damage than their sum: no more than the type has moves (never below zero).
  const moved = Math.min(Math.max(0, damage[physical] ?? 0), (lookup(r.stats, physical) ?? 0) * bonus(`physicalMod:${physical}`) * scale.damageBonus);
  const combined = TAU_COMBINATIONS[physical];
  damage[physical] = (damage[physical] ?? 0) - moved;
  const ownTau = (damage.tau ?? 0) - tau;
  if (ownTau > 0) damage.tau = ownTau;
  else delete damage.tau;
  damage[combined] = (damage[combined] ?? 0) + moved + tau;
  return `Tau + ${physical[0].toUpperCase()}${physical.slice(1)} mod = ${combined[0].toUpperCase()}${combined.slice(1)} (its status adds nothing to kill speed)`;
}

interface ElementAmount { element: BaseElement; amount: number }

/** ELEMENT_COMBINATIONS the other way round: what each base element makes with each other one. */
const COMBINED_WITH = Object.fromEntries(BASE_ELEMENTS.map((first) => [first, Object.fromEntries(Object.entries(ELEMENT_COMBINATIONS)
  .filter(([, pair]) => pair.includes(first)).map(([combined, [a, b]]) => [a === first ? b : a, combined]))])) as Record<BaseElement, Partial<Record<BaseElement, DamageType>>>;

/** The combined element two different base elements make. */
export function combinationOf(first: BaseElement, second: BaseElement): DamageType {
  const combined = COMBINED_WITH[first][second];
  if (!combined) throw new Error(`no combination of ${first} and ${second}`);
  return combined;
}

/**
 * Each element placed where it first appears and every later source of it merged there;
 * consecutive elements in the hierarchy then pair up into combined elements.
 */
function pairElements(damage: Damage, contributions: ElementAmount[]): void {
  const hierarchy: BaseElement[] = [];
  const totals = new Map<BaseElement, number>();
  for (const { element, amount } of contributions) {
    if (amount <= 0) continue;
    if (!hierarchy.includes(element)) hierarchy.push(element);
    totals.set(element, (totals.get(element) ?? 0) + amount);
  }
  for (let index = 0; index < hierarchy.length; index += 2) {
    const first = hierarchy[index];
    const second = lookup(hierarchy, index + 1);
    if (!second) {
      damage[first] = (damage[first] ?? 0) + (totals.get(first) ?? 0);
      continue;
    }
    const result = combinationOf(first, second);
    damage[result] = (damage[result] ?? 0) + (totals.get(first) ?? 0) + (totals.get(second) ?? 0);
  }
}

/** Innate elements, last in the hierarchy in Heat > Cold > Electricity > Toxin order; Violet shard Electricity counts as innate. */
function innateElements(r: Resolving, scale: DamageScale, convertedShare: number, shardElectricity: number): ElementAmount[] {
  const innate: ElementAmount[] = [];
  for (const element of BASE_ELEMENTS) {
    const fromShards = element === 'electricity' ? scale.baseTotal * shardElectricity : 0;
    const amount = (lookup(r.stats, element) ?? 0) * (1 - convertedShare) + fromShards;
    if (amount > 0) innate.push({ element, amount: amount * scale.damageBonus });
  }
  return innate;
}

/** The most the Virtuos arcanes, the only converters routeEffect collects, convert together (wiki: Virtuos Forge). */
const MOST_CONVERTED = 0.98;

/**
 * Elemental combination (wiki: Damage → Elemental Damage Combinations): mods in slot order, each
 * element placed where it first appears and every later source of it merged there; innate
 * elements go last, in Heat > Cold > Electricity > Toxin order, unless a mod already placed that
 * element. "X% of Damage converted into <element>" (rare, mostly augments): that share of the
 * total stops being physical damage and becomes the target element instead. Several converters split the
 * converted share by their own shares (wiki: Virtuos Forge): 96% + 72% convert 98%, 56% to the first and 42% to the second.
 */
function combineElements(damage: Damage, r: Resolving, scale: DamageScale, shardElectricity: number): void {
  const { baseTotal, damageBonus } = scale;
  const conversions = r.collected.conversions.filter((c) => c.share > 0);
  const asked = conversions.reduce((sum, c) => sum + c.share, 0);
  const convertedShare = Math.min(MOST_CONVERTED, asked);
  if (convertedShare > 0) {
    for (const key of Object.keys(damage) as DamageType[]) damage[key] = (damage[key] ?? 0) * (1 - convertedShare);
  }
  const innate = innateElements(r, scale, convertedShare, shardElectricity);
  const fromMods: ElementAmount[] = [];
  for (const conversion of conversions) {
    const amount = baseTotal * (conversion.share / asked) * convertedShare * damageBonus;
    if ((BASE_ELEMENTS as readonly string[]).includes(conversion.to)) {
      fromMods.push({ element: conversion.to as BaseElement, amount });
    } else {
      damage[conversion.to] = (damage[conversion.to] ?? 0) + amount;
    }
  }
  for (const { element, amount, separate } of r.collected.elementBonuses) {
    const added = baseTotal * amount * damageBonus;
    if (separate) damage[element] = (damage[element] ?? 0) + added;
    else fromMods.push({ element, amount: added });
  }
  pairElements(damage, [...fromMods, ...innate]);
}

/**
 * Quantization (wiki: Damage/Calculation): each type rounds to the nearest 1/32 of the modded
 * base damage. Serration scales the value and the scale alike, so this is the same as rounding
 * against baseTotal × damageBonus. Later multipliers act on quantized values.
 */
function quantizeDamage(damage: Damage, r: Resolving, scale: DamageScale): void {
  const quantum = (scale.baseTotal * scale.damageBonus) / 32;
  if (r.build.quantize === false || !isPositive(quantum)) return;
  for (const key of Object.keys(damage) as DamageType[]) {
    damage[key] = Math.floor((damage[key] ?? 0) / quantum + 0.5) * quantum;
  }
}

function scaleDamage(damage: Damage, factor: number): void {
  for (const key of Object.keys(damage) as DamageType[]) damage[key] = (damage[key] ?? 0) * factor;
}

/**
 * Sniper Shot Combo (wiki: Sniper Rifle): 1.5x at the minimum combo, +0.5x every 3x more hits.
 * It multiplies the shot's total damage, and status ticks inherit it (wiki: Damage over Time).
 */
function sniperComboOf(r: Resolving, sniper: SniperData | undefined): number {
  const sniperHits = r.build.sniperCombo ?? 0;
  const multiplier = sniper && sniperHits >= sniper.minimumCombo
    ? 1.5 + 0.5 * Math.floor(Math.log(sniperHits / sniper.minimumCombo) / Math.log(3) + 1e-9)
    : 1;
  if (sniperHits > 0 && !sniper) r.collected.warnings.push(`${r.weapon.name} is not a sniper rifle; the shot combo does nothing`);
  return multiplier;
}

/**
 * Direct Damage bonuses (Galvanized Aptitude) multiply the finished damage, so they are applied
 * after the elemental combination like faction damage. A separate multiplier ("x2.5 Melee Damage
 * against Frozen enemies", Melee Careen) rides along. Additive per-status damage is left out of
 * the final multiplier (Eclipse...): only the rest of the base-damage bucket takes it. Status
 * ticks inherit the final multiplier (wiki: Damage over Time). `bucket` is that whole bucket.
 */
function finalFactorOf(r: Resolving, bonus: Bonus, bucket: number): number {
  const overloadShare = bonus('overloadAdd') / bucket;
  return (1 - overloadShare) * (r.collected.byTarget.get('damageMultiplier') ?? 1) + overloadShare;
}

/** The share of the hit left without the per-status damage (Condition Overload), added to the base-damage bucket or multiplied (routeOverload). */
function withoutOverloadOf(r: Resolving, bonus: Bonus, { bucket, finalFactor, flatShare }: { bucket: number; finalFactor: number; flatShare: number }): number {
  // An added bonus is none of the evolutions' damage (moddedDamage), a multiplying one is on all of it.
  const added = bucket > 0 && finalFactor > 0 ? (1 - flatShare) * bonus('overloadAdd') / bucket / finalFactor : 0;
  const direct = 1 + (r.collected.byTarget.get('directDamage') ?? 0);
  return (1 - added) * (direct > 0 ? 1 - bonus('overloadDirect') / direct : 1);
}

/** Flat base damage is added on top, spread over the weapon's damage distribution. */
function spreadFlatBase(damage: Damage, distributed: number): void {
  const weights = Object.entries(damage).filter(([, amount]) => amount > 0);
  const weightTotal = weights.reduce((sum, [, amount]) => sum + amount, 0);
  if (weightTotal > 0) {
    for (const [type, amount] of weights) damage[type as DamageType] = amount + distributed * (amount / weightTotal);
  }
}

/** Elemental multipliers (Magus Melt's "+30% Heat Damage") act on the finished types. */
function applyElementMultipliers(damage: Damage, multipliers: Map<DamageType, number>): void {
  for (const [element, multiplier] of multipliers) {
    if (multiplier !== 1 && (damage[element] ?? 0) > 0) damage[element] = (damage[element] ?? 0) * multiplier;
  }
}

/** The modded damage per projectile by type, and the numbers around it. */
interface Modded extends Firing, DamageScale {
  damage: Damage;
  projectileTotal: number;
  flatShare: number;
  dotSeed: number;
  withoutOverload: number;
  compression: { add: number; multiplier: number; ammo: number };
  sniperComboMultiplier: number;
  /** The modded blast radius over the weapon's (Firestorm, Volatile Quick Return; Primary Compression shrinks it to 20% while aiming). */
  blastRadiusMultiplier: number;
  /** What a Tau mod combined into (pairTau), for the trait lines. */
  tauLine: string | null;
}

function moddedDamage(r: Resolving, bonus: Bonus, { compressionRank, shards, sniper }: { compressionRank: number | null; shards: ReturnType<typeof shardEffects>; sniper: SniperData | undefined }): Modded {
  const baseTotal = DAMAGE_TYPES.reduce((sum, type) => sum + (lookup(r.stats, type) ?? 0), 0);
  const compression = compressionOf(r, compressionRank, bonus);
  const firing = firingOf(r, bonus);
  // Not below zero: a riven's negative Damage reaches -163.4% on a rifle and -217.4% on a pistol (wiki:
  // Riven Mods). Below -100% the hit deals nothing (wiki: Riven Mods/Patch History, Update 19.5.4:
  // "Fixed negative Damage Rivens healing enemies"; 25.0.4: enemies "properly take 0 Damage from a
  // negative Critical Multiplier weapon"). The 19.5.4 note does not say what replaced the healing; zero
  // is read from the 25.0.4 one, and is not measured in game.
  const bucket = 1 + bonus('baseDamage') + platedRoundOf(r, bonus, firing) + compression.add;
  const damageBonus = Math.max(0, bucket) * compression.multiplier;
  // Flat base damage (Incarnon perks: "Increase Base Damage by +51") is spread over the
  // weapon's existing damage distribution, like any other base damage.
  // Condition Overload and its like leave it out where they add to the other damage bonuses (wiki: Condition Overload
  // (Mechanic), Math, "Base Damage increases from Incarnon Genesis Evolutions"), and multiply it where they multiply (Kunai).
  const flatBase = r.collected.byTarget.get('baseDamageFlat') ?? 0;
  // A first shot's or a slam's own bonus multiplies all of it, its status ticks too (ATTACK_ONLY).
  const attackFactor = 1 + bonus('attackDamage');
  const flatDamage = flatBase * Math.max(0, bucket - bonus('overloadAdd')) * compression.multiplier * attackFactor;
  const scale = { baseTotal, damageBonus };
  const damage = physicalDamage(r, bonus, scale);
  addInnateCombined(damage, r, bonus, scale);
  const tauLine = pairTau(damage, r, bonus, scale);
  combineElements(damage, r, scale, shards.electricity);
  quantizeDamage(damage, r, scale);
  const sniperComboMultiplier = sniperComboOf(r, sniper);
  if (sniperComboMultiplier !== 1) scaleDamage(damage, sniperComboMultiplier);
  const finalFactor = finalFactorOf(r, bonus, bucket);
  const directDamage = 1 + (r.collected.byTarget.get('directDamage') ?? 0);
  const directDamageBonus = directDamage * finalFactor * attackFactor;
  if (directDamageBonus !== 1) scaleDamage(damage, directDamageBonus);
  let flatShare = 0;
  if (flatDamage > 0) {
    spreadFlatBase(damage, flatDamage * directDamage);
    flatShare = (flatDamage * directDamage) / (Object.values(damage).reduce((sum, value) => sum + value, 0) || 1);
  }
  applyElementMultipliers(damage, r.collected.elementMultipliers);
  const projectileTotal = Object.values(damage).reduce((sum, value) => sum + value, 0);
  const blastRadiusMultiplier = (1 + bonus('blastRadius')) * compression.radius;
  const dotSeed = (baseTotal * damageBonus * finalFactor * attackFactor + flatDamage * (r.collected.byTarget.get('damageMultiplier') ?? 1)) * sniperComboMultiplier;
  return { ...firing, baseTotal, damageBonus, damage, projectileTotal, flatShare, dotSeed, withoutOverload: withoutOverloadOf(r, bonus, { bucket, finalFactor, flatShare }), compression, sniperComboMultiplier, blastRadiusMultiplier, tauLine };
}

/** "Multishot cannot be modified" (Acuity mods): multishot stays the weapon's own, whatever mods, riven, arcanes and buffs add or take. */
function multishotLocked(r: Resolving, bonus: Bonus): boolean {
  const locked = bonus('multishotLock') > 0;
  const why = ignoresMultishot(r.weapon.name, explosionAlone(r.mode)) ? 'for this explosion' : 'with an Acuity mod';
  if (locked && bonus('multishot') !== 0) r.collected.warnings.push(`multishot cannot be modified ${why}: every multishot bonus and penalty is ignored`);
  return locked;
}

/**
 * Crit and status chance before the "next shot" traits, and the multishot. Gladiator's crit
 * chance per combo step adds to the crit mods, like Blood Rush (wiki: Critical Hit, "stacking additively with other critical chance mods").
 */
function chancesOf(r: Resolving, bonus: Bonus, fireRate: number): { critChanceRaw: number; statusChanceRaw: number; baseMultishot: number } {
  const { stats, weapon, mode } = r;
  const gladiatorCrit = setValue(r, 'Gladiator Set') * Math.max(0, r.comboMultiplier - 1);
  const baseCritChance = (stats.critChance) * (1 + bonus('critChance') + gladiatorCrit) + bonus('critChanceFlat');
  // Wiki (Multishot): "When affected by a Multishot curse, Multishot can no longer go below 1". The
  // same sentence lists beam weapons among those a curse still affects, read here as: a held beam
  // has no floor of 1 (its multishot scales the beam), only the floor of 0. Unconfirmed: #129.
  const multishotFloor = attackTrigger(r) === 'Held' ? 0 : Math.min(1, stats.multishot);
  const baseMultishot = multishotLocked(r, bonus) ? stats.multishot : Math.max(multishotFloor, (stats.multishot) * (1 + bonus('multishot')));
  const enervateResets = bonus('enervateResets');
  const critChanceRaw = enervateResets > 0
    ? enervateCritChance(baseCritChance, enervateResets, baseMultishot,
      enervateHitsPerShot(weapon, mode?.trigger ?? weapon.modes[0]?.trigger, baseMultishot, fireRate))
    : baseCritChance;
  // Not clamped to 1: the game allows above-100% status, which means a guaranteed proc plus
  // a chance of another. Clamping threw that information away.
  const statusChanceRaw = (stats.statusChance) * (1 + bonus('statusChance')) + bonus('statusChanceFlat');
  return { critChanceRaw, statusChanceRaw, baseMultishot };
}

/**
 * "Next shot" traits (traits.ts): after a crit or a status, a share of shots gets a set value.
 * Not below zero: a riven's negative reaches -148.5% Critical Chance (wiki: Riven Mods), and at 0%
 * or less "No hit can crit" (wiki: Critical Hit, tier table). The wiki states no floor for status
 * chance: a riven's worst is -89.1% and no mod lowers it, so the real data never gets there; the 0
 * only keeps the proc counts from turning negative.
 */
function finalChances(weapon: WeaponData, critChanceRaw: number, statusChanceRaw: number): { critChance: number; statusChance: number } {
  const nextShot = lookup(NEXT_SHOT, weapon.name);
  const triggerChance = nextShot?.trigger === 'crit' ? critChanceRaw : statusChanceRaw;
  const nextShare = nextShot ? nextShot.chance * Math.min(1, triggerChance) : 0;
  const blend = (raw: number, stat: 'critChance' | 'statusChance'): number => (nextShot?.sets === stat ? (1 - nextShare) * raw + nextShare * nextShot.value : raw);
  return { critChance: Math.max(0, blend(critChanceRaw, 'critChance')), statusChance: Math.max(0, blend(statusChanceRaw, 'statusChance')) };
}

/**
 * Melee Doughty (wiki): +bonus x per 10% of status chance that is Puncture's damage share,
 * rounded to one decimal, at most +50x.
 */
function doughtyOf(modded: Modded, statusChance: number, bonus: Bonus): number {
  const punctureShare = modded.projectileTotal > 0 ? (modded.damage.puncture ?? 0) / modded.projectileTotal : 0;
  return Math.min(50, Math.round(punctureShare * statusChance * 100 * 0.1 * bonus('doughty') * 10) / 10);
}

/**
 * Prelude of Might: "With Critical Chance Below 50%: +3x base critical multiplier", read against
 * the build's own crit chance (wiki: affected by mods and Puncture alike).
 */
function gatedCritOf(r: Resolving, critChance: number): { base: number; bonus: number } {
  let base = 0;
  let bonus = 0;
  for (const add of r.collected.baseAdds) {
    if (add.critChanceBelow === undefined || add.target !== 'critDamage') continue;
    if (critChance >= add.critChanceBelow) {
      r.collected.inactive.push(`${add.label} (crit chance ${(critChance * 100).toFixed(0)}% is not below ${(add.critChanceBelow * 100).toFixed(0)}%)`);
      continue;
    }
    if (add.base) base += add.value;
    else bonus += add.value;
  }
  return { base, bonus };
}

/** The crit multiplier: base (quantized), gated bonuses, flat and "final" bonuses (Arcane Crepuscular) and Doughty. */
function critMultiplierOf(r: Resolving, bonus: Bonus, critChance: number, doughty: number): number {
  const gated = gatedCritOf(r, critChance);
  const critBase = (r.stats.critMultiplier) + gated.base;
  const quantized = r.build.quantize === false ? critBase : quantizeCritBase(critBase);
  return quantized * (1 + bonus('critDamage') + gated.bonus) + bonus('critDamageFlat') + doughty;
}

/**
 * Expectation over the two cases. "Non-critical hits deal +240%" (Cull the Weak) weights the
 * non-crit branch. Vigilante (wiki: Critical Hit) raises a critical hit's tier by 1 at 5% per
 * piece, so it adds `vigilante` tiers on the share of hits that crit, red crits included.
 */
function averageCritOf(critChance: number, crit: number, vigilante: number, nonCritBonus: number): number {
  return critTierAverage(critChance, vigilante, crit - 1) + (1 - Math.min(1, critChance)) * nonCritBonus;
}

/**
 * Hit location (wiki: Enemy Body Parts). The arsenal figure assumes the usual 3x head; the
 * target's own faction multiplier is applied in hit.ts.
 */
function weakPointsOf(r: Resolving, bonus: Bonus): { hitZone: HitZone; weakPointOverride: number; weakPointCritChance: number; headshotMultiplier: number; headWeight: number } {
  const hitZone = hitZoneOf(r.build);
  const weakPointOverride = r.collected.byTarget.get('weakPointOverride') ?? 0;
  const weakPointCritChance = r.stats.critChance * bonus('weakPointCritChance') + bonus('weakPointCritChanceFlat');
  const body = Math.max(0, 1 + bonus('bodyshotMultiplier'));
  if (hitZone !== 'head') return { hitZone, weakPointOverride, weakPointCritChance, headshotMultiplier: body, headWeight: 0 };
  // The radial share of the shot lands as a body hit (headShareOf).
  const head = ((weakPointOverride || (r.plainHeadshots ? 1 : 3)) + 1.5 * bonus('weakPointDamage')) * (1 + bonus('headshotMultiplier'));
  const share = headShareOf(r);
  const headshotMultiplier = share * head + (1 - share) * body;
  return { hitZone, weakPointOverride, weakPointCritChance, headshotMultiplier, headWeight: headshotMultiplier > 0 ? (share * head) / headshotMultiplier : share };
}

/** Head crits double the critical multiplier (wiki: Critical Headshots), weak point crit chance included; the body share keeps the plain average. */
function shownCritOf(hit: { hitZone: HitZone; plainHeadshots: boolean; headWeight: number; critChance: number; weakPointCritChance: number; crit: number; vigilante: number; nonCritBonus: number; averageCritMultiplier: number }): number {
  if (hit.hitZone !== 'head') return hit.averageCritMultiplier;
  const chance = hit.critChance + hit.weakPointCritChance;
  const head = critTierAverage(chance, hit.vigilante, hit.plainHeadshots ? hit.crit - 1 : 2 * hit.crit - 1) + (1 - Math.min(1, chance)) * hit.nonCritBonus;
  return hit.headWeight * head + (1 - hit.headWeight) * hit.averageCritMultiplier;
}

/**
 * Ammo per shot (ammo.ts); the Incarnon form keeps its own ammo. Timed buffs need the kill time,
 * so hitEnemy counts them; the sustained figure here has the always-on sources only.
 */
function ammoOf(r: Resolving, bonus: Bonus): ResolvedBuild['ammo'] {
  if (r.incarnonFormActive) return { efficiency: 0, multipliers: [], buffs: [], cost: 1, perShot: 1 };
  const { ammoMultipliers, ammoBuffs } = r.collected;
  return { efficiency: bonus('ammoEfficiency'), multipliers: ammoMultipliers, buffs: ammoBuffs, cost: ammoCost(bonus('ammoEfficiency'), ammoMultipliers), perShot: perShotOf(r) };
}

/** The shot: crit, status, multishot and the damage and DPS figures they give. */
interface Shot {
  critChance: number;
  crit: number;
  statusChance: number;
  multishot: number;
  shotDamage: number;
  averageShotDamage: number;
  burstDps: number;
  sustainedDps: number;
  critVariance: ResolvedBuild['critVariance'];
  hitZone: HitZone;
  weakPointCritChance: number;
  weakPointOverride: number;
  vigilante: number;
  nonCritBonus: number;
  ammo: ResolvedBuild['ammo'];
  spool: number;
}

function shotOf(r: Resolving, bonus: Bonus, modded: Modded): Shot {
  const { weapon } = r;
  const { fireRate, magazineSize, reloadTime } = modded;
  // Vigilante rolls a chance to upgrade a hit to the next crit tier.
  const vigilante = setValue(r, 'Vigilante Set');
  const { critChanceRaw, statusChanceRaw, baseMultishot } = chancesOf(r, bonus, fireRate);
  const { critChance, statusChance } = finalChances(weapon, critChanceRaw, statusChanceRaw);
  // Venato Prime (wiki): every hit that applies a status also applies Tau.
  if (weapon.name === 'Venato Prime' && statusChance > 0) r.collected.forcedProcs.push({ type: 'tau', chance: Math.min(1, statusChance), requiresCrit: false });
  // Xata's Whisper (wiki): its hit rolls the Void status at the weapon's modded status chance.
  if (statusChance > 0 && r.collected.extraHits.some((hit) => hit.type === 'void')) r.collected.forcedProcs.push({ type: 'void', chance: statusChance, requiresCrit: false });
  const critMultiplier = critMultiplierOf(r, bonus, critChance, doughtyOf(modded, statusChance, bonus));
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
  const nonCritBonus = bonus('nonCritDamage');
  const averageCritMultiplier = averageCritOf(critChance, crit, vigilante, nonCritBonus);
  const { hitZone, weakPointOverride, weakPointCritChance, headshotMultiplier, headWeight } = weakPointsOf(r, bonus);
  // A heavy attack's multipliers are in the profile already (useHeavyAttack).
  const shotDamage = modded.projectileTotal * multishot * headshotMultiplier;
  const averageShotDamage = shotDamage * shownCritOf({ hitZone, plainHeadshots: r.plainHeadshots, headWeight, critChance, weakPointCritChance, crit, vigilante, nonCritBonus, averageCritMultiplier });
  // How many of the pellets crit: with 10 pellets at 35% you get ~3.5 crits, and the
  // chance of a shot with no crit at all is (1 - 0.35)^10 ≈ 1.3%.
  const critVariance = {
    pellets: multishot,
    expectedCrits: multishot * critChance,
    atLeastOneCrit: critChance >= 1 ? 1 : 1 - Math.pow(1 - Math.min(1, critChance), multishot),
  };
  const ammo = ammoOf(r, bonus);
  const spool = spoolSeconds(weapon.name, magazineSize, fireRate);
  const sustainedDps = averageShotDamage * sustainedPulls({ magazineSize, fireRate, reloadTime, ammo, spoolSeconds: spool });
  return {
    critChance, crit, statusChance, multishot, shotDamage, averageShotDamage, burstDps: averageShotDamage * fireRate, sustainedDps,
    critVariance, hitZone, weakPointCritChance, weakPointOverride, vigilante, nonCritBonus, ammo, spool,
  };
}

/** The weapon's own lines: guaranteed procs, traits that apply, Motovore, spool-up, exalted; and what a Tau mod combined into. */
function traitLinesOf(r: Resolving, parts: { innateProcs: DamageType[]; weaponTraits: Effect[]; motovoreLine: string | null; spool: number; exalted: ReturnType<typeof exaltedSetup>; tauLine: string | null }): string[] {
  const { innateProcs, weaponTraits, motovoreLine, spool, exalted, tauLine } = parts;
  return [
    ...(innateProcs.length ? [`Guaranteed ${innateProcs.join(' and ')} proc on every hit`] : []),
    ...weaponTraits.filter((effect) => !r.collected.inactive.includes(`${r.weapon.name}: ${effect.raw}`)).map((effect) => effect.raw),
    ...(motovoreLine ? ['Impact, Puncture and Slash mods x6', motovoreLine] : []),
    ...(spool > 0 ? [`Spool-up: ${spool.toFixed(2)}s lost per magazine`] : []),
    ...(exalted?.lines ?? []),
    ...(tauLine ? [tauLine] : []),
  ];
}

/**
 * A hit lands one proc of a type however many sources roll it (wiki: Internal Bleeding with
 * Hunter Munitions), so only the hits no forced proc of that type already covers count: chance x
 * P(no other forced proc).
 * shortcut: body-shot crit chance; head hits crit more often, so a crit-gated overlap is slightly larger there.
 */
/** Residual Malodor/Viremia's zone (arcanes.ts): the equipped Residual arcane's element, its damage per second and seconds. */
function residualZoneOf(build: Build, bonus: Bonus): ResolvedBuild['residualZone'] {
  const dps = bonus('residualZone');
  if (!isPositive(dps)) return null;
  const names = weaponArcaneNames(build);
  const type = Object.entries(RESIDUAL_ARCANE_ELEMENT).find(([name]) => names.includes(normalizeName(name)))?.[1];
  return type ? { type, dps, seconds: bonus('residualZoneSeconds') } : null;
}

/**
 * Wiki (Melee, Follow Through): not for slams, projectiles or throws, which carry none in the data. A heavy attack without a heavy
 * attack total in the data is one of those too: a glaive throws, a gunblade shoots.
 */
function followThroughOf(r: Resolving): number | null {
  const thrownOrShot = r.build.heavyAttack && !r.weapon.heavyAttack && !r.spectralForm;
  return thrownOrShot ? null : (r.mode ?? r.weapon.modes.at(0))?.followThrough ?? null;
}

/** Wiki (Melee Influence): "only triggers from direct melee strikes" and "does not work with Glaive (Weapon Type) weapons": no throw, no explosion. Slams count (its list "Weapons With Forced Electric Procs"). */
function influenceOf(r: Resolving, bonus: Bonus): ResolvedBuild['influence'] {
  const radius = bonus('influence');
  const struck = (isSlam(r.mode) || r.mode?.trigger !== 'AoE') && r.mode?.trigger !== 'Thrown' && !r.weapon.tags?.includes('GLAIVES_STANCE');
  return radius > 0 && struck ? { radius, seconds: bonus('influenceSeconds') } : null;
}

/** The bonus pools of extra Impact procs (routeAdd), spelled out once like COMBINED_POOLS. */
const IMPACT_PROC_POOLS = DAMAGE_TYPES.map((type) => ({ type, pool: `impactProc:${type}` }));

function impactProcsOf(r: Resolving, bonus: Bonus, fireRate: number, critChance: number): Partial<Record<DamageType, number>> {
  const uncovered = (type: DamageType): number => r.collected.forcedProcs.filter((proc) => proc.type === type)
    .reduce((none, proc) => none * (1 - Math.min(1, proc.chance * (proc.requiresCrit ? Math.min(1, Math.max(0, critChance)) : 1))), 1);
  return Object.fromEntries(IMPACT_PROC_POOLS.filter(({ pool }) => bonus(pool) > 0)
    .map(({ type, pool }) => [type, Math.min(1, bonus(pool) * (fireRate < 2.5 ? 2 : 1)) * uncovered(type)]));
}

function elementBonusTotals(bonuses: Collected['elementBonuses']): Partial<Record<BaseElement, number>> {
  return bonuses.reduce<Partial<Record<BaseElement, number>>>((acc, entry) => {
    acc[entry.element] = (acc[entry.element] ?? 0) + entry.amount;
    return acc;
  }, {});
}

/** Elemental bonuses as they were combined, for display. */
function elementsOf(modded: Modded): ResolvedBuild['elements'] {
  return (Object.entries(modded.damage) as [DamageType, number][])
    .filter(([, amount]) => amount > 0)
    .map(([type, amount]) => ({ type, share: modded.projectileTotal > 0 ? amount / modded.projectileTotal : 0 }));
}

/** The effect sources in order: mods, weapon traits, arcanes, Incarnon, riven, strength and exalted, zoom, frame arcanes, buffs. */
function gatherSources(r: Resolving): { weaponTraits: Effect[]; compressionRank: number | null; rivenLines: string[]; activeBuffs: string[]; strength: ReturnType<typeof addStrengthSources>; sniper: SniperData | undefined } {
  const { weapon, build } = r;
  addModSources(r);
  // Weapon traits (traits.ts) and those that touch ammo (ammo.ts: Chamber Cascade, Velox).
  const weaponTraits = [...weaponTraitEffects(weapon, { frame: build.frame }), ...weaponAmmoEffects(weapon, build.frame, Boolean(r.conditions.aiming))];
  if (weaponTraits.length) r.sources.push(plainSource(weapon.name, weaponTraits, 'weapon'));
  // The riven can sit between the mods (rivenSlot): its elements then pair in that slot's place.
  const modSourceCount = r.sources.length;
  const compressionRank = addWeaponArcanes(r);
  addIncarnonSources(r);
  const rivenLines = addRivenSource(r, modSourceCount);
  const strength = addStrengthSources(r);
  const sniper = r.snapshot.snipers?.[weapon.name];
  addZoomSource(r, sniper);
  addWarframeArcanes(r);
  addAuraSources(r);
  const activeBuffs = addBuffSources(r, strength.abilityStrength);
  return { weaponTraits, compressionRank, rivenLines, activeBuffs, strength, sniper };
}

/**
 * One explosion of a resolved build as a hit of its own (#411): the same mods, buffs and stacks on the explosion's damage, crit
 * and status. No headshot bonus and no Condition Overload (wiki: Area of Effect, Damage/Calculation), and none of what only a
 * direct hit or a swing does.
 */
export function resolveExplosion(snapshot: Snapshot, build: ResolvedBuild, explosion: ExplosionAttack): ResolvedBuild {
  return {
    ...resolveOnce(snapshot, build.from, explosion),
    hitZone: 'body', headShare: 0, influence: null, followThrough: null, irradiateShare: 0, exodiaForceShare: 0, residualZone: null,
    // What the fight settled on since the build was resolved (ammoHit).
    ammo: build.ammo,
  };
}

function resolveOnce(snapshot: Snapshot, build: Build, explosion?: ExplosionAttack): ResolvedBuild {
  const whole = resolveAsGiven(snapshot, build, explosion);
  // More pellets, one explosion: the multishot does not depend on the damage, so a second look with the explosion shared out is exact.
  const bonus = whole.multishot / whole.baseStats.multishot;
  if (!whole.singleExplosion || build.explosionPerPellet !== undefined || bonus === 1) return whole;
  return { ...resolveAsGiven(snapshot, { ...build, explosionPerPellet: 1 / bonus }, explosion), from: build };
}

function resolveAsGiven(snapshot: Snapshot, build: Build, explosion?: ExplosionAttack): ResolvedBuild {
  const weapon = lookup(snapshot.weapons, build.weapon);
  if (!weapon) throw new InputError(`unknown weapon: ${build.weapon}`, 'unknown_weapon');
  checkDuplicateMods(snapshot, build);
  // Whipclaw, Landslide Fists... (wiki): no heavy attack; the ability combo multiplies every hit instead.
  const abilityCombo = hasAbilityCombo(weapon);
  const noHeavy = abilityCombo && build.heavyAttack;
  const { r, innateProcs, elementBonus } = startResolving(snapshot, noHeavy ? { ...build, heavyAttack: false } : build, weapon, explosion);
  if (noHeavy) r.collected.warnings.push(`${weapon.name} cannot heavy attack; "heavy attack" ignored`);
  if (abilityCombo && !build.comboHits) r.collected.warnings.push('combo not set: the ability combo multiplies every hit, up to 12x at 220 hits');
  const { weaponTraits, compressionRank, rivenLines, activeBuffs, strength, sniper } = gatherSources(r);
  const { abilityStrength, strengthFromFrame, shards, exalted } = strength;
  r.setPieces = setPiecesOf(r.sources);
  const { conditional, usesStatusTypes } = collectEffects(r);
  const bonus = bonusReader(r.collected);
  const motovoreLine = motovoreWheel(r, bonus);
  applyBaseAdds(r);
  const modded = moddedDamage(r, bonus, { compressionRank, shards, sniper });
  const shot = shotOf(r, bonus, modded);
  const { collected } = r;
  const { fireRate, damage, projectileTotal } = modded;

  const frameStats = frameStatsOf(snapshot, build, (effect, source) => conditionStacks(effect, r.conditions, { mode: build.stackMode ?? 'custom', override: build.sourceStacks?.[source], hit: hitZoneOf(build) }));
  if (!frameStats && build.frame?.trim()) collected.warnings.push(`frame stats: unknown frame "${build.frame.trim()}"`);

  return {
    from: build,
    weapon,
    mode: r.mode,
    incarnonFormActive: r.incarnonFormActive,
    aoeDistance: build.aoeDistance ?? null,
    singleExplosion: r.singleExplosion,
    damage: { perProjectile: damage, projectileTotal },
    critChance: shot.critChance,
    critMultiplier: shot.crit,
    statusChance: shot.statusChance,
    multishot: shot.multishot,
    fireRate,
    reloadTime: modded.reloadTime,
    magazineSize: modded.magazineSize,
    shotDamage: shot.shotDamage,
    averageShotDamage: shot.averageShotDamage,
    burstDps: shot.burstDps,
    sustainedDps: shot.sustainedDps,
    factionBonus: Object.fromEntries(collected.faction),
    activeBuffs,
    rivenLines,
    traitLines: traitLinesOf(r, { innateProcs, weaponTraits, motovoreLine, spool: shot.spool, exalted, tauLine: modded.tauLine }),
    spoolSeconds: shot.spool,
    reloadBuffSeconds: [...r.reloadBuffs],
    shellReload: modded.shells,
    incarnonLines: r.incarnonLines,
    comboMultiplier: r.comboMultiplier,
    punchThrough: bonus('punchThrough'),
    critVariance: shot.critVariance,
    hitZone: shot.hitZone,
    weakPointDamageBonus: bonus('weakPointDamage'),
    headshotMultiplierBonus: bonus('headshotMultiplier'),
    headshotFactor: collected.byTarget.get('headshotMultiplierMult') ?? 1,
    headShare: headShareOf(r),
    overloadScale: overloadScaleOf(r),
    directShare: r.directShare,
    vulnerable: vulnerableTo(r),
    bodyshotMultiplierBonus: bonus('bodyshotMultiplier'),
    weakPointCritChance: shot.weakPointCritChance,
    weakPointOverride: shot.weakPointOverride,
    plainHeadshots: r.plainHeadshots,
    statusDamageBonus: bonus('statusDamage'),
    statusDurationBonus: bonus('statusDuration'),
    sniperComboMultiplier: modded.sniperComboMultiplier,
    compression: modded.compression,
    gatedCrit: collected.baseAdds.flatMap(({ target, critChanceBelow: below, value, base }) => (below === undefined || target !== 'critDamage' ? [] : [{ below, value, base }])),
    statusTypes: statusTypesOf(r.conditions),
    usesStatusTypes,
    toxinStatusDamageBonus: shards.toxinStatusDamage,
    corrosiveCapBonus: shards.corrosiveStacks,
    dotSeed: modded.dotSeed,
    elementBonus,
    debilitateChance: bonus('debilitate'),
    encumberChance: bonus('encumber'),
    scourgeProcs: bonus('scourge'),
    cryogenicStacks: bonus('cryogenic'),
    punctureCapBonus: punctureCapBonusOf(bonus('punctureStacks')),
    archonContinuity: Boolean(exalted?.continuity),
    archonVitality: Boolean(exalted?.vitality),
    impactProcs: impactProcsOf(r, bonus, fireRate, shot.critChance),
    irradiateShare: bonus('irradiate'),
    exodiaForceShare: bonus('exodiaForce'),
    withoutOverload: modded.withoutOverload,
    flatShare: modded.flatShare,
    blastRadiusMultiplier: modded.blastRadiusMultiplier,
    residualZone: residualZoneOf(build, bonus),
    influence: influenceOf(r, bonus),
    followThrough: followThroughOf(r),
    ammo: shot.ammo,
    timedBuff: collected.timed ?? undefined,
    critTierBonus: shot.vigilante,
    nonCritBonus: shot.nonCritBonus,
    bonusTotals: Object.fromEntries(collected.byTarget),
    physicalLeads: collected.physicalLeads,
    baseStats: r.stats,
    windUp: r.windUp,
    overguardDamageMultiplier: (bonus('overguardDamage') || 1) * (collected.byTarget.get('overguardDamageMult') ?? 1),
    elementMultipliers: Object.fromEntries(collected.elementMultipliers),
    procDamage: bonus('procDamage'),
    elementBonuses: elementBonusTotals(collected.elementBonuses),
    separateElements: elementBonusTotals(collected.elementBonuses.filter((entry) => entry.separate)),
    forcedProcs: collected.forcedProcs,
    extraHits: collected.extraHits,
    abilityStrength,
    strengthFromFrame,
    frameStats,
    debuffs: build.debuffs ?? {},
    elements: elementsOf(modded),
    unsupportedMods: collected.unsupported,
    modsThatDoNotFit: collected.modsThatDoNotFit,
    inactiveConditions: collected.inactive,
    strengthSources: r.strengthSources,
    conditionalSources: [...conditional.values()].map((entry) => ({ ...entry, conditions: [...entry.conditions] })),
    warnings: collected.warnings,
  };
}
