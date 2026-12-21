/**
 * Update 45's sub-factions (#191) before the wiki has data for them: Fornax Drowners (Sentient)
 * and Sump Dazannah (Anarchs).
 *
 * Checked 2026-12-10: the wiki's DamageTypes module lists both as health classes but no damage
 * type names them in Positives/Negatives (the HealthModifierTable is all "—"); no
 * Module:Enemies/data page, WFCD Enemy.json or the Public Export has a unit of either faction.
 *
 * Both keep the parent faction key (`sentient`, `anarchs`) and get their own health class, the
 * way Kuva Grineer and Corpus Amalgam do: level curves and weak points follow the parent, and so
 * do the Sentient faction bonuses (Kinbound's x1.33, riven "Damage to Sentient") on the Drowners.
 * No faction mod targets Anarchs, so none applies to Sump Dazannah. That the level curves are
 * the parent's is assumed; the wiki does not say.
 */
import type { EnemyData } from '../../src/types.ts';

/** The game's faction weaknesses as text (wiki: Damage/Fornax Drowners, Damage/Sump Dazannah); ±50 like every faction since Damage 3.0. */
const ASSUMED_MODIFIERS: Record<string, Record<string, number>> = {
  'Fornax Drowners': { cold: 50, electricity: 50, toxin: -50 },
  'Sump Dazannah': { impact: 50, tau: 50, radiation: -50 },
};

/**
 * Adds the assumed ±50 values for a health class the wiki's table does not name yet. Per class:
 * as soon as the wiki names a class in any damage type's row, its own values win and the assumed
 * ones are dropped for that class. Returns which classes got assumed values and which were dropped.
 */
export function addAssumedModifiers(modifiers: Record<string, Record<string, number>>): { assumed: string[]; dropped: string[] } {
  const named = new Set(Object.values(modifiers).flatMap((row) => Object.keys(row)));
  const assumed: string[] = [];
  const dropped: string[] = [];
  for (const [healthClass, row] of Object.entries(ASSUMED_MODIFIERS)) {
    if (named.has(healthClass)) {
      dropped.push(healthClass);
      continue;
    }
    assumed.push(healthClass);
    for (const [type, pct] of Object.entries(row)) {
      modifiers[type] ??= {};
      modifiers[type][healthClass] = pct;
    }
  }
  return { assumed, dropped };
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
      note: `no unit of ${healthClass} has stats yet: health, shield and armour are borrowed from ${from}, the faction multipliers are assumed (±50 from the wiki's weak/resist text)`,
    };
  });
}
