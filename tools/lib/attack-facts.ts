/**
 * Per-attack facts the WFCD attack list lacks, from the wiki's weapon modules (#188, #196), keyed by
 * weapon name, then attack name:
 * - `ammoCost`: rounds one shot spends, when above 1 (Stahlta's alt-fire 20, Tenet Tetra's grenade 80);
 *   a beam's 0.5 a tick is left out: it would double the magazine only when the mode is named.
 * - `parent`: the attack an explosion hangs off (AttackParentIndex), fired by the same trigger pull.
 * - `chargeTime`: seconds a charged shot charges (ChargeTime). shortcut: left out where the wiki sets
 *   CalcIgnoresFireRate (Lanka: no shot delay, so WFCD's 1/s is already one full charge a second;
 *   the partial charge keeps that rate too).
 * - `burstCount`, `burstDelay`: shots per burst and seconds between them (BurstCount, BurstDelay);
 *   a "Mag Burst" fires the whole magazine (Cyanex, Nagantaka). shortcut: the base magazine, so
 *   magazine mods do not lengthen that burst.
 */
export interface AttackFacts { ammoCost?: number; parent?: string; chargeTime?: number; burstCount?: number; burstDelay?: number }
interface Attack {
  AttackIndex?: number | string; AttackParentIndex?: number | string; AttackName?: string; AmmoCost?: number;
  ChargeTime?: number; FireRate?: number; BurstCount?: number; BurstDelay?: number; Trigger?: string;
}
interface Entry { Attacks?: unknown; Magazine?: number; CalcIgnoresFireRate?: boolean }

const attacksOf = (entry: Entry | undefined): Attack[] =>
  (Array.isArray(entry?.Attacks) ? entry.Attacks : Object.values(entry?.Attacks ?? {})) as Attack[];

/** Shots a burst fires and the delay between them, when the attack fires in bursts. */
function burstOf(attack: Attack, magazine: number): Pick<AttackFacts, 'burstCount' | 'burstDelay'> {
  const count = Number(attack.BurstCount) || (/mag burst/i.test(attack.Trigger ?? '') ? magazine / (Number(attack.AmmoCost) || 1) : 0);
  return count > 1 ? { burstCount: count, burstDelay: Number(attack.BurstDelay) || 0 } : {};
}

/** One weapon's attacks with a fact, by attack name. */
function weaponFacts(entry: Entry | undefined): Map<string, AttackFacts> {
  const attacks = attacksOf(entry);
  const nameAt = new Map(attacks.map((attack) => [String(attack.AttackIndex), attack.AttackName ?? '']));
  const facts = new Map<string, AttackFacts>();
  for (const attack of attacks) {
    const cost = Number(attack.AmmoCost);
    const charge = Number(attack.ChargeTime);
    const parent = attack.AttackParentIndex === undefined ? undefined : nameAt.get(String(attack.AttackParentIndex));
    const fact: AttackFacts = {
      ...(cost > 1 ? { ammoCost: cost } : {}),
      ...(parent ? { parent } : {}),
      ...(charge > 0 && entry?.CalcIgnoresFireRate !== true ? { chargeTime: charge } : {}),
      ...burstOf(attack, Number(entry?.Magazine) || 0),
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
  for (const module of modules) {
    const root = (module.Weapons ?? module) as Record<string, Entry | undefined>;
    for (const [weapon, entry] of Object.entries(root)) {
      const facts = weaponFacts(entry);
      if (facts.size) out.set(weapon, facts);
    }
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
