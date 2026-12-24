/**
 * The fewest trigger pulls a run of kills can take (#407), against the pulls the trigger fires in a
 * given time: a run that needs more is too slow, and no fight has to be priced to know it. The proof
 * is in docs/formulas.md section 14, "A run that cannot be fast enough".
 *
 * A pull deals at most `direct` damage on the layer its hits land on and at most `dot` on the layer
 * its ticks land on, which need not be the same one. With any weights w on the layers, a pull is
 * then worth at most max(direct x w) + max(dot x w) + seconds x max(heat x w), and a kill costs
 * sum(pool x w): the quotient is a valid minimum for every w. The weights here make a layer's direct
 * and dot damage worth 1 together, which is exact for a single layer.
 *
 * Heat stacks tick until the kill, so a pull's Heat grows with the length T of its fight. With the
 * weights fixed, the minimum pulls(T) = cost / (a + b x T) is convex in T, so the average over a
 * run's kills is at least pulls(average T) (Jensen), and the average T is the run's seconds / kills.
 * Heat has a maximum of its own for that: one maximum over dot + heat x T is a maximum of two lines
 * in T, its inverse is not convex, and a proc that ticks on the shields first and on the health
 * later can be worth more than either line (docs/formulas.md, section 14).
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
  /** What only the step simulation has (simulate.ts `ceiling`). */
  stepped?: SteppedCeiling;
}

/**
 * The step simulation's additions to a ceiling (docs/formulas.md section 14, "A simulated run that cannot be fast enough").
 * Its ticks land one by one on the layer that is up then, so each status counts on the layer where it is worth most
 * (`parts` replace `dot` in a pull's worth; `dot` stays their sum, for the weights). It also deals damage no pull pays for.
 */
export interface SteppedCeiling {
  /** The most one pull's procs of each ticking status deal over all their ticks, Heat aside. */
  parts: { shield: number; health: number }[];
  /** Damage in each kill that needs no pull: the Electricity of a Magnetic proc when the Overguard or the shields break. */
  free: { shield: number; health: number };
  /** Damage in each second of a fight that needs no pull: the one merged tick of the Heat and of the Gas stacks. */
  perSecond: { shield: number; health: number };
  /** Toxin ticks pass the shields though no hit does. */
  bypass: boolean;
}

/** A fight ends with up to 0.1% of the summed pools left (damage.ts SteadyFight.advance). */
const LEFT_AT_KILL = 1e-3;
/** Headroom for rounding, far above it. */
const ROUNDING = 1e-6;
/** The longest step of a fight that has run for `seconds` (damage.ts SteadyFight.stepEnd: LONGEST_STEP, or an eighth of the time). */
const longestStep = (seconds: number): number => Math.max(0.5, seconds / 8);
/**
 * A kill found as a root is off by up to a millionth of its step (damage.ts killRoot), and the step's
 * damage is booked over the time found: at most 2 x that x the fire rate in pulls that were not fired,
 * and as much of a tick again for each pull whose ticks the kill cuts. Four to be sure.
 */
const KILL_STEP = 4e-6;

/**
 * The most pulls a run of `kills` kills in `seconds` can be credited with, when its trigger fired
 * `fired` of them at up to `fireRate` a second: the kills' steps may book that little more
 * (KILL_STEP; docs/formulas.md, section 14).
 */
export function creditedPulls(fired: number, { fireRate, kills, seconds }: { fireRate: number; kills: number; seconds: number }): number {
  return fired + kills * KILL_STEP * fireRate * longestStep(seconds);
}

/**
 * The most a kill can leave undone, in weighted damage: the fight ends once the pools left sum to
 * LEFT_AT_KILL of their total, wherever they are. The layers empty in order, so what is left is the
 * last layers: the health first, then the shields, then the Overguard (with Toxin past the shields
 * the health can be part gone while shields are left; the shields then weigh nothing).
 */
function leftUndone(pools: PullCeiling['pools'], weights: { overguard: number; shield: number; health: number }): number {
  let left = LEFT_AT_KILL * (pools.overguard + pools.shield + pools.health);
  let undone = 0;
  for (const layer of ['health', 'shield', 'overguard'] as const) {
    const part = Math.min(left, pools[layer]);
    undone += part * weights[layer];
    left -= part;
  }
  return undone;
}

