/**
 * Ability damage.
 *
 * An ability that deals damage does not go through the weapon pipeline: no crit, no
 * multishot, no status. What it shares with weapons is the target maths, so this module
 * applies exactly the same rules `hitEnemy` does — health-type modifier, armour damage
 * reduction with the armour-type modifier, and the minimum-1-per-type rule on armoured
 * targets — to a flat amount of damage of one type.
 *
 * Ability Strength multiplies the base damage linearly, which the wiki states and the game
 * follows for every ability modelled here.
 */
import { armorDamageReduction, scaleEnemy, type ScaledEnemy } from './enemy.ts';
import { corrosiveArmorMultiplier, statusProcDamage, viralMultiplier } from './dot.ts';
import type { DamageAbilityData, DamageType, EnemyData, Snapshot } from '../types.ts';
import { lookup } from '../lookup.ts';

export interface AbilityCastOptions {
  /** Ability Strength as a percentage, 100 being unmodded. */
  strength?: number;
  enemy?: string;
  level?: number;
  /** Target is an Eximus: add its level-scaled Overguard. */
  eximus?: boolean;
  /** Explicit Overguard amount instead of the Eximus formula. */
  overguard?: number;
  /** Steel Path target: health and shields x2.5. */
  steelPath?: boolean;
  /** Viral stacks already on the target (the ability may add its own). */
  viralStacks?: number;
  /** Enemies hit by one cast, all inside the radius (default 1). */
  targets?: number;
  /** Alternative mode (Thermal Sunder's "heat"), when the ability has one. */
  mode?: string;
  /** Distance from the cast point, for abilities with distance falloff (Discharge). */
  distance?: number;
}

export interface AbilityCast {
  frame: string;
  ability: string;
  /** Alternative mode used, if any. */
  mode: string | null;
  /** Null when the ability deals no damage and is kept only for its armour strip. */
  damageType: DamageType | null;
  /** Damage at 100% Ability Strength. 0 when the ability deals none. */
  baseDamage: number;
  strength: number;
  /** Base damage scaled by Ability Strength, per hit or per second as the ability does. */
  scaledDamage: number;
  /** True when scaledDamage is per second. */
  perSecond: boolean;
  /** Seconds the effect lasts, when it does. */
  durationSeconds: number | null;
  /** Everything a single cast deals, ticks included, at 100% accuracy against nothing. */
  totalDamage: number;
  /** Direct damage split across types, scaled by Ability Strength. */
  damageComponents: { type: DamageType; amount: number }[];
  /** Distance from the cast point and the falloff factor it applied. */
  distance: number;
  distanceFactor: number;
  /** Ticking part of the cast, if any (Inferno's ring alongside its direct hit). */
  ticks: { perSecond: number; damageType: string | null; seconds: number } | null;
  radius: number | null;
  /**
   * Armour this cast removes, scaled by Ability Strength. Percentage strips scale linearly and
   * cap at the whole armour; Polarize drains a flat number of points. This is what a weapon
   * build benefits from, so it is reported here rather than buried in the ability.
   */
  armorStrip: { mode: 'percent' | 'flat'; fraction: number | null; points: number | null } | null;
  target: {
    enemy: string;
    level: number;
    /** Damage of this ability's type after the health-type modifier. */
    healthMultiplier: number;
    /** Fraction of damage removed by armour. */
    armorReduction: number;
    /** Damage a single cast deals to one target: direct plus the statuses it applies. */
    perCast: number;
    /** Enemies assumed inside the radius, and the whole cast's damage across them. */
    targets: number;
    totalPerCast: number;
    /** The same split into direct damage and guaranteed status damage. */
    directPerCast: number;
    statusPerCast: number;
    /** Viral stacks (existing plus applied), and the health multiplier they give. */
    viralStacks: number;
    /** Corrosive stacks the ability ramps to (Spores), and the final armour multiplier. */
    corrosiveStacks: number;
    corrosiveArmorMultiplier: number;
    /** Shield pool, direct damage per cast against it, and whether the type bypasses it. */
    shield: number;
    shieldPerCast: number;
    bypassesShield: boolean;
    /** Guaranteed procs resolved against this target. Viral has no DoT and reports 0. */
    statusProcs: { type: DamageType; stacks: number; damageType: DamageType; total: number }[];
    /** Overguard the target has, and the direct damage of one cast against it. */
    overguard: number;
    overguardPerCast: number;
    /** Casts needed to break Overguard and then remove health; shields are ignored. */
    castsToKill: number | null;
  } | null;
  notes: string[];
}

