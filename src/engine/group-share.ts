/**
 * What of a build hurts the enemies beside its target in a group's clear (damage.ts groupClear). A build with none of it clears a
 * group in exactly as many kills as the group has enemies, so the limits on its kills may be asked about a kill's share of the
 * clear's seconds. Proof: docs/performance_research.md, appendix C, section 23.
 */
import type { ResolvedBuild } from './build.ts';
import type { DotEntry } from './dot.ts';
import { spawnsOverspheres } from './exalted.ts';
import type { DamageType } from '../types.ts';
import { exceeds, isPositive } from '../numbers.ts';

/** The damage types whose status does. */
export const SPREAD_TYPES: readonly DamageType[] = ['electricity', 'gas', 'blast'];

/** Whether something besides its statuses does: a kitgun's zone, Exodia Force, Corecracker's overspheres. */
export const spreadsByItself = (build: ResolvedBuild): boolean =>
  build.exodiaForceShare > 0 || build.residualZone !== null || spawnsOverspheres(build.weapon);

/** The same for what the enemies beside the target take in a room: Secondary Irradiate too, which a clear only reads for its damage per second. */
export const hasExtras = (build: ResolvedBuild): boolean => spreadsByItself(build) || build.irradiateShare > 0;

/** Whether an arcane adds procs of types the weapon does not deal (dot.ts arcaneProcRates). */
const addsProcs = (build: ResolvedBuild): boolean => build.debilitateChance !== 0 || build.encumberChance !== 0 || build.scourgeProcs !== 0;

/**
 * How many kills' worth of seconds every clear of a run is proven to take: `targets` for a build that spreads nothing at any on-kill
 * stacks, else 1, since a clear is never shorter than its kill. `capped` is the build at its on-kill caps (damage.ts cappedBuild) and
 * `dot` the procs of its hit there (pullCeiling): a type without a proc at the caps has none at fewer stacks.
 */
export function clearsOfKill(capped: ResolvedBuild, dot: readonly Pick<DotEntry, 'type'>[], { targets = 1, health }: { targets?: number; health: number }): number {
  const enemies = Math.floor(targets);
  // An enemy without health has no clear (damage.ts multiTarget): such a run counts the seconds of its kills.
  if (!exceeds(enemies, 1) || !isPositive(health)) return 1;
  const spreads = hasExtras(capped) || addsProcs(capped) || dot.some(({ type }) => SPREAD_TYPES.includes(type));
  return spreads ? 1 : enemies;
}

/** The most seconds the kills of a run can take when their clears take `seconds` and each clear is `clears` kills: rounded up, far above the rounding of a sum of 100 clears. */
export const killShare = (seconds: number, clears: number): number => (clears === 1 ? seconds : (seconds / clears) * (1 + 1e-9));
