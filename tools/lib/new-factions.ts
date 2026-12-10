/**
 * Update 45's sub-factions (#191) before the wiki has data for them: Fornax Drowners (Sentient)
 * and Sump Dazannah (Anarchs).
 *
 * Checked 2026-12-10: the wiki's DamageTypes module lists both as health classes but no damage
 * type names them in Positives/Negatives (the HealthModifierTable is all "—"); no
 * Module:Enemies/data page, WFCD Enemy.json or the Public Export has a unit of either faction.
 *
 * Both keep the parent faction key (`sentient`, `anarchs`) and get their own health class, the
 * way Kuva Grineer and Corpus Amalgam do: level curves, weak points and faction damage mods
 * (Bane of Sentient, Kinbound, riven "Damage to Sentient") follow the parent. That the level
 * curves are the parent's is assumed; the wiki does not say.
 */
import type { EnemyData } from '../../src/types.ts';

/** The game's faction weaknesses as text (wiki: Damage/Fornax Drowners, Damage/Sump Dazannah); ±50 like every faction since Damage 3.0. */
const ASSUMED_MODIFIERS: Record<string, Record<string, number>> = {
  'Fornax Drowners': { cold: 50, electricity: 50, toxin: -50 },
  'Sump Dazannah': { impact: 50, tau: 50, radiation: -50 },
};

/**
 * Adds the assumed ±50 values for a health class the wiki's table does not name yet. As soon as
 * the wiki names a class anywhere, its own values win and these are dropped for that class.
 */
export function addAssumedModifiers(modifiers: Record<string, Record<string, number>>): void {
  const named = new Set(Object.values(modifiers).flatMap((row) => Object.keys(row)));
  for (const [healthClass, row] of Object.entries(ASSUMED_MODIFIERS)) {
    if (named.has(healthClass)) continue;
    for (const [type, pct] of Object.entries(row)) {
      modifiers[type] ??= {};
      modifiers[type][healthClass] = pct;
    }
  }
}

/** Stand-ins for the all-rounder set: a real unit of the parent faction with the new health class. */
const PROXIES: { name: string; from: string; healthClass: string }[] = [
  { name: 'Fornax Drowner (proxy: Battalyst stats)', from: 'Battalyst', healthClass: 'Fornax Drowners' },
  { name: 'Sump Dazannah (proxy: Anarch Libritor stats)', from: 'Anarch Libritor', healthClass: 'Sump Dazannah' },
];

/** The proxy enemies, built from their source units; a source that is missing is an error, not a silent gap. */
export function proxyEnemies(enemies: Record<string, EnemyData>): EnemyData[] {
  return PROXIES.map(({ name, from, healthClass }) => {
    const source = enemies[from] as EnemyData | undefined;
    if (!source) throw new Error(`proxy ${name}: source enemy ${from} is not in the data`);
    return {
      ...source, id: name, name, healthClass, kind: healthClass, proxyOf: from,
      note: `No unit of ${healthClass} has stats yet (wiki, WFCD, Public Export; checked 2026-12-10): health, shield and armour are ${from}'s, the faction multipliers are assumed ±50 from the wiki's weak/resist text.`,
    };
  });
}