const healthModifier = (snapshot: Snapshot, type: DamageType, healthType: string): number =>
  (lookup(snapshot.modifiers, type)?.[healthType] ?? 0) / 100;

type ActiveAbility = DamageAbilityData;
interface Component { type: DamageType; amount: number }

/** The ability by name, case-insensitive; an error listing a few known ones otherwise. */
function findAbility(snapshot: Snapshot, abilityName: string): DamageAbilityData {
  const wanted = abilityName.trim().toLowerCase();
  const all = Object.values(snapshot.damageAbilities ?? {});
  const entry = all.find((ability) => ability.ability.toLowerCase() === wanted);
  if (entry) return entry;
  const known = all.map((ability) => ability.ability);
  const hint = known.length ? ` (known: ${known.slice(0, 8).join(', ')}...)` : '';
  throw new Error(`ability not found: ${abilityName}${hint}`);
}

/** The ability with its alternative mode's numbers on top, when one is asked for. */
function activeMode(entry: DamageAbilityData, mode: string | undefined): ActiveAbility {
  if (!mode) return entry;
  if (entry.modes && !lookup(entry.modes, mode)) {
    throw new Error(`unknown mode for ${entry.ability}: ${mode} (known: ${Object.keys(entry.modes).join(', ')})`);
  }
  const modeData = entry.modes ? lookup(entry.modes, mode) : undefined;
  return modeData ? { ...entry, ...modeData } : entry;
}

/** Damage factor at `distance` from the cast point: full up to `start`, linear down to `end`. */
function distanceFactorOf(falloff: ActiveAbility['distanceFalloff'], distance: number): number {
  if (!falloff || distance <= falloff.start) return 1;
  if (distance >= falloff.end) return Math.max(0, 1 - falloff.reduction);
  return 1 - falloff.reduction * ((distance - falloff.start) / (falloff.end - falloff.start));
}

/** The direct damage by type, scaled by strength, duration and distance. */
function componentsOf(active: ActiveAbility, strength: number, seconds: number, distanceFactor: number): Component[] {
  let base: Component[] = [];
  if (active.damageComponents?.length) base = active.damageComponents;
  else if (active.damageType && active.baseDamage) base = [{ type: active.damageType, amount: active.baseDamage }];
  return base.map((component) => ({ type: component.type, amount: component.amount * (strength / 100) * seconds * distanceFactor }));
}

/** Armour this cast removes, scaled by Ability Strength. */
function armorStripOf(entry: DamageAbilityData, strength: number): AbilityCast['armorStrip'] {
  if (!entry.armorStrip) return null;
  const { mode, value } = entry.armorStrip;
  return {
    mode,
    fraction: mode === 'percent' ? Math.min(1, (value * (strength / 100)) / 100) : null,
    points: mode === 'flat' ? value * (strength / 100) : null,
  };
}

function stripNote(strip: NonNullable<AbilityCast['armorStrip']>): string {
  return strip.mode === 'percent'
    ? `Removes ${((strip.fraction ?? 0) * 100).toFixed(1)}% of the target's armour; it is the weapon that benefits.`
    : `Drains ${String(Math.round(strip.points ?? 0))} armour points; it is the weapon that benefits.`;
}

