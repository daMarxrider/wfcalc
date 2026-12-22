/**
 * Melee Influence (#389, wiki.warframe.com/w/Melee_Influence): an Electricity status of a direct strike has a 20% chance,
 * at every rank, to start a buff; while it is up, the elemental statuses of direct strikes also land on every enemy around the
 * one hit. This file holds the odds; damage.ts prices what spreads, room.ts plays it.
 */
import type { DamageType } from '../types.ts';
import type { ResolvedBuild } from './build.ts';
import { arcaneProcRates, procRates, sustainedPulls } from './dot.ts';

const INFLUENCE_CHANCE = 0.2;

/** The statuses that spread while the buff is up (wiki); physical ones, Void and Tau do not. Only Electricity starts the buff (influenceMiss). */
export const INFLUENCE_TYPES: readonly DamageType[] = ['cold', 'electricity', 'heat', 'toxin', 'blast', 'corrosive', 'gas', 'magnetic', 'radiation', 'viral'];

/**
 * The chance that one hit leaves something with odds `odds` per proc undone: above 100% status chance a hit rolls
 * floor(chance) procs and one more at the remainder, each drawing its type by damage share (as impactHitRatio, dot.ts).
 */
function missNatural(statusChance: number, odds: number): number {
  const chance = Math.max(0, statusChance);
  const whole = Math.floor(chance);
  return Math.pow(1 - odds, whole) * (1 - (chance - whole) * odds);
}

/** Each type's share of the hit, its forced chance, and the procs a pull that arcanes add. */
function procOdds(build: ResolvedBuild, critChance: number): { share: (type: DamageType) => number; forced: (type: DamageType) => number } {
  const pulls = sustainedPulls(build);
  const rates = procRates(build, pulls, critChance);
  const added = arcaneProcRates(build, pulls, (type) => rates(type).natural + rates(type).forced);
  return {
    share: (type) => (build.damage.perProjectile[type] ?? 0) / (build.damage.projectileTotal || 1),
    forced: (type) => Math.min(1, rates(type).forced / (pulls * build.multishot) + (added[type] ?? 0) / pulls),
  };
}

/** The chance that a hit procs a type at least once: its damage then spreads once ("proccing multiple elements ... will show the sum"). 0 for a type that does not spread. */
export function influenceChances(build: ResolvedBuild, critChance: number): (type: DamageType) => number {
  const { share, forced } = procOdds(build, critChance);
  return (type) => (INFLUENCE_TYPES.includes(type) ? 1 - missNatural(build.statusChance, share(type)) * (1 - forced(type)) : 0);
}

/**
 * The chance that a trigger pull does not start the buff: every Electricity proc (natural, forced or added by an arcane) rolls
 * the 20%, no other element does (wiki: "grants melee Electricity status procs a 20% chance to grant a timed buff").
 */
export function influenceMiss(build: ResolvedBuild): number {
  const { share, forced } = procOdds(build, Math.min(1, Math.max(0, build.critChance)));
  const natural = missNatural(build.statusChance, INFLUENCE_CHANCE * share('electricity'));
  return Math.pow(natural * (1 - INFLUENCE_CHANCE * forced('electricity')), build.multishot);
}
