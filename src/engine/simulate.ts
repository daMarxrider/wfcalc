/**
 * Time-to-kill with status effects that build up during the fight.
 *
 * The static model in damage.ts treats every status as either absent or at a fixed number of
 * stacks. In a real engagement the first shots hit full armour and no Viral, and the target gets
 * softer as procs accumulate. This walks the fight in small time steps on expected values:
 *
 *   - shots follow the trigger: magazine at the fire rate, then the reload
 *   - every shot adds expected procs per damage type (status chance x multishot x share, plus
 *     forced procs such as Hunter Munitions). Overguard makes the target immune to statuses
 *     except Magnetic and Cold, and Cold then stops at 4 stacks (wiki: Overguard, Cold Damage)
 *   - each status lives for its own duration (Status Duration stretches it) with its own cap,
 *     and feeds back into damage (wiki: Status Effect):
 *       Viral      +100% then +25%/stack to +325% damage to health, 6 s, 10 stacks
 *       Corrosive  -26% then -6%/stack to -80% armour, 8 s, 10 stacks
 *       Heat       every proc refreshes all Heat stacks; armour strip ramps 15/30/40/50% every
 *                  0.5 s and decays 50/40/30/15/0% every 1.5 s after the last stack ends (both
 *                  stretched by Status Duration); multiplicative with Corrosive; ticks from 1 s.
 *                  On expected values a chain is alive with probability 1 - e^-W (W: expected
 *                  procs in the last duration window); its stacks blend from the procs in the
 *                  window (sparse procs, no refresh) to everything since the chain began (dense
 *                  procs keep refreshing)
 *       Magnetic   +100% then +25%/stack to +325% damage to shields and Overguard, 6 s; when
 *                  shields or Overguard break, a forced Electricity proc deals 3% of that pool's
 *                  maximum per Magnetic stack (30% at 10) over 6 s
 *       Cold       +0.1 then +0.05/stack crit multiplier to +0.5 (9 stacks), additive after mods;
 *                  the 10th stack freezes the target for 3 s at +1.0, no Cold stacks while frozen,
 *                  3 left afterwards
 *       Puncture   +5% crit chance per stack to +25% (+5% per extra stack of the Piercing
 *                  Caliber family), additive after mods, 10 s
 *       Tau        +10% status chance per stack to +100%, 8 s
 *       Blast      30% of the hit's base damage, 1.5 s after the proc
 *       Slash, Toxin, Electricity, Gas: one tick per second for the duration, Slash and Toxin
 *                  from 1 s, Electricity and Gas at once; at most 10 Gas stacks, oldest replaced
 *   - Heat and Gas stacks merge into one tick: the +1 of the tick formula counts once per tick
 *   - a tick is seeded when it procs (crit, location, faction and status damage of that hit) and
 *     lands through the target's state at that moment (armour, Viral, health class)
 *   - layers fall in order: Overguard, shields, health; Toxin goes straight to health, every other
 *     tick hits shields (Slash too, U27.2).
 *
 * Continuous (beam) weapons ramp from 20% damage to full over 0.6 s on target and decay after
 * 0.8 s off it (wiki: Continuous Weapon).
 *
 * Arcanes with `buildUp` (arcanes.ts arcaneBuildUp): stacks gained from this fight's procs, crits
 * and hits start at 0 and drop all at once when their timer runs out; on-kill stacks only decay,
 * one per timer (in a run of kills, each kill adds one first: runKillSources, #357). The build is
 * resolved again whenever the stacks move (in 1/40ths of the cap).
 *
 * On-reload buffs (#127) are off until a reload ends, then on for their seconds; the build is
 * resolved again when one switches. The time since the last reload carries over to the next kill.
 *
 * This is the single target's time to kill. What Electricity (Tesla Chain, 3 m), Gas (cloud, 3-6 m)
 * and Blast (AoE on death, 5 m) deal to other enemies is returned as `spreadDamage`, not applied.
 */
import { DAMAGE_TYPES, type DamageType, type Snapshot } from '../types.ts';
import type { ResolvedBuild } from './build.ts';
import { armorDamageReduction, type ScaledEnemy } from './enemy.ts';
import { atLeastTen, COMBINED_DURATION, COMBINED_PARTS, dotTicks, effectiveArmor, ENCUMBER_TYPES, extraHitDamage, GAS_CAP, healthModifier, impactHitRatio, MERGED_TICKS, procWorth, pullsBy, shieldTakes, TICK_COEFFICIENT, TICK_DAMAGE_TYPE, vulnerability, type DotContext } from './dot.ts';
import type { PullCeiling } from './run-bound.ts';
import { profileCrit, hitProfile, type HitProfile } from './hit.ts';
import { lookup } from '../lookup.ts';
import { attackTrigger } from './attacks.ts';
import type { BuildUpSource } from './arcanes.ts';
import { isPeacemaker, peacemakerDamageShare, peacemakerRateShare } from './exalted.ts';
import type { TracePoint } from './room-fight.ts';

interface StackRule {
  duration: number;
  cap: number;
}

/** Statuses with independent stack timers (wiki: Status Effect table). */
const STACKING: Record<string, StackRule> = {
  viral: { duration: 6, cap: 10 },
  corrosive: { duration: 8, cap: 10 },
  magnetic: { duration: 6, cap: 10 },
  cold: { duration: 6, cap: 10 },
  puncture: { duration: 10, cap: 5 },
  tau: { duration: 8, cap: 10 },
};

/** Damage-over-time statuses that tick once a second with their own timers. */
const TICKING = ['slash', 'toxin', 'electricity', 'gas'] as const;
/** Seconds after the proc of the first tick (wiki: Damage over Time). */
const FIRST_TICK: Record<string, number> = { slash: 1, toxin: 1, electricity: 0, gas: 0 };
const DOT_DURATION = 6;
const HEAT_DURATION = 6;
const HEAT_FIRST_TICK = 1;
const HEAT_RAMP_UP = [0.15, 0.3, 0.4, 0.5];
const HEAT_RAMP_DOWN = [0.4, 0.3, 0.15, 0];
const BLAST_COEFFICIENT = 0.3;
/** Cold (wiki: Cold Damage): 10 stacks freeze for 3 s at +1.0 crit multiplier, then 3 stacks remain. */
const COLD_FREEZE_STACKS = 10;
const COLD_FREEZE_SECONDS = 3;
const COLD_FROZEN_BONUS = 1;
const COLD_AFTER_FREEZE = 3;
/** Bosses and Overguarded enemies take at most 4 Cold stacks (wiki: Damage/Cold Damage), so never freeze. */
const COLD_OVERGUARD_CAP = 4;
/** Magnetic on shield/Overguard break: 3% of the pool's maximum per stack, as Electricity over 6 s. */
const MAGNETIC_BREAK_SHARE = 0.03;

/**
 * Continuous weapons ramp up (wiki: Continuous Weapon): damage starts at 20% and reaches 100%
 * after 0.6 s on target; 0.8 s after the beam stops, it decays back over 2 s. A few beams start
 * higher.
 */
export const BEAM_RAMP_TIME = 0.6;
export const BEAM_DECAY_DELAY = 0.8;
export const BEAM_DECAY_TIME = 2;
// Furis's Incarnon beam starts at full damage: the wiki gives no number for it, and wfsim (in-game calibrated,
// https://wfsim.app/mechanics/beam-weapons) lists it with a 100% floor; kept as before #334 until the wiki says otherwise.
const BEAM_START: Record<string, number> = { 'Furis Incarnon': 1, 'Mk1-Furis Incarnon': 1, Phage: 0.7, Embolist: 0.3, Convectrix: 0.6, 'Convectrix Alt-Fire': 0.8, Ignis: 0.35, 'Tenet Cycron': 0.3 };
export function beamStart(build: Pick<ResolvedBuild, 'weapon' | 'mode' | 'incarnonFormActive'>): number | null {
  if (attackTrigger(build) !== 'Held') return null;
  const base = build.weapon.name.replace(/ (Prime|Prisma|Wraith|Vandal)$/, '');
  const altFire = build.mode && /alt/i.test(build.mode.name) ? lookup(BEAM_START, `${base} Alt-Fire`) : undefined;
  const form = build.incarnonFormActive ? lookup(BEAM_START, `${base} Incarnon`) : undefined;
  return form ?? altFire ?? lookup(BEAM_START, base) ?? 0.2;
}
const BLAST_DELAY = 1.5;

/** +100% at the first stack, +25% per further stack, to +325% (Viral and Magnetic). */
const amplifier = (stacks: number): number => (stacks <= 0 ? 1 : 1 + Math.min(3.25, 1 + 0.25 * (stacks - 1)));
const coldCritBonus = (stacks: number): number => (stacks <= 0 ? 0 : Math.min(0.5, 0.1 + 0.05 * (stacks - 1)));
/** Stacks come capped (stackCaps: 5 plus the build's punctureCapBonus). */
const punctureCritBonus = (stacks: number): number => 0.05 * Math.max(0, stacks);
const tauStatusBonus = (stacks: number): number => Math.min(1, 0.1 * Math.max(0, stacks));

