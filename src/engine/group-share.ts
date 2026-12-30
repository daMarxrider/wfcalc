/**
 * What of a build hurts the enemies beside its target in a group's clear (damage.ts groupClear). A build with none of it clears a
 * group in exactly as many kills as the group has enemies, so the limits on its kills may be asked about a kill's share of the
 * clear's seconds. One that spreads by its procs alone is asked how much one pull of them takes from each of those enemies. Proofs:
 * docs/performance_research.md, appendix C, sections 23 and 24.
 */
import type { ResolvedBuild } from './build.ts';
import type { DotEntry } from './dot.ts';
import { spawnsOverspheres } from './exalted.ts';
import type { SpreadCeiling } from './run-bound.ts';
import type { DamageType } from '../types.ts';
import { exceeds, isPositive } from '../numbers.ts';

/** The damage types whose status does. */
export const SPREAD_TYPES: readonly DamageType[] = ['electricity', 'gas', 'blast'];

/** Whether something besides its statuses does: a kitgun's zone, Exodia Force, Corecracker's overspheres. */
export const spreadsByItself = (build: ResolvedBuild): boolean =>
  build.exodiaForceShare > 0 || build.residualZone !== null || spawnsOverspheres(build.weapon);

/** The same for what the enemies beside the target take in a room: Secondary Irradiate too, which a clear only reads for its damage per second. */
export const hasExtras = (build: ResolvedBuild): boolean => spreadsByItself(build) || build.irradiateShare > 0;

/**
 * How many kills' worth of seconds every clear of a run is proven to take: `targets` for a build that spreads nothing at any on-kill
 * stacks, else 1, since a clear is never shorter than its kill. `capped` is the build at its on-kill caps (damage.ts cappedBuild) and
 * `dot` the procs of its hit there (pullCeiling): a type without a proc at the caps has none at fewer stacks.
 */
export function clearsOfKill(capped: ResolvedBuild, dot: readonly Pick<DotEntry, 'type'>[], { targets = 1, health }: { targets?: number; health: number }): number {
  const enemies = Math.floor(targets);
  // An enemy without health has no clear (damage.ts multiTarget): such a run counts the seconds of its kills.
  if (!exceeds(enemies, 1) || !isPositive(health)) return 1;
  // Primary Debilitate adds Electricity only from ten stacks on. No run is known that needs it refused; without this the proof would lean on rounding.
  const spreads = hasExtras(capped) || capped.debilitateChance !== 0 || dot.some(({ type }) => SPREAD_TYPES.includes(type));
  return spreads ? 1 : enemies;
}

/** The most seconds the kills of a run can take when their clears take `seconds` and each clear is `clears` kills: rounded up, far above the rounding of a sum of 100 clears. */
export const killShare = (seconds: number, clears: number): number => (clears === 1 ? seconds : (seconds / clears) * (1 + 1e-9));

/**
 * What one pull's procs take off the health of each enemy beside the target at most, for leaf-ceiling-seconds.ts; null for a build that
 * may hurt them in another way, and without a group or health to clear. `capped` is the build at its on-kill caps, `hit` its hit there
 * with every status at the most stacks it can reach, and `pulls` its pulls a second (damage.ts pullCeiling).
 */
export function spreadPerPull(capped: ResolvedBuild, { hit, pulls }: { hit: { dot: readonly DotEntry[] }; pulls: number }, { targets, health }: { targets: number; health: number }): SpreadCeiling | null {
  // Secondary Irradiate may stay: a clear does not read it. Debilitate adds Electricity to the hit at the caps too, but then the proof would lean on rounding.
  if (!exceeds(targets, 1) || !isPositive(health) || spreadsByItself(capped) || capped.debilitateChance !== 0) return null;
  const spread: SpreadCeiling = { chain: 0, tick: 0, burst: 0, blastProcs: 0, fuse: 1.5 * (1 + Math.max(-0.9, capped.statusDurationBonus)) };
  // Electricity and Gas hold for each second, divided by the pulls of the caps' trigger: a pull of a slower one can deal more (Gas past ten stacks).
  // Blast holds for each pull at any fire rate, and it has to: the last fuse counts for at least one pull (damage.ts blastPendingOf).
  for (const { type, dps, ticks, procsPerSecond } of hit.dot) {
    if (type === 'electricity' || type === 'gas') {
      spread.chain += dps / pulls;
      spread.tick += dps / pulls / ticks;
    } else if (type === 'blast') {
      // A burst deals 300% where a proc deals 30% (damage.ts blastStretchOf).
      spread.burst += (10 * dps) / pulls;
      spread.blastProcs += procsPerSecond / pulls;
    }
  }
  return spread;
}
