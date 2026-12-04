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
 *       Puncture   +5% crit chance per stack to +25%, additive after mods, 10 s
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
 * one per timer. The build is resolved again whenever the stacks move (in 1/40ths of the cap).
 *
 * This is the single target's time to kill. What Electricity (Tesla Chain, 3 m), Gas (cloud, 3-6 m)
 * and Blast (AoE on death, 5 m) deal to other enemies is returned as `spreadDamage`, not applied.
 */
import { DAMAGE_TYPES, type DamageType, type Snapshot } from '../types.ts';
import type { ResolvedBuild } from './build.ts';
import { armorDamageReduction, type ScaledEnemy } from './enemy.ts';
import { atLeastTen, COMBINED_DURATION, COMBINED_PARTS, dotTicks, effectiveArmor, ENCUMBER_TYPES, GAS_CAP, healthModifier, impactHitRatio, MERGED_TICKS, shieldTakes, TICK_COEFFICIENT, TICK_DAMAGE_TYPE, type DotContext } from './dot.ts';
import { critAverages, hitProfile } from './hit.ts';
import type { BuildUpSource } from './arcanes.ts';
import { isPeacemaker, peacemakerDamageShare, peacemakerRateShare } from './exalted.ts';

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
const BEAM_START: Record<string, number> = { Phage: 0.7, Embolist: 0.3, Convectrix: 0.6, 'Convectrix Alt-Fire': 0.8 };
export function beamStart(build: Pick<ResolvedBuild, 'weapon' | 'mode'>): number | null {
  if (build.weapon.trigger !== 'Held') return null;
  const base = build.weapon.name.replace(/ (Prime|Prisma|Wraith|Vandal)$/, '');
  if (build.mode && /alt/i.test(build.mode.name) && BEAM_START[`${base} Alt-Fire`] !== undefined) return BEAM_START[`${base} Alt-Fire`];
  return BEAM_START[base] ?? 0.2;
}
const BLAST_DELAY = 1.5;

/** +100% at the first stack, +25% per further stack, to +325% (Viral and Magnetic). */
const amplifier = (stacks: number): number => (stacks <= 0 ? 1 : 1 + Math.min(3.25, 1 + 0.25 * (stacks - 1)));
const coldCritBonus = (stacks: number): number => (stacks <= 0 ? 0 : Math.min(0.5, 0.1 + 0.05 * (stacks - 1)));
const punctureCritBonus = (stacks: number): number => Math.min(0.25, 0.05 * Math.max(0, stacks));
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
  /** Arcanes whose stacks move during the fight, and the build at given stacks of them. */
  buildUp?: { sources: BuildUpSource[]; resolveAt: (stacks: Record<string, number>) => ResolvedBuild };
  /** The trigger as the last kill left it (SimulationResult.trigger): the next target is shot at once, mid-magazine or mid-reload. */
  trigger?: TriggerState;
}

/** Pulls left in the magazine and seconds still to wait (spool-up, reload) before the next one. */
export interface TriggerState { ammoLeft: number; waitLeft: number }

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
}

/** Discrete ticks: an amount put at a step comes due again at every tick offset after it. */
class TickLine {
  private readonly slots: Float64Array;
  private readonly offsets: number[];
  constructor(offsets: number[]) {
    this.offsets = offsets;
    this.slots = new Float64Array(Math.max(...offsets) + 1);
  }
  put(step: number, amount: number): void {
    this.slots[step % this.slots.length] = amount;
  }
  due(step: number): number {
    let sum = 0;
    for (const offset of this.offsets) if (step >= offset) sum += this.slots[(step - offset) % this.slots.length];
    return sum;
  }
}

/** Where a damage type's procs go: its stacking status, its ticks, Heat, Blast. */
interface ProcTarget { type: string; stack: number; tick: number; heat: boolean; blast: boolean }