export interface SimulationOptions {
  factionMultiplier: number;
  /** Debuffs the squad keeps up (strips, Corrosive Projection, Viral/Corrosive already applied). */
  debuffs: DotContext;
  /** Give up after this many seconds (an unkillable target returns null). */
  maxSeconds?: number;
  /** A first guess at the kill time; it only sizes the time step. */
  estimate?: number | null;
  /** Time step in seconds, instead of the one sized from `estimate`. */
  step?: number;
  /**
   * Arcanes whose stacks move during the fight, and the build at given stacks of them and at a
   * time since the last reload (Build.reloadedAgo, for on-reload buffs).
   */
  buildUp?: { sources: BuildUpSource[]; resolveAt: (stacks: Record<string, number>, reloadedAgo?: number) => ResolvedBuild };
  /** The trigger as the last kill left it (SimulationResult.trigger): the next target is shot at once, mid-magazine or mid-reload. */
  trigger?: TriggerState;
  /** Record about 256 points of the fight (SimulationResult.trace) for the room's curves (#261); off, nothing is recorded. */
  trace?: boolean;
}

/** Pulls left in the magazine and seconds still to wait (spool-up, reload) before the next one. */
export interface TriggerState {
  ammoLeft: number;
  waitLeft: number;
  /** Seconds since the last reload ended (Infinity: none yet), for on-reload buffs. */
  reloadedAgo?: number;
}

export interface SimulationSample {
  t: number;
  overguard: number;
  shield: number;
  health: number;
  viral: number;
  corrosive: number;
  heatStrip: number;
  armor: number;
}

export interface SimulationResult {
  timeToKill: number | null;
  /** Trigger pulls fired until the kill. */
  shots: number;
  /** Damage dealt by source until the kill: direct hits and each status. */
  damageBySource: Record<string, number>;
  /** Target state when it died (or when the simulation gave up). */
  atEnd: { viral: number; corrosive: number; heatStrip: number; magnetic: number; cold: number; puncture: number; armor: number };
  /** About 60 samples of the fight, for charts. */
  timeline: SimulationSample[];
  step: number;
  /** Stacks of each build-up arcane when the target died. */
  arcaneStacks?: Record<string, number>;
  /** The trigger when the target died, to start the next kill of a run from. */
  trigger: TriggerState;
  /**
   * Health damage each other enemy in range took meanwhile: every Electricity and Gas tick (wiki:
   * all enemies in the radius) plus, on death, the pending Blast stacks at 300% instead of 30%.
   * shortcut: same-profile neighbours, none beyond 3 m; the 10-stack Blast burst empties the stacks but the holder still takes their 30%.
   */
  spreadDamage: number;
  /** The fight's pools left and spread dealt over time (only with `trace`): the room's curve (room-fight.ts). */
  trace?: TracePoint[];
}

/**
 * Discrete ticks: an amount put at a step comes due again at every tick offset after it. A line nothing
 * was put in yet is all zeros and skips its work: most builds never cause most statuses.
 */
class TickLine {
  private readonly slots: Float64Array;
  private readonly offsets: number[];
  private used = false;
  constructor(offsets: number[]) {
    this.offsets = offsets;
    this.slots = new Float64Array(Math.max(...offsets) + 1);
  }
  put(step: number, amount: number): void {
    if (!this.used && amount === 0) return;
    this.used = true;
    this.slots[step % this.slots.length] = amount;
  }
  due(step: number): number {
    if (!this.used) return 0;
    const { slots, offsets } = this;
    const now = step % slots.length;
    let sum = 0;
    for (const offset of offsets) if (step >= offset) sum += slots[now >= offset ? now - offset : now - offset + slots.length];
    return sum;
  }
}

/** Where a damage type's procs go: its stacking status, its ticks, Heat, Blast. */
interface ProcTarget { type: string; stack: number; tick: number; heat: boolean; blast: boolean }

/** A sliding window of per-step amounts with a running total, so each step costs O(1); idle until the first amount, as TickLine. */
class Window {
  private readonly slots: Float64Array;
  private used = false;
  total = 0;
  constructor(length: number) {
    this.slots = new Float64Array(Math.max(1, length));
  }
  /** Puts `amount` in the step's slot, dropping what fell out of the window. */
  put(step: number, amount: number): void {
    if (!this.used && amount === 0) return;
    this.used = true;
    const index = step % this.slots.length;
    this.total += amount - this.slots[index];
    this.slots[index] = amount;
    if (this.total < 1e-12) this.total = 0;
  }
  /** Empties the window (stacks consumed at once). */
  clear(): void {
    this.slots.fill(0);
    this.total = 0;
  }
  /** What was put `length` steps ago (a fixed delay line). */
  due(step: number): number {
    return this.slots[step % this.slots.length];
  }
  /** The steps the window spans. */
  get length(): number {
    return this.slots.length;
  }
}

const STACK_TYPES = Object.keys(STACKING);
const STACK_INDEX = new Map(STACK_TYPES.map((type, i) => [type, i]));
const TICK_INDEX = new Map<string, number>(TICKING.map((type, i) => [type, i]));

function indexIn(index: Map<string, number>, type: string): number {
  const found = index.get(type);
  if (found === undefined) throw new Error(`no status slot for ${type}`);
  return found;
}

const I_VIRAL = indexIn(STACK_INDEX, 'viral');
const I_CORROSIVE = indexIn(STACK_INDEX, 'corrosive');
const I_MAGNETIC = indexIn(STACK_INDEX, 'magnetic');
const I_COLD = indexIn(STACK_INDEX, 'cold');
const I_PUNCTURE = indexIn(STACK_INDEX, 'puncture');
const I_TAU = indexIn(STACK_INDEX, 'tau');
const T_TOXIN = indexIn(TICK_INDEX, 'toxin');
const T_GAS = indexIn(TICK_INDEX, 'gas');
const T_ELECTRICITY = indexIn(TICK_INDEX, 'electricity');
/** Damage by source: the ticking types, then Heat, Blast and direct hits. */
const HEAT_SOURCE = TICKING.length;
const BLAST_SOURCE = TICKING.length + 1;
const DIRECT_SOURCE = TICKING.length + 2;

/** Which status (if any) a damage type's procs feed: [stack index, tick index]. */
const procTargets = (type: string): ProcTarget => ({
  type,
  stack: STACK_INDEX.get(type) ?? -1,
  tick: TICK_INDEX.get(type) ?? -1,
  heat: type === 'heat',
  blast: type === 'blast',
});

/**
 * Statuses only shorten a fight, but the steady-state guess can be off early on: allow four
 * times the estimate (at least 10 minutes, at most two hours) before calling it unkillable.
 * About 20,000 steps per kill, never coarser than 10 ms nor finer than 1 ms. Coarser steps
 * moved kill times by up to 1.6% (Soma Prime vs Bombard: 0.6 s steps 126.37 s, 0.65 s 127.27 s,
 * 10 ms and finer 126.51 s); at 10 ms the error is under 0.05%.
 */
function simulationTiming(options: SimulationOptions): { estimate: number; maxSeconds: number; dt: number } {
  const estimate = options.estimate && Number.isFinite(options.estimate) ? options.estimate : 30;
  return {
    estimate,
    maxSeconds: options.maxSeconds ?? Math.min(7200, Math.max(600, estimate * 4)),
    dt: options.step ?? Math.min(0.01, Math.max(0.001, estimate / 20000)),
  };
}

/** The target's state at the start of a step: what every hit and tick in it lands through. */
interface StepState {
  immune: boolean;
  frozen: boolean;
  viral: number;
  corrosive: number;
  tau: number;
  heatAlive: number;
  strip: number;
  armor: number;
  armorFactor: number;
  viralMultiplier: number;
  magneticMultiplier: number;
  averageCrit: number;
  critOnCrit: number;
  pCrit: number;
}

/** Direct damage per unit of volley on each layer. */
interface DirectHit { toHealth: number; toxinHealth: number; toShield: number; toOverguard: number }
/** Damage over time this step: on health, on shields, bypassing Toxin, and dealt by source. */
interface DotHit { health: number; shield: number; toxin: number; dealt: Float64Array }
interface StepDamage { shot: DirectHit; volley: number; dot: DotHit }

type ForcedTarget = ProcTarget & { chance: number; requiresCrit?: boolean; worth: number };

/** What a build fires with: pulls a second, pulls a magazine, and the seconds without fire after it (reload and spool-up). */
interface Clip { rate: number; magazine: number; wait: number }

/** Steps in a row that each fired the same seconds with the same clip. Kept so, and not step by step: a run keeps ten fights of thousands of steps. */
interface Stretch { steps: number; readonly seconds: number; readonly clip: Clip }

/**
 * The trigger: a magazine at the fire rate, then spool-up (traits.ts: shots it costs at the start of each magazine,
 * counted as time without fire) and the reload. Pulls left in the magazine and seconds left without fire carry across
 * steps, build changes and the kills of a run.
 */
class Trigger {
  ammoLeft: number;
  waitLeft: number;
  /** When the last reload ended, in the fight's time (-Infinity: none yet). */
  reloadedAt: number;

  constructor(from?: TriggerState) {
    this.ammoLeft = from?.ammoLeft ?? Infinity;
    this.waitLeft = from?.waitLeft ?? 0;
    this.reloadedAt = -(from?.reloadedAgo ?? Infinity);
  }

