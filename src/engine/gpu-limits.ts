/**
 * When the first pass of a fight limits the later ones in the GPU's reduced model (src/web/gpu-search.js scoreAmmo).
 *
 * A reload buff at its long-fight share, 100%, is up for more of the fight than in any later pass. If it only raises the
 * damage, every later pass is the same fight with less damage and scores no higher (rule R). That takes a model in
 * which more damage never costs damage per second anywhere. The proofs, by the letters used below, are in
 * docs/performance_research.md, appendix J.
 */
import type { ModelItem, ReloadSlot } from './gpu-model.ts';
import { CH, CHANNELS, P, RELOAD_RULE, STRIDE } from '../web/gpu-search.js';
import { DAMAGE_TYPES } from '../types.ts';

const NC = CHANNELS.length;
/** Channels are differences of sums: this much under a floor is rounding. */
const ROUNDING = 1e-9;

/** H1: the least each channel may add up to in a build. These multiply damage as 1 + sum (floor -1) or as the sum itself (floor 0). */
const FLOORS: [string, number][] = [
  ...['damageMultiplier', 'directDamage', 'statusDamage', 'faction', 'headshotMultiplier'].map((name): [string, number] => [name, -1]),
  ...['overloadAdd', 'attackDamage', 'compression', 'baseDamageFlat', 'weakPointDamage', 'impactProc:slash', 'impactProc:magnetic'].map((name): [string, number] => [name, 0]),
  // The physical types are cut off at nothing on their own (gpu-search.js composition).
  ...DAMAGE_TYPES.filter((type) => !['impact', 'puncture', 'slash'].includes(type)).map((type): [string, number] => [`type:${type}`, 0]),
  ...DAMAGE_TYPES.flatMap((type): [string, number][] => [[`forced:${type}`, 0], [`forcedCrit:${type}`, 0]]),
];

/** The sums a build of the model is made of: the fixed part's A and B halves, the amplify set's, and every item's in `vectors`. */
export interface ModelSums { params: number[]; base: number[]; setVector: number[]; items: ModelItem[]; vectors: number[] }

/** The least `value` (of a vector's two halves) can add up to: every item that lowers it, but of all riven drawbacks one, as a riven has one. */
function lowest({ base, setVector, items, vectors }: ModelSums): (value: (halves: number[]) => number) => number {
  const isDrawback = (item: ModelItem): boolean => item.riven?.malus !== undefined && !item.riven.stats.length;
  const halves = items.map((item, i) => ({ drawback: isDrawback(item), vector: vectors.slice(i * STRIDE, (i + 1) * STRIDE) }));
  const added = (drawback: boolean, value: (vector: number[]) => number): number[] =>
    halves.filter((entry) => entry.drawback === drawback).map(({ vector }) => Math.min(0, value(vector)));
  return (value) => added(false, value).reduce((sum, less) => sum + less, value(base) + Math.min(0, value(setVector))) + Math.min(0, ...added(true, value));
}

/** Whether a build of the model with less base damage and nothing else changed never deals more of any damage (H1 to H4). */
export function damageCannotTurn(sums: ModelSums): boolean {
  const { params } = sums;
  // H2: what a status type adds to a channel counts from one type on.
  if (params[P.fixedStatusTypes] >= 0 && params[P.fixedStatusTypes] < 1) return false;
  const least = lowest(sums);
  const atLeast = (floor: number, value: (halves: number[], half: number) => number): boolean =>
    least((halves) => value(halves, 0)) >= floor - ROUNDING && least((halves) => value(halves, NC)) >= -ROUNDING;
  if (!FLOORS.every(([name, floor]) => atLeast(floor, (halves, half) => halves[half + CH[name]]))) return false;
  // H3: the total damage changes its sign only through the bucket. A Tau mod moves a physical malus into the paired type, which
  // can go below nothing; then the damage bonus that is not per status type has to stay above -100%.
  const noMalus = ['impact', 'puncture', 'slash'].every((type) => atLeast(0, (halves, half) => halves[half + CH[`physicalMod:${type}`]]));
  if (!noMalus && !atLeast(-1, (halves, half) => halves[half + CH.baseDamage] - halves[half + CH.overloadAdd])) return false;
  // H4: the target takes damage of every type, never healing.
  return DAMAGE_TYPES.every((_, t) => params[P.healthMod + t] >= -1 && params[P.overguardMod + t] >= -1 && params[P.shieldTakes + t] >= 0 && params[P.typeMult + t] >= 0)
    && params[P.overguardMultiplier] >= 0 && params[P.toxinStatusBonus] >= -1
    // Nothing else moves between the passes: no build-up arcane, no ammo buff on kill, no timed trait.
    && params[P.buildUp] === 0 && params[P.killBuffs] === 0 && params[P.timedSeconds] === 0;
}

/** A reload slot's RELOAD_RULE in a model where damageCannotTurn holds. */
export function reloadRule(slot: ReloadSlot, params: number[], baseA: number[]): number {
  const moves = (c: number): boolean => Math.abs(slot.vector[c]) > ROUNDING;
  const raisesDamageOnly = slot.vector.every((value, c) => !moves(c) || ((c === CH.baseDamage || c === CH.plated) && value > 0));
  // Plated Round's channel is the Gladiator Set's on a melee weapon, where it is crit chance (comboFactor).
  if (slot.share < 1 || !raisesDamageOnly || (moves(CH.plated) && params[P.comboFactor] !== 0)) return RELOAD_RULE.timed;
  // Rule S also takes all of Plated Round's seconds from this slot, and no other bonus with them.
  const platedOnly = params[P.plated] === 1 && !moves(CH.baseDamage) && moves(CH.plated) && slot.vector[CH.plated] === baseA[CH.plated];
  return platedOnly ? RELOAD_RULE.plated : RELOAD_RULE.limit;
}

/** Every reload slot's RELOAD_RULE. */
export function reloadRules(reloads: ReloadSlot[], sums: ModelSums): number[] {
  const provable = reloads.length > 0 && damageCannotTurn(sums);
  return reloads.map((slot) => (provable ? reloadRule(slot, sums.params, sums.base) : RELOAD_RULE.timed));
}

/** Channels that only raise the damage of each hit: they move neither when the gun fires nor how often a status lands. */
const DAMAGE_ONLY = [CH.baseDamage, CH.critDamage];

/**
 * Whether fewer stacks of these build-up arcanes never score higher. Not with fire rate, magazine or reload speed: a gun that
 * fires slower can kill with its last rounds where the faster one reloads first. Nor is it proven with
 * multishot or status chance, which move the procs: it fails for Primary Crux on some Cold builds (#561).
 */
export function stacksOnlyAddDamage(upVectors: number[][]): boolean {
  return upVectors.every((vector) => vector.every((value, c) => Math.abs(value) <= ROUNDING || (value > 0 && DAMAGE_ONLY.includes(c))));
}