/** A sliding window of per-step amounts with a running total, so each step costs O(1). */
class Window {
  private readonly slots: Float64Array;
  total = 0;
  constructor(length: number) {
    this.slots = new Float64Array(Math.max(1, length));
  }
  /** Puts `amount` in the step's slot, dropping what fell out of the window. */
  put(step: number, amount: number): void {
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
}

export function simulateKill(snapshot: Snapshot, initial: ResolvedBuild, scaled: ScaledEnemy, options: SimulationOptions): SimulationResult {
  // Changes when build-up arcanes gain or lose stacks; fight-long settings (status duration,
  // Corrosive cap, Debilitate, Encumber, Cryogenic, Overguard, beam ramp) are read from `initial`.
  let build = initial;
  const estimate = options.estimate && Number.isFinite(options.estimate) ? options.estimate : 30;
  // Statuses only shorten a fight, but the steady-state guess can be off early on: allow four
  // times the estimate (at least 10 minutes, at most two hours) before calling it unkillable.
  const maxSeconds = options.maxSeconds ?? Math.min(7200, Math.max(600, estimate * 4));
  // About 20,000 steps per kill, never coarser than 10 ms nor finer than 1 ms. Coarser steps
  // moved kill times by up to 1.6% (Soma Prime vs Bombard: 0.6 s steps 126.37 s, 0.65 s 127.27 s,
  // 10 ms and finer 126.51 s); at 10 ms the error is under 0.05%.
  const dt = options.step ?? Math.min(0.01, Math.max(0.001, estimate / 20000));
  const durationScale = 1 + Math.max(-0.9, build.statusDurationBonus ?? 0);
  const slots = (seconds: number): number => Math.max(1, Math.round((seconds * durationScale) / dt));

  const healthClass = scaled.enemy.healthClass;
  const faction = options.factionMultiplier;
  const debuffs = options.debuffs;
  const hasArmor = scaled.pools.some((pool) => pool.category === 'armor') && scaled.armor > 0;
  const hasShieldPool = scaled.pools.some((pool) => pool.category === 'shield');
  const toxinBypass = Boolean(scaled.enemy.toxinBypassesShields);
  const modOf = (type: DamageType, against = healthClass): number => 1 + healthModifier(snapshot, type, against);

  // ---- what the build gives, as flat arrays; derive() redoes them when the build changes
  let hit = hitProfile(build, scaled.enemy.faction);
  let perProjectile = build.damage.perProjectile;
  let total = 1;
  let types: DamageType[] = [];
  let landed: number[] = [];
  let healthMod: number[] = [];
  let overguardMod: number[] = [];
  let shieldShare: number[] = [];
  let bypass: boolean[] = [];
  let shares: number[] = [];
  let statusDamage = 1;
  const elementBonus = (type: string): number =>
    type === 'gas' || type === 'blast' ? 0 : (build.elementBonuses as Record<string, number | undefined>)[type] ?? 0;
  // Attacker-side seed of one tick, before crit (wiki DoT formula, as in dot.ts): the hit's
  // modded base damage, whatever the type. Merged stacks (Heat, Gas) leave the +1 to the tick.
  const tickScale = (type: string, coefficient: number): number =>
    coefficient * (1 + elementBonus(type)) * statusDamage * (type === 'toxin' ? 1 + (build.toxinStatusDamageBonus ?? 0) : 1) * faction * hit.location;
  const tickSeed = (type: string, coefficient: number): number =>
    ((build.dotSeed ?? total) * faction + (MERGED_TICKS.has(type) ? 0 : 1)) * tickScale(type, coefficient);

  // Statuses by index: stacking ones, ticking ones, heat and blast.
  const STACK_TYPES = Object.keys(STACKING);
  const stackIndex = new Map(STACK_TYPES.map((type, i) => [type, i]));
  const stackWindows = STACK_TYPES.map((type) => new Window(slots(STACKING[type].duration)));
  // Emerald shards raise the Corrosion cap above 10.
  const stackCaps = STACK_TYPES.map((type) => STACKING[type].cap + (type === 'corrosive' ? build.corrosiveCapBonus ?? 0 : 0));
  const ticks = dotTicks(durationScale);
  const tickLines = TICKING.map((type) => new TickLine(Array.from({ length: ticks }, (_, k) => Math.round((FIRST_TICK[type] + k) / dt))));
  const tickIndex = new Map<string, number>(TICKING.map((type, i) => [type, i]));
  let tickSeeds: number[] = [];
  // Enemy-side multipliers of each ticking type: [health with armour, shield, is True damage].
  const tickHealthMod = TICKING.map((type) => (TICK_DAMAGE_TYPE[type] === 'true' ? 1 : modOf(TICK_DAMAGE_TYPE[type] ?? type)));
  // Shields that ignore some types or have damage reduction of their own (Treasurer).
  const tickShieldShare = TICKING.map((type) => shieldTakes(scaled.enemy, TICK_DAMAGE_TYPE[type] ?? type));
  const tickTrue = TICKING.map((type) => TICK_DAMAGE_TYPE[type] === 'true');
  const toxinTick = tickIndex.get('toxin')!;
  const gasTick = tickIndex.get('gas')!;
  // Gas stacks on the target, for the 10-stack cap and the merged tick's +1.
  const gasWindow = new Window(slots(DOT_DURATION));
  let gasOne = 0;
  let heatOne = 0;
  let heatSeed = 0;
  const heatMod = modOf('heat');
  let blastSeed = 0;
  const blastMod = modOf('blast');
  const blastLine = new Window(Math.round(BLAST_DELAY / dt));
  // Blast stacks on the target and their damage at 30%, emptied by a 10-stack burst; `blastBurst`
  // is what those bursts (300% per stack) dealt to the neighbours.
  const blastStacks = new Window(Math.round(BLAST_DELAY / dt));
  const blastFresh = new Window(Math.round(BLAST_DELAY / dt));
  let blastBurst = 0;
  const heatWindow = new Window(slots(HEAT_DURATION));
  // Primary Debilitate: procs of each combined status still on the target, as a stack count.
  const debilitate = Math.min(1, build.debilitateChance ?? 0);
  const combined = debilitate > 0 ? (Object.keys(COMBINED_PARTS) as DamageType[]) : [];
  const combinedWindows = combined.map((type) => new Window(slots(COMBINED_DURATION[type] ?? 6)));
  const combinedProcs = new Float64Array(combined.length);
  const encumber = Math.min(1, build.encumberChance ?? 0);
  const cryogenic = build.cryogenicStacks ?? 0;
  const heatSeedWindow = new Window(slots(HEAT_DURATION));

  // Which status (if any) a damage type's procs feed: [stack index, tick index].
  const procTargets = (type: string): ProcTarget => ({
    type,
    stack: stackIndex.get(type) ?? -1,
    tick: tickIndex.get(type) ?? -1,
    heat: type === 'heat',
    blast: type === 'blast',
  });
  let typeTargets: Array<ReturnType<typeof procTargets>> = [];
  let forced: Array<ReturnType<typeof procTargets> & { chance: number; requiresCrit?: boolean }> = [];

  const stackProcs = new Float64Array(STACK_TYPES.length);
  const tickWeight = new Float64Array(TICKING.length);
  const iViral = stackIndex.get('viral')!;
  const iCorrosive = stackIndex.get('corrosive')!;
  const iMagnetic = stackIndex.get('magnetic')!;
  const iCold = stackIndex.get('cold')!;
  const iPuncture = stackIndex.get('puncture')!;
  const iTau = stackIndex.get('tau')!;
  const iElectricity = tickIndex.get('electricity')!;
  const boss = scaled.enemy.boss === true;
  // Cold's freeze: until when the target is frozen (null: not frozen).
  let frozenUntil: number | null = null;
  // Electricity damage per tick from a Magnetic break proc, put on the next step's ticks.
  let breakRate = 0;

  let overguard = scaled.overguard;
  let shield = scaled.shield;
  let health = scaled.health;
  const bySource = new Float64Array(TICKING.length + 3); // ticking..., heat, blast, direct
  const timeline: SimulationSample[] = [];
  const sampleEvery = Math.max(1, Math.round(Math.min(maxSeconds, estimate * 1.5) / dt / 60));

  // Ammo Efficiency stretches a magazine; at cost 0 (Infinite Ammo) the weapon never reloads.
  let magazine = Infinity;
  const derive = (): void => {
    hit = hitProfile(build, scaled.enemy.faction);
    perProjectile = build.damage.perProjectile;
    total = build.damage.projectileTotal || 1;
    types = DAMAGE_TYPES.filter((type) => (perProjectile[type] ?? 0) > 0);
    landed = types.map((type) => (perProjectile[type] ?? 0) * hit.location);
    healthMod = types.map((type) => modOf(type));
    overguardMod = types.map((type) => modOf(type, 'Overguard') * (build.overguardDamageMultiplier ?? 1));
    bypass = types.map((type) => type === 'toxin' && toxinBypass);
    shieldShare = types.map((type) => shieldTakes(scaled.enemy, type));
    shares = types.map((type) => (perProjectile[type] ?? 0) / total);
    statusDamage = 1 + (build.statusDamageBonus ?? 0);
    tickSeeds = TICKING.map((type) => tickSeed(type, TICK_COEFFICIENT[type] ?? 0.5));
    gasOne = tickScale('gas', TICK_COEFFICIENT.gas ?? 0.5);
    heatOne = tickScale('heat', TICK_COEFFICIENT.heat ?? 0.5);
    heatSeed = tickSeed('heat', TICK_COEFFICIENT.heat ?? 0.5);
    blastSeed = (build.dotSeed ?? total) * faction * BLAST_COEFFICIENT * statusDamage * faction * hit.location;
    typeTargets = types.map(procTargets);
    forced = (build.forcedProcs ?? []).map((proc) => ({ ...procTargets(proc.type), chance: proc.chance, requiresCrit: proc.requiresCrit }));
    const ammoCost = build.ammo?.cost ?? 1;
    magazine = ammoCost > 1e-9 ? Math.max(1, build.magazineSize) / ammoCost : Infinity;
  };
  derive();
  // The trigger: a magazine at the fire rate, then spool-up (traits.ts: shots it costs at the
  // start of each magazine, counted as time without fire) and the reload. Pulls left in the
  // magazine and seconds left without fire carry across steps and build changes.
  // Build-up arcanes: each one's triggers in its last timer window, stacks gained since its chain
  // began (refresh-all, like Heat), and the stacks now. The build is cached per 1/40th of a cap.
  const buildUp = options.buildUp?.sources ?? [];
  const upWindows = buildUp.map((source) => new Window(Math.round(source.seconds / dt)));
  const upGained = new Float64Array(buildUp.length);
  const upStacks = buildUp.map((source) => (source.trigger === 'kill' ? source.stacks : 0));
  const statusProcs = new Map<string, number>();
  const builds = new Map<string, ResolvedBuild>();
  let buildKey = '';
  const rebuild = (): void => {
    const steps = upStacks.map((stacks, i) => Math.round((stacks / buildUp[i].stacks) * 40));
    const key = steps.join(',');
    if (key === buildKey) return;
    buildKey = key;
    let next = builds.get(key);
    if (!next) {
      next = options.buildUp!.resolveAt(Object.fromEntries(buildUp.map((source, i) => [source.name, (steps[i] / 40) * source.stacks])));
      builds.set(key, next);
    }
    build = next;
    derive();
  };
  if (buildUp.length) rebuild();

  let ammoLeft = magazine;
  let waitLeft = 0;
  if (options.trigger) {
    ammoLeft = Math.min(magazine, options.trigger.ammoLeft);
    waitLeft = options.trigger.waitLeft;
  }
  /** Seconds spent firing in the next `span` seconds. */
  const firing = (span: number): number => {
    let seconds = 0;
    while (span > 1e-12) {
      if (waitLeft > 0) {
        const wait = Math.min(waitLeft, span);
        waitLeft -= wait;
        span -= wait;
        if (waitLeft <= 1e-12) { waitLeft = 0; ammoLeft = magazine; }
        continue;
      }
      const rate = Math.max(0.01, build.fireRate);
      const fire = Math.min(span, ammoLeft / rate);
      seconds += fire;
      ammoLeft -= fire * rate;
      span -= fire;
      if (ammoLeft <= 1e-9) {
        waitLeft = Math.max(0, build.spoolSeconds ?? 0) + Math.max(0, build.reloadTime);
        ammoLeft = waitLeft > 0 ? 0 : magazine;
      }
    }
    return seconds;
  };

  // Heat chain: when it began, everything it accumulated, and the strip left when it ended.
  let heatChainStart: number | null = null;
  let heatEndedAt: number | null = null;
  let heatStripAtEnd = 0;
  let heatAccumulated = 0;
  const rampStep = 0.5 * durationScale;
  const decayStep = 1.5 * durationScale;
  const heatRamp = (t: number): number => {
    if (heatChainStart !== null) {
      const index = Math.floor((t - heatChainStart) / rampStep) - 1;
      return index < 0 ? 0 : HEAT_RAMP_UP[Math.min(index, HEAT_RAMP_UP.length - 1)];
    }
    if (heatEndedAt !== null && heatStripAtEnd > 0) {
      const index = Math.floor((t - heatEndedAt) / decayStep);
      return index < 0 ? heatStripAtEnd : Math.min(heatStripAtEnd, HEAT_RAMP_DOWN[Math.min(index, HEAT_RAMP_DOWN.length - 1)]);
    }
    return 0;
  };

  // Beam ramp: the share of full damage the beam is at, and how long it has been off target.
  const rampStart = beamStart(build);
  let ramp = rampStart ?? 1;
  let idle = 0;
  // Peacemaker: damage per burst and fire rate both ramp from the cast (exalted.ts).
  const peacemaker = isPeacemaker(build.weapon);
  let firedFor = 0;

  let t = 0;
  let step = 0;
  let shots = 0;
  let killedAt: number | null = null;
  let end = { viral: 0, corrosive: 0, heatStrip: 0, magnetic: 0, cold: 0, puncture: 0, armor: scaled.armor };

  while (t < maxSeconds) {
    // ---- target state at the start of this step
    const immune = overguard > 0;
    const stacks = (i: number): number => Math.min(i === iCold && (immune || boss) ? COLD_OVERGUARD_CAP : stackCaps[i], stackWindows[i].total);
    // The 10th Cold stack freezes the target; the stacks are spent and 3 come back afterwards.
    if (frozenUntil !== null && t >= frozenUntil) {
      frozenUntil = null;
      stackWindows[iCold].put(step, COLD_AFTER_FREEZE);
    }
    if (frozenUntil === null && !immune && !boss && stackWindows[iCold].total >= COLD_FREEZE_STACKS) {
      frozenUntil = t + COLD_FREEZE_SECONDS * durationScale;
      stackWindows[iCold].clear();
    }
    const frozen = frozenUntil !== null;
    const viral = Math.max(stacks(iViral), debuffs.viralStacks ?? 0);
    const corrosive = Math.max(stacks(iCorrosive), debuffs.corrosiveStacks ?? 0);
    const magnetic = stacks(iMagnetic);
    const cold = stacks(iCold);
    const puncture = stacks(iPuncture);
    const tau = stacks(iTau);
    const heatAlive = 1 - Math.exp(-heatWindow.total);
    const strip = heatAlive * heatRamp(t);
    const armor = hasArmor ? effectiveArmor(scaled.armor, { ...debuffs, corrosiveStacks: corrosive }) * (1 - strip) : 0;
    const armorFactor = hasArmor ? 1 - armorDamageReduction(armor) : 1;
    const viralMultiplier = amplifier(viral);
    const magneticMultiplier = amplifier(magnetic);
    end = { viral, corrosive, heatStrip: strip, magnetic, cold: frozen ? COLD_FREEZE_STACKS : cold, puncture, armor };

    // Crit with Cold and Puncture, additive after mods; critical headshots double the multiplier.
    const critChance = hit.critChance + punctureCritBonus(puncture);
    const critDamage = Math.max(0, build.critMultiplier + (frozen ? COLD_FROZEN_BONUS : coldCritBonus(cold)));
    const { averageCrit, critOnCrit } = critAverages(build, critChance, critDamage, hit.critHeadshot);
    const pCrit = Math.min(1, critChance);

    // ---- direct damage this step, per layer
    const firingSeconds = firing(dt);
    let pulls = firingSeconds * build.fireRate;
    if (peacemaker) {
      pulls *= peacemakerRateShare(firedFor);
      firedFor += firingSeconds;
      ramp = peacemakerDamageShare(shots);
    }
    shots += pulls;
    if (rampStart !== null) {
      if (firingSeconds > 0) {
        idle = 0;
        ramp = Math.min(1, ramp + ((1 - rampStart) * firingSeconds) / BEAM_RAMP_TIME);
      } else {
        idle += dt;
        if (idle > BEAM_DECAY_DELAY) ramp = Math.max(rampStart, ramp - ((1 - rampStart) * dt) / BEAM_DECAY_TIME);
      }
    }
    let toHealth = 0;
    let toxinHealth = 0;
    let toShield = 0;
    let toOverguard = 0;
    for (let i = 0; i < types.length; i++) {
      const healthHit = Math.max(landed[i] * healthMod[i] * armorFactor * viralMultiplier, hasArmor ? 1 : 0);
      if (bypass[i]) toxinHealth += healthHit;
      else {
        toHealth += healthHit;
        if (hasShieldPool) toShield += landed[i] * healthMod[i] * magneticMultiplier * shieldShare[i];
      }
      toOverguard += landed[i] * overguardMod[i] * magneticMultiplier;
    }
    const volley = pulls * build.multishot * averageCrit * faction * ramp;

    // ---- procs this step (under Overguard only Magnetic and Cold land; no Cold while frozen)
    stackProcs.fill(0);
    statusProcs.clear();
    tickWeight.fill(0);
    let gasProcs = 0;
    let heatProcs = 0;
    let heatWeight = 0;
    let toxinProcs = 0;
    let impactProcs = 0;
    let impactWeight = 0;
    let blastWeight = 0;
    let blastProcs = 0;
    // Cascadia Empowered: flat damage of the proc's type, no crit, through resistances and armour.
    let procHealth = 0;
    let procShield = 0;
    const procHit = (type: DamageType, procs: number): void => {
      if (!build.procDamage || procs <= 0 || immune) return;
      const amount = build.procDamage * procs * faction * modOf(type);
      procHealth += amount * armorFactor * viralMultiplier;
      if (hasShieldPool && !(type === 'toxin' && toxinBypass)) procShield += amount * magneticMultiplier * shieldTakes(scaled.enemy, type);
    };
    if (pulls > 0) {
      const pellets = pulls * build.multishot;
      const statusChance = build.statusChance * (1 + tauStatusBonus(tau));
      const add = (target: ProcTarget, procs: number, crit: number): void => {
        if (target.stack === iCold && frozen) return;
        if (immune && target.stack !== iMagnetic && target.stack !== iCold) return;
        if (buildUp.length) statusProcs.set(target.type, (statusProcs.get(target.type) ?? 0) + procs);
        if (target.stack >= 0) stackProcs[target.stack] += procs;
        if (target.tick >= 0) tickWeight[target.tick] += procs * crit;
        if (target.tick === gasTick) gasProcs += procs;
        if (target.heat) { heatProcs += procs; heatWeight += procs * crit; }
        if (target.type === 'toxin') toxinProcs += procs;
        if (target.type === 'impact') { impactProcs += procs; impactWeight += procs * crit; }
        if (target.blast) { blastWeight += procs * crit; blastProcs += procs; }
      };
      // A proc's ticks scale with its hit's damage, so a ramping beam's early procs are weaker.
      for (let i = 0; i < types.length; i++) {
        add(typeTargets[i], pellets * statusChance * shares[i], averageCrit * ramp);
        procHit(types[i], pellets * statusChance * shares[i]);
      }
      for (const proc of build.forcedProcs ?? []) procHit(proc.type, pellets * proc.chance * (proc.requiresCrit ? pCrit : 1));
      for (const proc of forced) add(proc, pellets * proc.chance * (proc.requiresCrit ? pCrit : 1), (proc.requiresCrit ? critOnCrit : averageCrit) * ramp);
      // The weapon's own Impact procs so far; what the arcanes add below counts as hits of its own.
      const ownImpactProcs = impactProcs;
      // Secondary Encumber: at most one extra random status per pull (dot.ts arcaneProcRates).
      if (encumber > 0 && statusChance > 0) {
        const procs = (pulls * (1 - Math.pow(1 - encumber * Math.min(1, statusChance), Math.max(1, build.multishot)))) / ENCUMBER_TYPES.length;
        for (const type of ENCUMBER_TYPES) {
          add(procTargets(type), procs, averageCrit * ramp);
          procHit(type, procs);
        }
      }
      // Debilitate: the share of combined procs landing on 10+ stacks adds one of its base statuses.
      combinedProcs.fill(0);
      if (!immune) combined.forEach((type, c) => {
        const i = types.indexOf(type);
        combinedProcs[c] = (i >= 0 ? pellets * statusChance * shares[i] : 0)
          + (build.forcedProcs ?? []).filter((proc) => proc.type === type).reduce((sum, proc) => sum + pellets * proc.chance * (proc.requiresCrit ? pCrit : 1), 0);
        const extra = (combinedProcs[c] * debilitate * atLeastTen(combinedWindows[c].total)) / 2;
        if (extra <= 0) return;
        for (const part of COMBINED_PARTS[type]!) {
          add(procTargets(part), extra, averageCrit * ramp);
          procHit(part, extra);
        }
      });
      // Secondary Cryogenic: every Puncture proc that landed adds Cold stacks.
      if (cryogenic > 0 && stackProcs[iPuncture] > 0) add(procTargets('cold'), stackProcs[iPuncture] * cryogenic, 0);
      // Archon Continuity / Vitality (dot.ts arcaneProcRates): Corrosive per Toxin proc, a second Heat per Heat proc.
      if (build.archonContinuity && toxinProcs > 0) {
        add(procTargets('corrosive'), toxinProcs, 0);
        procHit('corrosive', toxinProcs);
      }
      if (build.archonVitality && heatProcs > 0) {
        const procs = heatProcs;
        add(procTargets('heat'), procs, heatWeight / procs);
        procHit('heat', procs);
      }
      // Internal Bleeding / Hemorrhage / Magnetic Welt (dot.ts arcaneProcRates): one roll per hit with an Impact proc, with that hit's crit.
      const impactAdds = Object.entries(build.impactProcs ?? {}) as Array<[DamageType, number]>;
      if (impactProcs > 0 && impactAdds.length) {
        const forcedImpact = forced.filter((proc) => proc.type === 'impact').map((proc) => proc.chance * (proc.requiresCrit ? pCrit : 1));
        const hits = ownImpactProcs * impactHitRatio(statusChance, shares[types.indexOf('impact')] ?? 0, forcedImpact) + (impactProcs - ownImpactProcs);
        for (const [type, chance] of impactAdds) {
          add(procTargets(type), hits * chance, impactWeight / impactProcs);
          procHit(type, hits * chance);
        }
      }
    } else combinedProcs.fill(0);

    // ---- damage over time this step, through the current target state (per second x dt)
    let dotHealth = 0;
    let dotShield = 0;
    let toxinDot = 0;
    const tickDealt = new Float64Array(TICKING.length + 2);
    const gasStacks = gasWindow.total;
    for (let i = 0; i < TICKING.length; i++) {
      let rate = tickLines[i].due(step);
      // Past 10 Gas stacks the oldest are replaced: only 10 of them keep ticking. Their merged
      // tick adds its +1 while any stack is up (P(at least one) on random procs, spread per second).
      if (i === gasTick) rate = rate * Math.min(1, GAS_CAP / Math.max(gasStacks, 1e-12)) + (1 - Math.exp(-gasStacks)) * gasOne * dt;
      if (rate <= 0) continue;
      const toH = rate * tickHealthMod[i] * (tickTrue[i] ? 1 : armorFactor) * viralMultiplier;
      tickDealt[i] = toH;
      if (i === toxinTick && toxinBypass) toxinDot += toH;
      else {
        dotHealth += toH;
        dotShield += rate * tickHealthMod[i] * magneticMultiplier * tickShieldShare[i];
      }
    }
    // Heat: alive chains tick from a second after they began; stacks blend from the window's
    // procs (no refresh) to the whole chain (refreshing).
    if (heatChainStart !== null && t - heatChainStart >= HEAT_FIRST_TICK) {
      const stacked = heatSeedWindow.total + heatAlive * Math.max(0, heatAccumulated - heatSeedWindow.total);
      const rate = (stacked + heatAlive * heatOne) * dt;
      const toH = rate * heatMod * armorFactor * viralMultiplier;
      tickDealt[TICKING.length] = toH;
      dotHealth += toH;
      dotShield += rate * heatMod * magneticMultiplier * shieldTakes(scaled.enemy, 'heat');
    }
    // Blast: lands a fixed delay after its proc.
    const blastDue = blastLine.due(step);
    if (blastDue > 0) {
      const toH = blastDue * blastMod * armorFactor * viralMultiplier;
      tickDealt[TICKING.length + 1] = toH;
      dotHealth += toH;
      dotShield += blastDue * blastMod * magneticMultiplier * shieldTakes(scaled.enemy, 'blast');
    }

    // ---- apply: Overguard, then shields, then health (Toxin skips shields)
    const overguardBefore = overguard;
    const shieldBefore = shield;
    let fraction = 1;
    if (overguard > 0) {
      const dealt = toOverguard * volley;
      const spent = dealt >= overguard && dealt > 0 ? overguard / dealt : 1;
      overguard = spent < 1 ? 0 : overguard - dealt;
      bySource[TICKING.length + 2] += dealt * spent;
      fraction = spent < 1 ? 1 - spent : 0;
    }
    if (fraction > 0 && shield > 0) {
      const dealt = (toShield * volley + dotShield + procShield) * fraction;
      const spent = dealt >= shield && dealt > 0 ? fraction * (shield / dealt) : fraction;
      // Toxin reaches health for exactly the share of the step spent on shields.
      health -= (toxinHealth * volley + toxinDot) * spent;
      bySource[TICKING.length + 2] += toxinHealth * volley * spent;
      bySource[toxinTick] += toxinDot * spent;
      shield = spent < fraction ? 0 : shield - dealt;
      fraction -= spent;
    }
    if (fraction > 0) {
      const direct = ((toHealth + toxinHealth) * volley + procHealth) * fraction;
      const dot = (dotHealth + toxinDot) * fraction;
      bySource[TICKING.length + 2] += direct;
      for (let i = 0; i < tickDealt.length; i++) bySource[i] += tickDealt[i] * fraction;
      const dealt = direct + dot;
      if (dealt >= health && dealt > 0) {
        killedAt = t + dt * (1 - fraction) + dt * fraction * (health / dealt);
        health = 0;
      } else {
        health -= dealt;
      }
    }
    if (health <= 0 && killedAt === null) killedAt = t + dt;
    // Magnetic: a pool that broke this step deals 3% of its maximum per stack as Electricity over 6 s,
    // through the target's state at each tick like any other Electricity proc.
    const broken = (overguardBefore > 0 && overguard <= 0 ? scaled.overguard : 0) + (shieldBefore > 0 && shield <= 0 ? scaled.shield : 0);
    // The hits that broke the pool count their own Magnetic procs too (a step can be seconds long).
    const magneticAtBreak = Math.min(stackCaps[iMagnetic], stackWindows[iMagnetic].total + stackProcs[iMagnetic]);
    breakRate = broken > 0 && magneticAtBreak > 0 ? (MAGNETIC_BREAK_SHARE * magneticAtBreak * broken) / ticks : 0;

    if (step % sampleEvery === 0 || killedAt !== null) {
      timeline.push({ t, overguard, shield, health: Math.max(0, health), viral, corrosive, heatStrip: strip, armor });
    }
    if (killedAt !== null) break;

    // ---- advance status timers into the next step
    const next = step + 1;
    for (let i = 0; i < stackWindows.length; i++) stackWindows[i].put(next, stackProcs[i]);
    // Each proc carries its own hit's crit multiplier into its ticks.
    for (let i = 0; i < tickLines.length; i++) tickLines[i].put(next, tickWeight[i] * tickSeeds[i] + (i === iElectricity ? breakRate : 0));
    gasWindow.put(next, gasProcs);
    blastLine.put(step, blastWeight * blastSeed);
    blastStacks.put(step, blastProcs);
    blastFresh.put(step, blastWeight * blastSeed);
    if (blastStacks.total >= 10 - 1e-9) {
      blastBurst += blastFresh.total * blastMod * 10;
      blastStacks.clear();
      blastFresh.clear();
    }
    heatWindow.put(next, heatProcs);
    combinedWindows.forEach((window, c) => window.put(next, combinedProcs[c]));
    heatSeedWindow.put(next, heatWeight * heatSeed);
    if (heatWindow.total > 1e-9) {
      if (heatChainStart === null) {
        heatChainStart = t + dt;
        heatEndedAt = null;
      }
      heatAccumulated += heatWeight * heatSeed;
    } else if (heatChainStart !== null) {
      heatStripAtEnd = heatRamp(t);
      heatChainStart = null;
      heatEndedAt = t + dt;
      heatAccumulated = 0;
    }

    // Build-up arcanes: this step's triggers, then the stacks the next step fights with.
    if (buildUp.length) {
      buildUp.forEach((source, i) => {
        // On kill: no kills while this target lives, so a stack drops each time the timer runs out.
        if (source.trigger === 'kill') {
          upStacks[i] = Math.max(0, source.stacks - Math.floor((t + dt) / source.seconds));
          return;
        }
        let triggers = 0;
        if (source.trigger === 'crit') triggers = pulls * build.multishot * pCrit;
        else if (source.trigger === 'hit') triggers = pulls * build.multishot;
        else if (pulls > 0) {
          const { status } = source.trigger;
          const procs = status === 'any' ? [...statusProcs.values()].reduce((sum, value) => sum + value, 0) : statusProcs.get(status) ?? 0;
          // One stack per hit however many pellets proc (wiki: Cascadia Flare).
          triggers = pulls * (1 - Math.exp(-procs / pulls));
        }
        triggers *= source.chance;
        upWindows[i].put(next, triggers);
        // The chain ends when a whole timer passes without a trigger: every stack is lost.
        upGained[i] = upWindows[i].total > 1e-9 ? upGained[i] + triggers : 0;
        upStacks[i] = (1 - Math.exp(-upWindows[i].total)) * Math.min(source.stacks, Math.max(1, upGained[i]));
      });
      rebuild();
    }

    t += dt;
    step++;
  }

  const damageBySource: Record<string, number> = { direct: bySource[TICKING.length + 2] };
  TICKING.forEach((type, i) => { if (bySource[i] > 0) damageBySource[type] = bySource[i]; });
  if (bySource[TICKING.length] > 0) damageBySource.heat = bySource[TICKING.length];
  if (bySource[TICKING.length + 1] > 0) damageBySource.blast = bySource[TICKING.length + 1];
  const arcaneStacks = buildUp.length ? Object.fromEntries(buildUp.map((source, i) => [source.name, Math.round(upStacks[i] * 100) / 100])) : undefined;
  const spreadDamage = (damageBySource.electricity ?? 0) + (damageBySource.gas ?? 0)
    + (killedAt === null ? 0 : blastBurst + blastFresh.total * blastMod * 10);
  return { timeToKill: killedAt, shots, damageBySource, atEnd: end, timeline, step: dt, arcaneStacks, trigger: { ammoLeft, waitLeft }, spreadDamage };
}