  /** No more pulls than the build's magazine holds. */
  load({ magazine }: Clip): void {
    this.ammoLeft = Math.min(magazine, this.ammoLeft);
  }

  /** Seconds spent firing in the `span` seconds from `t` on. */
  firing(t: number, span: number, { rate, magazine, wait }: Clip): number {
    let left = span;
    let seconds = 0;
    while (left > 1e-12) {
      if (this.waitLeft > 0) {
        const waited = Math.min(this.waitLeft, left);
        this.waitLeft -= waited;
        left -= waited;
        if (this.waitLeft <= 1e-12) {
          this.waitLeft = 0;
          this.ammoLeft = magazine;
          // Every wait is a reload (spool-up included); the next step's build sees it end.
          this.reloadedAt = t + span - left;
        }
        continue;
      }
      const fire = Math.min(left, this.ammoLeft / rate);
      seconds += fire;
      this.ammoLeft -= fire * rate;
      left -= fire;
      if (this.ammoLeft <= 1e-9) {
        this.waitLeft = wait;
        this.ammoLeft = wait > 0 ? 0 : magazine;
      }
    }
    return seconds;
  }

  after(t: number): TriggerState {
    return { ammoLeft: this.ammoLeft, waitLeft: this.waitLeft, reloadedAgo: t - this.reloadedAt };
  }
}

/** One fight, stepped (simulateKill). */
class KillSimulation {
  readonly snapshot: Snapshot;
  readonly scaled: ScaledEnemy;
  readonly options: SimulationOptions;
  /**
   * Changes when build-up arcanes gain or lose stacks; fight-long settings (status duration,
   * Corrosive cap, Debilitate, Encumber, Cryogenic, Overguard, beam ramp) are read from the first.
   */
  build: ResolvedBuild;
  readonly estimate: number;
  readonly maxSeconds: number;
  readonly dt: number;
  readonly durationScale: number;
  readonly healthClass: string;
  readonly faction: number;
  readonly debuffs: DotContext;
  /** `debuffs` with this step's Corrosive stacks (armorNow). */
  readonly armorDebuffs: DotContext;
  readonly hasArmor: boolean;
  readonly hasShieldPool: boolean;
  readonly toxinBypass: boolean;

  // ---- what the build gives, as flat arrays; derive() redoes them when the build changes
  hit: HitProfile;
  perProjectile: ResolvedBuild['damage']['perProjectile'];
  total = 1;
  types: DamageType[] = [];
  landed: number[] = [];
  healthMod: number[] = [];
  overguardMod: number[] = [];
  shieldShare: number[] = [];
  bypass: boolean[] = [];
  shares: number[] = [];
  statusDamage = 1;
  tickSeeds: number[] = [];
  gasOne = 0;
  heatOne = 0;
  heatSeed = 0;
  blastSeed = 0;
  typeTargets: ProcTarget[] = [];
  forced: ForcedTarget[] = [];
  /** Ammo Efficiency stretches a magazine; at cost 0 (Infinite Ammo) the weapon never reloads. */
  clip: Clip = { rate: 0.01, magazine: Infinity, wait: 0 };

  // ---- statuses by index: stacking ones, ticking ones, heat and blast
  readonly stackWindows: Window[];
  /** Emerald shards raise the Corrosion cap above 10. */
  readonly stackCaps: number[];
  readonly ticks: number;
  readonly tickLines: TickLine[];
  /** Enemy-side multipliers of each ticking type: health with armour, shield share (Treasurer), True damage. */
  readonly tickHealthMod: number[];
  readonly tickShieldShare: number[];
  readonly tickTrue: boolean[];
  /** Gas stacks on the target, for the 10-stack cap and the merged tick's +1. */
  readonly gasWindow: Window;
  readonly heatMod: number;
  readonly blastMod: number;
  readonly blastLine: Window;
  /**
   * Blast stacks on the target and their damage at 30%, emptied by a 10-stack burst; `blastBurst`
   * is what those bursts (300% per stack) dealt to the neighbours.
   */
  readonly blastStacks: Window;
  readonly blastFresh: Window;
  blastBurst = 0;
  /** Armour and Viral on the target at the latest step: the 300% burst reaches the neighbours through them like the Electricity and Gas spread (#242). */
  blastFactor = 1;
  readonly heatWindow: Window;
  /** Primary Debilitate: procs of each combined status still on the target, as a stack count. */
  readonly debilitate: number;
  readonly combined: DamageType[];
  readonly combinedWindows: Window[];
  readonly combinedProcs: Float64Array;
  readonly encumber: number;
  readonly cryogenic: number;
  readonly heatSeedWindow: Window;
  readonly stackProcs: Float64Array;
  readonly tickWeight: Float64Array;
  /** This step's DoT by source (dotHit), used up within the step. */
  readonly dotDealt = new Float64Array(TICKING.length + 2);
  readonly boss: boolean;
  /** Cold's freeze: until when the target is frozen (null: not frozen). */
  frozenUntil: number | null = null;
  /** Electricity damage per tick from a Magnetic break proc, put on the next step's ticks. */
  breakRate = 0;

  overguard: number;
  shield: number;
  health: number;
  /** Ticking types, Heat, Blast, direct. */
  readonly bySource = new Float64Array(TICKING.length + 3);
  /**
   * Electricity and Gas ticks dealt so far, on shields too: what the neighbours take. A tick hits
   * every enemy in range whatever the target's shields (wiki: Electricity Damage, "a tick of damage
   * every second ... to all enemies in a 3-meter radius"), while bySource counts health damage only.
   */
  readonly spread = { electricity: 0, gas: 0 };
  readonly timeline: SimulationSample[] = [];
  readonly sampleEvery: number;
  /** The room's trace (SimulationOptions.trace): a point every `traceEvery` steps and at the kill. */
  readonly trace: TracePoint[] | null;
  readonly traceEvery: number;

  // ---- build-up arcanes: each one's triggers in its last timer window, stacks gained since its
  // chain began (refresh-all, like Heat), and the stacks now. The build is cached per 1/40th of a cap.
  readonly buildUp: BuildUpSource[];
  readonly upWindows: Window[];
  readonly upGained: Float64Array;
  readonly upStacks: number[];
  readonly statusProcs = new Map<string, number>();
  readonly builds = new Map<string, ResolvedBuild>();
  /** What `build` was resolved at: each source's stacks in 40ths of its most, and whether each reload buff is up (1) or not (0). */
  readonly upSteps: number[] = [];
  readonly reloadUp: number[] = [];

  // ---- the trigger, and what it fired so far (for RunFights)
  readonly trigger: Trigger;
  readonly fired: Stretch[] = [];
  /** The last of `fired`: a field, because asking the array in every step was 5% of a bow's fight. */
  stretch: Stretch = { steps: 0, seconds: NaN, clip: this.clip };
  /** The on-reload buffs' seconds (initial.reloadBuffSeconds). */
  readonly reloadSeconds: number[];

  // ---- Heat chain: when it began, everything it accumulated, and the strip left when it ended
  heatChainStart: number | null = null;
  heatEndedAt: number | null = null;
  heatStripAtEnd = 0;
  heatAccumulated = 0;
  readonly rampStep: number;
  readonly decayStep: number;

  /** Beam ramp: the share of full damage the beam is at, and how long it has been off target. */
  readonly rampStart: number | null;
  ramp: number;
  idle = 0;
  /** Peacemaker: damage per burst and fire rate both ramp from the cast (exalted.ts). */
  readonly peacemaker: boolean;
  firedFor = 0;

  t = 0;
  step = 0;
  shots = 0;
  killedAt: number | null = null;
  end: SimulationResult['atEnd'];

  // ---- procs this step (resetProcs)
  gasProcs = 0;
  heatProcs = 0;
  heatWeight = 0;
  toxinProcs = 0;
  impactProcs = 0;
  impactWeight = 0;
  blastWeight = 0;
  blastProcs = 0;
  /** The Blast procs (damage-weighted, 30% seed) of the killing step, and of one whole pull of it (#244). */
  killStepBlast = 0;
  killPullBlast = 0;
  /** Cascadia Empowered: flat damage of the proc's type, no crit, through resistances and armour. */
  procHealth = 0;
  procShield = 0;

