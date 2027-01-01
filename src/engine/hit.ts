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
 *         A shot without a headshot bonus (attacks.ts plainHeadshots: Arca Plasmor, Lex's Incarnon form) has a base of 1.0x,
 *         takes no weak point damage and never doubles its crits; headshot multipliers and weak point crit chance count.
 *   body  multiplier = 1 + Σ bodyshot damage (Meticulous Aim −45%)
 *   Radial damage gets no headshot bonus (Update 32): a head shot is a headshot on its direct share
 *   (ResolvedBuild.headShare) and a body hit on the rest, crits included.
 *
 * The same location multiplier and crit multiplier carry into status ticks (wiki:
 * Damage_over_Time → DoT Damage Scaling lists body part multipliers and critical hits).
 */
import type { ResolvedBuild } from './build.ts';

/**
 * Factions whose heads are softer weak points (wiki: "closer to 1.5x"). Update 45's Fornax Drowners
 * and Sump Dazannah carry the parent's key (sentient, anarchs); the wiki names no weak points for them yet (#191).
 */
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

/** The multiplier of the head before any bonus: a replacement (Sonar), else 1x for a shot without a headshot bonus, else the faction's. */
export const headBaseOf = (build: Pick<ResolvedBuild, 'weakPointOverride' | 'plainHeadshots'>, faction: string | null | undefined): number =>
  build.weakPointOverride || (build.plainHeadshots ? 1 : weakPointBase(faction));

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
  /** Whether crits on the head share double the critical multiplier (a critical headshot). */
  critHeadshot: boolean;
  /** Share of the damage (location included) that hit the head; the rest is radial and lands as a body hit (Update 32). */
  headWeight: number;
  /** Crit chance of the head share (weak point crit chance included) and of the body share. */
  critChanceHead: number;
  critChanceBody: number;
  /** The body part's own multiplier without any bonus (the head's base, 1 for the body), averaged over the damage: what Xata's Whisper takes a second time (dot.ts extraHitDamage). */
  bodyPart: number;
}

/** hitProfile's last two answers: a step asks for the same build's profile several times. Builds and profiles are never changed after they are made. */
const recentProfiles: { build: ResolvedBuild; faction: string | null | undefined; profile: HitProfile }[] = [];
let recentNext = 0;

export function hitProfile(build: ResolvedBuild, faction: string | null | undefined): HitProfile {
  for (const recent of recentProfiles) if (recent.build === build && recent.faction === faction) return recent.profile;
  const profile = profileOf(build, faction);
  recentProfiles[recentNext] = { build, faction, profile };
  recentNext = (recentNext + 1) % 2;
  return profile;
}

/** The profile at a crit chance and multiplier of its own: a step of a fight raises them (step-rates.ts). */
export function profileOf(build: ResolvedBuild, faction: string | null | undefined, critChanceAt = build.critChance, critMultiplierAt = build.critMultiplier): HitProfile {
  const head = build.hitZone === 'head';
  // Radial damage gets no headshot bonus (Update 32): only the direct share of a head shot is a headshot.
  const share = head ? build.headShare : 0;
  const body = Math.max(0, 1 + build.bodyshotMultiplierBonus);
  const headLocation = (headBaseOf(build, faction) + 1.5 * build.weakPointDamageBonus) * (1 + build.headshotMultiplierBonus) * build.headshotFactor;
  const location = share * headLocation + (1 - share) * body;
  const headWeight = location > 0 ? (share * headLocation) / location : share;
  const critChanceHead = Math.max(0, critChanceAt + build.weakPointCritChance);
  const critChanceBody = Math.max(0, critChanceAt);
  // Not below zero (build.ts): under 1x a crit deals less than a plain hit, and at 0 or less nothing.
  const critDamage = Math.max(0, critMultiplierAt);
  const critHeadshot = head && !build.plainHeadshots && !NO_CRIT_HEADSHOT.has((faction ?? '').toLowerCase());
  // profileCrit's numbers, worked out without its intermediate objects: this runs several times a
  // step of the steady estimate, and the garbage slows parallel search threads down (#374).
  let averageCrit = 0;
  let critOnCrit = 0;
  if (headWeight > 0) {
    critPair(build, critChanceHead, critDamage, critHeadshot);
    averageCrit = pair.averageCrit;
    critOnCrit = pair.critOnCrit;
  }
  let critChance = critChanceHead;
  if (headWeight < 1) {
    const headAverage = averageCrit;
    const headOnCrit = critOnCrit;
    critPair(build, critChanceBody, critDamage, false);
    averageCrit = headWeight * headAverage + (1 - headWeight) * pair.averageCrit;
    critOnCrit = headWeight * headOnCrit + (1 - headWeight) * pair.critOnCrit;
    critChance = headWeight * critChanceHead + (1 - headWeight) * critChanceBody;
  }
  return { zone: head ? 'head' : 'body', location, critChance, averageCrit, critOnCrit, headWeight, critChanceHead, critChanceBody, critHeadshot, bodyPart: headWeight > 0 ? headWeight * headBaseOf(build, faction) + 1 - headWeight : 1 };
}

/** critAverages into `pair`, so the hot path allocates nothing. */
const pair = { averageCrit: 0, critOnCrit: 0 };
function critPair(build: ResolvedBuild, critChance: number, critDamage: number, critHeadshot: boolean): void {
  const perTier = critHeadshot ? 2 * critDamage - 1 : critDamage - 1;
  const p = Math.min(1, critChance);
  const crits = critTierAverage(critChance, build.critTierBonus, perTier);
  pair.critOnCrit = p > 0 ? (crits - (1 - p)) / p : 1 + perTier;
  pair.averageCrit = crits + (1 - p) * build.nonCritBonus;
}

/**
 * The crit numbers of a hit profile, `extraChance` added to both shares (Puncture stacks): the head
 * share's and the body share's averages, weighted by the damage each carries.
 */
export function profileCrit(build: ResolvedBuild, hit: Pick<HitProfile, 'headWeight' | 'critChanceHead' | 'critChanceBody' | 'critHeadshot'>, critDamage: number, extraChance = 0): { averageCrit: number; critOnCrit: number; critChance: number } {
  const w = hit.headWeight;
  const headChance = hit.critChanceHead + extraChance;
  const bodyChance = hit.critChanceBody + extraChance;
  // Expected crit tier equals the crit chance at any value, so the average is linear in it.
  const head = w > 0 ? critAverages(build, headChance, critDamage, hit.critHeadshot) : { averageCrit: 0, critOnCrit: 0 };
  if (w >= 1) return { ...head, critChance: headChance };
  const body = critAverages(build, bodyChance, critDamage, false);
  return {
    averageCrit: w * head.averageCrit + (1 - w) * body.averageCrit,
    critOnCrit: w * head.critOnCrit + (1 - w) * body.critOnCrit,
    critChance: w * headChance + (1 - w) * bodyChance,
  };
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