/** The cast before any target: everything abilityCast reports, and what the target maths needs. */
interface Cast {
  snapshot: Snapshot;
  entry: DamageAbilityData;
  active: ActiveAbility;
  options: AbilityCastOptions;
  strength: number;
  scaledDamage: number;
  durationSeconds: number | null;
  /** Seconds the per-second number is dealt for (1 for a single hit). */
  seconds: number;
  distance: number;
  distanceFactor: number;
  components: Component[];
  ticks: AbilityCast['ticks'];
  totalDamage: number;
  armorStrip: AbilityCast['armorStrip'];
  notes: string[];
}

/**
 * An ability that ticks deals its number every second for its duration: Miasma is 150 per
 * second for 6 seconds, not 150 once. Inferno is a direct hit plus a ring that ticks.
 */
function castTiming(active: ActiveAbility, options: AbilityCastOptions) {
  const durationSeconds = active.durationSeconds ?? null;
  const distance = Math.max(0, options.distance ?? 0);
  return {
    durationSeconds,
    seconds: active.perSecond && durationSeconds ? durationSeconds : 1,
    distance,
    distanceFactor: distanceFactorOf(active.distanceFalloff, distance),
  };
}

function castOf(snapshot: Snapshot, entry: DamageAbilityData, active: ActiveAbility, options: AbilityCastOptions): Cast {
  const strength = options.strength ?? 100;
  const { seconds, distanceFactor } = castTiming(active, options);
  const components = componentsOf(active, strength, seconds, distanceFactor);
  const ticks = active.extraDot
    ? { perSecond: active.extraDot.perSecond * (strength / 100), damageType: active.extraDot.damageType, seconds: active.extraDot.seconds }
    : null;
  const mainTotal = components.reduce((sum, component) => sum + component.amount, 0);
  const armorStrip = armorStripOf(entry, strength);
  const notes = [active.baseDamage
    ? 'Ability damage is flat: it does not crit, use multishot or roll status, and mods on the weapon do not apply.'
    : `${entry.ability} deals no damage of its own; it is here for its armour strip.`];
  if (armorStrip) notes.push(stripNote(armorStrip));
  return {
    ...castTiming(active, options),
    snapshot, entry, active, options, strength, components, ticks, armorStrip, notes,
    scaledDamage: (active.baseDamage ?? 0) * (strength / 100),
    totalDamage: mainTotal + (ticks ? ticks.perSecond * ticks.seconds : 0),
  };
}

/**
 * A status that ramps over the cast (Spores' Corrosive): expected procs per second, capped. The
 * ability's own damage uses the average strip over the window; the final strip is reported so
 * the weapon can be priced with --corrosive N.
 */
function corrosiveRamp(cast: Cast, armorAmount: number): { stacks: number; finalMultiplier: number; armor: number } {
  const ramp = cast.active.statusRamp;
  if (!ramp) return { stacks: 0, finalMultiplier: 1, armor: armorAmount };
  const window = cast.durationSeconds ?? 10;
  const capTime = ramp.maxStacks / Math.max(1e-9, ramp.procsPerSecond);
  const averageStacks = window <= capTime
    ? (ramp.procsPerSecond * window) / 2
    : ((ramp.procsPerSecond * capTime * capTime) / 2 + ramp.maxStacks * (window - capTime)) / window;
  const stacks = Math.min(ramp.maxStacks, ramp.procsPerSecond * window);
  return { stacks, finalMultiplier: corrosiveArmorMultiplier(stacks), armor: armorAmount * corrosiveArmorMultiplier(Math.min(ramp.maxStacks, averageStacks)) };
}

/** The cast's damage of every type, the ring's ticks included, through `against`. */
function sumOver(cast: Cast, against: (type: DamageType, amount: number) => number): number {
  const { ticks } = cast;
  const ring = ticks?.damageType ? against(ticks.damageType as DamageType, ticks.perSecond * ticks.seconds) : 0;
  return cast.components.reduce((sum, component) => sum + against(component.type, component.amount), 0) + ring;
}

