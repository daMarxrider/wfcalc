/**
 * The radial hit in the mission room (#264, #411). The aimed target is the blast centre; every other live enemy within the
 * explosion's radius takes the explosion's own hit, once per trigger pull of the fight: its damage times the falloff at its
 * distance, and its statuses (room.ts, Layout.explode). damage.ts prices the hit (blowOf).
 */
import { falloffFactor, pairedRadial, radialOf } from './build.ts';
import type { GasCloud } from './room-burn.ts';
import type { ResolvedBuild } from './build.ts';
import { baseSum } from './attacks.ts';
import type { WeaponMode } from '../types.ts';

/**
 * Whether an explosion's status ticks are seeded by its damage before falloff (true: a neighbour at the edge burns as hard as
 * one at the centre) or after it. No source says; before falloff is an assumption until it is tested in the game (#411).
 */
export const STATUS_BEFORE_FALLOFF = true as boolean;

/** What a status does to the enemy that has it and to those around it, per trigger pull, in health damage. */
export interface StatusPull {
  /** Paid at once. */
  strike: number;
  /** Heat, Toxin and Slash on the enemy itself, their whole damage over time. */
  dot: number;
  /** Electricity on all within 3 m of it, itself included. */
  arcs: number;
  /** Its Gas cloud, on all inside, itself included. */
  clouds: number;
}

/** One trigger pull's explosion at its centre, on a neighbour. */
export interface Blow extends StatusPull {
  /** The hit itself, in whole enemies (every pool). */
  hit: number;
  /** The Blast stacks that detonate ten at a time, on all within 5 m of the neighbour, itself excluded. */
  burst: number;
}

/** One explosion of the attack fired, as the room plays it. */
export interface Explosion {
  /** Metres: the falloff's end, scaled by the build's blast radius as the falloff is. */
  radius: number;
  falloff: Aoe['falloff'];
  /** The share of the hit that ignores the falloff (flat base damage of an Incarnon evolution; a bug of the game). */
  flatShare: number;
  /** Trigger pulls of a fight that began at `phase` of the magazine cycle, and the seconds a status lasts. */
  pulls: (seconds: number, phase: number) => number;
  lasts: number;
  gas?: GasCloud;
  /** The blow at the neighbour's state halfway through a fight of `seconds`. */
  blowAt: (seconds: number) => Blow;
}

/** 10% apart: Heat strips armour in steps, so the price jumps, and a coarse grid (1.5x) put rooms up to 11% off. */
const BLOW_STEP = 1.1;
/** `price` at a few times of a fight (`first`, then `BLOW_STEP` apart), read between them: a room asks for hundreds of fights. */
export function blowCurve(price: (seconds: number) => Blow, first: number): (seconds: number) => Blow {
  const knots: Blow[] = [];
  const knot = (k: number): Blow => (knots[k] ??= price(first * BLOW_STEP ** k));
  return (seconds) => {
    const position = Math.max(0, Math.log(seconds / first) / Math.log(BLOW_STEP));
    const low = Math.floor(position + 1e-9);
    const share = position - low;
    const a = knot(low);
    if (share < 1e-9) return a;
    const b = knot(low + 1);
    const blend = (from: number, to: number): number => from + (to - from) * share;
    return {
      hit: blend(a.hit, b.hit), burst: blend(a.burst, b.burst),
      strike: blend(a.strike, b.strike), dot: blend(a.dot, b.dot), arcs: blend(a.arcs, b.arcs), clouds: blend(a.clouds, b.clouds),
    };
  };
}

/** The biggest explosion of the attack fired and its share of the whole hit: its falloff and radius already scaled by the build's blast radius. */
export interface Aoe {
  /** The radial hit's share of the whole hit at the blast centre (0 to 1). */
  centre: number;
  /** Metres: the falloff's end, so the damage past it is 0 in the room. */
  radius: number;
  falloff: { start: number; end: number; reduction: number };
}

/**
 * The radial hit's share of the hit at the centre, and its unscaled falloff; null without a radial hit.
 * Which attack decides (radialOf): a melee swing has no slam and a glaive's swing no throw explosion, the
 * throw's explosion is a mode of its own and all radial. A gun whose explosion the arsenal block does not sum
 * (Acceltra, Opticor: pairedRadial) is explosion / (impact + explosion).
 */
export function radialCentre(build: ResolvedBuild): { centre: number; falloff: Aoe['falloff'] } | null {
  const { weapon, mode } = build;
  if (build.incarnonFormActive) {
    const extra = weapon.incarnonFormExtra?.at(0);
    const centre = 1 - (weapon.incarnonFormDirectShare ?? 1);
    return extra?.falloff && centre > 0 ? { centre, falloff: extra.falloff } : null;
  }
  const radial = radialOf(weapon, mode);
  const paired = radial ? null : pairedRadial(weapon, mode);
  const area = radial ?? paired;
  if (!area?.falloff) return null;
  const share = baseSum(area.stats);
  const fired = firedTotal(build, area, paired !== null);
  return fired > 0 && share > 0 ? { centre: Math.min(1, share / fired), falloff: area.falloff } : null;
}

/** The whole hit at the blast centre, the explosion included: the AoE mode alone, the direct mode plus its explosion, or the arsenal block that sums them. */
function firedTotal(build: ResolvedBuild, radial: WeaponMode, apart: boolean): number {
  const { weapon, mode } = build;
  if (radial === mode) return baseSum(radial.stats);
  if (apart) return baseSum(weapon.modes[0].stats) + baseSum(radial.stats);
  return mode ? baseSum(mode.stats) + baseSum(radial.stats) : baseSum(weapon.stats);
}

/** The explosion of the attack fired with the build's blast radius (Firestorm, Volatile Quick Return, Primary Compression) applied to its falloff. */
export function aoeOf(build: ResolvedBuild): Aoe | null {
  const area = radialCentre(build);
  if (!area) return null;
  const scale = build.blastRadiusMultiplier;
  const { start, end, reduction } = area.falloff;
  return { centre: area.centre, radius: end * scale, falloff: { start: start * scale, end: end * scale, reduction } };
}

/** The share of an explosion's hit left `distance` metres from its centre; 0 past the radius. */
export function hitShare({ radius, falloff, flatShare }: Pick<Explosion, 'radius' | 'falloff' | 'flatShare'>, distance: number): number {
  return distance > radius ? 0 : flatShare + (1 - flatShare) * falloffFactor(falloff, distance);
}
