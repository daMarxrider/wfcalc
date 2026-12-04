/**
 * Armour strip on the target.
 *
 * A strip is not a weapon stat: it is something the squad brings (Corrosive Projection), the
 * weapon chips away over time (Shattering Impact) or an ability casts before shooting. The
 * engine only needs the resulting debuff, so the CLI and the HTTP API both come through here
 * to turn their inputs into it.
 *
 * Percentage strips are additive, not multiplicative: the wiki's own example is Terrify at
 * 60% plus one Corrosive Projection at 18% leaving 22% of the armour, not 33%.
 */
import type { Snapshot } from '../types.ts';
import { abilityCast } from './ability.ts';

/** Fields come straight from a request or flag, so numbers may still be text ("2"). */
export interface StripOptions {
  /** Corrosive Projections in the squad, 0-4, 18% each. */
  corrosiveProjections?: number | string;
  /** Direct percentage strip, 0-100. */
  armorStripPercent?: number | string;
  /** Take the strip from an ability the player will cast. */
  stripFrom?: string;
  /** Shattering Impact hits: 6 base armour removed per hit at max rank. */
  shatteringImpactHits?: number | string;
  /** Ability Strength for `stripFrom`, as a percentage. */
  strength?: number;
}

export interface StripDebuff {
  armorStrip?: number;
  armorStripFlat?: number;
  armorStripBaseFlat?: number;
}

/** Percentage strip from Corrosive Projections and a direct percentage. */
function percentStrip(options: StripOptions): number {
  let percent = 0;
  if (options.corrosiveProjections !== undefined) {
    const count = Number(options.corrosiveProjections);
    if (!Number.isFinite(count) || count < 0 || count > 4) throw new Error('corrosiveProjections expects 0 to 4');
    percent += 0.18 * count;
  }
  if (options.armorStripPercent !== undefined) {
    const value = Number(options.armorStripPercent);
    if (!Number.isFinite(value)) throw new Error(`armorStripPercent expects a percentage, got "${String(options.armorStripPercent)}"`);
    percent += Math.max(0, value) / 100;
  }
  return percent;
}

/** The strip an ability casts: a percentage, flat points, or both. */
function abilityStrip(snapshot: Snapshot, ability: string, strength: number): { percent: number; flat: number } {
  const cast = abilityCast(snapshot, ability, { strength });
  if (!cast.armorStrip) throw new Error(`${cast.ability} does not strip armour`);
  return { percent: cast.armorStrip.fraction ?? 0, flat: cast.armorStrip.points ?? 0 };
}

/** Base armour removed by Shattering Impact: 6 per hit at max rank. */
function shatteringImpact(hits: StripOptions['shatteringImpactHits']): number {
  if (hits === undefined) return 0;
  const count = Number(hits);
  if (!Number.isFinite(count) || count < 0) throw new Error('shatteringImpactHits expects a number of hits');
  return 6 * count;
}

export function resolveStrip(snapshot: Snapshot, options: StripOptions): StripDebuff {
  let percent = percentStrip(options);
  let flat = 0;
  if (options.stripFrom) {
    const cast = abilityStrip(snapshot, options.stripFrom, options.strength ?? 100);
    percent += cast.percent;
    flat += cast.flat;
  }
  const baseFlat = shatteringImpact(options.shatteringImpactHits);

  return {
    ...(percent > 0 ? { armorStrip: Math.min(1, percent) } : {}),
    ...(flat > 0 ? { armorStripFlat: flat } : {}),
    ...(baseFlat > 0 ? { armorStripBaseFlat: baseFlat } : {}),
  };
}
