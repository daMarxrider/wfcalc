/**
 * Warframe movement and ability stats (#268, part G of #261): sprint speed, Ability Range /
 * Duration / Efficiency and Energy Max, from the frame, its mods and arcanes, and the weapon's mods.
 *
 * Nothing here feeds the weapon damage maths: the engine skips the `sprintSpeed` and `energyMax`
 * effects (see `isMovementEffect`), so a weapon build's damage is the same with or without them.
 */
import type { Snapshot, Effect, WarframeData } from '../types.ts';
import type { Build } from './build.ts';
import { arcaneEffectsAt } from './arcanes.ts';
import { ENERGY_AT_RANK_30 } from './frame-energy.ts';
import { byExactName, findWarframe } from '../data.ts';
import { lookup } from '../lookup.ts';

/**
 * Metres per second of a sprint at Sprint Speed 1.0 (wiki, Sprint Speed: "A Warframe with a base
 * Sprint Speed stat of 1.0 will walk at 6 m/s and sprint at 7.5 m/s", 1.4 gives 10.5 m/s, and 1.4
 * with Rush 13.65 m/s = 7.5 x 1.4 x 1.3). https://wiki.warframe.com/w/Sprint_Speed
 */
export const SPRINT_BASE_SPEED = 7.5;
/** Wiki, Movement Speed: "Warframes have a fixed acceleration of 12 m/s^2... Gauss is an exception, and accelerates at 20 m/s^2". https://wiki.warframe.com/w/Movement_Speed */
export const ACCELERATION = 12;
export const GAUSS_ACCELERATION = 20;

/** Effect targets that only `frameStatsOf` reads; the weapon damage maths ignores them. */
const MOVEMENT_TARGETS: ReadonlySet<string> = new Set(['sprintSpeed', 'energyMax']);

/** True for an effect that changes the Warframe, not the weapon (Rush, Flow, Amalgam Serration's Sprint Speed line). */
export const isMovementEffect = (effect: Pick<Effect, 'target'>): boolean => MOVEMENT_TARGETS.has(String(effect.target));

export interface FrameStats {
  frame: string;
  /** The frame's own Sprint Speed stat (WarframeData.sprintSpeed). */
  sprintSpeed: number;
  /** Sprint speed in metres per second: 7.5 x the frame's stat x (1 + Sprint Speed bonuses). */
  metersPerSecond: number;
  /** m/s^2. */
  acceleration: number;
  /**
   * Multipliers: 1 + the sum of the frame mods' and arcanes' bonuses (1 with none), not clamped.
   * Efficiency is not capped here: the wiki rule is cost = base x max(200% - Efficiency, 25%), so a
   * consumer of the cost (the movement plan, #269) must apply that floor itself.
   */
  abilityRange: number;
  abilityDuration: number;
  abilityEfficiency: number;
  /** Energy capacity: the rank 30 value x (1 + Energy Max bonuses). */
  energyMax: number;
  warnings: string[];
}

/** How many stacks an effect counts for, given where it comes from; the build supplies the stack-mode rules. */
export type StacksOf = (effect: Effect, sourceName: string) => number;

type Entry = string | { name: string; rank?: number };
type FrameBuild = Pick<Build, 'frame' | 'frameMods' | 'warframeArcanes' | 'mods'>;

const entryName = (entry: Entry): string => (typeof entry === 'string' ? entry : entry.name);
const entryRank = (entry: Entry): number | undefined => (typeof entry === 'string' ? undefined : entry.rank);

/** Unconditional effects count once; the caller's rule decides the conditional ones. */
const defaultStacks: StacksOf = (effect) => (effect.condition ? 0 : 1);

/** One effect's contribution at its stacks (a stack cap applies). */
function contribution(effect: Effect, scale: number, source: string, stacksOf: StacksOf): number {
  const stacks = stacksOf(effect, source);
  return stacks > 0 ? effect.value * scale * Math.min(stacks, effect.maxStacks ?? stacks) : 0;
}

/** Where bonuses are summed per effect target; `warnings` is null for a pile whose misses are not worth a warning. */
interface Tally { sums: Map<string, number>; stacksOf: StacksOf; warnings: string[] | null; classes?: readonly string[] }