/** The target as abilityCast needs it. */
interface CastTarget {
  enemy: EnemyData;
  level: number;
  scaled: ScaledEnemy;
  armor: ScaledEnemy['pools'][number] | undefined;
  shieldType: string | null;
  ramp: ReturnType<typeof corrosiveRamp>;
  viralStacks: number;
}

/** Direct damage per cast to health: each component keeps its own damage type and modifiers. */
function directDamage(cast: Cast, target: CastTarget): { dealt: number; healthMod: number; dr: number } {
  const { snapshot, ticks } = cast;
  const viral = viralMultiplier(target.viralStacks);
  const against = (type: DamageType, amount: number): { dealt: number; healthMod: number; dr: number } => {
    const healthMod = healthModifier(snapshot, type, target.scaled.enemy.healthClass);
    const dr = target.armor ? armorDamageReduction(target.ramp.armor) : 0;
    // Same floor rule as weapons: on an armoured target every damage type deals at least 1.
    return { dealt: Math.max(amount * (1 + healthMod) * (1 - dr) * viral, target.armor ? 1 : 0), healthMod, dr };
  };
  const main = cast.components.reduce(
    (total, component) => {
      const hit = against(component.type, component.amount);
      return { dealt: total.dealt + hit.dealt, healthMod: total.healthMod || hit.healthMod, dr: total.dr || hit.dr };
    },
    { dealt: 0, healthMod: 0, dr: 0 },
  );
  const extra = ticks?.damageType ? against(ticks.damageType as DamageType, ticks.perSecond * ticks.seconds) : null;
  return { dealt: main.dealt + (extra?.dealt ?? 0), healthMod: main.healthMod, dr: main.dr };
}

/** The guaranteed status procs against the target; Viral has no DoT and reports 0. */
function statusProcsOf(cast: Cast, target: CastTarget): NonNullable<AbilityCast['target']>['statusProcs'] {
  return (cast.active.statusProcs ?? []).map((proc) => {
    if (proc.type === 'viral') return { type: proc.type, stacks: proc.stacks, damageType: proc.type, total: 0 };
    const seed = proc.seed !== undefined
      ? proc.seed * (cast.strength / 100) * cast.seconds
      : cast.scaledDamage * (proc.seedFraction ?? 1);
    const dot = statusProcDamage(cast.snapshot, { type: proc.type, seed }, target.scaled, { armorBase: target.armor?.amount, viralStacks: target.viralStacks });
    return { type: proc.type, stacks: proc.stacks, damageType: dot?.damageType ?? proc.type, total: (dot?.total ?? 0) * proc.stacks };
  });
}

/** Casts to break Overguard, then shields (unless bypassed), then health; null when one layer cannot be broken. */
function castsToKillOf(scaled: ScaledEnemy, perCast: { health: number; shield: number; overguard: number }, bypassesShield: boolean): number | null {
  if (scaled.overguard > 0 && perCast.overguard <= 0) return null;
  if (scaled.shield > 0 && !bypassesShield && perCast.shield <= 0) return null;
  const castsFor = (pool: number, per: number): number => (pool > 0 && per > 0 ? Math.ceil(pool / per) : 0);
  const shieldCasts = bypassesShield ? 0 : castsFor(scaled.shield, perCast.shield);
  const casts = castsFor(scaled.overguard, perCast.overguard) + shieldCasts + castsFor(scaled.health, perCast.health);
  return casts > 0 ? casts : null;
}

