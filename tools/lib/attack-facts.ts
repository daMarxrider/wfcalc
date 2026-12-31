import type { WeaponStats } from '../../src/types.ts';

/**
 * Per-attack facts the WFCD attack list lacks, from the wiki's weapon modules (#188, #196), keyed by
 * weapon name, then attack name:
 * - `ammoCost`: rounds one shot spends, when not 1 (Stahlta's alt-fire 20, Tenet Tetra's grenade 80, most beams 0.5 a tick);
 *   a cost of 0 (an active ability, a throw) is left out, and so are the UNCHECKED_BEAMS.
 * - `parent`: the attack an explosion hangs off (AttackParentIndex), fired by the same trigger pull.
 * - `chargeTime`: seconds a charged shot charges (ChargeTime). shortcut: left out where the wiki sets
 *   CalcIgnoresFireRate (Lanka: no shot delay, so WFCD's 1/s is already one full charge a second;
 *   the partial charge keeps that rate too).
 * - `burstCount`, `burstDelay`: shots per burst and seconds between them (BurstCount, BurstDelay);
 *   a "Mag Burst" fires the whole magazine (Cyanex, Nagantaka). shortcut: the base magazine, so
 *   magazine mods do not lengthen that burst.
 * - `range`: the farthest target the attack reaches, in metres (#265): a hit-scan beam's own `Range`
 *   when it is below the universal 300 m hit-scan limit (Ignis Wraith 27), and a melee swing's weapon-wide
 *   `MeleeRange`, or a wave or disc a melee attack sends out, by its own `Range` (see `meleeReachOf`).
 *   Explosions and thrown weapons have none; neither do projectiles of ranged weapons: left out for now, though the wiki
 *   Range page gives a flight limit for some (Arca Plasmor 60 m/s x 0.5 s = 30 m). Mods that stretch it (Reach, Primed Reach)
 *   are not modelled.
 * - `followThrough`: the share of the damage each further enemy in one swing takes (#396), the weapon's `FollowThrough`, on
 *   the attacks that reach as far as its `MeleeRange` only (see `followThroughOf`).
 */
export interface AttackFacts { ammoCost?: number; parent?: string; chargeTime?: number; burstCount?: number; burstDelay?: number; range?: number; followThrough?: number }
/**
 * Flamethrowers: the wiki's data gives them 0.5 rounds a tick, but Hotfix 22.13.3 says "Beam Weapons consume 0.5 ammo per
 * trace - unless they are Flamethrowers". They stay at 1 until it is checked in game (#464, #486 point 29).
 */
const UNCHECKED_BEAMS = new Set(['Ignis', 'Ignis Wraith', 'Embolist']);
/** Companion beams at 0.5 rounds a tick. Their module (Module:Weapons/data/companion, 2026-12-31) is not downloaded: these two are its only costs other than 1. */
const COMPANION_BEAMS: Record<string, Entry> = {
  Artax: { Attacks: [{ AttackName: 'Normal Attack', AmmoCost: 0.5 }] },
  Tazicor: { Attacks: [{ AttackName: 'Normal Attack', AmmoCost: 0.5 }] },
};
interface Attack {
  AttackIndex?: number | string; AttackParentIndex?: number | string; AttackName?: string; AmmoCost?: number;
  ChargeTime?: number; FireRate?: number; BurstCount?: number; BurstDelay?: number; Trigger?: string; Range?: number; ShotType?: string; Falloff?: unknown;
  Multishot?: number; Reload?: number;
}
interface Entry { Attacks?: unknown; Magazine?: number; CalcIgnoresFireRate?: boolean; MeleeRange?: number; FollowThrough?: number }

/** The wiki's universal limit of a hit-scan shot (Damage Falloff, Update 22.0): a `Range` at or above it is no reach. */
export const HITSCAN_LIMIT = 300;

/** The plain swings of a melee weapon, the only attacks that reach as far as its `MeleeRange` (Orvius' Hover Attack, Telos' Stormpath Slide and Zenistar's disc attacks do not). */
const SWING = /^(normal|heavy|slide|aerial|wall) attack$/i;