  constructor(snapshot: Snapshot, initial: ResolvedBuild, scaled: ScaledEnemy, options: SimulationOptions) {
    this.snapshot = snapshot;
    this.scaled = scaled;
    this.options = options;
    this.build = initial;
    const { estimate, maxSeconds, dt } = simulationTiming(options);
    this.estimate = estimate;
    this.maxSeconds = maxSeconds;
    this.dt = dt;
    this.durationScale = 1 + Math.max(-0.9, initial.statusDurationBonus);
    this.healthClass = scaled.enemy.healthClass;
    this.faction = options.factionMultiplier;
    this.debuffs = options.debuffs;
    this.armorDebuffs = { ...options.debuffs };
    this.hasArmor = scaled.pools.some((pool) => pool.category === 'armor') && scaled.armor > 0;
    this.hasShieldPool = scaled.pools.some((pool) => pool.category === 'shield');
    this.toxinBypass = scaled.enemy.toxinBypassesShields;
    this.hit = hitProfile(initial, scaled.enemy.faction);
    this.perProjectile = initial.damage.perProjectile;

    this.stackWindows = STACK_TYPES.map((type) => new Window(this.slots(STACKING[type].duration)));
    this.stackCaps = STACK_TYPES.map((type) => STACKING[type].cap + (type === 'corrosive' ? initial.corrosiveCapBonus : 0) + (type === 'puncture' ? initial.punctureCapBonus : 0));
    this.ticks = dotTicks(this.durationScale);
    this.tickLines = TICKING.map((type) => new TickLine(Array.from({ length: this.ticks }, (_, k) => Math.round((FIRST_TICK[type] + k) / dt))));
    this.tickHealthMod = TICKING.map((type) => (TICK_DAMAGE_TYPE[type] === 'true' ? 1 : this.modOf(lookup(TICK_DAMAGE_TYPE, type) ?? type)));
    this.tickShieldShare = TICKING.map((type) => shieldTakes(scaled.enemy, lookup(TICK_DAMAGE_TYPE, type) ?? type));
    this.tickTrue = TICKING.map((type) => TICK_DAMAGE_TYPE[type] === 'true');
    this.gasWindow = new Window(this.slots(DOT_DURATION));
    this.heatMod = this.modOf('heat');
    this.blastMod = this.modOf('blast');
    this.blastLine = new Window(this.slots(BLAST_DELAY));
    this.blastStacks = new Window(this.slots(BLAST_DELAY));
    this.blastFresh = new Window(this.slots(BLAST_DELAY));
    this.heatWindow = new Window(this.slots(HEAT_DURATION));
    this.debilitate = Math.min(1, initial.debilitateChance);
    this.combined = this.debilitate > 0 ? (Object.keys(COMBINED_PARTS) as DamageType[]) : [];
    this.combinedWindows = this.combined.map((type) => new Window(this.slots(lookup(COMBINED_DURATION, type) ?? 6)));
    this.combinedProcs = new Float64Array(this.combined.length);
    this.encumber = Math.min(1, initial.encumberChance);
    this.cryogenic = initial.cryogenicStacks;
    this.heatSeedWindow = new Window(this.slots(HEAT_DURATION));
    this.stackProcs = new Float64Array(STACK_TYPES.length);
    this.tickWeight = new Float64Array(TICKING.length);
    this.boss = scaled.enemy.boss === true;
    this.overguard = scaled.overguard;
    this.shield = scaled.shield;
    this.health = scaled.health;
    this.sampleEvery = Math.max(1, Math.round(Math.min(maxSeconds, estimate * 1.5) / dt / 60));
    this.traceEvery = Math.max(1, Math.round(Math.min(maxSeconds, estimate * 1.5) / dt / 256));
    this.trace = options.trace ? [{ t: 0, left: scaled.overguard + scaled.shield + scaled.health, electricity: 0, gas: 0, blast: 0 }] : null;
    this.derive();

    this.buildUp = options.buildUp?.sources ?? [];
    this.upWindows = this.buildUp.map((source) => new Window(Math.round(source.seconds / dt)));
    this.upGained = new Float64Array(this.buildUp.length);
    this.upStacks = this.buildUp.map((source) => (source.trigger === 'kill' ? source.stacks : 0));
    // Without a resolver the build keeps the long-fight share of its reload buffs.
    this.reloadSeconds = options.buildUp ? initial.reloadBuffSeconds : [];
    this.trigger = new Trigger(options.trigger);
    if (this.buildUp.length || this.reloadSeconds.length) this.rebuild();

    this.trigger.load(this.clip);
    this.rampStep = 0.5 * this.durationScale;
    this.decayStep = 1.5 * this.durationScale;
    this.rampStart = beamStart(this.build);
    this.ramp = this.rampStart ?? 1;
    this.peacemaker = isPeacemaker(this.build.weapon);
    this.end = { viral: 0, corrosive: 0, heatStrip: 0, magnetic: 0, cold: 0, puncture: 0, armor: scaled.armor };
  }

  slots(seconds: number): number {
    return Math.max(1, Math.round((seconds * this.durationScale) / this.dt));
  }

  modOf(type: DamageType, against = this.healthClass): number {
    return (1 + healthModifier(this.snapshot, type, against)) * vulnerability(this.build, this.scaled.enemy, type);
  }

  elementBonus(type: string): number {
    return type === 'gas' || type === 'blast' ? 0 : (this.build.elementBonuses as Record<string, number | undefined>)[type] ?? 0;
  }

  /**
   * Attacker-side seed of one tick, before crit (wiki DoT formula, as in dot.ts): the hit's
   * modded base damage, whatever the type. Merged stacks (Heat, Gas) leave the +1 to the tick.
   */
  tickScale(type: string, coefficient: number): number {
    return coefficient * (1 + this.elementBonus(type)) * this.statusDamage * (type === 'toxin' ? 1 + (this.build.toxinStatusDamageBonus) : 1) * this.faction * this.hit.location;
  }

  tickSeed(type: string, coefficient: number): number {
    return ((this.build.dotSeed) * this.faction + (MERGED_TICKS.has(type) ? 0 : 1)) * this.tickScale(type, coefficient);
  }

  derive(): void {
    const { build, scaled } = this;
    this.hit = hitProfile(build, scaled.enemy.faction);
    const perProjectile = build.damage.perProjectile;
    this.perProjectile = perProjectile;
    this.total = build.damage.projectileTotal || 1;
    const types = DAMAGE_TYPES.filter((type) => (perProjectile[type] ?? 0) > 0 || build.extraHits.some((extra) => extra.type === type));
    this.types = types;
    this.landed = types.map((type) => ((perProjectile[type] ?? 0) + extraHitDamage(build, type, this.faction, this.hit)) * this.hit.location);
    this.healthMod = types.map((type) => this.modOf(type));
    this.overguardMod = types.map((type) => this.modOf(type, 'Overguard') * (build.overguardDamageMultiplier));
    this.bypass = types.map((type) => type === 'toxin' && this.toxinBypass);
    this.shieldShare = types.map((type) => shieldTakes(scaled.enemy, type));
    this.shares = types.map((type) => (perProjectile[type] ?? 0) / this.total);
    this.statusDamage = 1 + (build.statusDamageBonus);
    this.tickSeeds = TICKING.map((type) => this.tickSeed(type, lookup(TICK_COEFFICIENT, type) ?? 0.5));
    this.gasOne = this.tickScale('gas', lookup(TICK_COEFFICIENT, 'gas') ?? 0.5);
    this.heatOne = this.tickScale('heat', lookup(TICK_COEFFICIENT, 'heat') ?? 0.5);
    this.heatSeed = this.tickSeed('heat', lookup(TICK_COEFFICIENT, 'heat') ?? 0.5);
    this.blastSeed = (build.dotSeed) * this.faction * BLAST_COEFFICIENT * this.statusDamage * this.faction * this.hit.location;
    this.typeTargets = types.map(procTargets);
    this.forced = (build.forcedProcs).map((proc) => ({ ...procTargets(proc.type), chance: proc.chance, requiresCrit: proc.requiresCrit, worth: procWorth(build, proc, this.faction) }));
    const ammoCost = build.ammo.cost;
    this.clip = {
      rate: Math.max(0.01, build.fireRate),
      magazine: ammoCost > 1e-9 ? Math.max(1, build.magazineSize) / ammoCost : Infinity,
      wait: Math.max(0, build.spoolSeconds) + Math.max(0, build.reloadTime),
    };
  }

  /** The most stacks of a build-up source. In 40ths of the most the source reaches: a source a run of kills feeds can start at 0 (#357). */
  mostStacks(i: number): number {
    return this.buildUp[i].cap ?? this.buildUp[i].stacks;
  }

  /** Whether a build-up source or a reload buff has moved since the build was resolved, and to where. Asked every step and rarely true, so it allocates nothing. */
  stepsMoved(reloadedAgo: number): boolean {
    let moved = false;
    for (let i = 0; i < this.upStacks.length; i++) {
      const most = this.mostStacks(i);
      const step = most > 0 ? Math.round((this.upStacks[i] / most) * 40) : 0;
      if (step !== this.upSteps[i]) { this.upSteps[i] = step; moved = true; }
    }
    for (let i = 0; i < this.reloadSeconds.length; i++) {
      const up = reloadedAgo < this.reloadSeconds[i] ? 1 : 0;
      if (up !== this.reloadUp[i]) { this.reloadUp[i] = up; moved = true; }
    }
    return moved;
  }

  /** The build at the build-up arcanes' current stacks (cached per 1/40th of each cap) and the reload buffs that are up. */
  rebuild(): void {
    const reloadedAgo = this.t - this.trigger.reloadedAt;
    if (!this.stepsMoved(reloadedAgo)) return;
    const key = `${this.upSteps.join(',')}|${this.reloadUp.join('')}`;
    let next = this.builds.get(key);
    if (!next) {
      const resolveAt = this.options.buildUp?.resolveAt;
      if (!resolveAt) throw new Error('build-up arcanes without a resolver');
      next = resolveAt(Object.fromEntries(this.buildUp.map((source, i) => [source.name, (this.upSteps[i] / 40) * this.mostStacks(i)])),
        this.reloadSeconds.length ? reloadedAgo : undefined);
      this.builds.set(key, next);
    }
    this.build = next;
    this.derive();
  }

