/**
 * The fewest trigger pulls a run of kills can take (#407), against the pulls the trigger fires in a
 * given time: a run that needs more is too slow, and no fight has to be priced to know it. The proof
 * is in docs/formulas.md section 14, "A run that cannot be fast enough".
 *
 * A pull deals at most `direct` damage on the layer its hits land on and at most `dot` on the layer
 * its ticks land on, which need not be the same one. With any weights w on the layers, a pull is
 * then worth at most max(direct x w) + max(dot x w), and a kill costs sum(pool x w): the quotient is
 * a valid minimum for every w. The weights here make a layer's direct and dot damage worth 1 together,
 * which is exact for a single layer.
 *
 * Heat stacks tick until the kill, so a pull's Heat grows with the length T of its fight. The
 * minimum pulls(T) = cost / (a + b x T) is convex in T, so the average over a run's kills is at
 * least pulls(average T) (Jensen), and the average T is the run's seconds / kills.
 */
export interface PullCeiling {
  /** The pools of one kill. */
  pools: { overguard: number; shield: number; health: number };
  /** The most one pull's hits deal on each layer; `bypass`: on health while the shields are up. */
  direct: { overguard: number; shield: number; health: number; bypass: number };
  /** The most one pull's procs deal over all their ticks, Heat aside. */
  dot: { shield: number; health: number };
  /** The most one pull's Heat procs deal for each second of the fight. */
  heatPerSecond: { shield: number; health: number };
  /** Heat never counts for less than its own ticks (the settled rate of a very long fight). */
  heatSeconds: number;
}

/** A fight ends with up to 0.1% of the pools left (damage.ts SteadyFight.advance). */
const LEFT_AT_KILL = 1e-3;
/** Headroom for rounding, far above it. */
const ROUNDING = 1e-6;

/**
 * The fewest pulls a run of `kills` kills takes when it lasts `seconds`.
 *
 * Toxin that bypasses the shields can take the health while shields are left, and such a kill pays
 * for no shields. The weights are then 0 on the shield layer: that is a valid minimum for a kill
 * either way (any weights are), and one formula for every kill of the run, which the average over
 * the run (Jensen) needs.
 */
export function fewestPulls({ pools, direct, dot, heatPerSecond, heatSeconds }: PullCeiling, kills: number, seconds: number): number {
  const shields = !(pools.shield > 0 && direct.bypass > 0);
  const chain = Math.max(heatSeconds, seconds / kills);
  const ticks = { shield: dot.shield + heatPerSecond.shield * chain, health: dot.health + heatPerSecond.health * chain };
  const weight = (pool: number, damage: number): number => {
    if (pool <= 0) return 0;
    return damage > 0 ? 1 / damage : Infinity;
  };
  const overguard = weight(pools.overguard, direct.overguard);
  const shield = shields ? weight(pools.shield, direct.shield + ticks.shield) : 0;
  const health = weight(pools.health, direct.health + ticks.health);
  // A layer nothing damages: nothing is said.
  if (!Number.isFinite(overguard + shield + health)) return 0;
  const onShield = pools.shield > 0 ? direct.shield * shield + direct.bypass * health : 0;
  const worth = Math.max(direct.overguard * overguard, onShield, direct.health * health) + Math.max(ticks.shield * shield, ticks.health * health);
  const cost = pools.overguard * overguard + pools.shield * shield + pools.health * health;
  return worth > 0 ? ((1 - LEFT_AT_KILL - ROUNDING) * kills * cost) / worth : 0;
}
