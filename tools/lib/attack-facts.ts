/**
 * Per-attack facts the WFCD attack list lacks, from the wiki's weapon modules (#188), keyed by
 * weapon name, then attack name:
 * - `ammoCost`: rounds one shot spends, when above 1 (Stahlta's alt-fire 20, Tenet Tetra's grenade 80);
 *   a beam's 0.5 a tick is left out: it would double the magazine only when the mode is named.
 * - `parent`: the attack an explosion hangs off (AttackParentIndex), fired by the same trigger pull.
 */
export interface AttackFacts { ammoCost?: number; parent?: string }
interface Attack { AttackIndex?: number | string; AttackParentIndex?: number | string; AttackName?: string; AmmoCost?: number }

const attacksOf = (entry: { Attacks?: unknown } | undefined): Attack[] =>
  (Array.isArray(entry?.Attacks) ? entry.Attacks : Object.values(entry?.Attacks ?? {})) as Attack[];

/** One weapon's attacks with a fact, by attack name. */
function weaponFacts(attacks: Attack[]): Map<string, AttackFacts> {
  const nameAt = new Map(attacks.map((attack) => [String(attack.AttackIndex), attack.AttackName ?? '']));
  const facts = new Map<string, AttackFacts>();
  for (const attack of attacks) {
    const cost = Number(attack.AmmoCost);
    const parent = attack.AttackParentIndex === undefined ? undefined : nameAt.get(String(attack.AttackParentIndex));
    const fact: AttackFacts = { ...(cost > 1 ? { ammoCost: cost } : {}), ...(parent ? { parent } : {}) };
    if (attack.AttackName && Object.keys(fact).length) facts.set(attack.AttackName, fact);
  }
  return facts;
}

export function attackFactsFrom(modules: Record<string, unknown>[]): Map<string, Map<string, AttackFacts>> {
  const out = new Map<string, Map<string, AttackFacts>>();
  for (const module of modules) {
    const root = (module.Weapons ?? module) as Record<string, { Attacks?: unknown } | undefined>;
    for (const [weapon, entry] of Object.entries(root)) {
      const facts = weaponFacts(attacksOf(entry));
      if (facts.size) out.set(weapon, facts);
    }
  }
  return out;
}