  heatRamp(t: number): number {
    if (this.heatChainStart !== null) {
      const index = Math.floor((t - this.heatChainStart) / this.rampStep) - 1;
      return index < 0 ? 0 : HEAT_RAMP_UP[Math.min(index, HEAT_RAMP_UP.length - 1)];
    }
    if (this.heatEndedAt !== null && this.heatStripAtEnd > 0) {
      const index = Math.floor((t - this.heatEndedAt) / this.decayStep);
      return index < 0 ? this.heatStripAtEnd : Math.min(this.heatStripAtEnd, HEAT_RAMP_DOWN[Math.min(index, HEAT_RAMP_DOWN.length - 1)]);
    }
    return 0;
  }

  stackCount(i: number, immune: boolean): number {
    return Math.min(i === I_COLD && (immune || this.boss) ? COLD_OVERGUARD_CAP : this.stackCaps[i], this.stackWindows[i].total);
  }

  /** The 10th Cold stack freezes the target; the stacks are spent and 3 come back afterwards. */
  updateFreeze(immune: boolean): void {
    const cold = this.stackWindows[I_COLD];
    if (this.frozenUntil !== null && this.t >= this.frozenUntil) {
      this.frozenUntil = null;
      cold.put(this.step, COLD_AFTER_FREEZE);
    }
    if (this.frozenUntil === null && !immune && !this.boss && cold.total >= COLD_FREEZE_STACKS) {
      this.frozenUntil = this.t + COLD_FREEZE_SECONDS * this.durationScale;
      cold.clear();
    }
  }

  armorNow(corrosive: number, strip: number): { armor: number; armorFactor: number } {
    if (!this.hasArmor) return { armor: 0, armorFactor: 1 };
    this.armorDebuffs.corrosiveStacks = corrosive;
    const armor = effectiveArmor(this.scaled.armor, this.armorDebuffs) * (1 - strip);
    return { armor, armorFactor: 1 - armorDamageReduction(armor) };
  }

  /** The target state at the start of this step. */
  stateNow(): StepState {
    const immune = this.overguard > 0;
    this.updateFreeze(immune);
    const frozen = this.frozenUntil !== null;
    const viral = Math.max(this.stackCount(I_VIRAL, immune), this.debuffs.viralStacks ?? 0);
    const corrosive = Math.max(this.stackCount(I_CORROSIVE, immune), this.debuffs.corrosiveStacks ?? 0);
    const magnetic = this.stackCount(I_MAGNETIC, immune);
    const cold = this.stackCount(I_COLD, immune);
    const puncture = this.stackCount(I_PUNCTURE, immune);
    const tau = this.stackCount(I_TAU, immune);
    const heatAlive = 1 - Math.exp(-this.heatWindow.total);
    const strip = heatAlive * this.heatRamp(this.t);
    const { armor, armorFactor } = this.armorNow(corrosive, strip);
    this.end = { viral, corrosive, heatStrip: strip, magnetic, cold: frozen ? COLD_FREEZE_STACKS : cold, puncture, armor };
    // Crit with Cold and Puncture, additive after mods; critical headshots double the multiplier.
    const critDamage = Math.max(0, this.build.critMultiplier + (frozen ? COLD_FROZEN_BONUS : coldCritBonus(cold)));
    const { averageCrit, critOnCrit, critChance } = profileCrit(this.build, this.hit, critDamage, punctureCritBonus(puncture));
    return {
      immune, frozen, viral, corrosive, tau, heatAlive, strip, armor, armorFactor,
      viralMultiplier: amplifier(viral), magneticMultiplier: amplifier(magnetic), averageCrit, critOnCrit, pCrit: Math.min(1, critChance),
    };
  }

  updateBeam(firingSeconds: number): void {
    const { rampStart } = this;
    if (rampStart === null) return;
    if (firingSeconds > 0) {
      this.idle = 0;
      this.ramp = Math.min(1, this.ramp + ((1 - rampStart) * firingSeconds) / BEAM_RAMP_TIME);
      return;
    }
    this.idle += this.dt;
    if (this.idle > BEAM_DECAY_DELAY) this.ramp = Math.max(rampStart, this.ramp - ((1 - rampStart) * this.dt) / BEAM_DECAY_TIME);
  }

  /** The trigger pulls of this step, with Peacemaker's ramp and the beam's. */
  fire(): number {
    const firingSeconds = this.trigger.firing(this.t, this.dt, this.clip);
    if (this.stretch.seconds === firingSeconds && this.stretch.clip === this.clip) this.stretch.steps++;
    else {
      this.stretch = { steps: 1, seconds: firingSeconds, clip: this.clip };
      this.fired.push(this.stretch);
    }
    let pulls = firingSeconds * this.build.fireRate;
    if (this.peacemaker) {
      pulls *= peacemakerRateShare(this.firedFor);
      this.firedFor += firingSeconds;
      this.ramp = peacemakerDamageShare(this.shots);
    }
    this.shots += pulls;
    this.updateBeam(firingSeconds);
    return pulls;
  }

  directHit(state: StepState): DirectHit {
    let toHealth = 0;
    let toxinHealth = 0;
    let toShield = 0;
    let toOverguard = 0;
    for (let i = 0; i < this.types.length; i++) {
      const healthHit = Math.max(this.landed[i] * this.healthMod[i] * state.armorFactor * state.viralMultiplier, this.hasArmor ? 1 : 0);
      if (this.bypass[i]) toxinHealth += healthHit;
      else {
        toHealth += healthHit;
        if (this.hasShieldPool) toShield += this.landed[i] * this.healthMod[i] * state.magneticMultiplier * this.shieldShare[i];
      }
      toOverguard += this.landed[i] * this.overguardMod[i] * state.magneticMultiplier;
    }
    return { toHealth, toxinHealth, toShield, toOverguard };
  }

  resetProcs(): void {
    this.stackProcs.fill(0);
    if (this.buildUp.length) this.statusProcs.clear();
    this.tickWeight.fill(0);
    this.gasProcs = 0;
    this.heatProcs = 0;
    this.heatWeight = 0;
    this.toxinProcs = 0;
    this.impactProcs = 0;
    this.impactWeight = 0;
    this.blastWeight = 0;
    this.blastProcs = 0;
    this.procHealth = 0;
    this.procShield = 0;
  }

  /** Cascadia Empowered: flat damage of the proc's type, no crit, through resistances and armour. */
  procHit(state: StepState, type: DamageType, procs: number): void {
    if (!this.build.procDamage || procs <= 0 || state.immune) return;
    const amount = this.build.procDamage * procs * this.faction * this.modOf(type);
    this.procHealth += amount * state.armorFactor * state.viralMultiplier;
    if (this.hasShieldPool && !(type === 'toxin' && this.toxinBypass)) this.procShield += amount * state.magneticMultiplier * shieldTakes(this.scaled.enemy, type);
  }

  /** Procs of a status: under Overguard only Magnetic and Cold land; no Cold while frozen. */
  addProcs(state: StepState, target: ProcTarget, procs: number, crit: number): void {
    if (target.stack === I_COLD && state.frozen) return;
    if (state.immune && target.stack !== I_MAGNETIC && target.stack !== I_COLD) return;
    if (this.buildUp.length) this.statusProcs.set(target.type, (this.statusProcs.get(target.type) ?? 0) + procs);
    if (target.stack >= 0) this.stackProcs[target.stack] += procs;
    if (target.tick >= 0) this.tickWeight[target.tick] += procs * crit;
    if (target.tick === T_GAS) this.gasProcs += procs;
    if (target.heat) { this.heatProcs += procs; this.heatWeight += procs * crit; }
    if (target.type === 'toxin') this.toxinProcs += procs;
    if (target.type === 'impact') { this.impactProcs += procs; this.impactWeight += procs * crit; }
    if (target.blast) { this.blastWeight += procs * crit; this.blastProcs += procs; }
  }

  /** A status proc and its Cascadia damage. */
  addProcHit(state: StepState, type: DamageType, procs: number, crit: number): void {
    this.addProcs(state, procTargets(type), procs, crit);
    this.procHit(state, type, procs);
  }

  /** Secondary Encumber: at most one extra random status per pull; Melee Scourge's per hit (dot.ts arcaneProcRates). */
  encumberProcs(state: StepState, pulls: number, statusChance: number): void {
    const perPull = this.encumber > 0 && statusChance > 0 ? 1 - Math.pow(1 - this.encumber * Math.min(1, statusChance), Math.max(1, this.build.multishot)) : 0;
    const random = perPull + this.build.scourgeProcs;
    if (random > 0) {
      const procs = (pulls * random) / ENCUMBER_TYPES.length;
      for (const type of ENCUMBER_TYPES) this.addProcHit(state, type, procs, state.averageCrit * this.ramp);
    }
  }

  /** Debilitate: the share of combined procs landing on 10+ stacks adds one of its base statuses. */
  debilitateProcs(state: StepState, pellets: number, statusChance: number): void {
    if (!this.combined.length) return;
    this.combinedProcs.fill(0);
    if (state.immune) return;
    this.combined.forEach((type, c) => {
      const i = this.types.indexOf(type);
      this.combinedProcs[c] = (i >= 0 ? pellets * statusChance * this.shares[i] : 0)
        + (this.build.forcedProcs).filter((proc) => proc.type === type).reduce((sum, proc) => sum + pellets * proc.chance * (proc.requiresCrit ? state.pCrit : 1), 0);
      const extra = (this.combinedProcs[c] * this.debilitate * atLeastTen(this.combinedWindows[c].total)) / 2;
      if (extra <= 0) return;
      for (const part of lookup(COMBINED_PARTS, type) ?? []) this.addProcHit(state, part, extra, state.averageCrit * this.ramp);
    });
  }

