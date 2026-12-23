/**
 * The group ceiling over rivens (#351): the build's mods stay as they are and the riven is the
 * unknown. A riven's stats take the place of the walk's candidates (group-bound.ts), one virtual mod
 * per stat, so a question about a node is a question about every riven that holds the node's stats
 * and at most `free` of the stats after them. Proof: docs/group-bound.md, "Rivens".
 *
 * A stat's value depends on the riven's layout (riven.ts rivenWeights), so each layout has a ceiling
 * of its own. Positives are at their largest roll unless `anyRoll` is set; the negative is anywhere
 * between its smallest and its largest roll.
 */
import type { Build, BuildMod } from './build.ts';
import type { ScaledEnemy } from './enemy.ts';
import type { AttenuationProfile } from './attenuation.ts';
import { makeGroupBound, virtualMod, type GroupBound, type VirtualMod } from './group-bound.ts';
import { LARGEST_ROLL, perfectRiven, rivenEffects, rivenLayout, rollableStats, SMALLEST_ROLL, type RivenSpec } from './riven.ts';
import type { Effect, Snapshot } from '../types.ts';
import { lookup } from '../lookup.ts';

export interface RivenBoundPlan {
  weapon: string;
  /** Everything of the build but its mods and its riven. */
  base: Partial<Build>;
  /** Every mod of the build, the Exilus mod included: none of them changes. */
  mods: BuildMod[];
  kills: number;
  attenuation?: string | AttenuationProfile | null;
  /** True: the positives may have any roll from the smallest to the largest, not only the largest. */
  anyRoll?: boolean;
}

export interface RivenBound {
  /**
   * True when the build with this riven in any slot, its negative at any roll, is proven to need more
   * than `allowed` seconds for its run of kills. False claims nothing.
   */
  tooSlow(riven: Pick<RivenSpec, 'stats' | 'malus'>, allowed: number): boolean;
  /**
   * The same for every riven of this layout ("+3 -1") whose positives start with `stats`, in the
   * order of `order`, and go on with later ones, with any negative or, for a layout without one, none.
   */
  allTooSlow(layout: string, stats: readonly string[], allowed: number): boolean;
  /**
   * The positives in the order the groups go by: the stats the ceiling does not follow first, so a
   * group that starts after them has an answer.
   */
  order: string[];
}

const LAYOUTS = [{ positives: 2, malus: false }, { positives: 2, malus: true }, { positives: 3, malus: false }, { positives: 3, malus: true }] as const;

/** One layout's ceiling: the positives as candidates in stat order, then the negatives. */
interface LayoutBound { bound: GroupBound; positive: Map<string, number>; negative: Map<string, number>; positives: number; first: number; free: number }

/** A stat's effects in a riven of this shape, at one roll of the negative (riven-picker.ts damageKeys reads them the same way). */
function statEffects(snapshot: Snapshot, weaponName: string, shape: Pick<RivenSpec, 'stats' | 'malus'>, { id, negative, roll }: { id: string; negative: boolean; roll: number }): Effect[] {
  const weapon = snapshot.weapons[weaponName];
  const { values } = perfectRiven(snapshot, weapon, shape, roll);
  return rivenEffects(snapshot, weapon, negative ? { stats: [], malus: id, values } : { stats: [id], values }).effects;
}

const scaled = (effects: Effect[], factor: number): Effect[] => effects.map((effect) => ({ ...effect, value: effect.value * factor }));