/** The notes on armour, the Corrosive ramp, the damage split and the guaranteed statuses. */
function damageNotes(cast: Cast, target: CastTarget, result: NonNullable<AbilityCast['target']>): void {
  const { notes, active } = cast;
  const ramp = active.statusRamp;
  if (target.armor) {
    const after = ramp ? ' (average after the Corrosive ramp)' : '';
    notes.push(`Target armour ${String(Math.round(target.ramp.armor))} reduces this type by ${(result.armorReduction * 100).toFixed(1)}%${after}.`);
  }
  if (ramp) {
    const stacks = String(Math.round(target.ramp.stacks));
    notes.push(`Corrosive ramp: ~${String(ramp.procsPerSecond)}/s, ${stacks} stacks (${((1 - target.ramp.finalMultiplier) * 100).toFixed(0)}% armour strip); price the weapon with --corrosive ${stacks}.`);
  }
  if (cast.components.length > 1) {
    const split = cast.components.map((component) => `${String(Math.round(component.amount))} ${component.type}`);
    notes.push(`Damage split: ${split.join(' + ')}.`);
  }
  if (active.statusProcs?.length) {
    const lines = result.statusProcs.map((proc) => (proc.total > 0
      ? `${String(proc.stacks)}x ${proc.type}: ${String(Math.round(proc.total))} damage per cast`
      : `${String(proc.stacks)}x ${proc.type}: no direct damage, health damage x${viralMultiplier(target.viralStacks).toFixed(2)}`));
    notes.push(`Guaranteed status: ${lines.join('; ')}.`);
  }
}

/** The notes on the layers before health: shields and Overguard. */
function layerNotes(cast: Cast, scaled: ScaledEnemy, result: NonNullable<AbilityCast['target']>): void {
  if (scaled.shield > 0) {
    const shield = String(Math.round(scaled.shield));
    cast.notes.push(result.bypassesShield
      ? `${String(cast.active.damageType)} bypasses shields: ${shield} shield remains untouched.`
      : `Shields ${shield}: ${String(Math.round(result.shieldPerCast))} per cast; castsToKill includes them.`);
  }
  if (scaled.overguard > 0) {
    cast.notes.push(`Overguard ${String(Math.round(scaled.overguard))} is a separate layer: status DoT and Magnetic amplification are not modelled.`);
  }
}

/** The cast against the target: damage per layer, casts to kill, and the notes on them. */
function castTarget(cast: Cast, target: CastTarget): NonNullable<AbilityCast['target']> {
  const { snapshot, scaled } = { snapshot: cast.snapshot, scaled: target.scaled };
  const direct = directDamage(cast, target);
  const statusProcs = statusProcsOf(cast, target);
  const statusPerCast = statusProcs.reduce((sum, proc) => sum + proc.total, 0);
  const perCast = direct.dealt + statusPerCast;
  // Overguard is neutral except Void (+50%), ignores armour, and is a separate layer first.
  const overguardPerCast = sumOver(cast, (type, amount) => amount * (1 + healthModifier(snapshot, type, 'Overguard')));
  // Shields are a pool of their own: no armour, and the faction modifier applies to them too.
  // Toxin is the documented shield-bypassing type (the same rule weapons use).
  const shieldMod = (type: DamageType): number => (target.shieldType ? healthModifier(snapshot, type, scaled.enemy.healthClass) : 0);
  const shieldPerCast = target.shieldType ? sumOver(cast, (type, amount) => amount * (1 + shieldMod(type))) : 0;
  const bypassesShield = cast.active.damageType === 'toxin';
  const targets = Math.max(1, Math.floor(cast.options.targets ?? 1));
  const result = {
    enemy: target.enemy.name,
    level: target.level,
    healthMultiplier: 1 + direct.healthMod,
    armorReduction: direct.dr,
    perCast,
    targets,
    totalPerCast: perCast * targets,
    directPerCast: direct.dealt,
    statusPerCast,
    viralStacks: target.viralStacks,
    corrosiveStacks: target.ramp.stacks,
    corrosiveArmorMultiplier: target.ramp.finalMultiplier,
    shield: scaled.shield,
    shieldPerCast,
    bypassesShield,
    statusProcs,
    overguard: scaled.overguard,
    overguardPerCast,
    castsToKill: castsToKillOf(scaled, { health: perCast, shield: shieldPerCast, overguard: overguardPerCast }, bypassesShield),
  };
  damageNotes(cast, target, result);
  layerNotes(cast, scaled, result);
  return result;
}

