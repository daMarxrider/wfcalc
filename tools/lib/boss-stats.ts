/**
 * Base health and shields of the bosses Update 40 changed (#471). WFCD's Enemy.json still has the older
 * numbers and wins over the wiki rows in `buildEnemies`, so these are laid over it.
 *
 * Source: patch notes 40.0.0 (https://www.warframe.com/en/patch-notes/pc/40-0-0), the same in the wiki's
 * Module:Enemies/data rows on 2026-12-28. Only the Acolytes differ there (2,500 / 1,500): the patch notes'
 * 5,500 / 2,500 are used, not checked in game.
 */
import type { EnemyData, HealthPool } from '../../src/types.ts';

export type StatFixes = Partial<Pick<EnemyData, 'health' | 'shield' | 'armor' | 'steelPathHealthBonus' | 'overguard'>>;

const ACOLYTE: StatFixes = { health: 5500, shield: 2500 };

export const BOSS_STATS: Record<string, StatFixes> = {
  Angst: ACOLYTE,
  Malice: ACOLYTE,
  Mania: ACOLYTE,
  Misery: ACOLYTE,
  Torment: ACOLYTE,
  Violence: ACOLYTE,
  // The body; the synovia (radiators) have 25,000 each.
  'Eidolon Teralyst': { health: 50_000, shield: 50_000 },
  'Eidolon Gantulyst': { health: 55_000, shield: 60_000 },
  'Eidolon Hydrolyst': { health: 65_000, shield: 70_000 },
  Hemocyte: { health: 5000 },
  // The body, as in the wiki's row; each head has 900.
  Lephantis: { health: 3000 },
  Juggernaut: { health: 900, steelPathHealthBonus: 1800 },
  'Juggernaut Behemoth': { health: 1500, steelPathHealthBonus: 3000 },
  'Tusk Thumper': { health: 9000 },
  'Tusk Thumper Bull': { health: 12_000 },
  'Tusk Thumper Doma': { health: 15_000 },
  Stalker: { health: 750 },
  'Shadow Stalker': { health: 950 },
};

/** WFCD has no Protector Stalker. Armour 300 and the faction are the Stalker's; the 2,000 Overshields it starts with are left out. */
const PROTECTOR_STALKER: StatFixes = { health: 1100, shield: 500 };

export function withStats(enemy: EnemyData, stats: StatFixes): EnemyData {
  const next = { ...enemy, ...stats };
  // By amount, not by category: the Thumpers' health pool is typed Alloy Armor.
  const amountOf = (pool: HealthPool): number => {
    if (pool.category === 'shield') return next.shield;
    if (pool.amount === enemy.health) return next.health;
    return pool.amount === enemy.armor ? next.armor : pool.amount;
  };
  return { ...next, pools: enemy.pools.map((pool) => ({ ...pool, amount: amountOf(pool) })) };
}

export function applyBossStats(enemies: Record<string, EnemyData>): void {
  for (const [name, stats] of Object.entries(BOSS_STATS)) {
    const enemy = enemies[name] as EnemyData | undefined;
    if (!enemy) throw new Error(`boss stats: ${name} is not in the enemy data`);
    enemies[name] = withStats(enemy, stats);
  }
  const name = 'Protector Stalker';
  enemies[name] = { ...withStats(enemies.Stalker, PROTECTOR_STALKER), id: name, name };
}