/** Sums the wanted targets over mods at their rank (same (rank + 1) / (maxRank + 1) steps as every mod). */
function addMods(snapshot: Snapshot, entries: readonly Entry[], into: Tally): void {
  const { sums, stacksOf } = into;
  for (const entry of entries) {
    const mod = byExactName(snapshot.mods, entryName(entry));
    if (!mod) {
      into.warnings?.push(`frame mod not found: ${entryName(entry)}`);
      continue;
    }
    // PvP-only mods (Hastened Steps, Sword Alone) do not move a PvE Warframe; the pile says which classes belong.
    if (mod.conclave || (into.classes && !mod.classes.some((name) => into.classes?.includes(name)))) continue;
    const rank = entryRank(entry);
    const scale = rank === undefined || mod.maxRank <= 0 ? 1 : Math.max(0, Math.min(1, (rank + 1) / (mod.maxRank + 1)));
    for (const effect of mod.effects) sums.set(effect.target, (sums.get(effect.target) ?? 0) + contribution(effect, scale, mod.name, stacksOf));
  }
}

function addArcanes(snapshot: Snapshot, entries: readonly Entry[], into: Tally): void {
  const { sums, stacksOf } = into;
  for (const entry of entries) {
    const arcane = byExactName(snapshot.arcanes, entryName(entry));
    if (arcane?.slot !== 'warframe') continue;
    for (const effect of arcaneEffectsAt(arcane, entryRank(entry))) sums.set(effect.target, (sums.get(effect.target) ?? 0) + contribution(effect, 1, arcane.name, stacksOf));
  }
}

/** Energy capacity at rank 30: the wiki table's value, else the rank 0 value with a warning. */
function rank30Energy(frame: WarframeData, warnings: string[]): number {
  const known = lookup(ENERGY_AT_RANK_30, frame.name);
  if (known !== undefined) return known;
  warnings.push(`${frame.name}: no rank 30 energy in the wiki table, using the rank 0 value`);
  return frame.energy;
}

/**
 * The stats of `build.frame` with its mods and arcanes; null when the build names no frame (or one
 * the snapshot does not know). Sprint Speed also counts the weapon's own mods (Amalgam Serration).
 */
export function frameStatsOf(snapshot: Snapshot, build: FrameBuild, stacksOf: StacksOf = defaultStacks): FrameStats | null {
  const frame = build.frame?.trim() ? findWarframe(snapshot, build.frame).item : null;
  if (!frame) return null;
  const warnings: string[] = [];
  // Archwing and Necramech mods (Auxiliary Power, Necramech Flow) do not belong on a Warframe.
  const framePile: Tally = { sums: new Map(), stacksOf, warnings, classes: ['Warframe', 'Aura'] };
  addMods(snapshot, build.frameMods ?? [], framePile);
  addArcanes(snapshot, build.warframeArcanes ?? [], framePile);
  // Only Sprint Speed comes from the weapon's mods; their other effects are weapon stats.
  const weaponPile: Tally = { sums: new Map(), stacksOf, warnings: null };
  addMods(snapshot, build.mods, weaponPile);
  const sum = (target: string): number => framePile.sums.get(target) ?? 0;
  const sprintBonus = sum('sprintSpeed') + (weaponPile.sums.get('sprintSpeed') ?? 0);
  return {
    frame: frame.name,
    sprintSpeed: frame.sprintSpeed,
    metersPerSecond: SPRINT_BASE_SPEED * frame.sprintSpeed * (1 + sprintBonus),
    acceleration: /^gauss\b/i.test(frame.name) ? GAUSS_ACCELERATION : ACCELERATION,
    abilityRange: 1 + sum('abilityRange'),
    abilityDuration: 1 + sum('abilityDuration'),
    abilityEfficiency: 1 + sum('abilityEfficiency'),
    energyMax: rank30Energy(frame, warnings) * (1 + sum('energyMax')),
    warnings,
  };
}

/** One report line: `Excalibur  sprint 7.5 m/s (x1.00 stat)  range x1.45  duration x1  efficiency x1  energy 150`. */
export function frameStatsLine(stats: FrameStats): string {
  const times = (value: number): string => `x${String(Math.round(value * 1e4) / 1e4)}`;
  const parts = [
    `${stats.frame}: sprint ${stats.metersPerSecond.toFixed(2)} m/s (stat ${String(Math.round(stats.sprintSpeed * 100) / 100)})`,
    `range ${times(stats.abilityRange)}`, `duration ${times(stats.abilityDuration)}`, `efficiency ${times(stats.abilityEfficiency)}`,
    `energy ${String(Math.round(stats.energyMax * 100) / 100)}`,
  ];
  return parts.join(', ');
}
