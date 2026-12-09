/**
 * Where a shot lands, and what that does to damage and crits (wiki: Enemy Body Parts,
 * Critical Hit → Critical Headshots).
 *
 *   head  multiplier = (weak point base + 1.5 × Σ weak point damage) × (1 + Σ headshot multiplier)
 *         weak point base: 3.0x for most factions, 1.5x for the Murmur and the Techrot, or a
 *         replacement such as Sonar's
 *         crit chance += base crit × Σ weak point critical chance
 *         head crits double the critical multiplier: 1 + tier × (2 × CD − 1), except on heads
 *         that cannot be crit-headshot (Corpus, most Murmur and Techrot)
 *   body  multiplier = 1 + Σ bodyshot damage (Meticulous Aim −45%)
 *
 * The same location multiplier and crit multiplier carry into status ticks (wiki:
 * Damage_over_Time → DoT Damage Scaling lists body part multipliers and critical hits).
 */
import type { ResolvedBuild } from './build.ts';

/** Factions whose heads are softer weak points (wiki: "closer to 1.5x"). */
const SOFT_HEADS = new Set(['murmur', 'techrot']);

/**
 * Wiki (Weak Point): the critical headshot "excludes the heads of all Corpus humanoids and ground
 * units, most of The Murmur, and much of Techrot"; they still take the weak point multiplier.
 * shortcut: the whole faction for Murmur and Techrot, the wiki names no exceptions; per-unit data would refine it.
 */
const NO_CRIT_HEADSHOT = new Set(['corpus', 'murmur', 'techrot']);

export function weakPointBase(faction: string | null | undefined): number {
  return SOFT_HEADS.has((faction ?? '').toLowerCase()) ? 1.5 : 3;
}

export interface HitProfile {
  zone: 'head' | 'body';
  /** Damage multiplier of the hit location. */
  location: number;
  /** Crit chance on this location (weak point crit chance included). */
  critChance: number;
  /** Average crit multiplier over all hits. */
  averageCrit: number;
  /** Average crit multiplier of a hit that did crit (orange/red tiers included). */
  critOnCrit: number;
  /** Whether crits on this hit double the critical multiplier (a critical headshot). */
  critHeadshot: boolean;
}

export function hitProfile(build: ResolvedBuild, faction: string | null | undefined): HitProfile {
  const head = build.hitZone === 'head';
  const location = head
    ? ((build.weakPointOverride || weakPointBase(faction)) + 1.5 * build.weakPointDamageBonus) * (1 + build.headshotMultiplierBonus) * build.headshotFactor
    : Math.max(0, 1 + build.bodyshotMultiplierBonus);
  const critChance = Math.max(0, build.critChance + (head ? build.weakPointCritChance : 0));
  // Not below zero (build.ts): under 1x a crit deals less than a plain hit, and at 0 or less nothing.
  const critDamage = Math.max(0, build.critMultiplier);
  const critHeadshot = head && !NO_CRIT_HEADSHOT.has((faction ?? '').toLowerCase());
  const { averageCrit, critOnCrit } = critAverages(build, critChance, critDamage, critHeadshot);
  return { zone: head ? 'head' : 'body', location, critChance, averageCrit, critOnCrit, critHeadshot };
}

/** Average crit multiplier over all hits and over the hits that crit. */
export function critAverages(build: ResolvedBuild, critChance: number, critDamage: number, critHeadshot: boolean): { averageCrit: number; critOnCrit: number } {
  const perTier = critHeadshot ? 2 * critDamage - 1 : critDamage - 1;
  const p = Math.min(1, critChance);
  const crits = critTierAverage(critChance, build.critTierBonus, perTier);
  const critOnCrit = p > 0 ? (crits - (1 - p)) / p : 1 + perTier;
  // Cull the Weak: "Non-critical hits deal +240%" lifts only the share that does not crit.
  return { averageCrit: crits + (1 - p) * build.nonCritBonus, critOnCrit };
}

/**
 * Average multiplier over all hits, the share that does not crit at 1x. Tier `t` deals
 * `1 + t × perTier` (wiki `Critical Hit`), floored at 0 on its own: under 1x a crit deals less than
 * a plain hit and from 0 down nothing. Up to 100% crit chance a hit is tier 0 or 1; above it, one of
 * the two tiers around the crit chance (150%: tier 1 or 2, half each). Vigilante raises a crit by one
 * more tier at `tierBonus` odds. With no tier below 0 this is `1 + (critChance + p × tierBonus) × perTier`.
 */
export function critTierAverage(critChance: number, tierBonus: number, perTier: number): number {
  const p = Math.max(0, Math.min(1, critChance));
  const low = Math.max(1, Math.floor(critChance));
  const upper = critChance > 1 ? critChance - low : 0;
  const tier = (t: number) => Math.max(0, 1 + t * perTier);
  const withBonus = (t: number) => (1 - tierBonus) * tier(t) + tierBonus * tier(t + 1);
  return 1 - p + p * ((1 - upper) * withBonus(low) + upper * withBonus(low + 1));
}
