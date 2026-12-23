/**
 * Damage over time on the enemies of the room (#389): what keeps hurting a neighbour after the target died, paid second by
 * second while the next target is shot. The room (room.ts) owns the clock and the kills; this file only does the sums.
 */
import { GAS_CAP } from './dot.ts';

/** The part of a room enemy a burn touches. */
export interface Burning { index: number; left: number }

/** Damage over time on one enemy: `rate` is the share of its health lost per second. A burn with a `host` ends when that host dies (Electricity arcs; a Gas cloud has none). */
export interface Burn { rate: number; until: number; host?: Burning }

const NO_BURNS: readonly Burn[] = [];

/** Every burn in the room. All of them have started: a burn is added at the moment it begins. */
export class Burns<T extends Burning> {
  private readonly on = new Map<T, Burn[]>();

  get any(): boolean {
    return this.on.size > 0;
  }

  burning(enemy: T): boolean {
    return this.on.has(enemy);
  }

  add(enemy: T, burn: Burn): void {
    if (burn.rate <= 0) return;
    const burns = this.on.get(enemy);
    if (burns) burns.push(burn);
    else this.on.set(enemy, [burn]);
  }

  /** The enemy is dead: its burns go, and so do those it hosts. */
  drop(enemy: T): void {
    if (!this.any) return;
    this.on.delete(enemy);
    this.keep((burn) => burn.host !== enemy);
  }

  /** Share of its health `enemy` loses to burns from `from` to `to`. */
  burned(enemy: T, from: number, to: number): number {
    let sum = 0;
    for (const burn of this.on.get(enemy) ?? NO_BURNS) sum += burn.rate * Math.max(0, Math.min(to, burn.until) - from);
    return sum;
  }

  /** When the burns alone kill `enemy`; Infinity when they end first. */
  runsOut(enemy: T, now: number): number {
    // Most burns end long before they kill: no need to order them for that (the margin covers rounding).
    if (this.burned(enemy, now, Infinity) < enemy.left * (1 - 1e-9)) return Infinity;
    const burns = [...(this.on.get(enemy) ?? NO_BURNS)].sort((a, b) => a.until - b.until);
    let rate = burns.reduce((sum, burn) => sum + burn.rate, 0);
    let { left } = enemy;
    let t = now;
    for (const burn of burns) {
      if (left <= rate * (burn.until - t)) return t + Math.max(0, left / rate);
      left -= rate * (burn.until - t);
      rate -= burn.rate;
      t = burn.until;
    }
    return Infinity;
  }

  /** The next enemy other than `except` that its burns kill (ties: the lower spawn number), or null. */
  next(now: number, except?: T): { enemy: T; at: number } | null {
    let first: { enemy: T; at: number } | null = null;
    for (const enemy of this.on.keys()) {
      if (enemy === except) continue;
      const at = this.runsOut(enemy, now);
      if (at < Infinity && (!first || at < first.at || (at === first.at && enemy.index < first.enemy.index))) first = { enemy, at };
    }
    return first;
  }

  /** Takes the burns of [from, to] off every enemy's health and forgets those that are over. */
  pass(from: number, to: number): void {
    for (const enemy of this.on.keys()) enemy.left -= this.burned(enemy, from, to);
    this.keep((burn) => burn.until > to);
  }

  private keep(wanted: (burn: Burn) => boolean): void {
    for (const [enemy, burns] of this.on) {
      if (burns.every(wanted)) continue;
      const kept = burns.filter(wanted);
      if (kept.length) this.on.set(enemy, kept);
      else this.on.delete(enemy);
    }
  }
}

/** Metres of a Gas cloud with this many stacks: 3 m, 0.3 m more per stack after the first, 10 stacks (room-fight.ts gasRadius). */
export const cloudRadius = (stacks: number): number => 3 + 0.3 * (Math.min(GAS_CAP, Math.max(1, Math.round(stacks))) - 1);

/** The Gas a build puts on its target. */
export interface GasCloud {
  /** Gas procs per second of steady fire, and per trigger pull. */
  procs: number;
  perPull: number;
  /** Trigger pulls fired in the first `seconds` of a fight. */
  pulls: (seconds: number) => number;
  /** Seconds a stack lasts, and its ticks (one a second, the first at once). */
  seconds: number;
  ticks: number;
}

/** The second of a fight at which the growing cloud first reaches `distance` m. */
export function cloudReaches(cloud: GasCloud, distance: number): number {
  const stacks = Math.ceil((distance - 3) / 0.3 - 1e-9) + 1;
  // cloudRadius rounds: stack k counts from an expected k - 0.5 stacks.
  return stacks <= 1 ? 0 : (stacks - 0.5) / cloud.procs;
}

/**
 * The cloud a target that dies `seconds` into its fight leaves behind: the stacks on it and the seconds it keeps ticking,
 * the mean of what the stacks have left (wiki, Damage/Gas Damage: "for the average of the remaining Effect duration if
 * their host dies"). The killing pull's own procs are not counted: whether a proc on a dying enemy leaves a cloud is unknown.
 * A host that lives on (`survives`, #396) has them.
 */
export function cloudLeft(cloud: GasCloud, seconds: number, survives = false): { stacks: number; seconds: number } {
  const fired = cloud.pulls(seconds) - cloud.pulls(Math.max(0, seconds - cloud.seconds)) - (survives ? 0 : 1);
  const procs = cloud.perPull * fired;
  if (procs <= 0) return { stacks: 0, seconds: 0 };
  const stacks = Math.min(GAS_CAP, procs);
  // The stacks are up to `oldest` seconds old, evenly spread: past the cap only the newest ten are left.
  const oldest = (Math.min(seconds, cloud.seconds) * stacks) / procs;
  const whole = Math.floor(oldest);
  const ticked = 1 + (oldest > 0 ? ((whole * (whole - 1)) / 2 + whole * (oldest - whole)) / oldest : 0);
  return { stacks, seconds: Math.max(0, cloud.ticks - ticked) };
}

/**
 * The share of a status' damage over time that has landed when a fight of `seconds` ends (its procs spread evenly over it,
 * each paying over `lasts` seconds), and the seconds the rest takes.
 */
export function landedShare(seconds: number, lasts: number): { landed: number; rest: number } {
  const age = Math.min(seconds, lasts);
  return { landed: seconds <= lasts ? seconds / (2 * lasts) : 1 - lasts / (2 * seconds), rest: lasts - age / 2 };
}

/**
 * A buff that triggers by chance, holds `seconds` and cannot be refreshed (Melee Influence), as an expected value: the share
 * of runs in which it is up. A run whose buff ends can trigger it again.
 */
export class BuffClock {
  private readonly seconds: number;
  private runs: { until: number; share: number }[] = [];

  constructor(seconds: number) {
    this.seconds = seconds;
  }

  /** The mean share of [from, to] the buff is up, in a fight whose every pull leaves it off with chance `miss`. */
  fight(from: number, to: number, pulls: number, miss: number): number {
    const steps = Math.max(1, Math.ceil(to - from));
    const length = (to - from) / steps;
    const triggers = 1 - Math.pow(miss, pulls / steps);
    let sum = 0;
    for (let step = 0; step < steps; step++) {
      const t = from + step * length;
      this.runs = this.runs.filter((run) => run.until > t);
      const up = this.runs.reduce((total, run) => total + run.share, 0);
      const share = Math.max(0, 1 - up) * triggers;
      this.runs.push({ until: t + length + this.seconds, share });
      sum += up + share / 2;
    }
    return Math.min(1, sum / steps);
  }
}