  /**
   * Secondary Cryogenic: every Puncture proc that landed adds Cold stacks. Archon Continuity /
   * Vitality (dot.ts arcaneProcRates): Corrosive per Toxin proc, a second Heat per Heat proc.
   */
  arcaneProcs(state: StepState): void {
    if (this.cryogenic > 0 && this.stackProcs[I_PUNCTURE] > 0) this.addProcs(state, procTargets('cold'), this.stackProcs[I_PUNCTURE] * this.cryogenic, 0);
    if (this.build.archonContinuity && this.toxinProcs > 0) this.addProcHit(state, 'corrosive', this.toxinProcs, 0);
    if (this.build.archonVitality && this.heatProcs > 0) {
      const procs = this.heatProcs;
      this.addProcHit(state, 'heat', procs, this.heatWeight / procs);
    }
  }

  /** Internal Bleeding / Hemorrhage / Magnetic Welt (dot.ts arcaneProcRates): one roll per hit with an Impact proc, with that hit's crit. */
  impactArcaneProcs(state: StepState, ownImpactProcs: number, statusChance: number): void {
    const impactAdds = Object.entries(this.build.impactProcs) as [DamageType, number][];
    if (this.impactProcs > 0 && impactAdds.length) {
      const forcedImpact = this.forced.filter((proc) => proc.type === 'impact').map((proc) => proc.chance * (proc.requiresCrit ? state.pCrit : 1));
      const hits = ownImpactProcs * impactHitRatio(statusChance, lookup(this.shares, this.types.indexOf('impact')) ?? 0, forcedImpact) + (this.impactProcs - ownImpactProcs);
      for (const [type, chance] of impactAdds) {
        this.addProcs(state, procTargets(type), hits * chance, this.impactWeight / this.impactProcs);
        this.procHit(state, type, hits * chance);
      }
    }
  }

  /** The procs of this step's pulls. A proc's ticks scale with its hit's damage, so a ramping beam's early procs are weaker. */
  rollProcs(state: StepState, pulls: number): void {
    const pellets = pulls * this.build.multishot;
    const statusChance = this.build.statusChance * (1 + tauStatusBonus(state.tau));
    for (let i = 0; i < this.types.length; i++) {
      this.addProcs(state, this.typeTargets[i], pellets * statusChance * this.shares[i], state.averageCrit * this.ramp);
      this.procHit(state, this.types[i], pellets * statusChance * this.shares[i]);
    }
    for (const proc of this.build.forcedProcs) this.procHit(state, proc.type, pellets * proc.chance * (proc.requiresCrit ? state.pCrit : 1));
    for (const proc of this.forced) {
      this.addProcs(state, proc, pellets * proc.chance * (proc.requiresCrit ? state.pCrit : 1), (proc.requiresCrit ? state.critOnCrit : state.averageCrit) * this.ramp * proc.worth);
    }
    // The weapon's own Impact procs so far; what the arcanes add below counts as hits of its own.
    const ownImpactProcs = this.impactProcs;
    this.encumberProcs(state, pulls, statusChance);
    this.debilitateProcs(state, pellets, statusChance);
    this.arcaneProcs(state);
    this.impactArcaneProcs(state, ownImpactProcs, statusChance);
  }

  /** A ticking type's damage due this step. Past 10 Gas stacks the oldest are replaced: only 10 of them keep ticking; their merged tick adds its +1 while any stack is up. */
  tickRate(i: number, gasStacks: number): number {
    const rate = this.tickLines[i].due(this.step);
    if (i !== T_GAS) return rate;
    return rate * Math.min(1, GAS_CAP / Math.max(gasStacks, 1e-12)) + (1 - Math.exp(-gasStacks)) * this.gasOne * this.dt;
  }

  /** Heat: alive chains tick from a second after they began; stacks blend from the window's procs (no refresh) to the whole chain (refreshing). */
  heatDot(state: StepState, dot: DotHit): void {
    if (this.heatChainStart === null || this.t - this.heatChainStart < HEAT_FIRST_TICK) return;
    const stacked = this.heatSeedWindow.total + state.heatAlive * Math.max(0, this.heatAccumulated - this.heatSeedWindow.total);
    const rate = (stacked + state.heatAlive * this.heatOne) * this.dt;
    const toH = rate * this.heatMod * state.armorFactor * state.viralMultiplier;
    dot.dealt[HEAT_SOURCE] = toH;
    dot.health += toH;
    dot.shield += rate * this.heatMod * state.magneticMultiplier * shieldTakes(this.scaled.enemy, 'heat');
  }

  /** Blast: lands a fixed delay after its proc. */
  blastDot(state: StepState, dot: DotHit): void {
    const blastDue = this.blastLine.due(this.step);
    if (blastDue > 0) {
      const toH = blastDue * this.blastMod * state.armorFactor * state.viralMultiplier;
      dot.dealt[BLAST_SOURCE] = toH;
      dot.health += toH;
      dot.shield += blastDue * this.blastMod * state.magneticMultiplier * shieldTakes(this.scaled.enemy, 'blast');
    }
  }

  /** Damage over time this step, through the current target state (per second x dt). */
  dotHit(state: StepState): DotHit {
    const dot: DotHit = { health: 0, shield: 0, toxin: 0, dealt: this.dotDealt };
    dot.dealt.fill(0);
    const gasStacks = this.gasWindow.total;
    for (let i = 0; i < TICKING.length; i++) {
      const rate = this.tickRate(i, gasStacks);
      if (rate <= 0) continue;
      const toH = rate * this.tickHealthMod[i] * (this.tickTrue[i] ? 1 : state.armorFactor) * state.viralMultiplier;
      dot.dealt[i] = toH;
      if (i === T_TOXIN && this.toxinBypass) dot.toxin += toH;
      else {
        dot.health += toH;
        dot.shield += rate * this.tickHealthMod[i] * state.magneticMultiplier * this.tickShieldShare[i];
      }
    }
    this.heatDot(state, dot);
    this.blastDot(state, dot);
    return dot;
  }

  /** Overguard takes the direct hits first; the share of the step left over. */
  hitOverguard(dealt: number): number {
    if (this.overguard > 0) {
      const spent = dealt >= this.overguard && dealt > 0 ? this.overguard / dealt : 1;
      this.overguard = spent < 1 ? 0 : this.overguard - dealt;
      this.bySource[DIRECT_SOURCE] += dealt * spent;
      return spent < 1 ? 1 - spent : 0;
    }
    return 1;
  }

  /** Shields next; Toxin reaches health for exactly the share of the step spent on shields. The share left over. */
  hitShield(d: StepDamage, fraction: number): number {
    const dealt = (d.shot.toShield * d.volley + d.dot.shield + this.procShield) * fraction;
    const spent = dealt >= this.shield && dealt > 0 ? fraction * (this.shield / dealt) : fraction;
    this.health -= (d.shot.toxinHealth * d.volley + d.dot.toxin) * spent;
    this.bySource[DIRECT_SOURCE] += d.shot.toxinHealth * d.volley * spent;
    this.bySource[T_TOXIN] += d.dot.toxin * spent;
    this.spread.electricity += d.dot.dealt[T_ELECTRICITY] * spent;
    this.spread.gas += d.dot.dealt[T_GAS] * spent;
    this.shield = spent < fraction ? 0 : this.shield - dealt;
    return fraction - spent;
  }

  hitHealth(d: StepDamage, fraction: number): void {
    const direct = ((d.shot.toHealth + d.shot.toxinHealth) * d.volley + this.procHealth) * fraction;
    const dot = (d.dot.health + d.dot.toxin) * fraction;
    this.bySource[DIRECT_SOURCE] += direct;
    for (let i = 0; i < d.dot.dealt.length; i++) this.bySource[i] += d.dot.dealt[i] * fraction;
    this.spread.electricity += d.dot.dealt[T_ELECTRICITY] * fraction;
    this.spread.gas += d.dot.dealt[T_GAS] * fraction;
    const dealt = direct + dot;
    if (dealt >= this.health && dealt > 0) {
      this.killedAt = this.t + this.dt * (1 - fraction) + this.dt * fraction * (this.health / dealt);
      this.health = 0;
    } else {
      this.health -= dealt;
    }
  }

  /**
   * Magnetic: a pool that broke this step deals 3% of its maximum per stack as Electricity over 6 s,
   * through the target's state at each tick like any other Electricity proc. The hits that broke
   * the pool count their own Magnetic procs too (a step can be seconds long).
   */
  magneticBreak(overguardBefore: number, shieldBefore: number): void {
    const broken = (overguardBefore > 0 && this.overguard <= 0 ? this.scaled.overguard : 0) + (shieldBefore > 0 && this.shield <= 0 ? this.scaled.shield : 0);
    const magneticAtBreak = Math.min(this.stackCaps[I_MAGNETIC], this.stackWindows[I_MAGNETIC].total + this.stackProcs[I_MAGNETIC]);
    this.breakRate = broken > 0 && magneticAtBreak > 0 ? (MAGNETIC_BREAK_SHARE * magneticAtBreak * broken) / this.ticks : 0;
  }