/**
 * A melee attack with no shot type. With a `Range` of its own it is something the swing sends out: a wave, a fireball, a
 * thrown disc (Exalted Blade 40, Verdilac 35, Nepheri 20; wiki Zenistar: the disc is launched 9 m), and that flight limit is
 * its reach when it is longer than the swing. A shorter `Range`, or one with a falloff, is a radius around the hit (Verdilac's
 * explosion 2, Zenistar's aura 4), and an attack that is not a plain swing has no reach in the data: neither gets one.
 */
function meleeReachOf(attack: Attack, melee: number): Pick<AttackFacts, 'range'> {
  if (attack.AttackParentIndex !== undefined) return {};
  const own = Number(attack.Range);
  if (own > 0) return own > melee && attack.Falloff === undefined ? { range: own } : {};
  return SWING.test(attack.AttackName ?? '') ? { range: melee } : {};
}

/** The reach of one attack: see `AttackFacts.range`. */
export function reachOf(attack: Attack, entry: Entry | undefined): Pick<AttackFacts, 'range'> {
  const melee = Number(entry?.MeleeRange);
  if (melee > 0 && attack.ShotType === undefined) return meleeReachOf(attack, melee);
  const beam = Number(attack.Range);
  if (attack.ShotType === 'Hit-Scan' && attack.AttackParentIndex === undefined && beam > 0 && beam < HITSCAN_LIMIT) return { range: beam };
  return {};
}

/** Metres: a longer `MeleeRange` is no blade (Shadow Clones' 50 m is how far the clones go; the longest whip, Shattered Lash, has 12 m). */
const LONGEST_BLADE = 12;

/**
 * The follow-through of one attack (wiki Melee, Follow Through): only the blade itself has one. It "does not affect (Heavy) Slam
 * Attacks" nor "any attack that shoots projectiles or deals AoE", and the page's attribute list leaves out slides too.
 */
export function followThroughOf(attack: Attack, entry: Entry | undefined): Pick<AttackFacts, 'followThrough'> {
  const share = Number(entry?.FollowThrough);
  const blade = !/slide/i.test(attack.AttackName ?? '') && reachOf(attack, entry).range === entry?.MeleeRange;
  return share > 0 && Number(entry?.MeleeRange) <= LONGEST_BLADE && blade ? { followThrough: share } : {};
}

const attacksOf = (entry: Entry | undefined): Attack[] =>
  (Array.isArray(entry?.Attacks) ? entry.Attacks : Object.values(entry?.Attacks ?? {})) as Attack[];

/** Shots a burst fires and the delay between them, when the attack fires in bursts. */
function burstOf(attack: Attack, magazine: number): Pick<AttackFacts, 'burstCount' | 'burstDelay'> {
  const count = Number(attack.BurstCount) || (/mag burst/i.test(attack.Trigger ?? '') ? magazine / (Number(attack.AmmoCost) || 1) : 0);
  return count > 1 ? { burstCount: count, burstDelay: Number(attack.BurstDelay) || 0 } : {};
}

/** One weapon's attacks with a fact, by attack name. */
function weaponFacts(weapon: string, entry: Entry | undefined): Map<string, AttackFacts> {
  const attacks = attacksOf(entry);
  const nameAt = new Map(attacks.map((attack) => [String(attack.AttackIndex), attack.AttackName ?? '']));
  const facts = new Map<string, AttackFacts>();
  for (const attack of attacks) {
    const cost = Number(attack.AmmoCost);
    const charge = Number(attack.ChargeTime);
    const parent = attack.AttackParentIndex === undefined ? undefined : nameAt.get(String(attack.AttackParentIndex));
    const fact: AttackFacts = {
      ...(cost > 1 || (cost > 0 && cost < 1 && !UNCHECKED_BEAMS.has(weapon)) ? { ammoCost: cost } : {}),
      ...(parent ? { parent } : {}),
      ...(charge > 0 && entry?.CalcIgnoresFireRate !== true ? { chargeTime: charge } : {}),
      ...burstOf(attack, Number(entry?.Magazine) || 0),
      ...reachOf(attack, entry),
      ...followThroughOf(attack, entry),
    };
    if (attack.AttackName && Object.keys(fact).length) facts.set(attack.AttackName, fact);
  }
  return facts;
}

