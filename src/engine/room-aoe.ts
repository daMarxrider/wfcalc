/**
 * The radial hit in the mission room (#264, part C of #261). The aimed target is the blast centre; every other live enemy
 * within the explosion's radius loses `spent x centre x falloff(distance)` (room.ts, Layout.spread). Only damage is
 * priced: a neighbour's statuses from the explosion are not modelled.
 */
import { falloffFactor, pairedRadial, radialOf } from './build.ts';
import type { ResolvedBuild } from './build.ts';
import { baseSum } from './attacks.ts';
import type { WeaponMode } from '../types.ts';

/** The explosion of the attack fired, as the room sees it: its falloff and radius already scaled by the build's blast radius. */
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

/** The share of the centre damage a neighbour `distance` metres from the blast centre takes; 0 past the radius. */
export function aoeShare(aoe: Aoe, distance: number): number {
  return distance > aoe.radius ? 0 : aoe.centre * falloffFactor(aoe.falloff, distance);
}
