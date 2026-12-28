/**
 * Corrections to WFCD's rows for normal enemies (#482). Bosses are in boss-stats.ts.
 * Source: the units' wiki pages (Module:Enemies/data rows) on 2026-12-28.
 */
import type { EnemyData } from '../../src/types.ts';
import { withStats, type StatFixes } from './boss-stats.ts';

/** Undocumented in Update 36: base health 100 -> 40 (wiki: Shield Lancer, patch history). */
const SHIELD_LANCER: StatFixes = { health: 40 };

export const UNIT_STATS: Record<string, StatFixes> = {
  'Shield Lancer': SHIELD_LANCER,
  'Kuva Shield Lancer': SHIELD_LANCER,
  'Nightwatch Brunt Lancer': SHIELD_LANCER,
  'Tusk Shield Lancer': SHIELD_LANCER,
  // Not Demolisher Nox, which has no Overguard.
  Nox: { armor: 500, overguard: 5 },
};

export function applyUnitStats(enemies: Record<string, EnemyData>): void {
  for (const [name, stats] of Object.entries(UNIT_STATS)) {
    const enemy = enemies[name] as EnemyData | undefined;
    if (!enemy) throw new Error(`unit stats: ${name} is not in the enemy data`);
    enemies[name] = withStats(enemy, stats);
  }
}

/**
 * Units of the Corpus Amalgam sub-faction by name: every Amalgam (WFCD lists five as Sentients), the
 * Machinist and the Gas City's Vapos units. The Vapos Aquila and Condor dropships are plain Corpus there.
 */
export const isCorpusAmalgam = (name: string): boolean => /^Amalgam |^Machinist$|^Vapos (?!Aquila$|Condor )/.test(name);