/** Facts for a mode built from the wiki module (weaponFromWiki): its rate is already one shot per charge. */
export function wikiBuiltFacts(facts: AttackFacts = {}): AttackFacts {
  const own = { ...facts };
  delete own.chargeTime;
  return own;
}

export function attackFactsFrom(modules: Record<string, unknown>[]): Map<string, Map<string, AttackFacts>> {
  const out = new Map<string, Map<string, AttackFacts>>();
  for (const module of [COMPANION_BEAMS, ...modules]) {
    const root = (module.Weapons ?? module) as Record<string, Entry | undefined>;
    for (const [weapon, entry] of Object.entries(root)) {
      const facts = weaponFacts(weapon, entry);
      if (facts.size) out.set(weapon, facts);
    }
  }
  // An archgun's beam reaches as far as on the ground (#470): Larkspur 40 m, in space 160.
  for (const [row, facts] of [...out].filter(([name]) => name.endsWith(' (Atmosphere)'))) {
    const own = out.get(row.replace(' (Atmosphere)', '')) ?? new Map<string, AttackFacts>();
    for (const [attack, { range }] of facts) if (range) own.set(attack, { ...own.get(attack), range });
    if (own.size) out.set(row.replace(' (Atmosphere)', ''), own);
  }
  return out;
}

/**
 * Each weapon's magazine in rounds (wiki Magazine; #196). The export sometimes counts shots instead
 * (Ballistica Prime: 8 = 32 rounds / 4 a shot) and sometimes neither (Staticor: 12, wiki 48), so
 * each attack's shots are these rounds over its own AmmoCost (attacks.ts shotsPerMagazine).
 */
export function wikiMagazines(modules: Record<string, unknown>[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const module of modules) {
    const root = (module.Weapons ?? module) as Record<string, Entry | undefined>;
    for (const [weapon, entry] of Object.entries(root)) {
      const magazine = Number(entry?.Magazine);
      if (magazine > 0) out.set(weapon, magazine);
    }
  }
  return out;
}

/** Stats the wiki lists per attack and the export only for the whole weapon. */
export type AttackStats = Partial<Pick<WeaponStats, 'multishot' | 'reloadTime'>>;

/**
 * Multishot (pellets per shot) and reload time of each attack (#463), by weapon and attack name: Kuva Zarr's Barrage fires 10,
 * its cannon 1; Kuva Kraken's alt-fire reloads in 2 s, its normal attack in 1.5 s. An attack without one keeps the weapon's.
 */
export function attackStatsFrom(modules: Record<string, unknown>[]): Map<string, Map<string, AttackStats>> {
  const out = new Map<string, Map<string, AttackStats>>();
  for (const module of modules) {
    const root = (module.Weapons ?? module) as Record<string, Entry | undefined>;
    for (const [weapon, entry] of Object.entries(root)) {
      const stats = new Map(attacksOf(entry).map((attack) => [attack.AttackName ?? '', {
        ...(Number(attack.Multishot) > 0 ? { multishot: Number(attack.Multishot) } : {}),
        ...(Number(attack.Reload) > 0 ? { reloadTime: Number(attack.Reload) } : {}),
      }]));
      out.set(weapon, stats);
    }
  }
  return out;
}

/** The wiki writes "EFV-5 Jupiter" where the export's name becomes "Efv-5 Jupiter": the exact name, else the same letters in another case. */
export function byWikiName<T>(table: Map<string, T>, name: string): T | undefined {
  return table.get(name) ?? [...table].find(([wiki]) => wiki.toLowerCase() === name.toLowerCase())?.[1];
}