/** The ceiling for the rivens of one layout, its positives in the order of `order`; null when the plan is not covered. */
function layoutBound(snapshot: Snapshot, plan: RivenBoundPlan, target: ScaledEnemy, { layout, order }: { layout: (typeof LAYOUTS)[number]; order: string[] }): LayoutBound | null {
  const weapon = snapshot.weapons[plan.weapon];
  const rollable = rollableStats(snapshot, weapon);
  const { negatives } = rollable;
  const positives = order.flatMap((id) => rollable.positives.filter((attribute) => attribute.id === id));
  if (positives.length < layout.positives) return null;
  const virtual: Record<string, VirtualMod> = {};
  const candidates: string[] = [];
  const positive = new Map<string, number>();
  const negative = new Map<string, number>();
  // Any riven of the layout gives a stat the same value: these fill the shape around the stat asked for.
  const others = (id: string, count: number): string[] => positives.map((attribute) => attribute.id).filter((other) => other !== id).slice(0, count);
  for (const attribute of positives) {
    const shape = { stats: [attribute.id, ...others(attribute.id, layout.positives - 1)], malus: layout.malus ? negatives.find((entry) => entry.id !== attribute.id)?.id : undefined };
    if (layout.malus && !shape.malus) return null;
    // perfectRiven has every positive at its largest roll, whatever roll the negative gets.
    const most = statEffects(snapshot, plan.weapon, shape, { id: attribute.id, negative: false, roll: SMALLEST_ROLL });
    const name = `+${attribute.id}`;
    positive.set(attribute.id, candidates.length);
    candidates.push(name);
    virtual[name] = { mod: virtualMod(name, most), ...(plan.anyRoll ? { least: virtualMod(name, scaled(most, SMALLEST_ROLL / LARGEST_ROLL)) } : {}) };
  }
  const first = candidates.length;
  if (layout.malus) {
    for (const attribute of negatives) {
      const shape = { stats: others(attribute.id, layout.positives), malus: attribute.id };
      const name = `-${attribute.id}`;
      negative.set(attribute.id, candidates.length);
      candidates.push(name);
      const at = (roll: number): Effect[] => statEffects(snapshot, plan.weapon, shape, { id: attribute.id, negative: true, roll });
      virtual[name] = { mod: virtualMod(name, at(SMALLEST_ROLL)), least: virtualMod(name, at(LARGEST_ROLL)) };
    }
  }
  const bound = makeGroupBound(snapshot, { weapon: plan.weapon, base: { ...plan.base, riven: undefined, rivenSlot: undefined }, fixed: plan.mods, exilus: null, candidates, virtual, kills: plan.kills, attenuation: plan.attenuation }, target);
  return bound && { bound, positive, negative, positives: layout.positives, first, free: layout.positives + (layout.malus ? 1 : 0) };
}

/** The ceilings over the rivens of a build, one per layout; null when the build or the target is not covered. */
export function makeRivenBound(snapshot: Snapshot, plan: RivenBoundPlan, target: ScaledEnemy): RivenBound | null {
  const weapon = lookup(snapshot.weapons, plan.weapon);
  if (!weapon) return null;
  const natural = rollableStats(snapshot, weapon).positives.map((attribute) => attribute.id);
  // Which stats are followed does not depend on the layout: the first one tells.
  const probe = layoutBound(snapshot, plan, target, { layout: LAYOUTS[0], order: natural });
  if (!probe) return null;
  const followed = natural.filter((id) => probe.bound.cases([probe.positive.get(id) ?? 0], natural.length, 0, 1) !== null);
  // A mod of the build that is not followed: no riven has an answer.
  if (!followed.length) return null;
  const order = [...natural.filter((id) => !followed.includes(id)), ...followed];
  const layouts = new Map<string, LayoutBound>();
  for (const layout of LAYOUTS) {
    const made = layoutBound(snapshot, plan, target, { layout, order });
    if (!made) return null;
    layouts.set(`+${String(layout.positives)}${layout.malus ? ' -1' : ''}`, made);
  }
  const indices = (layout: LayoutBound, stats: readonly string[]): number[] | null => {
    const chosen = stats.map((id) => layout.positive.get(id));
    return chosen.every((index): index is number => index !== undefined) ? chosen : null;
  };
  return {
    order,
    tooSlow: (riven, allowed) => {
      const layout = layouts.get(rivenLayout(riven));
      const chosen = layout && indices(layout, riven.stats);
      if (!layout || !chosen) return false;
      const malus = riven.malus === undefined ? undefined : layout.negative.get(riven.malus);
      if (riven.malus !== undefined && malus === undefined) return false;
      return layout.bound.tooSlow(malus === undefined ? chosen : [...chosen, malus], 0, 0, allowed);
    },
    allTooSlow: (name, stats, allowed) => {
      const layout = layouts.get(name);
      const chosen = layout && indices(layout, stats);
      if (!layout || !chosen || chosen.length > layout.positives) return false;
      // The stats must be in stat order: the rest of the positives come after the last of them.
      if (chosen.some((index, i) => i > 0 && index <= chosen[i - 1])) return false;
      const missing = layout.positives - chosen.length;
      // Enough positives must be left after the last one, or no riven is below this node.
      const start = missing > 0 ? (chosen.at(-1) ?? -1) + 1 : layout.first;
      return layout.bound.tooSlow(chosen, start, layout.free - chosen.length, allowed);
    },
  };
}