  /** Overguard, then shields, then health (Toxin skips shields). */
  applyDamage(d: StepDamage): void {
    const overguardBefore = this.overguard;
    const shieldBefore = this.shield;
    let fraction = this.hitOverguard(d.shot.toOverguard * d.volley);
    if (fraction > 0 && this.shield > 0) fraction = this.hitShield(d, fraction);
    if (fraction > 0) this.hitHealth(d, fraction);
    if (this.health <= 0 && this.killedAt === null) this.killedAt = this.t + this.dt;
    this.magneticBreak(overguardBefore, shieldBefore);
  }

  /**
   * The killing step's Blast procs, which `advance` never sees, and the procs of one whole pull of it. Each kill is a whole
   * projectile in game: a killing blow with at least one Blast proc sets off the full explosion (wiki, Blast Damage), but a
   * fractional last shot carries only a fraction of the procs, and after a reload nothing else is pending (#244).
   */
  markKillBlast(pulls: number): void {
    const weight = this.blastWeight * this.blastSeed;
    // All of the killing step's procs are pending: at the kill the pending stacks burst at 300% each, so splitting a share off to `blastBurst` only double counted it when the whole-pull floor of `pendingBlast` applies (#249).
    this.killStepBlast = weight;
    this.killPullBlast = pulls > 0 ? weight / pulls : 0;
  }

  /** Blast damage (30% seed units) pending at the kill: the stacks up, plus the killing step's, at least one whole pull's. */
  pendingBlast(): number {
    return Math.max(this.blastFresh.total + this.killStepBlast, this.killPullBlast);
  }

  /**
   * Each step's procs go to the 300% burst or stay pending. The procs of a fuse window are random, so the share that
   * reaches 10 stacks is the Poisson chance of 10 or more at the window's count (atLeastTen, as the steady estimate's
   * blastPendingOf): continuous in the fire rate, where a hard test on the mean (10 or not) jumped (#245).
   */
  advanceBlast(): void {
    const weight = this.blastWeight * this.blastSeed;
    this.blastLine.put(this.step, weight);
    this.blastStacks.put(this.step, this.blastProcs);
    const burst = atLeastTen(this.blastStacks.total);
    this.blastBurst += burst * weight * this.blastMod * 10 * this.blastFactor;
    this.blastFresh.put(this.step, (1 - burst) * weight);
  }

  advanceHeatChain(): void {
    if (this.heatWindow.total > 1e-9) {
      if (this.heatChainStart === null) {
        this.heatChainStart = this.t + this.dt;
        this.heatEndedAt = null;
      }
      this.heatAccumulated += this.heatWeight * this.heatSeed;
    } else if (this.heatChainStart !== null) {
      this.heatStripAtEnd = this.heatRamp(this.t);
      this.heatChainStart = null;
      this.heatEndedAt = this.t + this.dt;
      this.heatAccumulated = 0;
    }
  }

  /** A build-up arcane's triggers this step; one stack per hit however many pellets proc (wiki: Cascadia Flare). */
  triggersOf(source: BuildUpSource, pulls: number, pCrit: number): number {
    if (source.trigger === 'crit') return pulls * this.build.multishot * pCrit;
    if (source.trigger === 'hit') return pulls * this.build.multishot;
    if (source.trigger !== 'kill' && pulls > 0) {
      const { status } = source.trigger;
      const procs = status === 'any' ? [...this.statusProcs.values()].reduce((sum, value) => sum + value, 0) : this.statusProcs.get(status) ?? 0;
      return pulls * (1 - Math.exp(-procs / pulls));
    }
    return 0;
  }

  /** Build-up arcanes: this step's triggers, then the stacks the next step fights with. */
  advanceBuildUp(pulls: number, pCrit: number, next: number): void {
    this.buildUp.forEach((source, i) => {
      // On kill: no kills while this target lives, so a stack drops each time the timer runs out.
      if (source.trigger === 'kill') {
        this.upStacks[i] = Math.max(0, source.stacks - Math.floor((this.t + this.dt) / source.seconds));
        return;
      }
      const triggers = this.triggersOf(source, pulls, pCrit) * source.chance;
      this.upWindows[i].put(next, triggers);
      // The chain ends when a whole timer passes without a trigger: every stack is lost.
      this.upGained[i] = this.upWindows[i].total > 1e-9 ? this.upGained[i] + triggers : 0;
      this.upStacks[i] = (1 - Math.exp(-this.upWindows[i].total)) * Math.min(source.stacks, Math.max(1, this.upGained[i]));
    });
  }

  /** Status timers into the next step. */
  advance(pulls: number, pCrit: number): void {
    const next = this.step + 1;
    for (let i = 0; i < this.stackWindows.length; i++) this.stackWindows[i].put(next, this.stackProcs[i]);
    // Each proc carries its own hit's crit multiplier into its ticks.
    for (let i = 0; i < this.tickLines.length; i++) this.tickLines[i].put(next, this.tickWeight[i] * this.tickSeeds[i] + (i === T_ELECTRICITY ? this.breakRate : 0));
    this.gasWindow.put(next, this.gasProcs);
    this.advanceBlast();
    this.heatWindow.put(next, this.heatProcs);
    this.combinedWindows.forEach((window, c) => { window.put(next, this.combinedProcs[c]); });
    this.heatSeedWindow.put(next, this.heatWeight * this.heatSeed);
    this.advanceHeatChain();
    if (this.buildUp.length) this.advanceBuildUp(pulls, pCrit, next);
  }

  /** The next step's build: build-up stacks and reload buffs as they are at its start. */
  rebuildForNext(): void {
    if (!this.buildUp.length && !this.reloadSeconds.length) return;
    this.t += this.dt;
    this.rebuild();
    this.t -= this.dt;
  }

  run(): SimulationResult {
    while (this.t < this.maxSeconds) {
      const state = this.stateNow();
      this.blastFactor = state.armorFactor * state.viralMultiplier;
      const pulls = this.fire();
      const shot = this.directHit(state);
      const volley = pulls * this.build.multishot * state.averageCrit * this.faction * this.ramp;
      this.resetProcs();
      if (pulls > 0) this.rollProcs(state, pulls);
      else this.combinedProcs.fill(0);
      this.applyDamage({ shot, volley, dot: this.dotHit(state) });
      if (this.step % this.sampleEvery === 0 || this.killedAt !== null) {
        const { viral, corrosive, strip, armor } = state;
        this.timeline.push({ t: this.t, overguard: this.overguard, shield: this.shield, health: Math.max(0, this.health), viral, corrosive, heatStrip: strip, armor });
      }
      if (this.killedAt !== null) {
        this.markKillBlast(pulls);
        this.recordTrace(this.killedAt);
        break;
      }
      this.advance(pulls, state.pCrit);
      if (this.step % this.traceEvery === 0) this.recordTrace(this.t + this.dt);
      this.rebuildForNext();
      this.t += this.dt;
      this.step++;
    }
    return this.result();
  }

  /**
   * The target's state with every status at the most stacks a fight of at most `seconds` can reach, and the procs one
   * pull causes at that state (left in this step's counters, as `rollProcs` leaves them). A window holds the procs of
   * that many steps in a row: the most pulls fit when the magazine is full at its start. One step on top, for rounding.
   */
  topState(seconds: number): { top: StepState; magnetic: boolean; heat: boolean; gas: boolean } {
    const { build } = this;
    const fresh = { ...build, startPhase: 0 };
    const pullsIn = (steps: number): number => pullsBy(fresh, Math.min(steps * this.dt, seconds) + this.dt);
    const most = (i: number, perPull: number): number => Math.min(this.stackCaps[i], perPull * pullsIn(this.stackWindows[i].length));
    // Full beam, and every proc of a combined status on 10 stacks or more (Debilitate).
    this.ramp = 1;
    for (const window of this.combinedWindows) window.total = 1000;
    const roll = (state: StepState): void => { this.resetProcs(); this.rollProcs(state, 1); };
    const plain: StepState = {
      immune: false, frozen: false, viral: 0, corrosive: 0, tau: this.stackCaps[I_TAU], heatAlive: 1, strip: 0, armor: 0, armorFactor: 1,
      viralMultiplier: 1, magneticMultiplier: 1, averageCrit: 1, critOnCrit: 1, pCrit: 1,
    };
    // Tau raises the status chance and a crit can force a proc: first the Tau stacks at the most Tau there is, then every proc at those.
    roll(plain);
    const tau = most(I_TAU, this.stackProcs[I_TAU]);
    roll({ ...plain, tau });
    const procs = Float64Array.from(this.stackProcs);
    const heat = this.heatProcs > 0;
    const gas = this.gasProcs > 0;
    const viral = Math.max(most(I_VIRAL, procs[I_VIRAL]), this.debuffs.viralStacks ?? 0);
    const corrosive = Math.max(most(I_CORROSIVE, procs[I_CORROSIVE]), this.debuffs.corrosiveStacks ?? 0);
    const cold = most(I_COLD, procs[I_COLD]);
    const freezes = !this.boss && cold >= COLD_FREEZE_STACKS - 1e-6;
    const coldBonus = freezes ? Math.max(COLD_FROZEN_BONUS, coldCritBonus(cold)) : coldCritBonus(cold);
    const strip = Math.max(...HEAT_RAMP_UP) * (1 - Math.exp(-this.heatProcs * pullsIn(this.heatWindow.length)));
    const { armor, armorFactor } = this.armorNow(corrosive, strip);
    const { averageCrit, critOnCrit, critChance } = profileCrit(build, this.hit, Math.max(0, build.critMultiplier + coldBonus), punctureCritBonus(most(I_PUNCTURE, procs[I_PUNCTURE])));
    const top: StepState = {
      immune: false, frozen: false, viral, corrosive, tau, heatAlive: 1, strip, armor, armorFactor,
      viralMultiplier: amplifier(viral), magneticMultiplier: amplifier(most(I_MAGNETIC, procs[I_MAGNETIC])), averageCrit, critOnCrit, pCrit: Math.min(1, critChance),
    };
    roll(top);
    return { top, magnetic: procs[I_MAGNETIC] > 0, heat, gas };
  }