/** The enemy at its level, with the layers and the Viral the cast meets. */
function targetOf(cast: Cast, enemyName: string): CastTarget {
  const { snapshot, options } = cast;
  const enemy = lookup(snapshot.enemies, enemyName);
  if (!enemy) throw new Error(`enemy not found: ${enemyName}`);
  const level = options.level ?? 30;
  const scaled = scaleEnemy(snapshot, enemy, level, { eximus: options.eximus, overguard: options.overguard, steelPath: options.steelPath });
  // A pool's `amount` is its level-1 value: the scaled totals live on the enemy itself.
  const armor = scaled.pools.find((pool) => pool.category === 'armor');
  const shields = scaled.pools.filter((pool) => pool.category === 'shield');
  // Viral from the ability itself and from stacks the player already keeps up; it amplifies
  // all damage to health, including the status damage.
  const appliedViral = (cast.active.statusProcs ?? []).filter((proc) => proc.type === 'viral').reduce((sum, proc) => sum + proc.stacks, 0);
  return {
    enemy, level, scaled, armor,
    shieldType: shields.length ? shields[0].type : null,
    ramp: corrosiveRamp(cast, scaled.armor),
    viralStacks: Math.max(options.viralStacks ?? 0, appliedViral),
  };
}

export function abilityCast(snapshot: Snapshot, abilityName: string, options: AbilityCastOptions = {}): AbilityCast {
  const entry = findAbility(snapshot, abilityName);
  const active = activeMode(entry, options.mode);
  const cast = castOf(snapshot, entry, active, options);
  let target: AbilityCast['target'] = null;
  if (options.enemy) {
    const against = targetOf(cast, options.enemy);
    const falloff = active.distanceFalloff;
    if (falloff) {
      cast.notes.push(`Distance ${String(cast.distance)} m: damage x${cast.distanceFactor.toFixed(2)} (linear falloff to ${String((1 - falloff.reduction) * 100)}% at ${String(falloff.end)} m).`);
    }
    // Nothing to damage: only the strip matters, and it is already reported.
    if (!active.damageType || !active.baseDamage) return noDamageCast(cast);
    target = castTarget(cast, against);
  }
  return {
    frame: entry.frame,
    ability: entry.ability,
    mode: options.mode ?? null,
    damageType: active.damageType,
    baseDamage: active.baseDamage ?? 0,
    strength: cast.strength,
    scaledDamage: cast.scaledDamage,
    perSecond: Boolean(active.perSecond),
    durationSeconds: cast.durationSeconds,
    totalDamage: cast.totalDamage,
    damageComponents: cast.components,
    distance: cast.distance,
    distanceFactor: cast.distanceFactor,
    ticks: cast.ticks,
    radius: entry.radius ?? null,
    armorStrip: cast.armorStrip,
    target,
    notes: cast.notes,
  };
}

/** A strip-only ability against a target: no damage and no target numbers. */
function noDamageCast(cast: Cast): AbilityCast {
  const { entry, active } = cast;
  return {
    frame: entry.frame, ability: entry.ability, mode: cast.options.mode ?? null, damageType: active.damageType,
    baseDamage: 0, strength: cast.strength, scaledDamage: cast.scaledDamage, perSecond: Boolean(active.perSecond),
    durationSeconds: cast.durationSeconds, totalDamage: cast.totalDamage, ticks: cast.ticks, damageComponents: [], distance: cast.distance,
    distanceFactor: cast.distanceFactor, radius: entry.radius ?? null, armorStrip: cast.armorStrip, target: null, notes: cast.notes,
  };
}