/** A pull against the layers of one kill, all in the weighted damage of `weigh`. */
interface Weighed {
  weights: { overguard: number; shield: number; health: number };
  /** The most one pull is worth. */
  worth: number;
  /** The most that is dealt in a fight without a pull paying for it. */
  unpaid: number;
}

/**
 * The layers' weights and a pull's worth in fights of `seconds`; null where a layer takes no damage and nothing can be said.
 *
 * Toxin that bypasses the shields can take the health while shields are left, and such a kill pays
 * for no shields. The weights are then 0 on the shield layer: that is a valid minimum for a kill
 * either way (any weights are), and one formula for every kill of the run, which the average over
 * the run (Jensen) needs.
 */
function weigh({ pools, direct, dot, heatPerSecond, heatSeconds, stepped }: PullCeiling, seconds: number): Weighed | null {
  const shields = !(pools.shield > 0 && (direct.bypass > 0 || stepped?.bypass));
  const chain = Math.max(heatSeconds, seconds);
  const ticks = { shield: dot.shield + heatPerSecond.shield * chain, health: dot.health + heatPerSecond.health * chain };
  const weight = (pool: number, damage: number): number => {
    if (pool <= 0) return 0;
    return damage > 0 ? 1 / damage : Infinity;
  };
  const overguard = weight(pools.overguard, direct.overguard);
  const shield = shields ? weight(pools.shield, direct.shield + ticks.shield) : 0;
  const health = weight(pools.health, direct.health + ticks.health);
  if (!Number.isFinite(overguard + shield + health)) return null;
  const onShield = pools.shield > 0 ? direct.shield * shield + direct.bypass * health : 0;
  const ticking = stepped ? stepped.parts.reduce((sum, part) => sum + Math.max(part.shield * shield, part.health * health), 0) : Math.max(dot.shield * shield, dot.health * health);
  const worth = Math.max(direct.overguard * overguard, onShield, direct.health * health)
    + ticking + chain * Math.max(heatPerSecond.shield * shield, heatPerSecond.health * health);
  // What no pull pays for: with it the fewest pulls of a kill are (cost - free - perSecond x T) / (a + b x T), still convex in T.
  const unpaid = stepped ? (stepped.free.shield + chain * stepped.perSecond.shield) * shield + (stepped.free.health + chain * stepped.perSecond.health) * health : 0;
  return { weights: { overguard, shield, health }, worth, unpaid };
}

/** The fewest pulls a run of `kills` kills takes when it lasts `seconds`. */
export function fewestPulls(most: PullCeiling, kills: number, seconds: number): number {
  const weighed = weigh(most, seconds / kills);
  if (!weighed) return 0;
  const { pools } = most;
  const { weights, worth, unpaid } = weighed;
  const cost = pools.overguard * weights.overguard + pools.shield * weights.shield + pools.health * weights.health;
  const dealt = cost - leftUndone(pools, weights) - unpaid;
  return worth > 0 && dealt > 0 ? ((1 - ROUNDING) * kills * dealt) / worth : 0;
}

/**
 * The most of one enemy (every pool, 1: all of it) that one pull can take in a fight of at most `seconds`, for the mission
 * room, where a fight may end anywhere in the pools (docs/formulas.md section 14, "A room that cannot be good enough"). The
 * layers empty in order, so the cheapest part of an enemy is its first layer, its first two, or all of it. Infinity where
 * nothing can be said.
 */
export function mostPerPull(most: PullCeiling, seconds: number): number {
  const weighed = weigh(most, seconds + longestStep(seconds));
  if (!weighed) return Infinity;
  const { pools } = most;
  const { weights, worth } = weighed;
  const whole = pools.overguard + pools.shield + pools.health;
  let cost = 0;
  let amount = 0;
  let cheapest = Infinity;
  for (const layer of ['overguard', 'shield', 'health'] as const) {
    cost += pools[layer] * weights[layer];
    amount += pools[layer];
    if (pools[layer] > 0) cheapest = Math.min(cheapest, (cost / amount) * whole);
  }
  const least = cheapest - leftUndone(pools, weights);
  return least > 0 ? (worth / least) * (1 + ROUNDING) : Infinity;
}
