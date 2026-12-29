/**
 * Whether every build of a slot order kills, asked before one is resolved. A dps score needs it: a build that never kills
 * reports the rate it hits at, which its time limit says nothing about. Proof: docs/performance_research.md, appendix C,
 * section 18 (lemma K).
 */
import type { ResolvedBuild } from './build.ts';
import type { ScaledEnemy } from './enemy.ts';
import type { CaseTarget } from './leaf-ceiling-case.ts';
import type { Snapshot } from '../types.ts';
import { hitEnemy, type HitOptions } from './damage.ts';
import { P, typeIndex } from './leaf-ceiling-mirror.ts';

/** The least a slot order can have: its pools' sums, its damage by type, multishot and crit multiplier; and the most crit chance. */
export interface LeastOfOrder { lows: Float64Array; amounts: Float64Array; multishot: number; critMultiplier: number; mostCritChance: number }

const TOXIN = typeIndex('toxin');
const TICK_POOLS = [P.statusDamage, P.heat, P.cold, P.electricity, P.toxin];

/** True only when a pull does direct damage to every layer the target has, whatever the stacks. False says nothing. */
export function killsAtLeast(target: CaseTarget, { lows, amounts, multishot, critMultiplier, mostCritChance }: LeastOfOrder): boolean {
  const factors = [1 + lows[P.baseDamage], 1 + lows[P.directDamage], 1 + lows[P.faction], multishot, target.location];
  // A tick below 0 could outweigh the hit (dot.ts tickScale floors neither factor).
  if (!factors.every((factor) => factor > 0) || TICK_POOLS.some((pool) => 1 + lows[pool] < 0)) return false;
  // Under 1x every tier a hit can have may be floored at 0 once each hit crits.
  if (critMultiplier < 1 && mostCritChance >= 1) return false;
  // A type under half a step of the rounding (1/32 of the base damage) may round away.
  const survives = (type: number): boolean => amounts[type] > target.baseTotal * (1 / 64 + 1e-9);
  const hurts = (on: Float64Array): boolean => amounts.some((_, type) => survives(type) && on[type] > 0);
  const { overguard, shield } = target.scaled;
  if (overguard > 0 && !(hurts(target.onOverguard) && target.resolved.overguardDamageMultiplier > 0)) return false;
  if (shield > 0 && !hurts(target.onShield) && !(target.bypass && survives(TOXIN))) return false;
  return hurts(target.onHealth);
}

/** The weapon without mods kills by the engine's own hit. killsAtLeast reads formulas: this catches what is in none, such as weapon data that makes a rate NaN. */
export function bareBaseKills(snapshot: Snapshot, least: ResolvedBuild, scaled: ScaledEnemy, attenuation: HitOptions['attenuation']): boolean {
  const seconds = hitEnemy(snapshot, least, scaled, { attenuation, steadyStatus: true, at: Infinity }).timeToKill;
  return seconds !== null && seconds > 0 && Number.isFinite(seconds);
}