  /**
   * The most one trigger pull can deal in a fight of at most `seconds`, for run-bound.ts: this class's own step, priced
   * with every status at the most stacks it can reach (docs/formulas.md section 14, "A simulated run that cannot be
   * fast enough"). For a simulation that is never stepped and whose build does not change in the fight: the caller
   * answers for build-up arcanes and reload buffs. Null where more of a status could deal less (a crit below 1x, a
   * bonus for not critting) or the pulls are not the trigger's (Peacemaker).
   */
  ceiling(seconds: number): PullCeiling | null {
    const { build, scaled } = this;
    if (this.peacemaker || this.buildUp.length || build.critMultiplier < 1 || build.nonCritBonus !== 0) return null;
    const { top, magnetic, heat, gas } = this.topState(seconds);
    const shot = this.directHit(top);
    const volley = build.multishot * top.averageCrit * this.faction;
    const onHealth = top.armorFactor * top.viralMultiplier;
    // A tick lands through the state of its own step: on health through armour (True damage aside) and Viral, on shields through Magnetic.
    const tickHealth = (i: number): number => this.tickHealthMod[i] * (this.tickTrue[i] ? 1 : top.armorFactor) * top.viralMultiplier;
    const tickShield = (i: number): number => this.tickHealthMod[i] * top.magneticMultiplier * this.tickShieldShare[i];
    const parts = TICKING.map((_type, i) => {
      const all = this.tickWeight[i] * this.tickSeeds[i] * this.ticks;
      return { health: all * tickHealth(i), shield: i === T_TOXIN && this.toxinBypass ? 0 : all * tickShield(i) };
    });
    const heatShield = this.heatMod * top.magneticMultiplier * shieldTakes(scaled.enemy, 'heat');
    const blast = this.blastWeight * this.blastSeed * this.blastMod;
    parts.push({ health: blast * onHealth, shield: blast * top.magneticMultiplier * shieldTakes(scaled.enemy, 'blast') });
    const heatSeeds = this.heatWeight * this.heatSeed;
    // The merged ticks add their +1 once while any stack is up, whoever fired.
    const gasOne = gas ? this.gasOne : 0;
    const heatOne = heat ? this.heatOne : 0;
    // Magnetic at the break: at most its cap, of both pools; the Overguard's lands on the shields or the health.
    const broken = magnetic ? MAGNETIC_BREAK_SHARE * this.stackCaps[I_MAGNETIC] : 0;
    return {
      pools: { overguard: scaled.overguard, shield: scaled.shield, health: scaled.health },
      direct: {
        overguard: shot.toOverguard * volley,
        shield: shot.toShield * volley + this.procShield,
        health: (shot.toHealth + shot.toxinHealth) * volley + this.procHealth,
        bypass: shot.toxinHealth * volley,
      },
      dot: { shield: parts.reduce((sum, part) => sum + part.shield, 0), health: parts.reduce((sum, part) => sum + part.health, 0) },
      heatPerSecond: { shield: heatSeeds * heatShield, health: heatSeeds * this.heatMod * onHealth },
      heatSeconds: 0,
      stepped: {
        parts,
        free: { shield: broken * scaled.overguard * tickShield(T_ELECTRICITY), health: broken * (scaled.overguard + scaled.shield) * tickHealth(T_ELECTRICITY) },
        perSecond: { shield: heatOne * heatShield + gasOne * tickShield(T_GAS), health: heatOne * this.heatMod * onHealth + gasOne * tickHealth(T_GAS) },
        bypass: this.toxinBypass && this.tickWeight[T_TOXIN] > 0,
      },
    };
  }

  /** One point of the room's trace: the pools left at `t` and what the fight has spread by then (the Blast as it would burst now). */
  recordTrace(t: number): void {
    if (!this.trace) return;
    const left = this.overguard + this.shield + Math.max(0, this.health);
    const blast = this.blastBurst + this.pendingBlast() * this.blastMod * 10 * this.blastFactor;
    this.trace.push({ t, left, electricity: this.spread.electricity, gas: this.spread.gas, blast });
  }

  result(): SimulationResult {
    const { bySource, killedAt } = this;
    const damageBySource: Record<string, number> = { direct: bySource[DIRECT_SOURCE] };
    TICKING.forEach((type, i) => { if (bySource[i] > 0) damageBySource[type] = bySource[i]; });
    if (bySource[HEAT_SOURCE] > 0) damageBySource.heat = bySource[HEAT_SOURCE];
    if (bySource[BLAST_SOURCE] > 0) damageBySource.blast = bySource[BLAST_SOURCE];
    const arcaneStacks = this.buildUp.length ? Object.fromEntries(this.buildUp.map((source, i) => [source.name, Math.round(this.upStacks[i] * 100) / 100])) : undefined;
    const spreadDamage = this.spread.electricity + this.spread.gas
      + (killedAt === null ? 0 : this.blastBurst + this.pendingBlast() * this.blastMod * 10 * this.blastFactor);
    return {
      timeToKill: killedAt, shots: this.shots, damageBySource, atEnd: this.end, timeline: this.timeline, step: this.dt, arcaneStacks,
      trigger: this.trigger.after(this.t + this.dt), spreadDamage,
      ...(this.trace ? { trace: this.trace } : {}),
    };
  }
}

export function simulateKill(snapshot: Snapshot, initial: ResolvedBuild, scaled: ScaledEnemy, options: SimulationOptions): SimulationResult {
  return new KillSimulation(snapshot, initial, scaled, options).run();
}

/**
 * The fights of one run, each stepped once. A fight reads its trigger only through the seconds each step fires (and
 * through on-reload buffs). So a later kill with the stacks of an earlier one, whose trigger fires the same seconds in every
 * step, is the earlier fight to the bit, and only its trigger has to be worked out: mid-magazine, or where a weapon never waits.
 */
export class RunFights {
  readonly #snapshot: Snapshot;
  readonly #build: ResolvedBuild;
  readonly #scaled: ScaledEnemy;
  readonly #known: { stacks: string; fired: Stretch[]; end: number; result: SimulationResult }[] = [];

  constructor(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy) {
    this.#snapshot = snapshot;
    this.#build = build;
    this.#scaled = scaled;
  }

  /** The next kill's fight. Between the calls of one run only the trigger and the stacks of `options` may change. */
  next(options: SimulationOptions): SimulationResult {
    const stacks = options.buildUp?.sources.map((source) => source.stacks).join() ?? '';
    for (const { stacks: at, fired, end, result } of this.#known) {
      const trigger = at === stacks && options.trigger ? replayed(fired, result.step, options.trigger) : null;
      if (trigger) return { ...result, trigger: trigger.after(end) };
    }
    const fight = new KillSimulation(this.#snapshot, this.#build, this.#scaled, options);
    const result = fight.run();
    if (!fight.reloadSeconds.length) this.#known.push({ stacks, fired: fight.fired, end: fight.t + fight.dt, result });
    return result;
  }
}

/** The trigger that starts as `from`, after a fight that `fired` in steps of `dt`; null when a step then fires other seconds. */
function replayed(fired: Stretch[], dt: number, from: TriggerState): Trigger | null {
  const trigger = new Trigger(from);
  trigger.load(fired[0].clip);
  let t = 0;
  for (const { steps, seconds, clip } of fired) {
    for (let i = 0; i < steps; i++) {
      if (trigger.firing(t, dt, clip) !== seconds) return null;
      t += dt;
    }
  }
  return trigger;
}

/**
 * The most one trigger pull of `build` deals in a simulated fight of at most `seconds`, with the time step the simulation
 * takes with these options (KillSimulation.ceiling); null when nothing is proven. The options are a fight's; its `buildUp` is left out.
 */
export function simulationCeiling(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, options: SimulationOptions & { seconds: number }): { most: PullCeiling; step: number } | null {
  const probe = new KillSimulation(snapshot, build, scaled, { factionMultiplier: options.factionMultiplier, debuffs: options.debuffs, estimate: options.estimate, step: options.step, maxSeconds: options.maxSeconds });
  const most = probe.ceiling(options.seconds);
  return most && { most, step: probe.dt };
}
