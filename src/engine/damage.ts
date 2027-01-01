/**
 * Damage dealt by a resolved build to a scaled enemy.
 *
 * Model:
 *   health hit:  damage × (1 + healthTypeModifier) × (1 − armorDR(type))
 *   shield hit:  damage × (1 + shieldTypeModifier)      (armor does not apply)
 *   Toxin bypasses shields for every enemy except the documented exceptions.
 *
 * Armor type modifiers act on the armor value itself (a resistance makes armor
 * protect more, a vulnerability makes it protect less) — see docs/formulas.md.
 */
import { DAMAGE_TYPES, type DamageType, type Snapshot, type WeaponChain } from '../types.ts';
import { radialOf, resolveBuild, resolveExplosion, statsForMode, type Build, type ResolvedBuild } from './build.ts';
import { arcaneBuildUp, buildUpStacksAt, runKillSources, type BuildUpSource } from './arcanes.ts';
import { armorDamageReduction, type ScaledEnemy } from './enemy.ts';
import { arcaneProcRates, atLeastTen, computeDot, extraHitDamage, firingStretches, GAS_CAP, procRates, pullsBy, pullsIntegral, shieldTakes, sustainedPulls, effectiveArmor, TICK_DAMAGE_TYPE, viralMultiplier, vulnerability, type DotContext, type DotEntry } from './dot.ts';
import { automaticAttenuation, resolveAttenuation, type AttenuationProfile, type ResolvedAttenuation } from './attenuation.ts';
import { hitProfile, type HitProfile } from './hit.ts';
import { StepRates } from './step-rates.ts';
import { AMMO_EFFICIENCY_CAP, ammoBuffUptime, expectedAmmoCost } from './ammo.ts';
import { BEAM_DECAY_DELAY, BEAM_DECAY_TIME, BEAM_RAMP_TIME, beamStart, RunFights, simulationCeiling, type SimulationOptions, type SimulationResult } from './simulate.ts';
import { OVERSPHERE, spawnsOverspheres } from './exalted.ts';
import { clearsOfKill, hasExtras, killShare, spreadPerPull } from './group-share.ts';
import { fewestGroupSeconds } from './leaf-ceiling-seconds.ts';
import { marrowNote } from './marrow.ts';
import { chainOf, gasCloudOf, KnotCurve, knotScales, LinearCurve, movementOf, NO_PULL, nextPhase, rangeOf, roomOf, statusSeconds, swingOf, TraceCurve, type CurveFight, type RoomInput, type TracePoint } from './room-fight.ts';
import { cannotKill, creditedPulls, fewestPulls, fewestPullsAt, GRID_SECONDS, killSlack, mostPerPull, tickSecondsBy, type FightCeiling, type PullCeiling } from './run-bound.ts';
import { CLOUD_RADIUS, mostRoomScore, type RoomCeiling, type SpreadCeiling } from './room-bound.ts';
import { influenceChances } from './influence.ts';
import { blendRoom, ROOM_SECONDS, type FightCurve, type MissionOptions, type MissionResult, type PullDamage, type RoomSetup } from './room.ts';
import { activeChain, explosionsOf } from './attacks.ts';
import { blowCurve, type Blow, type Explosion } from './room-aoe.ts';
import { lookup } from '../lookup.ts';
import { exceeds, isPositive } from '../numbers.ts';

/** Targets in the run the entry points (search, brute force, calc) score a kill time over unless asked otherwise. */
/** Enemies in range of each other for the `group` objective. */
export const GROUP_SIZE = 5;
export const DEFAULT_KILLS = 10;
/** The longest run: each kill costs a fight's worth of work. */
export const MAX_KILLS = 100;

export interface TypeBreakdown {
  type: DamageType;
  /** Damage of this type per projectile, before enemy modifiers. */
  raw: number;
  /** Combined multiplier applied to health damage (health modifier × armor DR). */
  healthMultiplier: number;
  /** Damage of this type per projectile that lands on health. */
  toHealth: number;
  /** Damage of this type per projectile that lands on shields. */
  toShield: number;
  /** Share of this build's status procs that will be of this type. */
  procShare: number;
}

export interface HitOptions {
  /**
   * Boss damage attenuation: a profile id ("archon", "eidolon") or an explicit profile.
   * Eidolons get theirs automatically from the enemy name.
   */
  attenuation?: string | AttenuationProfile | null;
  /** Total enemies hit by one shot when the weapon has a chain (Torid). */
  targets?: number;
  /**
   * Time to kill from a step simulation in which status effects (Viral, Corrosive, Heat,
   * Magnetic, Cold, Puncture, Tau and the DoTs) build up during the fight, instead of the steady
   * state. Not used under boss attenuation, whose caps the simulation does not model.
   */
  simulate?: boolean;
  /**
   * The build as entered: arcanes whose stacks move in a fight (arcanes.ts arcaneBuildUp) build
   * up from 0 or decay instead of holding the counted stacks. With `simulate` step by step (a
   * resolve per stack step), with `steadyStatus` at the stacks halfway through the kill (one
   * more resolve, builtUpHit).
   */
  input?: Build;
  /**
   * With `steadyStatus`: the Build the hit's build was resolved from when that is not `input`
   * (builtUpHit's build-up and reload state), so a run of kills resolves its on-kill stacks from it.
   */
  runFrom?: Build;
  /**
   * Cheap stand-in for the simulation, used to rank many builds before the best few are
   * simulated: the statuses the build's own procs put up (Viral, Corrosive, Heat, Puncture,
   * Cold, Tau) and its DoT ticks, only as far as they get before the kill (fightLengthHit).
   */
  steadyStatus?: boolean;
  /**
   * With `steadyStatus`: the target's state this many seconds into the fight (stacks, Heat
   * strip and DoT ticks only as far as they got by then). Omitted, the kill time integrates it.
   */
  at?: number;
  /** With `at`: the share of the sustained pull rate the trigger delivers then (a magazine fires faster, a reload not at all). */
  firing?: number;
  /**
   * With `at`: half the step's length. The status windows are then averaged over the step
   * (pullsIntegral) instead of read at its midpoint, so the price does not depend on which phase of
   * the magazine cycle the midpoint falls in (#352).
   */
  span?: number;
  /** With `at`: the beam ramp's share of full damage over that step (beamShare). */
  beam?: number;
  /**
   * Time to kill over a run of this many identical targets shot one after the other (default 1):
   * the magazine and the reload carry over from one kill to the next, the statuses start fresh on
   * each, and the time reported is the run's mean. One kill alone jumps by a whole reload
   * whenever it lands at a magazine's end (the reload cliff, #74); over 10 that is a tenth.
   * Only the step simulation and `steadyStatus` use it.
   */
  kills?: number;
  /**
   * With `steadyStatus` or `simulate`, and `kills` > 1: give the run up once it has taken longer than this many seconds (EnemyHit.gaveUp; pruning.ts).
   * With `targets` > 1 these are group seconds, the sum of `groupTimeToKill` over the kills: do not pass the kill seconds a floor allows then.
   * Only safe for a build whose first run is its score (pruning.ts pricedOnce). Any other prices a run to settle a share and then
   * another, and a limit on the first changes what it settles on: a build that fits can be given up. Nothing here checks it.
   */
  giveUpSeconds?: number;
  /** With `giveUpSeconds`: also give the run up by one of its fights (docs/performance_research.md, appendix B), for up to two more hits a run that is not; default true. The kept scores are the same either way. */
  fightBounds?: boolean;
  /** With `at`: the Cold crit multiplier bonus the settled magazine cycle averages (settledColdBonus), instead of the one the window's stacks give. */
  coldBonus?: number;
  /**
   * With `steadyStatus` and `targets`: the fight this group is priced over (#240), instead of the
   * settled state's kill: its seconds, and the Electricity and Gas damage its steps dealt (the
   * statuses build up, so the settled rate overshoots it several times over).
   */
  fight?: { seconds: number; chainDamage: number; blast: BlastFight | null };
  /**
   * The room clear (#261): the 100 m room's result for this build, in `EnemyHit.mission`. Priced from the fights the hit runs
   * anyway (a trace of each), so it needs `steadyStatus` or `simulate` to price the statuses; plain, it scales the settled hit.
   */
  mission?: MissionOptions;
  /** Test hooks into the room: spread radii instead of SPREADS' (all 0 shows what the spread is worth), and the curves it was priced from. */
  missionHook?: { radii?: number[]; curves?: (curves: FightCurve[]) => void; setup?: (setup: RoomSetup) => void; /** The radial hit switched off (tests, #264). */ noAoe?: boolean };
  /** Internal: receives every steady fight of the run, for the room's curves. */
  collect?: CollectedFight[];
}

/** A steady fight of a run and the hit it ended in (null fight: the settled hit, which cannot kill). */
export interface CollectedFight { fight: SteadyFight | null; hit: EnemyHit }

/** The Blast a fight's steps put up, priced step by step (#249): stacks, pending burst and every proc's burst, all at the state of the step that fired them. */
export interface BlastFight {
  /** Blast stacks in the last fuse of the kill (at least one pull's). */
  stacks: number;
  /** Burst damage of those stacks at 300% each. */
  pending: number;
  /** Burst damage of every proc of the fight, at 300% each. */
  bursting: number;
}

/** One stretch of a fight: its Blast procs per second and the burst of one proc (300%) at the state of the stretch. */
interface BlastSegment { from: number; to: number; procs: number; burst: number }
interface BlastRate { procs: number; burst: number; perPull: number }

/**
 * Blast procs per second and the burst of one proc (300% of its damage, through the state's armour and Viral) in a stretch
 * of a fight. The trigger's `firing` share scales the procs; a beam's ramp share (`beam`) scales only the burst, as the
 * simulation does: its procs are unscaled, its damage weight carries the ramp (simulate.ts addProcs).
 */
export function blastStretchOf(entry: Pick<DotEntry, 'procsPerSecond' | 'damagePerProc'>, firing: number, beam: number, sustained: number): BlastRate {
  return { procs: entry.procsPerSecond * firing, burst: 10 * entry.damagePerProc * beam, perPull: entry.procsPerSecond / sustained };
}

/**
 * The Blast of a fight from its stretches (SteadyFight.blastAt). Every proc of the fight bursts at the state of its own stretch
 * (`bursting`, what 10-stack bursts deal). The pending stacks are the pulls fired in the last fuse (`pulls`, never fewer than
 * one whole pull: a killing blow with a Blast proc sets off the full explosion, wiki), and they burst at the kill, through the
 * state of the kill (`killBurst`, the burst of one proc there), as the simulation does.
 */
export function blastFightOf(segments: BlastSegment[], seconds: number, { perPull, pulls, killBurst }: { perPull: number; pulls: number; killBurst: number }): BlastFight {
  let all = 0;
  for (const { from, to, procs, burst } of segments) all += Math.max(0, Math.min(to, seconds) - from) * procs * burst;
  const stacks = perPull * Math.max(1, pulls);
  return { stacks, pending: stacks * killBurst, bursting: all };
}

export interface EnemyHit {
  /** The run was given up before its last kill (HitOptions.giveUpSeconds): the hit says nothing but that it is too slow. */
  gaveUp?: true;
  level: number;
  health: number;
  shield: number;
  armor: number;
  breakdown: TypeBreakdown[];
  /** Damage per trigger pull against shields. */
  damagePerShotShield: number;
  /** Damage per trigger pull against health (armour, class modifier, crit avg, multishot). */
  damagePerShotHealth: number;
  /** Damage per trigger pull against Overguard: 0 unless the target has any. */
  damagePerShotOverguard: number;
  /** Overguard the target had, and our direct damage rate against it. */
  overguard: number;
  overguardDps: number;
  /** Damage per second on each layer in this state (spendLayers). */
  layerDps: LayerDps;
  /** The attenuation actually applied, if any. */
  attenuation: ResolvedAttenuation | null;
  /** Multi-target result when the shot chains (Torid); null for a single target. */
  multiTargetDps: number | null;
  multiTargetFactor: number;
  /** Targets requested for the multi-target report (1 when single). */
  multiTargetTargets: number;
  /** Seconds to clear `multiTargetTargets` enemies in range of each other, with Electricity/Gas/Blast spreading; null for one target. */
  groupTimeToKill: number | null;
  /** Trigger pulls needed to remove shields, then health. */
  shotsToKill: number;
  /** Seconds to kill, accounting for reloads. */
  timeToKill: number | null;
  /** Kills per minute against a stream of these targets, the reloads between kills included (0: cannot kill). */
  killsPerMinute: number;
  /** Faction damage multiplier that was applied to this target (1 when none). */
  factionMultiplier: number;
  /** Hit location against this target: its multiplier and the crit numbers it implies. */
  hit: HitProfile;
  /** The fight, step by step, when `simulate` was asked for (null otherwise). */
  simulation: SimulationResult | null;
  /** Damage over time by status type. */
  dot: DotEntry[];
  /** Sustained DPS including status damage. */
  totalDps: number;
  /** Highest single-type damage multiplier found (useful to sanity check element choice). */
  bestType: { type: DamageType; multiplier: number } | null;
  warnings: string[];
  /** The room clear, when `HitOptions.mission` asked for it. */
  mission?: MissionResult;
}

/** Damage per second on each layer: Overguard, shields, health, and the Toxin that reaches health while shields are up. */
export interface LayerDps { overguard: number; shield: number; health: number; bypass: number }
interface Layers { overguard: number; shield: number; health: number }

/**
 * Spends `seconds` of damage at these rates on the layers in order (Overguard, shields, health;
 * bypassing Toxin hits health during the shield phase), carrying the excess into the next one.
 * Returns the seconds into the step at which health hits 0, or null with `pools` reduced in place.
 * Overguard is direct damage only; status DoT is not credited while it is up.
 */
function spendLayers(pools: Layers, seconds: number, rates: LayerDps): number | null {
  let used = 0;
  if (pools.overguard > 0) {
    const emptied = drainLayer(pools, 'overguard', rates.overguard, seconds);
    if (emptied === null) return null;
    used = emptied;
  }
  if (pools.shield > 0) {
    const need = rates.shield > 0 ? pools.shield / rates.shield : Infinity;
    const bypassKill = drainBypass(pools, rates.bypass, Math.min(need, seconds - used));
    if (bypassKill !== null) return used + bypassKill;
    const emptied = drainLayer(pools, 'shield', rates.shield, seconds - used);
    if (emptied === null) return null;
    used += emptied;
  }
  const emptied = drainLayer(pools, 'health', rates.health, seconds - used);
  return emptied === null ? null : used + emptied;
}

/** Empties one layer within `left` seconds at `rate`: the seconds it took, or null with the pool reduced. */
function drainLayer(pools: Layers, layer: keyof Layers, rate: number, left: number): number | null {
  const need = rate > 0 ? pools[layer] / rate : Infinity;
  if (rate > 0 && need <= left) {
    pools[layer] = 0;
    return need;
  }
  if (rate > 0) pools[layer] -= left * rate;
  return null;
}

/** Bypassing Toxin on health during the `left` seconds of the shield phase: the kill's seconds, or null. */
function drainBypass(pools: Layers, rate: number, left: number): number | null {
  if (rate > 0) {
    if (pools.health / rate <= left) return pools.health / rate;
    pools.health -= left * rate;
  }
  return null;
}

const healthModifier = (snapshot: Snapshot, type: DamageType, healthType: string): number =>
  (lookup(snapshot.modifiers, type)?.[healthType] ?? 0) / 100;

/**
 * Timed ammo buffs (engine/ammo.ts): Infinite Ammo or extra Ammo Efficiency for a while after an
 * event. Their uptime needs the event spacing: one weak-point kill per time-to-kill (the same
 * target over and over), one hit per pellet otherwise, at the pulls per second the ammo allows.
 * Both grow as the buffs cut reloads, so uptime, ammo per shot and kill time are iterated until
 * they agree.
 * shortcut: every kill and every pellet counts as an event, though some buffs ignore DoT kills
 * (Arcane Pistoleer) or also count status ticks (Magnus Prime); split events by source if needed.
 *
 * A timed trait buff (Athodai's Overdrive) is counted the same way: the fight runs at the buffed
 * rate for its uptime and at the plain rate (build.timedBuff.off) otherwise, so kill speeds and
 * DPS blend by time. It is down while it waits for its trigger, so that wait runs at the off rate.
 * shortcut: Overdrive's precedence over Arcane Pistoleer is not modelled; both count when equipped.
 */
export function hitEnemy(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions = {}): EnemyHit {
  const on = builtUpHit(snapshot, build, scaled, options);
  const timed = build.timedBuff;
  if (!timed?.off || on.timeToKill === null) return withMarrowNote(build, on);
  // shortcut: arcane build-up runs in the buffed state only; the off state keeps its counted stacks.
  const off = ammoHit(snapshot, timed.off, scaled, { ...options, input: undefined });
  const interval = timed.trigger === 'weakPointKill'
    ? 60 / off.killsPerMinute
    : 1 / (sustainedPulls(timed.off) * Math.max(1, timed.off.multishot));
  const uptime = ammoBuffUptime({ chance: 1, seconds: timed.seconds, refresh: timed.refresh }, interval);
  const refresh = timed.refresh ? '' : ' (no refresh)';
  const blended = blendedHit({ ...on, timeToKill: on.timeToKill }, off, uptime);
  return withMarrowNote(build, { ...blended, warnings: [...on.warnings, `${timed.name}: ${String(timed.seconds)}s buff up ${(uptime * 100).toFixed(0)}% of the fight${refresh}`] });
}

/** The Marrow line (marrow.ts) for the kill time the hit finally reports. */
function withMarrowNote(build: ResolvedBuild, hit: EnemyHit): EnemyHit {
  if (!isPositive(build.damage.perProjectile.marrow ?? 0)) return hit;
  return { ...hit, warnings: [...hit.warnings, marrowNote(steadyProcRate(build, sustainedPulls(build))('marrow'), hit.timeToKill)] };
}

/**
 * The steady estimate with build-up arcanes (arcaneBuildUp) at the stacks they reach halfway
 * through the kill, not the counted ones (#143: Primary Blight counted at 40 stacks made builds
 * that keep Toxin apart look 3x faster than the simulation that picks the winner), and on-reload
 * buffs averaged over the run's seconds from a full magazine, so a kill inside the first magazine
 * gets none (#127). Scored at the counted state for the kill time, then once more at that state;
 * the GPU pre-filter mirrors it (src/web/gpu-search.js scoreAmmo).
 * shortcut: one round from the counted state's kill time, so a slow build-up is priced a bit high.
 */
function builtUpHit(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions): EnemyHit {
  const { input } = options;
  if (!input || !options.steadyStatus || options.simulate || options.at !== undefined) return ammoHit(snapshot, build, scaled, options);
  // A source a run of kills earns is priced kill by kill (fightRun), not at a fixed share here.
  const earned = new Set(killsOf(options) > 1 ? runKillSources(snapshot, input, build).map((source) => source.name) : []);
  const sources = arcaneBuildUp(snapshot, input, build).filter((source) => !earned.has(source.name));
  const reloads = build.reloadBuffSeconds.length > 0;
  // Nothing depends on the kill time: no probe fight to price first (it would double the mission's fights).
  if (!sources.length && !reloads) return ammoHit(snapshot, build, scaled, options);
  // The probe fights are priced without the mission; the mission is priced once, on the build they settle on.
  const rounds = options.mission === undefined ? options : { ...options, mission: undefined };
  const first = ammoHit(snapshot, build, scaled, rounds);
  const asked = (): EnemyHit => (rounds === options ? first : ammoHit(snapshot, build, scaled, options));
  if (first.timeToKill === null) return asked();
  const half = first.timeToKill / 2;
  const stacks = sources.map((source) => buildUpStacksAt(source, triggersPerPull(build, source), (seconds) => pullsBy(build, seconds), half));
  const builtUp = sources.some((source, i) => stacks[i] < source.stacks);
  if (!builtUp && !reloads) return asked();
  const kills = killsOf(options);
  const next: Build = { ...input };
  if (builtUp) next.sourceStacks = { ...(input.sourceStacks ?? {}), ...Object.fromEntries(sources.map((source, i) => [source.name, stacks[i]])) };
  if (!reloads) return ammoHit(snapshot, resolveBuild(snapshot, next), scaled, { ...options, runFrom: next });
  const settled = settleReloads({ snapshot, build, scaled, rounds }, next, first, kills);
  return rounds === options ? settled.hit : ammoHit(snapshot, settled.build, scaled, { ...options, runFrom: settled.from });
}

/** The build the reload buffs settle on and its hit (priced without the mission, as the rounds are). */
function settleReloads(
  { snapshot, build, scaled, rounds }: { snapshot: Snapshot; build: ResolvedBuild; scaled: ScaledEnemy; rounds: HitOptions },
  next: Build,
  first: EnemyHit,
  kills: number,
): { build: ResolvedBuild; hit: EnemyHit; from: Build } {
  // The first magazine fires with every reload buff off: its cycle from that build (one more resolve).
  const firstReload = magazineCycle(resolveBuild(snapshot, { ...next, reloadedAgo: Infinity }));
  // The buffs' share depends on the kill time they change, so iterate to the fixed point; halving
  // the step keeps a kill near the first reload from jumping back and forth across it.
  let seconds = (first.timeToKill ?? 0) * kills;
  let settled = build;
  let from = next;
  let hit = first;
  for (let round = 0; round < RELOAD_ROUNDS; round++) {
    from = { ...next, reloadFight: { seconds, first: firstReload, cycle: magazineCycle(build) } };
    settled = resolveBuild(snapshot, from);
    hit = ammoHit(snapshot, settled, scaled, { ...rounds, runFrom: from });
    if (hit.timeToKill === null) break;
    const target = hit.timeToKill * kills;
    if (Math.abs(target / seconds - 1) < 0.005) break;
    seconds = round === 0 ? target : (seconds + target) / 2;
  }
  return { build: settled, hit, from };
}

/** Most extra resolves builtUpHit spends on reload buffs; in practice 1-3. */
const RELOAD_ROUNDS = 6;

/** A build-up source's triggers per trigger pull (simulate.ts triggersOf): one per hit however many pellets proc. */
function triggersPerPull(build: ResolvedBuild, source: BuildUpSource): number {
  const pCrit = Math.min(1, hitProfile(build, null).critChance);
  if (source.trigger === 'kill') return 0;
  if (source.trigger === 'crit') return build.multishot * pCrit;
  if (source.trigger === 'hit') return build.multishot;
  const { status } = source.trigger;
  const damage = build.damage.perProjectile;
  const total = Object.values(damage).reduce((sum, value) => sum + value, 0);
  const procsOf = (type: DamageType): number => build.forcedProcs.filter((proc) => proc.type === type).reduce((sum, proc) => sum + proc.chance * (proc.requiresCrit ? pCrit : 1), 0)
    + (total > 0 ? (Math.max(0, build.statusChance) * (damage[type] ?? 0)) / total : 0);
  const types = status === 'any' ? [...new Set([...(Object.keys(damage) as DamageType[]), ...build.forcedProcs.map((proc) => proc.type)])] : [status];
  return 1 - Math.exp(-build.multishot * types.reduce((sum, type) => sum + procsOf(type), 0));
}

/** The buffed (`on`) and plain (`off`) fights blended by the buff's uptime. */
function blendedHit(on: EnemyHit & { timeToKill: number }, off: EnemyHit, uptime: number): EnemyHit {
  const blend = (a: number, b: number): number => uptime * a + (1 - uptime) * b;
  // Share of a target removed per second; the off state may not kill at all (0).
  const offSpeed = off.timeToKill ? 1 / off.timeToKill : 0;
  const offPullRate = off.timeToKill ? off.shotsToKill / off.timeToKill : 0;
  const speed = blend(1 / on.timeToKill, offSpeed);
  const timeToKill = speed > 0 ? 1 / speed : null;
  const room = on.mission && off.mission ? blendRoom(on.mission, off.mission, uptime) : on.mission;
  return {
    ...on,
    ...(room ? { mission: room } : {}),
    timeToKill,
    shotsToKill: timeToKill === null ? Infinity : timeToKill * blend(on.shotsToKill / on.timeToKill, offPullRate),
    totalDps: blend(on.totalDps, off.totalDps),
    killsPerMinute: blend(on.killsPerMinute, off.killsPerMinute),
  };
}

function ammoHit(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions): EnemyHit {
  const { ammo } = build;
  // The rounds of the ammo loop are priced without the room; the room is priced once, at the cost the loop settles on.
  const looped = ammo.buffs.length > 0 && build.reloadTime > 0;
  const rounds = options.mission !== undefined && looped ? { ...options, mission: undefined } : options;
  let hit = hitOnce(snapshot, build, scaled, rounds);
  let uptimes = ammo.buffs.map(() => 0);
  let cost = ammo.cost;
  for (let round = 0; ammo.buffs.length && build.reloadTime > 0 && round < 20; round++) {
    const pellets = sustainedPulls({ ...build, ammo: { ...ammo, cost } }) * Math.max(1, build.multishot);
    const next = ammo.buffs.map((buff) => ammoBuffUptime(buff, buff.trigger === 'weakPointKill' ? 60 / hit.killsPerMinute : (buff.every ?? 1) / pellets));
    if (next.every((uptime, i) => Math.abs(uptime - uptimes[i]) < 1e-6)) break;
    uptimes = next;
    cost = expectedAmmoCost(ammo.efficiency, ammo.multipliers, ammo.buffs, uptimes);
    hit = hitOnce(snapshot, { ...build, ammo: { ...ammo, cost } }, scaled, rounds);
  }
  if (rounds !== options) hit = hitOnce(snapshot, { ...build, ammo: { ...ammo, cost } }, scaled, options);
  // A beam's own half rounds are its magazine, no saving.
  if (cost < ammo.perShot) hit.warnings.push(ammoWarning(ammo, cost / ammo.perShot, uptimes));
  return hit;
}

/** How much of the fire costs no ammo, and the efficiency and timed buffs behind it. */
function ammoWarning(ammo: ResolvedBuild['ammo'], cost: number, uptimes: number[]): string {
  const buffs = ammo.buffs.map((buff, i) => {
    const effect = buff.efficiency >= 1 ? 'Infinite Ammo' : `+${(buff.efficiency * 100).toFixed(0)}%`;
    return `${buff.name} ${effect} up ${(uptimes[i] * 100).toFixed(0)}%`;
  });
  const rounds = cost > 0 ? ` (${(1 / cost).toFixed(2)} shots per round)` : ', no reloads';
  let efficiency = '';
  if (ammo.efficiency > 0) {
    const capped = ammo.efficiency > AMMO_EFFICIENCY_CAP ? ` (capped from ${(ammo.efficiency * 100).toFixed(1)}%)` : '';
    efficiency = `; Ammo Efficiency ${(Math.min(AMMO_EFFICIENCY_CAP, ammo.efficiency) * 100).toFixed(1)}%${capped}`;
  }
  const timed = buffs.length ? `; ${buffs.join(', ')}` : '';
  return `Ammo: ${((1 - cost) * 100).toFixed(1)}% of shots cost no ammo${rounds}${efficiency}${timed}`;
}

/**
 * Fast estimate of the simulated fight, for `steadyStatus`. Statuses build up over the fight:
 * a short one sees few stacks and few DoT ticks (Heat starts at 1 s), and the first magazine
 * fires before any reload. Each time step spends its damage on the layers in order at the state
 * reached by then (spendLayers), so a status that helps one layer only counts while that layer is
 * up. Past the longest status timer the state no longer changes, so the rest of the fight runs at
 * the sustained rate.
 */
function fightLengthHit(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions): EnemyHit {
  if (options.mission === undefined || options.collect !== undefined) {
    const ceiling = runCeiling(snapshot, build, scaled, options);
    if (ceiling?.tooLong(killsOf(options), options.giveUpSeconds ?? Infinity)) return gaveUp(ceiling.hit);
    return fightRun(snapshot, build, scaled, options, ceiling);
  }
  // The room's curves come from the fights of the run itself, which `collect` hands over.
  const collect: CollectedFight[] = [];
  const hit = fightRun(snapshot, build, scaled, { ...options, collect });
  const { room, warnings } = steadyRoom({ snapshot, build, scaled, options: { ...options, mission: options.mission }, hit }, collect);
  return { ...hit, mission: room, warnings: [...hit.warnings, ...warnings] };
}

/** The kills a run asks for: 1 to MAX_KILLS. */
const killsOf = (options: HitOptions): number => Math.min(MAX_KILLS, Math.max(1, Math.floor(options.kills ?? 1)));

/**
 * The run of kills of fightLengthHit. On-kill stacks the run earns (runKillSources, #357): each
 * kill starts with what the last one left plus its own stack; inside a fight one is lost per
 * timer, priced at the fight's mean stacks. With `limits` (runCeiling) it is given up as soon as
 * the kills left are proven not to fit in the seconds left (docs/formulas.md, section 14).
 */
function fightRun(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions, limits?: RunLimits | null): EnemyHit {
  const killSeconds = (seconds: number): number => limits?.killSeconds(seconds) ?? seconds;
  const kills = killsOf(options);
  const from = options.runFrom ?? options.input;
  const run = kills > 1 && from ? runKillSources(snapshot, from, build) : [];
  const fight = runFight({ snapshot, build, scaled, options }, from, run);
  let stacks = run.map((source) => source.stacks);
  const cycle = magazineCycle(build);
  // A trigger that never reloads fights every kill alike, unless the run earns stacks.
  const oneFight = kills === 1 || (!Number.isFinite(cycle) && !run.length);
  const allowed = oneFight ? Infinity : options.giveUpSeconds ?? Infinity;
  const first = fight(stacks, undefined, killSeconds(allowed));
  if (oneFight || first.timeToKill === null || first.timeToKill <= 0) return first;
  // The next target is shot the moment this one dies: wherever the magazine cycle is then.
  let seconds = first.timeToKill;
  let pulls = first.shotsToKill;
  let groups = first.groupTimeToKill;
  let phase = seconds % cycle;
  let last = first.timeToKill;
  for (let kill = 1; kill < kills; kill++) {
    const spent = spentBy(seconds, groups);
    if (spent > allowed || limits?.tooLong(kills - kill, allowed - spent)) return gaveUp(first);
    const left = stacks;
    stacks = run.map((source, i) => nextKillStacks(source, left[i], last));
    const next = fight(stacks, Number.isFinite(cycle) ? phase : undefined, killSeconds(allowed - spent));
    if (next.timeToKill === null) return next;
    seconds += next.timeToKill;
    pulls += next.shotsToKill;
    groups = groups === null || next.groupTimeToKill === null ? null : groups + next.groupTimeToKill;
    phase = (phase + next.timeToKill) % cycle;
    last = next.timeToKill;
  }
  return { ...first, timeToKill: seconds / kills, shotsToKill: pulls / kills, killsPerMinute: (60 * kills) / seconds, totalDps: (first.totalDps * first.timeToKill * kills) / seconds, groupTimeToKill: groups === null ? null : groups / kills };
}

/**
 * What the kills so far have used of HitOptions.giveUpSeconds: the seconds of their groups where there are any (null without `targets`).
 * The kills left need at least their own seconds of the rest either way, since a clear is never shorter than its kill (groupWork).
 */
const spentBy = (seconds: number, groups: number | null): number => (groups !== null && groups > seconds ? groups : seconds);

/** Whether `kills` kills are proven not to fit in `seconds`. */
type TooLong = (kills: number, seconds: number) => boolean;

/** What gives a run up: both read the seconds of HitOptions.giveUpSeconds, which are a group's with `targets`. */
interface RunLimits {
  tooLong: TooLong;
  /** The most seconds the kills themselves can take of them (group-share.ts killShare). */
  killSeconds: (seconds: number) => number;
}

/** Proves a run too slow for HitOptions.giveUpSeconds (#407), whole or after any of its kills, with a hit to report it by; null without such a limit, or where nothing is proven. */
function runCeiling(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions): RunLimits & { hit: EnemyHit } | null {
  const allowed = options.giveUpSeconds ?? Infinity;
  if (killsOf(options) === 1 || !Number.isFinite(allowed)) return null;
  const input = { snapshot, build, scaled, options };
  const capped = cappedBuild(input, true);
  if (!capped) return null;
  const ceiling = pullCeiling(input, capped, allowed);
  const { most, hit } = ceiling;
  const oneFight = options.fightBounds === false ? null : oneFightTooLong(input, capped);
  const fresh = fromFullMagazine(capped);
  const clears = clearsOfKill(capped, hit.dot, { targets: options.targets, health: scaled.health });
  const killSeconds = (seconds: number): number => killShare(seconds, clears);
  // A build that spreads is asked about its clears too, once the limits on its kills say nothing. The answer holds for every clear of the run.
  let clear: number | undefined;
  const clearsTooLong: TooLong = (kills, seconds) => {
    if (clears !== 1) return false;
    clear ??= fewestClearSeconds(input, { capped, ceiling, allowed });
    return kills * clear > seconds;
  };
  return {
    hit, killSeconds,
    tooLong: (kills, seconds) => {
      const each = killSeconds(seconds);
      return runTooLong(most, fresh, kills, each) || oneFight?.(kills, each) === true || clearsTooLong(kills, seconds);
    },
  };
}

/**
 * The fewest seconds in which any kill of a run of at most `allowed` group seconds clears its group (docs/performance_research.md,
 * appendix C, section 24), at most `allowed`; 0 when nothing is proven. `ceiling` is pullCeiling of `capped` for `allowed` seconds.
 * Its numbers are divided by the pulls of the trigger of `capped`, so the pulls are counted with that trigger as well. Exported for the tests.
 */
export function fewestClearSeconds({ scaled, options }: FightInput, { capped, ceiling, allowed }: { capped: ResolvedBuild; ceiling: ReturnType<typeof pullCeiling>; allowed: number }): number {
  const targets = Math.floor(options.targets ?? 1);
  const spread = spreadPerPull(capped, ceiling, { targets, health: scaled.health });
  if (!spread) return 0;
  const fresh = fromFullMagazine(capped);
  return fewestGroupSeconds({ most: { ...ceiling.most, spread }, firing: fresh, idleMost: idleSeconds(fresh) }, { kills: 1, targets, limit: allowed });
}

/** The longest a trigger stays silent between two magazines. */
const idleSeconds = (build: ResolvedBuild): number => Math.max(0, build.spoolSeconds) + Math.max(0, build.reloadTime);

/**
 * Whether the fight of a run with the fewest pulls, or the shortest one, already cannot kill (docs/performance_research.md, appendix B,
 * claims 1 and 2). Each costs one hit, asked for when the run starts. After a kill the same ceilings answer again,
 * unless the kills left have more pulls or seconds each than they were asked for.
 */
function oneFightTooLong(input: FightInput, capped: ResolvedBuild): TooLong {
  const fresh = fromFullMagazine(capped);
  const { fireRate } = fresh;
  const idle = idleSeconds(fresh);
  let byPulls: { pulls: number; ceiling: FightCeiling } | undefined;
  let byTime: { seconds: number; ceiling: FightCeiling } | undefined;
  const fewestPullsFight: TooLong = (kills, seconds) => {
    const pulls = creditedPulls(pullsBy(fresh, seconds), { fireRate, kills, seconds }) / kills;
    if (seconds + idle >= GRID_SECONDS) return false;
    byPulls ??= { pulls, ceiling: pullCeiling(input, capped, seconds + killSlack(seconds), pulls) };
    // Counted in its own pulls this fight need not be a short one: its Heat may tick for the whole run. Where the stacks raise the fire rate
    // `pulls` are seconds at the caps' rate, and the fight with the fewest of those is the shortest one. It fires no more, so the same test
    // holds for it (docs/performance_research.md, appendix C, section 25).
    return pulls <= byPulls.pulls && cannotKill(byPulls.ceiling, pulls, ({ type, ticks }) => pulls * ((type === 'heat' ? seconds : ticks) + killSlack(seconds)));
  };
  const shortestFight: TooLong = (kills, seconds) => {
    const slack = killSlack(seconds / kills);
    const longest = seconds / kills + slack;
    if (longest + idle >= GRID_SECONDS) return false;
    byTime ??= { seconds: longest, ceiling: pullCeiling(input, capped, longest) };
    const pulls = pullsBy(fresh, longest) + fireRate * slack;
    return longest <= byTime.seconds && cannotKill(byTime.ceiling, pulls, ({ type, ticks }) =>
      Math.min(pulls * (type === 'heat' ? longest : ticks), tickSecondsBy(type, longest, (to) => pullsIntegral(fresh, to))) + pulls * slack);
  };
  return (kills, seconds) => seconds > 0 && (fewestPullsFight(kills, seconds) || shortestFight(kills, seconds));
}

/**
 * The build with its trigger at the start of a full magazine. A copy of some 80 fields: take it once, not for each question.
 * The limits ask it of the build at the on-kill caps (cappedBuild): no fight of the run fires more in the same seconds.
 */
const fromFullMagazine = (build: ResolvedBuild): ResolvedBuild => ({ ...build, startPhase: 0 });

/**
 * The most pulls the trigger is credited with for `kills` kills in `seconds`. `fresh` starts from a full magazine
 * (fromFullMagazine), the best start: no other point of the magazine cycle fires more in the same time, so it also
 * holds for the rest of a run.
 */
const pullsFired = (fresh: ResolvedBuild, kills: number, seconds: number): number =>
  creditedPulls(pullsBy(fresh, seconds), { fireRate: fresh.fireRate, kills, seconds });

/** Whether `kills` kills need more pulls than the trigger fires in `seconds`. */
const runTooLong = (most: PullCeiling, fresh: ResolvedBuild, kills: number, seconds: number): boolean =>
  fewestPulls(most, kills, seconds) > pullsFired(fresh, kills, seconds);

/**
 * The build with the run's on-kill stacks at their caps, when that is at least as strong as every
 * count below: they may only raise crit, multishot, status chance and the damage of all types alike.
 * Null when they touch anything else (the magazine cycle, or one type's share of the procs).
 *
 * "Every count below" starts at none, not at what the run starts with: a fight longer than a source's timer is priced at
 * its mean stacks and leaves the next kill fewer (meanKillStacks, nextKillStacks). So the caps are held against the build
 * without the stacks too; a run that starts with them all (stack mode "max") was held against itself before, and passed
 * whatever its stacks did. The two ends cover what is between them because every field moves one way along the stacks
 * (docs/formulas.md, section 14), with one exception: `enervated`.
 *
 * With `faster` they may also raise the fire rate of a trigger that is never idle. What the caps deal is then a ceiling for each second,
 * not for each pull, so the caller has to count the pulls with the trigger of the caps (docs/performance_research.md, appendix C, section 25).
 */
function atFullStacks(snapshot: Snapshot, build: ResolvedBuild, from: Build | undefined, { run, faster = false }: { run: BuildUpSource[]; faster?: boolean }): ResolvedBuild | null {
  if (!run.length) return build;
  if (!from) return null;
  const at = (count: (source: BuildUpSource) => number): ResolvedBuild =>
    resolveBuild(snapshot, { ...from, sourceStacks: { ...(from.sourceStacks ?? {}), ...Object.fromEntries(run.map((source) => [source.name, count(source)])) } });
  // A build already at every cap would resolve to itself.
  const full = run.every((source) => source.stacks >= (source.cap ?? source.stacks)) ? build : at((source) => Math.max(source.stacks, source.cap ?? source.stacks));
  if (!onlyRaised(build, full, faster)) return null;
  // A run that starts without stacks: `build` is the build without them.
  if (run.every((source) => source.stacks <= 0)) return onlyAdds(build, full) ? full : null;
  const none = at(() => 0);
  if (!onlyAdds(none, full)) return null;
  // One that deals nothing without its stacks (a riven with -150% damage) has no mix of damage types to compare.
  const least = none.damage.projectileTotal > 0 ? none : { ...none, damage: full.damage };
  return onlyRaised(least, full, faster) ? full : null;
}

/**
 * Whether what stacks add can only add damage (docs/performance_research.md, appendix A S4 and appendix D A3). Crits under 1x without
 * stacks: more procs crit more and could then deal less. No status without stacks, some with them: not covered by the proof.
 */
const onlyAdds = (none: ResolvedBuild, full: ResolvedBuild): boolean => none.critMultiplier >= 1 && (none.statusChance > 0 || full.statusChance <= 0);

/** Whether `full` differs from `low`, the same build at fewer on-kill stacks, only in what stacks may raise (atFullStacks). */
const onlyRaised = (low: ResolvedBuild, full: ResolvedBuild, faster: boolean): boolean =>
  FIXED_BY_STACKS.every((key) => full[key] === low[key] || (faster && key === 'fireRate' && firesFaster(low, full))) && RAISED_BY_STACKS.every((key) => full[key] >= low[key])
  && full.ammo.cost === low.ammo.cost && full.damage.projectileTotal >= low.damage.projectileTotal && sameShares(full, low) && sameProcs(full, low)
  && !enervated(low, full);

/** Whether a trigger fires its fire rate times the seconds from any moment on: no reload, no spool-up, no beam ramp (docs/performance_research.md, appendix C 7.15, N1 and N2). */
const neverIdle = (build: ResolvedBuild): boolean => idleSeconds(build) === 0 && beamStart(build) === null;
/** Stacks that raise the fire rate of such a trigger. With a reload a slower trigger can fire for more of a status's window than a faster one, which is reloading by then. */
const firesFaster = (low: ResolvedBuild, full: ResolvedBuild): boolean => neverIdle(low) && neverIdle(full) && full.fireRate >= low.fireRate;

/**
 * Secondary Enervate's crit chance is not monotone in the multishot (arcanes.ts enervateCritChance): on a projectile weapon
 * more pellets build the bonus faster, up to 30 hits a second, and past that they only end the cycle sooner. So the crit
 * chance can peak between two stack counts, above both, and the ends say nothing about the counts between them. The fire rate
 * builds the bonus in the same way.
 */
const enervated = (low: ResolvedBuild, full: ResolvedBuild): boolean => (lookup(full.bonusTotals, 'enervateResets') ?? 0) > 0 && (full.multishot !== low.multishot || full.fireRate !== low.fireRate);

/** What the price of a step reads from a build and on-kill stacks must leave alone (atFullStacks). Exported with RAISED_BY_STACKS for the tests. */
export const FIXED_BY_STACKS = [
  'fireRate', 'reloadTime', 'magazineSize', 'spoolSeconds', 'statusDurationBonus', 'headshotFactor', 'headShare', 'hitZone', 'weakPointDamageBonus',
  'headshotMultiplierBonus', 'bodyshotMultiplierBonus', 'weakPointCritChance', 'weakPointOverride', 'plainHeadshots', 'toxinStatusDamageBonus', 'corrosiveCapBonus', 'debilitateChance',
  'encumberChance', 'scourgeProcs', 'cryogenicStacks', 'punctureCapBonus', 'archonContinuity', 'archonVitality', 'critTierBonus', 'nonCritBonus', 'overguardDamageMultiplier', 'procDamage',
] as const satisfies readonly (keyof ResolvedBuild)[];
export const RAISED_BY_STACKS = ['critChance', 'critMultiplier', 'statusChance', 'multishot', 'dotSeed', 'statusDamageBonus'] as const satisfies readonly (keyof ResolvedBuild)[];

/** Whether every damage type has the same share of both builds' damage. */
function sameShares(a: ResolvedBuild, b: ResolvedBuild): boolean {
  const share = (build: ResolvedBuild, type: DamageType): number => (build.damage.perProjectile[type] ?? 0) / (build.damage.projectileTotal || 1);
  return DAMAGE_TYPES.every((type) => Math.abs(share(a, type) - share(b, type)) <= 1e-9);
}

/** Whether two builds have the same guaranteed procs, element, Impact and faction bonuses and debuffs. */
const sameProcs = (a: ResolvedBuild, b: ResolvedBuild): boolean =>
  (['forcedProcs', 'extraHits', 'elementBonuses', 'impactProcs', 'factionBonus', 'debuffs'] as const).every((key) => JSON.stringify(a[key]) === JSON.stringify(b[key]));

/**
 * The build a run's ceiling is read from (pullCeiling): its on-kill stacks at their caps. Null where more
 * stacks of a status could deal less (a bonus for not critting, a Gas proc only a crit causes) or nothing is
 * shown (damage attenuation).
 *
 * A crit multiplier under 1x is read as 1x (docs/performance_research.md, appendix B, section 6): a hit only rises with
 * the multiplier at any crit chance, so each step deals at most what it would at 1x, and from 1x on more crits never
 * deal less. Only a run without on-kill stacks comes here with one (atFullStacks, `onlyAdds`).
 * Exported with pullCeiling for the tests of the leaf ceiling. `faster`: see atFullStacks.
 */
export function cappedBuild({ snapshot, build: own, scaled, options }: FightInput, faster = false): ResolvedBuild | null {
  const profile = options.attenuation === undefined ? automaticAttenuation(scaled.enemy) : options.attenuation;
  if (resolveAttenuation(profile, scaled.health)) return null;
  const from = options.runFrom ?? options.input;
  const build = atFullStacks(snapshot, own, from, { run: from ? runKillSources(snapshot, from, own) : [], faster });
  if (!build) return null;
  if (build.nonCritBonus !== 0 || dilutesGasCrits(build)) return null;
  return build.critMultiplier < 1 ? { ...build, critMultiplier: 1 } : build;
}

/**
 * The most one trigger pull can deal in a run of at most `allowed` seconds (run-bound.ts), or in a fight of at most
 * `mostPulls` pulls, and the hit it was read from: every status at the most stacks its procs can reach, all of them at
 * once. They only ever add damage (cappedBuild): Viral and Magnetic amplify, Corrosive and Heat strip armour,
 * Puncture, Cold and Tau raise crit chance, crit damage and status chance.
 */
export function pullCeiling({ snapshot, scaled, options }: FightInput, capped: ResolvedBuild, allowed: number, mostPulls = Infinity): FightCeiling & { hit: EnemyHit; pulls: number } {
  const top = withStatusCaps(capped, allowed, mostPulls);
  const plain: HitOptions = { attenuation: options.attenuation };
  const hit = hitOnce(snapshot, top, scaled, plain);
  const context = hitContext(snapshot, top, scaled, plain);
  const pulls = sustainedPulls(top);
  const perPull = (entries: DotEntry[]): { health: number; shield: number } => {
    const rates = dotRates(context, entries, 1);
    return { health: rates.health / pulls, shield: rates.shield / pulls };
  };
  const chain = perPull(hit.dot.filter((entry) => entry.type === 'heat'));
  const ticking = hit.dot.filter((entry) => entry.type !== 'heat');
  // Statuses whose ticks land over the same seconds share their layers; the others may each tick where they weigh most (run-bound.ts `parts`).
  const classes = new Map<string, DotEntry[]>();
  for (const entry of ticking) {
    const timing = dotTimingOf(entry.type);
    const key = `${String(timing.delay)}|${String(timing.length)}`;
    classes.set(key, [...(classes.get(key) ?? []), entry]);
  }
  const ticks = hit.dot.find((entry) => entry.type === 'heat')?.ticks ?? 1;
  return {
    hit, pulls,
    ticking: hit.dot.map((entry) => {
      const rates = dotRates(context, [entry], 1);
      return { type: entry.type, ticks: entry.ticks, health: rates.health / pulls / entry.ticks, shield: rates.shield / pulls / entry.ticks };
    }),
    most: {
      pools: { overguard: scaled.overguard, shield: scaled.shield, health: scaled.health },
      direct: { overguard: hit.damagePerShotOverguard, shield: hit.damagePerShotShield, health: hit.damagePerShotHealth, bypass: hit.layerDps.bypass / pulls },
      dot: perPull(ticking),
      parts: [...classes.values()].map(perPull),
      heatPerSecond: { health: chain.health / ticks, shield: chain.shield / ticks },
      heatSeconds: ticks,
    },
  };
}

/**
 * Whether more Gas procs can deal less: past ten stacks the cloud's damage is the mean crit multiplier of its procs
 * (dot.ts dotEntry, `kept`), and a Gas proc that only a crit causes carries a higher one than the others, which more
 * status chance then dilute. No mod, arcane or weapon has such a proc; cappedBuild gives none for one.
 */
const dilutesGasCrits = (build: ResolvedBuild): boolean => build.forcedProcs.some((proc) => proc.requiresCrit && proc.type === 'gas');

/** Seconds of fight past which the statuses' windows are taken whole (withStatusCaps). */
export const WHOLE_WINDOWS = 8;

/**
 * The build with every status its procs cause at the most stacks a run of at most `allowed` seconds
 * can reach: the procs of the most pulls that fit in the status's window (a full magazine first),
 * at most `mostPulls`, up to its cap.
 */
function withStatusCaps(build: ResolvedBuild, allowed: number, mostPulls: number): ResolvedBuild {
  const duration = 1 + Math.max(-0.9, build.statusDurationBonus);
  const fresh = { ...build, startPhase: 0 };
  const pulls = sustainedPulls(build);
  const cycle = magazineCycle(build);
  // Cold is stepped on a grid (ColdTimeline, settledColdBonus), which can round its window up.
  const grid = Math.max(ColdTimeline.DT, Number.isFinite(cycle) ? cycle / 200 : 0);
  const windows = new Map<number, number>();
  const pullsIn = (life: number): number => {
    let count = windows.get(life);
    if (count === undefined) {
      count = Math.min(mostPulls, pullsBy(fresh, allowed < WHOLE_WINDOWS ? Math.min(allowed, life) : life));
      windows.set(life, count);
    }
    return count;
  };
  const stacks = (rate: number, life: number, cap: number): number => (rate > 0 ? Math.min(cap, (rate / pulls) * pullsIn(life)) : 0);
  const own = steadyProcRate(build, pulls);
  const cold = stacks(own('cold'), 6 * duration + grid, Infinity);
  let coldBonus = 0;
  if (cold > 0) coldBonus = cold >= 9.9 ? 1 : Math.min(0.5, 0.1 + 0.05 * cold);
  const raised: ResolvedBuild = {
    ...build,
    critChance: build.critChance + 0.05 * stacks(own('puncture'), 10 * duration, 5 + build.punctureCapBonus),
    critMultiplier: build.critMultiplier + coldBonus,
    statusChance: build.statusChance * (1 + Math.min(1, 0.1 * stacks(own('tau'), 8 * duration, 10))),
  };
  // The raised crit and status chance cause more of the other procs.
  const rate = steadyProcRate(raised, pulls);
  const given: DotContext = build.debuffs;
  const debuffs: DotContext = {
    ...given,
    viralStacks: Math.max(stacks(rate('viral'), 6 * duration, 10), given.viralStacks ?? 0),
    magneticStacks: Math.max(stacks(rate('magnetic'), 6 * duration, 10), given.magneticStacks ?? 0),
    corrosiveStacks: Math.max(stacks(rate('corrosive'), 8 * duration, 10 + build.corrosiveCapBonus), given.corrosiveStacks ?? 0),
    heatStrip: Math.max(0.5 * (1 - Math.exp(-stacks(rate('heat'), 6 * duration, Infinity))), given.heatStrip ?? 0),
  };
  return { ...raised, debuffs };
}

/**
 * The fewest seconds the run of kills of `hitEnemy` can take, as far as that is proven, at most
 * `limit`: 0 when nothing is. For a build whose first run is its score (pruning.ts pricedOnce).
 */
export function fewestRunSeconds(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions & { limit: number }): number {
  const kills = killsOf(options);
  const { limit } = options;
  if (kills === 1 || !Number.isFinite(limit) || limit <= 0) return 0;
  const input = { snapshot, build, scaled, options };
  const capped = cappedBuild(input, true);
  if (!capped) return 0;
  const ceiling = pullCeiling(input, capped, limit);
  const fresh = fromFullMagazine(capped);
  if (runTooLong(ceiling.most, fresh, kills, limit)) return limit;
  // A longer run needs fewer pulls and has more: the time where the two meet, from below.
  const needed = fewestPullsAt(ceiling.most, kills);
  let low = 0;
  let high = limit;
  for (let i = 0; i < 24; i++) {
    const middle = (low + high) / 2;
    if (needed(middle) > pullsFired(fresh, kills, middle)) low = middle;
    else high = middle;
  }
  return low;
}

/**
 * The highest score the steady mission room of a build can have (docs/formulas.md section 14, "A room that cannot be good
 * enough"), known before any fight is priced; Infinity where nothing is proven. For a build whose first run is its score
 * (pruning.ts pricedOnce). `floor`: only an answer below it is of use (mostRoomScore).
 */
export function mostSteadyRoom(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, { floor, ...options }: HitOptions & { mission: MissionOptions; floor?: number }): number {
  const ceiling = steadyRoomCeiling(snapshot, build, scaled, options);
  return ceiling ? mostRoomScore(ceiling, floor) : Infinity;
}

/** What mostSteadyRoom adds up (room-bound.ts RoomCeiling); null where nothing is proven. Exported for the tests of each step of the proof (docs/performance_research.md, appendix D). */
export function steadyRoomCeiling(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions & { mission: MissionOptions }): RoomCeiling | null {
  // Swings and explosions hit so many enemies at full strength that the bound says next to nothing; what arcanes and kitguns add is not covered.
  if (swingOf(build) || build.influence || explosionsOf(build).length || hasExtras(build) || Number.isNaN(scaled.health) || scaled.health <= 0) return null;
  const input = { snapshot, build, scaled, options };
  const capped = cappedBuild(input);
  if (!capped) return null;
  const { most, hit, pulls } = pullCeiling(input, capped, ROOM_SECONDS);
  const { movement } = movementOf({ options: options.mission, build, snapshot });
  const { falloff, reach } = rangeOf(build);
  const cycle = magazineCycle(build);
  return {
    options: options.mission,
    trigger: { fireRate: Math.max(0.01, build.fireRate), sustained: sustainedPulls(build), idle: Number.isFinite(cycle) ? cycle - magazineFireTime(build) : 0 },
    perPull: (seconds) => mostPerPull(most, seconds),
    spreads: spreadCeilings(build, hit.dot, { pulls, health: scaled.health }), chain: chainOf(build),
    ...(movement ? {} : { falloff }), reach,
  };
}

/**
 * What the procs of one pull deal those around the target at most: the Electricity, Gas and Blast entries of the ceiling's hit
 * (docs/performance_research.md appendix D, step 5). `dot` is the hit with every status at its cap, so each entry's `dps / pulls` is the most one
 * pull's procs of that type deal over all their ticks.
 */
function spreadCeilings(build: ResolvedBuild, dot: DotEntry[], { pulls, health }: { pulls: number; health: number }): SpreadCeiling[] {
  const duration = 1 + Math.max(-0.9, build.statusDurationBonus);
  // With range falloff the room reads a kill's Blast between two fights (KnotCurve), and a fight asked past its own kill
  // counts on at the rate of its last step, reload or not: the fire rate bounds that, not the trigger's real pulls.
  const between = knotScales(rangeOf(build).xMax).length > 1 ? Math.max(0.01, build.fireRate) / pulls : 1;
  const burns = dot.some((entry) => entry.type === 'gas');
  return dot.flatMap((entry): SpreadCeiling[] => {
    const perPull = entry.dps / pulls / health;
    if (entry.type === 'electricity') return [{ source: 'electricity', radius: 3, perPull }];
    // Every stack may burst at 300% instead of 30%. Where a Gas cloud burns, a fight can end before its first pull is over
    // (room.ts diesAt), and the kill still bursts one whole pull's stacks.
    if (entry.type === 'blast') return [{ source: 'blast', radius: 5, perPull: 10 * perPull * Math.max(1, between), ...(burns ? { perFight: 10 * perPull } : {}) }];
    if (entry.type !== 'gas') return [];
    // During the fight: the ticks on the target, whole (dps holds only the ten stacks kept).
    // The cloud left behind, seeded part: as much again, times the stacks over ten that the cloud's own tick is priced with.
    const stacks = entry.procsPerSecond * Math.max(entry.ticks, statusSeconds(build));
    // The cloud left behind, the merged tick's +1: a tick of one stack (tickDamage, more than the +1 alone) for each proc of the pull,
    // through the ticks left, at the most a stack's share of the +1 can be (6 x duration / ticks below ten stacks, a tenth past them).
    const plusOne = (entry.procsPerSecond / pulls) * entry.tickDamage * Math.max(0, entry.ticks - 1) * Math.max((6 * duration) / entry.ticks, 1 / GAS_CAP) / health;
    return [{ source: 'gas', radius: CLOUD_RADIUS, perPull: perPull * (1 + Math.max(1, stacks / GAS_CAP)) + plusOne }];
  });
}

/** A run abandoned before its last kill (HitOptions.giveUpSeconds): it reports no kill. */
const gaveUp = (hit: EnemyHit): EnemyHit => ({ ...hit, timeToKill: null, killsPerMinute: 0, gaveUp: true });

/**
 * Where in the magazine a fight of a run starts, the seconds of fire in one, and up to which second its steps are shared.
 * A trigger that never waits (melee) has fired fire rate x seconds pulls from any phase, so all its fights at the same stacks
 * are one: it gets no phase, runFight reuses the whole fight, and there are no steps to share.
 */
function magazinePlace(build: ResolvedBuild, asked: number | undefined): { phase: number | undefined; start: number; fireTime: number; limit: number } {
  if (neverIdle(build)) return { phase: undefined, start: 0, fireTime: Infinity, limit: 0 };
  const [start, fireTime] = [asked ?? 0, magazineFireTime(build)];
  return { phase: asked, start, fireTime, limit: fireTime - start };
}

/**
 * One fight of fightRun at the run sources' stacks it starts with (in `run` order), from the magazine
 * `phase` (undefined: the build's own). A fight longer than a source's timer is priced again at its
 * mean stacks. The build per stack count is resolved once; without run sources it is `build` itself.
 */
function runFight(
  { snapshot, build, scaled, options }: { snapshot: Snapshot; build: ResolvedBuild; scaled: ScaledEnemy; options: HitOptions },
  from: Build | undefined,
  run: BuildUpSource[],
): (stacks: number[], phase: number | undefined, allowed: number) => EnemyHit {
  const builds = new Map<string, ResolvedBuild>([[run.map((source) => source.stacks).join(','), build]]);
  const at = (stacks: number[]): ResolvedBuild => {
    const key = stacks.join(',');
    let found = builds.get(key);
    if (!found && from) {
      const next = resolveBuild(snapshot, { ...from, sourceStacks: { ...(from.sourceStacks ?? {}), ...Object.fromEntries(run.map((source, i) => [source.name, stacks[i]])) } });
      // Ammo buffs (ammoHit) priced the ammo cost for this build: the re-resolved ones keep it.
      found = build.ammo.buffs.length ? { ...next, ammo: build.ammo } : next;
      builds.set(key, found);
    }
    return found ?? build;
  };
  // The run's shared steps and fights per stack count (#364); not with `collect`, where the room
  // reads each fight's own record.
  const shared = killsOf(options) > 1 ? new Map<string, RunSteps & { whole?: EnemyHit; record?: CollectedFight }>() : null;
  const once = (stacks: number[], asked: number | undefined, allowed = Infinity): EnemyHit => {
    const resolved = at(stacks);
    const { phase, start, fireTime, limit } = magazinePlace(resolved, asked);
    const key = stacks.join(',');
    let mine = shared?.get(key);
    if (shared && !mine) {
      mine = { limit: 0, hits: new Map() };
      shared.set(key, mine);
    }
    // A fight that starts and ends inside one magazine fires every pull at the same time into it as
    // any other such fight at these stacks: the same fight. The room (collect) gets its record again.
    const whole = mine?.whole;
    if (whole && whole.timeToKill !== null && start + whole.timeToKill <= fireTime) {
      if (mine?.record) options.collect?.push(mine.record);
      return whole;
    }
    if (mine) mine.limit = limit;
    const hit = singleFight({ snapshot, build: phase === undefined ? resolved : { ...resolved, startPhase: phase }, scaled, options, allowed, steps: mine });
    if (mine && hit.timeToKill !== null && hit.timeToKill > 0 && start + hit.timeToKill <= fireTime) {
      mine.whole = hit;
      mine.record = options.collect?.at(-1);
    }
    return hit;
  };
  return (stacks, phase, allowed) => {
    const recorded = options.collect?.length ?? 0;
    // A fight that may be priced again at its mean stacks runs to its end: the second price could be the faster one.
    const hit = once(stacks, phase, stacks.some((count) => count > 0) ? Infinity : allowed);
    const seconds = hit.timeToKill;
    if (seconds === null || !run.some((source, i) => stacks[i] > 0 && seconds > source.seconds)) return hit;
    // Priced again at the mean stacks: the room keeps only that fight's record.
    options.collect?.splice(recorded);
    return once(run.map((source, i) => meanKillStacks(stacks[i], source.seconds, seconds)), phase);
  };
}

/** The stacks the next kill of a run starts with: what this fight's timer left, plus the kill's own (#357). */
export function nextKillStacks(source: BuildUpSource, start: number, seconds: number): number {
  return Math.min(source.cap ?? source.stacks, Math.max(0, start - Math.floor(seconds / source.seconds)) + 1);
}

/** The mean stacks over a fight of `seconds` that starts with `start` and loses one each `timer` seconds. */
function meanKillStacks(start: number, timer: number, seconds: number): number {
  let sum = 0;
  for (let lost = 0; lost < start && lost * timer < seconds; lost++) sum += (start - lost) * (Math.min((lost + 1) * timer, seconds) - lost * timer);
  return sum / seconds;
}

/** Seconds of one magazine cycle: firing, spool-up and reload (Infinity: it never reloads). */
export function magazineCycle(build: ResolvedBuild): number {
  const { cost } = build.ammo;
  return cost > 1e-9 ? magazineFireTime(build) + Math.max(0, build.spoolSeconds) + Math.max(0, build.reloadTime) : Infinity;
}

/** Seconds of fire in one magazine (Infinity: it never runs dry). */
function magazineFireTime(build: ResolvedBuild): number {
  const { cost } = build.ammo;
  return cost > 1e-9 ? Math.max(1, build.magazineSize) / cost / Math.max(0.01, build.fireRate) : Infinity;
}

/** The fight of one target (fightLengthHit) before it runs, or the settled hit when it cannot kill. */
function openFight(input: FightInput): SteadyFight | EnemyHit {
  const { snapshot, build, scaled, options, steps } = input;
  const full = steps?.full ?? hitOnce(snapshot, build, scaled, { ...options, at: Infinity });
  if (steps) steps.full = full;
  const { timeToKill } = full;
  if (timeToKill === null || timeToKill <= 0) return full;
  return new SteadyFight(input, { ...full, timeToKill });
}

/** One target's fight (fightLengthHit), from the trigger state `build.startPhase` says. */
function singleFight(input: FightInput): EnemyHit {
  const fight = openFight(input);
  const hit = fight instanceof SteadyFight ? fight.run() : fight;
  input.options.collect?.push({ fight: fight instanceof SteadyFight ? fight : null, hit });
  return hit;
}

/** A steady fight's Blast (SteadyFight.blastAt) with the seconds it took, for tests: null when it has no kill or no Blast. */
export function fightBlast(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions): { seconds: number; blast: BlastFight } | null {
  const fight = openFight({ snapshot, build, scaled, options });
  if (!(fight instanceof SteadyFight)) return null;
  const { timeToKill: seconds } = fight.run();
  const blast = seconds === null ? null : fight.blastAt(seconds);
  return seconds === null || blast === null ? null : { seconds, blast };
}

/** The pools of one enemy: the unit the room's `x` counts in. */
const poolsOf = (scaled: ScaledEnemy): number => scaled.overguard + scaled.shield + scaled.health;

/** The enemy with every pool `x` times as big: a target that needs `x` enemies' worth of damage (range falloff, #261). */
function scaledPools(scaled: ScaledEnemy, x: number): ScaledEnemy {
  return { ...scaled, health: scaled.health * x, shield: scaled.shield * x, overguard: scaled.overguard * x };
}

/** Gas procs per second of a hit: the cloud's radius grows with the stacks. */
const gasProcsOf = (dot: DotEntry[]): number => dot.find((entry) => entry.type === 'gas')?.procsPerSecond ?? 0;

/**
 * What Exodia Force, the residual zone, Corecracker's overspheres and Secondary Irradiate spread to the neighbours of a target that dies `seconds`
 * into the fight (groupClear prices the first three per kill), at the state halfway through it. The overspheres' damage is the
 * beams' whole (one neighbour); the room shares it among the neighbours in reach.
 */
export function extraSpreadOf(snapshot: Snapshot, input: ResolvedBuild, scaled: ScaledEnemy, seconds: number): number[] {
  const options: HitOptions = { steadyStatus: true, at: seconds / 2 };
  const { build, overguardBuild } = steadyBuilds(input, scaled, options);
  const context = hitContext(snapshot, build, scaled, options);
  const shot = shotDamage(context, overguardBuild);
  // Wiki (Exodia Force): critical hits and Condition Overload do not affect its damage. The room fades it with the distance to the player.
  const exodia = exodiaDpsOf(build, (shot.health / context.hit.averageCrit) * build.withoutOverload * sustainedPulls(build) * beamShare(build, Infinity)) * seconds;
  return [exodia, residualZoneDamage(context, seconds), oversphereDamage(context, 2), irradiatedDamage(context, seconds)];
}

/** The extras of a build that has any (Exodia Force, a residual zone, overspheres, Secondary Irradiate), else none. */
function extrasOf(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy): CurveFight['extrasAt'] {
  return hasExtras(build) ? (seconds: number) => extraSpreadOf(snapshot, build, scaled, seconds) : undefined;
}

/**
 * What Melee Influence deals each enemy in its radius per strike on the target (#389): the damage of every element the
 * strike procced ("affected enemies are also dealt damage equal to that element's damage from the original attack", crits and
 * Condition Overload included) and those procs' own damage over time. Faction damage counts once more on both (wiki: twice on
 * the hit, thrice on the procs). Priced as body hits, at the target's armour and Viral like every spread of the room.
 */
function influencePullOf(head: HitContext): Pick<PullDamage, 'strike' | 'dot' | 'arcs' | 'clouds'> {
  const build: ResolvedBuild = { ...head.build, hitZone: 'body' };
  const context = hitContext(head.snapshot, build, head.scaled, head.options);
  const { factionMultiplier, hit } = context;
  const dot = computeDot(head.snapshot, build, { scaled: head.scaled, context: context.debuffs, factionMultiplier });
  const pulls = sustainedPulls(build);
  const chanceOf = influenceChances(build, hit.critChance);
  const strike = projectileDamage(context).breakdown.reduce((sum, entry) => sum + entry.toHealth * chanceOf(entry.type), 0);
  const perPull = (...types: DamageType[]): number => dot.filter((entry) => types.includes(entry.type)).reduce((sum, entry) => sum + entry.dps, 0) * factionMultiplier / pulls;
  return {
    // A Blast stack pays its own hit; the bursts of the neighbours' stacks are left out.
    strike: strike * hit.averageCrit * build.multishot * factionMultiplier * factionMultiplier + perPull('blast'),
    dot: perPull('heat', 'toxin'), arcs: perPull('electricity'), clouds: perPull('gas'),
  };
}

/** One trigger pull's direct damage in whole enemies: 1 over the pulls it takes through every pool. */
function hitWorth(shot: ShotDamage, scaled: ScaledEnemy): number {
  const pulls = (pool: number, dealt: number): number => (pool > 0 ? pool / Math.max(1e-9, dealt) : 0);
  return 1 / (pulls(scaled.overguard, shot.overguard) + pulls(scaled.shield, shot.shield) + pulls(scaled.health, shot.health));
}

/** What single procs deal a neighbour in the state halfway through a fight of `seconds` (#389). */
function pullDamageOf(snapshot: Snapshot, input: ResolvedBuild, scaled: ScaledEnemy, seconds: number): PullDamage {
  const options: HitOptions = { steadyStatus: true, at: seconds / 2 };
  const { build, overguardBuild } = steadyBuilds(input, scaled, options);
  const context = hitContext(snapshot, build, scaled, options);
  const { debuffs, factionMultiplier } = context;
  const dot = computeDot(snapshot, build, { scaled, context: debuffs, factionMultiplier });
  const perPull = (...types: DamageType[]): number => dot.filter((entry) => types.includes(entry.type)).reduce((sum, entry) => sum + entry.dps, 0) / sustainedPulls(build);
  const spread = { ...NO_PULL, ...(build.influence ? influencePullOf(context) : {}), bleed: perPull('slash', 'heat', 'toxin'), shock: perPull('electricity'), hit: hitWorth(shotDamage(context, overguardBuild), scaled) };
  const gas = dot.find((entry) => entry.type === 'gas');
  if (!gas) return { ...spread, gasTick: 0 };
  // A sustained rate past ten stacks keeps only ten ticking (dot.ts): one stack's tick is the whole of what the kept ones deal.
  const stacks = gas.procsPerSecond * gas.ticks;
  return { ...spread, gasTick: (gas.dps / stacks) * Math.max(1, stacks / GAS_CAP) };
}

/** pullDamageOf for a build whose statuses outlive the target (Gas), spread off it (Melee Influence) or stay on the others a swing hit (#396), else none. */
function pullsOf(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy): CurveFight['pullAt'] {
  const rates = procRates(build, 1, 1);
  const procs = (type: DamageType): boolean => rates(type).natural + rates(type).forced > 0;
  const wanted = procs('gas') || swingOf(build) !== null || build.encumberChance > 0 || build.scourgeProcs > 0 || build.influence !== null;
  return wanted ? (seconds: number) => pullDamageOf(snapshot, build, scaled, seconds) : undefined;
}

/**
 * One trigger pull of an explosion on a neighbour at its centre (#411), in the neighbour's state halfway through a fight of
 * `seconds`: the state the explosion's own statuses (Viral, Corrosive, Magnetic, Heat...) have put it in, as pullDamageOf does
 * for a swing. `input` is the explosion as a build of its own (resolveExplosion), so nothing here is the bullet's.
 */
function blowOf(snapshot: Snapshot, input: ResolvedBuild, { scaled, attenuation }: { scaled: ScaledEnemy; attenuation: HitOptions['attenuation'] }, seconds: number): Blow {
  const options: HitOptions = { steadyStatus: true, at: seconds / 2 };
  const { build, overguardBuild } = steadyBuilds(input, scaled, options);
  const context = hitContext(snapshot, build, scaled, options);
  const { debuffs, factionMultiplier } = context;
  const pulls = sustainedPulls(build);
  const cap = resolveAttenuation(attenuation === undefined ? automaticAttenuation(scaled.enemy) : attenuation, scaled.health);
  const capped = (perShot: number): number => (cap ? (cappedDirect(cap, build, pulls, { dps: perShot * pulls, perShot }) * (1 - cap.flatDr)) / pulls : perShot);
  const whole = shotDamage(context, overguardBuild);
  const shot = { ...whole, overguard: capped(whole.overguard), shield: capped(whole.shield), health: capped(whole.health) };
  const hit = hitWorth(shot, scaled);
  // Statuses do not land on Overguard: only the pulls after it bring any.
  const pastOverguard = scaled.overguard > 0 ? Math.max(0, 1 - (scaled.overguard / Math.max(1e-9, shot.overguard)) * hit) : 1;
  const landing = cap ? pastOverguard * (1 - cap.flatDr) * (1 - cap.statusDr) : pastOverguard;
  const dot = computeDot(snapshot, build, { scaled, context: debuffs, factionMultiplier });
  const perPull = (...types: DamageType[]): number => (landing * dot.filter((entry) => types.includes(entry.type)).reduce((sum, entry) => sum + entry.dps, 0)) / pulls;
  // A stack hurts its holder for 30%; ten at once also deal 300% each to everyone else within 5 m (blastPendingOf).
  const blast = perPull('blast');
  const fuse = 1.5 * (1 + Math.max(-0.9, build.statusDurationBonus));
  const stacks = blast > 0 ? ((dot.find((entry) => entry.type === 'blast')?.procsPerSecond ?? 0) / pulls) * Math.max(1, pullsBy(build, seconds) - pullsBy(build, Math.max(0, seconds - fuse))) : 0;
  const reach = atLeastTen(stacks);
  return { hit, burst: reach > 1e-4 ? 10 * blast * reach : 0, strike: blast, dot: perPull('slash', 'heat', 'toxin'), arcs: perPull('electricity'), clouds: perPull('gas') };
}

/** The explosions of the attack fired as the room plays them (#411), for the steady estimate and the simulation alike. */
function explosionsIn(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, attenuation: HitOptions['attenuation']): Explosion[] {
  const scale = build.blastRadiusMultiplier;
  return explosionsOf(build).map((attack) => {
    const own = resolveExplosion(snapshot, build, attack);
    const { start, end, reduction } = attack.falloff;
    const { magazineSize, fireRate, reloadTime, ammo, spoolSeconds } = own;
    const gas = procRates(own, sustainedPulls(own), hitProfile(own, scaled.enemy.faction).critChance)('gas');
    return {
      radius: end * scale, falloff: { start: start * scale, end: end * scale, reduction }, flatShare: own.flatShare,
      pulls: (seconds, startPhase) => Math.max(1, pullsBy({ magazineSize, fireRate, reloadTime, ammo, spoolSeconds, startPhase }, seconds)), lasts: statusSeconds(own), gas: gasCloudOf(own, gas.natural + gas.forced),
      blowAt: blowCurve((seconds) => blowOf(snapshot, own, { scaled, attenuation }, seconds), 1 / Math.max(0.01, own.fireRate)),
    };
  });
}

/** The room of these curves, with the test hooks of the hit options. */
function priceRoom(options: HitOptions, scaled: ScaledEnemy, input: Omit<RoomInput, 'options' | 'radii' | 'noAoe' | 'health' | 'explosions'> & { snapshot: Snapshot }): { room: MissionResult; warnings: string[] } {
  if (!options.mission) throw new Error('priceRoom without room options');
  options.missionHook?.curves?.(input.curves);
  return roomOf({ ...input, health: scaled.health, explosions: explosionsIn(input.snapshot, input.build, scaled, options.attenuation), options: options.mission, radii: options.missionHook?.radii, noAoe: options.missionHook?.noAoe }, options.missionHook?.setup);
}

/** What a steady room needs besides the fights: the build, the target, the hit options and the hit of the run. */
interface SteadyRoomInput { snapshot: Snapshot; build: ResolvedBuild; scaled: ScaledEnemy; options: HitOptions & { mission: MissionOptions }; hit: EnemyHit }

/** The curves of one run of steady fights, each starting where the magazine cycle stood when the last one died. */
function steadyCurves(input: SteadyRoomInput, fights: CollectedFight[], cycle: number): FightCurve[] {
  const { snapshot, build, scaled } = input;
  const extrasAt = extrasOf(snapshot, build, scaled);
  const pullAt = pullsOf(snapshot, build, scaled);
  let phase = 0;
  return fights.map(({ fight, hit: fought }) => {
    const seconds = fought.timeToKill;
    const trace = fight?.trace;
    const at = phase;
    phase = nextPhase(phase, seconds, cycle);
    if (!fight || !trace) return new LinearCurve(seconds, fought.totalDps / poolsOf(scaled), () => [0, 0, 0, 0, 0, 0], { phase: at });
    return new TraceCurve({ points: trace, seconds, blastAt: (at2) => fight.blastBy(at2), extrasAt, pullAt }, at, poolsOf(scaled));
  });
}

/**
 * The room of a steady run (fightLengthHit): a curve per fight of the run. With range falloff a target is a fight against
 * pools scaled by 1 / f, so the run is repeated against a few scales (knotScales) and KnotCurve reads between them; the
 * unscaled fights the hit ran anyway are the first knot.
 */
function steadyRoom(input: SteadyRoomInput, collected: CollectedFight[]): { room: MissionResult; warnings: string[] } {
  const { snapshot, build, scaled, options, hit } = input;
  const cycle = magazineCycle(build);
  const scales = knotScales(rangeOf(build).xMax);
  let curves = steadyCurves(input, collected, cycle);
  if (scales.length > 1) {
    const knots = scales.map((scale, k) => {
      if (k === 0) return { scale, curves };
      const fights: CollectedFight[] = [];
      fightLengthHit(snapshot, build, scaledPools(scaled, scale), { ...options, mission: undefined, collect: fights });
      return { scale, curves: steadyCurves(input, fights, cycle) };
    });
    curves = [new KnotCurve(knots, cycle)];
  }
  return priceRoom(options, scaled, { curves, build, snapshot, gasProcs: gasProcsOf(hit.dot), cycle });
}

/** The curves of a simulated run of kills: the first fight (which may not kill) and the ones after it. */
function simulatedCurves(context: HitContext, shot: { first: SimulationResult; fights: SimFight[] }, cycle: number): FightCurve[] {
  const { snapshot, build, scaled } = context;
  const { first, fights } = shot;
  const extrasAt = extrasOf(snapshot, build, scaled);
  const pullAt = pullsOf(snapshot, build, scaled);
  const found: { points: TracePoint[]; seconds: number | null }[] = first.timeToKill === null
    ? [{ points: first.trace ?? [], seconds: null }]
    : fights.map((fight) => ({ points: fight.trace ?? [], seconds: fight.seconds }));
  let phase = 0;
  return found.map(({ points, seconds }) => {
    const at = phase;
    phase = nextPhase(phase, seconds, cycle);
    return new TraceCurve({ points, seconds, extrasAt, pullAt }, at, poolsOf(scaled));
  });
}

/** The room of a simulated run: the traces of its fights, repeated against scaled pools (as steadyRoom) when the range falloff needs them. */
function simulatedRoom(context: HitContext, shot: { run: SimulationOptions; first: SimulationResult; fights: SimFight[] }, estimate: number | null): { room: MissionResult; warnings: string[] } | undefined {
  const { snapshot, build, scaled, options } = context;
  if (!options.mission) return undefined;
  const cycle = magazineCycle(build);
  const scales = knotScales(rangeOf(build).xMax);
  let curves = simulatedCurves(context, shot, cycle);
  if (scales.length > 1) {
    const knots = scales.map((scale, k) => {
      if (k === 0) return { scale, curves };
      const bigger = { ...context, scaled: scaledPools(scaled, scale) };
      // No room fight can use more than the run's 60 s.
      const run = { ...shot.run, estimate: Math.min(ROOM_SECONDS, (estimate ?? 30) * scale), maxSeconds: ROOM_SECONDS, trace: true };
      const stepped = new RunFights(snapshot, build, bigger.scaled);
      const first = stepped.next(run);
      return { scale, curves: simulatedCurves(context, { first, fights: killRun(bigger, run, first, stepped).fights }, cycle) };
    });
    curves = [new KnotCurve(knots, cycle)];
  }
  return priceRoom(options, scaled, { curves, build, snapshot, gasProcs: gasProcsOf(hitDot(context)), cycle });
}

/** The room of a plain hit (no statuses over time): a target needs `x` kill times, and the spread of the settled fight grows in proportion. */
function plainRoom(context: HitContext, hit: { kill: Kill; dot: DotEntry[]; totalDps: number }): { room: MissionResult; warnings: string[] } | undefined {
  const { snapshot, build, scaled, options } = context;
  if (!options.mission) return undefined;
  const { dot } = hit;
  const seconds = hit.kill.timeToKill;
  const rate = (type: string): number => dot.filter((entry) => entry.type === type).reduce((sum, entry) => sum + entry.dps, 0);
  const extrasAt = extrasOf(snapshot, build, scaled);
  const pullAt = pullsOf(snapshot, build, scaled);
  const spread = (at: number): number[] => [rate('electricity') * at, rate('gas') * at, blastPendingOf(build, dot, at), ...(extrasAt ? extrasAt(at) : [0, 0, 0])];
  const curve = new LinearCurve(seconds, hit.totalDps / poolsOf(scaled), spread, { pullAt });
  return priceRoom(options, scaled, { curves: [curve], build, snapshot, gasProcs: gasProcsOf(dot), cycle: magazineCycle(build) });
}

/** What a fight is about: the build, the target and the hit options. */
interface FightInput { snapshot: Snapshot; build: ResolvedBuild; scaled: ScaledEnemy; options: HitOptions; steps?: RunSteps; /** The seconds this fight may take before its run is given up (fightRun). */ allowed?: number }

/**
 * The hits the fights of one run share (fightRun). The grid depends on the time alone (#352), so
 * every fight has the same steps, and a step that ends before this fight's first reload sees what
 * the first fight saw in it: the same pulls at the same times, nothing fired before the fight. The
 * settled hit (at Infinity) is the same for all of them. `limit`: this fight's seconds to its
 * first reload; `hits` by step, shared by the run.
 */
interface RunSteps { limit: number; hits: Map<string, StepHit>; full?: EnemyHit; /** What the steps of every fight at these stacks share (step-rates.ts); null where they are priced one by one. */ rates?: StepRates | null }

/** What a step of a fight reads from its hit: the layer rates, and the DoT where the fight records what it spreads. */
type StepHit = Pick<EnemyHit, 'layerDps' | 'dot'>;

/** The steady fight's first step, and the longest one early in the fight (#352). */
const FIRST_STEP = 0.05;
const LONGEST_STEP = 0.5;

/**
 * The steady estimate's fight in time steps (fightLengthHit): each step spends its damage on the
 * pools at the state its midpoint reaches, until the kill or the settled state.
 */
class SteadyFight {
  readonly input: FightInput;
  /** The fight at the settled state, killing in `timeToKill`. */
  readonly full: EnemyHit & { timeToKill: number };
  readonly sustained: number;
  pools: Layers;
  /** The pools after the last step tried. */
  after: Layers;
  readonly total: number;
  /** Past this the state no longer changes (Infinity with a Heat chain, which keeps growing). */
  readonly settled: number;
  /** Where the state jumps (the DoT delays, Blast's window, and with Heat its strip steps). */
  readonly breaks: number[];
  readonly cycle: number;
  /** Seconds of a cycle the trigger does not fire. */
  readonly idle: number;
  t = 0;
  /** Electricity and Gas damage dealt so far (what the group clear spreads), up to `chainAt` seconds, and the rate since. */
  chain = 0;
  chainAt = 0;
  chainRate = 0;
  /** The Blast stretches up to `chainAt`, and the one since (Blast priced per step like the chain, #249). */
  blastSegments: BlastSegment[] = [];
  blastRate: BlastRate | null = null;
  step: number;
  /** Whether the settled rate was checked for a kill at all (run). */
  checked = false;
  /** The layer rates of the last step priced (progress). */
  rates: LayerDps = { overguard: 0, shield: 0, health: 0, bypass: 0 };
  /** Cold stepped through this fight as the simulation steps it (null: no Cold procs), built on first use. */
  cold: ColdTimeline | null | undefined;
  ownRates: StepRates | null | undefined;
  /** The room's trace (HitOptions.collect): the pools left and the Electricity and Gas dealt, after each step. Null: not asked, nothing is recorded. */
  readonly trace: TracePoint[] | null;
  split: { electricity: number; gas: number } = { electricity: 0, gas: 0 };
  splitRate: { electricity: number; gas: number } = { electricity: 0, gas: 0 };

  constructor(input: FightInput, full: EnemyHit & { timeToKill: number }) {
    const { build, scaled } = input;
    this.input = input;
    this.full = full;
    this.sustained = sustainedPulls(build);
    this.pools = { overguard: scaled.overguard, shield: scaled.shield, health: scaled.health };
    this.after = this.pools;
    this.total = this.pools.overguard + this.pools.shield + this.pools.health;
    this.trace = input.options.collect ? [{ t: 0, left: this.total, electricity: 0, gas: 0 }] : null;
    // Corrosive's 8 s is the longest timer; Heat ticks 1 s late and Blast lands 1.5 s late.
    const duration = 1 + Math.max(-0.9, build.statusDurationBonus);
    // A refreshing Heat chain keeps growing, so with Heat the fight never settles: step to the kill.
    this.settled = full.dot.some((entry) => entry.type === 'heat' && entry.procsPerSecond > 0) ? Infinity : 8 * duration + 1.5;
    // Steps end where the state jumps, so no midpoint lands on the wrong side of one. Heat's strip
    // steps move with Status Duration; they only cut the grid of a build with a Heat chain.
    const heat: number[] = Number.isFinite(this.settled) ? [] : [0.5 * duration, duration, 1.5 * duration, 2 * duration];
    this.breaks = [...heat, 1, 1.5, 1.75].sort((x, y) => x - y);
    this.step = FIRST_STEP;
    this.cycle = magazineCycle(build);
    this.idle = Math.max(0, build.spoolSeconds) + Math.max(0, build.reloadTime);
  }

  /** totalDps is the pools over the kill time, as everywhere else. */
  finish(seconds: number): EnemyHit {
    const { build } = this.input;
    const { full } = this;
    this.closeTrace(seconds);
    return {
      ...full, timeToKill: seconds, shotsToKill: pullsBy(build, seconds), killsPerMinute: killRate(build, pullsBy(build, seconds)), totalDps: (full.totalDps * full.timeToKill) / seconds,
      groupTimeToKill: this.groupAt(seconds),
    };
  }

  /**
   * The group clear of a fight that took `seconds` (#240): the settled hit prices it at its own,
   * faster kill (every status up, no first magazine), so the group is priced again over this kill.
   */
  groupAt(seconds: number): number | null {
    const { snapshot, build, scaled, options } = this.input;
    if (this.full.groupTimeToKill === null) return null;
    const chainDamage = this.chain + this.chainRate * Math.max(0, seconds - this.chainAt);
    const blast = this.blastAt(seconds);
    // The group clear is priced at the fight's midpoint (#242). The Blast stacks are the reason: the bursts land through the armour and Viral of the moment, spread over the fight, and the settled state (at: Infinity) priced them 1.4-1.5x too strong against Bombard, the end of the fight (at: seconds) 1.25-1.4x. `at` also sets the state of the overspheres, the residual zone and Exodia Force in groupClear, so their group estimates move too (Corecracker vs Bombard 30: simulated/steady 1.23 on main, 1.01 here). Blast no longer reads it: its bursts are priced per step (#249, blastAt).
    return hitOnce(snapshot, build, scaled, { ...options, at: seconds / 2, fight: { seconds, chainDamage, blast } }).groupTimeToKill;
  }

  /** The Blast of a fight that took `seconds`: each step's procs burst through the armour and Viral of that step (blastFightOf); the fuse's stacks are the pulls fired in the kill's last fuse, as blastPendingOf counts them. */
  blastAt(seconds: number, killBurst?: number): BlastFight | null {
    const { build } = this.input;
    const rate = this.blastRate;
    // Blast procs depend on the build alone, so a step has them or none does.
    if (!rate) return null;
    const known = rate;
    const tail = seconds > this.chainAt ? [{ from: this.chainAt, to: seconds, procs: rate.procs, burst: rate.burst }] : [];
    const fuse = 1.5 * (1 + Math.max(-0.9, build.statusDurationBonus));
    const pulls = pullsBy(build, seconds) - pullsBy(build, Math.max(0, seconds - fuse));
    return blastFightOf([...this.blastSegments, ...tail], seconds, { perPull: known.perPull, pulls, killBurst: killBurst ?? known.burst });
  }

  /** The Blast burst of the fight if the target died at `seconds` (the room's curve): the kill is priced at the stretch that contains it, not the last one. */
  blastBy(seconds: number): number {
    const stretch = seconds >= this.chainAt ? undefined : this.blastSegments.find((segment) => segment.to >= seconds)?.burst;
    const blast = this.blastAt(seconds, stretch);
    return blast === null ? 0 : blendBlast(blast);
  }

  /** Whether the fight records what it spreads: the group clear asks for it, and so does the room's trace. */
  spreads(): boolean {
    return (this.input.options.targets ?? 1) > 1 || this.trace !== null;
  }

  /** One point of the room's trace at `to`, the Electricity and Gas of the stretch since `chainAt` added (call before `chainAt` moves). */
  recordTo(to: number): void {
    const { trace } = this;
    if (!trace) return;
    this.split.electricity += this.splitRate.electricity * (to - this.chainAt);
    this.split.gas += this.splitRate.gas * (to - this.chainAt);
    trace.push({ t: to, left: this.pools.overguard + this.pools.shield + this.pools.health, electricity: this.split.electricity, gas: this.split.gas });
  }

  /** The last point of the trace: the target dead at `seconds`. */
  closeTrace(seconds: number): void {
    const { trace } = this;
    if (!trace) return;
    const since = Math.max(0, seconds - this.chainAt);
    const at = Math.max(seconds, trace[trace.length - 1].t);
    trace.push({ t: at, left: 0, electricity: this.split.electricity + this.splitRate.electricity * since, gas: this.split.gas + this.splitRate.gas * since });
  }

  /** The Blast of a step or settled stretch (blastStretchOf). */
  blastRateOf(hit: Pick<EnemyHit, 'dot'>, firing: number, beam: number): BlastRate | null {
    const entry = hit.dot.find((candidate) => candidate.type === 'blast');
    if (!entry) return null;
    return blastStretchOf(entry, firing, beam, this.sustained);
  }

  /**
   * Midpoint rule: the state halfway through a step, with the pulls the trigger fired in it.
   * Spends the step on a copy of the pools; the kill's seconds into the step, or null.
   */
  progress(a: number, b: number): number | null {
    const { snapshot, build, scaled, options, steps } = this.input;
    const firing = (pullsBy(build, b) - pullsBy(build, a)) / ((b - a) * this.sustained);
    const key = steps && b <= steps.limit ? `${String(a)}|${String(b)}` : null;
    let hit = key === null ? undefined : steps?.hits.get(key);
    if (!hit) {
      if (this.cold === undefined) this.cold = ColdTimeline.of(build);
      const coldBonus = this.cold?.bonus(a, b);
      const step = { at: (a + b) / 2, span: (b - a) / 2, firing, beam: beamShare(build, a, b), ...(coldBonus === undefined ? {} : { coldBonus }) };
      hit = this.stepRates()?.at(build, step) ?? hitOnce(snapshot, build, scaled, { ...options, ...step });
      if (key !== null) steps?.hits.set(key, hit);
    }
    this.after = { ...this.pools };
    // The step's DoT already carries the beam ramp of the fire that seeded it (hitDot).
    this.chainRate = this.spreads() ? beamed(hit.dot, 1) : 0;
    this.blastRate = this.spreads() ? this.blastRateOf(hit, firing, beamShare(build, a, b)) : null;
    if (this.trace) this.splitRate = beamedEach(hit.dot, 1);
    this.rates = hit.layerDps;
    return spendLayers(this.after, b - a, hit.layerDps);
  }

  /** The fixed part of the fight's steps, shared by the run's fights at the same stacks. Null: a step needs more of its hit than the layer rates. */
  stepRates(): StepRates | null {
    const { snapshot, build, scaled, options, steps } = this.input;
    if (this.spreads()) return null;
    const known = steps ? steps.rates : this.ownRates;
    if (known !== undefined) return known;
    const rates = StepRates.of(snapshot, build, scaled, options);
    if (steps) steps.rates = rates;
    else this.ownRates = rates;
    return rates;
  }

  /**
   * Settled, Cold's freeze and cap act on the stacks inside each magazine, not on their mean over
   * the cycle: price the cycle with the Cold bonus its shots average (settledColdBonus, #68).
   */
  cycleRates(): LayerDps {
    const { snapshot, build, scaled, options } = this.input;
    const coldBonus = settledColdBonus(build, this.cycle);
    return coldBonus === null ? this.full.layerDps : hitOnce(snapshot, build, scaled, { ...options, at: Infinity, coldBonus }).layerDps;
  }

  /** Closes the Blast stretch since `chainAt` at `to`. */
  commitBlast(to: number): void {
    const rate = this.blastRate;
    if (rate && to > this.chainAt) this.blastSegments.push({ from: this.chainAt, to, procs: rate.procs, burst: rate.burst });
  }

  /**
   * The next grid point (#352). The grid depends on the time alone, never on the build's stats, so a
   * stat that only helps cannot move the steps and with them the error: the first steps are short,
   * each is 1.6x the last, none longer than the fight so far (a midpoint far ahead would see a Heat
   * chain that big), at most LONGEST_STEP (an eighth of the time once that is longer, so a long
   * build-up fits in the 48 steps). The status windows are averaged over each step (span), so a step
   * near a whole magazine cycle no longer sees one phase of it every time (the aliasing of #62, which
   * a fifth-of-a-cycle cap used to avoid).
   */
  stepEnd(): number {
    const { t } = this;
    const length = Math.min(this.step, Math.max(FIRST_STEP, t), Math.max(LONGEST_STEP, t / 8));
    return Math.min(t + length, this.breaks.find((x) => x > t + 1e-9) ?? Infinity);
  }

  /** One step: the finished fight when it kills in it, else null with the pools spent. */
  advance(): EnemyHit | null {
    const { t } = this;
    const next = this.stepEnd();
    const kill = this.progress(t, next);
    if (kill !== null) return this.finish(t + this.killIn(next - t, kill));
    this.pools = this.after;
    if (this.pools.overguard + this.pools.shield + this.pools.health <= 1e-3 * this.total) return this.finish(next);
    this.chain += this.chainRate * (next - this.chainAt);
    this.commitBlast(next);
    this.recordTo(next);
    this.chainAt = next;
    this.t = next;
    this.step *= 1.6;
    return null;
  }

  /**
   * The kill inside a step of `length` seconds that kills `kill` seconds into it: the step is cut at
   * the kill (the pulls and the midpoint depend on where it ends), found as a root (killRoot). A
   * shorter step has an earlier midpoint and less DoT, so shrinking onto each estimate fell just
   * short every time; a step that fell short was booked and the kill came a step later (#352: Soma
   * Prime died 0.04% later with more Status Duration). The last call prices the step that kills.
   */
  killIn(length: number, kill: number): number {
    const { t } = this;
    return killRoot((end) => {
      this.progress(t, t + end);
      return spendLayers({ ...this.pools }, Infinity, this.rates) ?? Infinity;
    }, length, kill);
  }

  /**
   * The given-up hit when the target, not dead by `t`, has outlasted FightInput.allowed. The settled
   * rest of run() can end at the last shot before a reload, so only the time past one counts.
   */
  tooSlow(): EnemyHit | null {
    return this.t - this.idle > (this.input.allowed ?? Infinity) ? gaveUp(this.full) : null;
  }

  run(): EnemyHit {
    const { build } = this.input;
    // The grid runs to the kill (#352): skipping whole magazine cycles once settled started the last
    // steps at a time that moved with Status Duration. A build whose settled rate never kills stops there.
    for (let i = 0; i < 48; i++) {
      if (this.t >= this.settled && !this.checked) {
        this.checked = true;
        if (spendLayers({ ...this.pools }, Infinity, this.cycleRates()) === null) break;
      }
      const done = this.advance() ?? this.tooSlow();
      if (done) return done;
    }
    // The rest at the settled rate: the pulls it needs, then the time to fire them with whole reloads.
    const rest = spendLayers(this.pools, Infinity, this.t >= this.settled ? this.cycleRates() : this.full.layerDps) ?? Infinity;
    return this.finish(secondsToFire(build, pullsBy(build, this.t) + rest * this.sustained));
  }
}

/**
 * Where a step cut at `e` seconds kills exactly at its end: the root of e - lasts(e), where
 * lasts(e) is how long the pools last at the rates of the step cut at e (positive when that step
 * kills inside it). Fixed-point steps (e = lasts(e)) until the root is bracketed, then Illinois
 * regula falsi; to a millionth of the step, at most 16 tries. While the gun reloads, the pulls so
 * far would need almost forever: such a try only says "later" and the bracket is halved, because
 * interpolating against it stalls (#420). Where the time jumps past the root, or the tries run out,
 * the kill is the bracket's upper end, by which the target is dead. Mirrored in gpu-search.js
 * (killIn, and flattened in the shader).
 */
export function killRoot(lasts: (end: number) => number, length: number, kill: number): number {
  let low = 0;
  let lowF = Number.NaN;
  let high = length;
  let highF = length - kill;
  let end = kill;
  let side = 0;
  for (let k = 0; k < 16 && high - low > 1e-6 * length; k++) {
    const found = lasts(end);
    const f = end - found;
    if (Math.abs(f) <= 1e-6 * length) return found;
    if (f > 0) {
      [high, highF] = [end, f];
      if (side > 0) lowF /= 2;
      side = 1;
    } else {
      [low, lowF] = [end, f];
      if (side < 0) highF /= 2;
      side = -1;
    }
    if (Number.isNaN(lowF)) end = found;
    else if (lowF > -length) end = (low * highF - high * lowF) / (highF - lowF);
    else end = (low + high) / 2;
  }
  lasts(high);
  return high;
}

/** The Electricity and Gas damage per second (what spreads to a group) of a hit's DoT, at a beam's share of full damage. */
function beamed(dot: DotEntry[], beam: number): number {
  return beam * dot.filter((entry) => entry.type === 'electricity' || entry.type === 'gas').reduce((sum, entry) => sum + entry.dps, 0);
}

/** The Electricity and Gas damage per second each, at a beam's share of full damage (the room's trace; `beamed` is their sum). */
function beamedEach(dot: DotEntry[], beam: number): { electricity: number; gas: number } {
  const of = (type: string): number => beam * dot.filter((entry) => entry.type === type).reduce((sum, entry) => sum + entry.dps, 0);
  return { electricity: of('electricity'), gas: of('gas') };
}

/** Seconds to fire `pulls` trigger pulls from the start of a fight (the inverse of dot.ts pullsBy). */
function secondsToFire(build: ResolvedBuild, pulls: number): number {
  const { cost } = build.ammo;
  if (!exceeds(cost, 1e-9)) return pulls / build.fireRate;
  const perMagazine = Math.max(1, build.magazineSize) / cost;
  const cycle = magazineCycle(build);
  // From a later kill's start: the pulls fired since the cycle began, then back to its seconds.
  const phase = build.startPhase ?? 0;
  const total = pulls + (phase > 0 ? pullsBy({ ...build, startPhase: 0 }, phase) : 0);
  const cycles = Math.max(0, Math.ceil(total / perMagazine - 1e-9) - 1);
  return cycles * cycle + (total - cycles * perMagazine) / build.fireRate - phase;
}

/**
 * Kills per minute when the targets keep coming: the next one is shot as soon as the last dies
 * (no switch time) and starts with no statuses. Shots per kill at the sustained pull rate, so a
 * kill that starts mid-magazine pays its share of the reloads.
 */
function killRate(build: ResolvedBuild, shots: number): number {
  return Number.isFinite(shots) && shots > 0 ? (60 * sustainedPulls(build)) / shots : 0;
}

/** Share of a ramp reached `seconds` in: 0 before `delay`, then rising to 1 over `length` (0: a step). */
export function rampAt(seconds: number, delay: number, length: number): number {
  if (seconds === Infinity) return 1;
  const after = seconds - delay;
  if (after < 0) return 0;
  return length <= 0 ? 1 : Math.min(1, after / length);
}

/**
 * Seconds' worth of sustained fire in the `life` seconds up to `seconds` into the fight: what a
 * status with that duration has collected. Early on less than `life`, inside a magazine more.
 */
export function firedWithin(build: ResolvedBuild, seconds: number, life: number, half = 0): number {
  if (seconds === Infinity) return life;
  if (half <= 0 || life === Infinity) return (pullsBy(build, seconds) - pullsBy(build, seconds - life)) / sustainedPulls(build);
  // The mean over [seconds - half, seconds + half]: pullsBy integrated in closed form (dot.ts pullsIntegral).
  const area = (from: number, to: number): number => pullsIntegral(build, to) - pullsIntegral(build, from);
  const fired = area(seconds - half, seconds + half) - area(seconds - half - life, seconds + half - life);
  return fired / (2 * half) / sustainedPulls(build);
}

/**
 * firedWithin averaged over the pulls of the step [seconds - half, seconds + half] rather than over
 * its time: what the hits of that step see. Stacks are highest while the trigger fires and the hits
 * land only then, so the time mean prices them too low near a reload (#352). With P = pullsBy and
 * p its rate, the mean is (integral of (P(t) - P(t - life)) p(t) dt) / (P(b) - P(a)): the first part
 * is (P(b)^2 - P(a)^2) / 2, the second the fire rate times the integral of P(t - life) over the firing
 * stretches. A step with no pulls falls back to the time mean.
 */
export function pulledWithin(build: ResolvedBuild, seconds: number, life: number, half: number): number {
  if (seconds === Infinity) return life;
  if (half <= 0 || life === Infinity) return firedWithin(build, seconds, life);
  const from = seconds - half;
  const to = seconds + half;
  const pulled = pullsBy(build, to) - pullsBy(build, from);
  if (!isPositive(pulled)) return firedWithin(build, seconds, life, half);
  const own = (pullsBy(build, to) ** 2 - pullsBy(build, from) ** 2) / 2;
  const behind = firingStretches(build, from, to)
    .reduce((sum, [a, b]) => sum + build.fireRate * (pullsIntegral(build, b - life) - pullsIntegral(build, a - life)), 0);
  return (own - behind) / pulled / sustainedPulls(build);
}

/**
 * Beam ramp (simulate.ts): a held beam starts at a share of full damage and climbs to full over
 * 0.6 s of firing; a reload longer than 0.8 s lets it decay (over 2 s), so each magazine climbs
 * again from there. The share averaged over the fire between `from` and `to` seconds into the
 * fight, weighted by the pulls; `from` = Infinity: averaged over a later magazine.
 */
export function beamShare(build: ResolvedBuild, from: number, to = Infinity): number {
  const start = beamStart(build);
  // A beam that starts at full damage (Furis's Incarnon form) has no ramp to average: 0 / 0 below.
  if (start === null || start >= 1) return 1;
  const fireTime = magazineFireTime(build);
  const reload = Math.max(0, build.reloadTime) + Math.max(0, build.spoolSeconds);
  const restart = Math.max(start, 1 - ((1 - start) * Math.max(0, reload - BEAM_DECAY_DELAY)) / BEAM_DECAY_TIME);
  // The share summed over the first `x` seconds of a magazine that starts at `level`.
  const area = (level: number, x: number): number => {
    const rising = Math.min(x, ((1 - level) * BEAM_RAMP_TIME) / (1 - start));
    return rising * level + ((1 - start) * rising * rising) / (2 * BEAM_RAMP_TIME) + (x - rising);
  };
  if (from === Infinity) return Number.isFinite(fireTime) ? area(restart, fireTime) / fireTime : 1;
  const cycle = fireTime + reload;
  if (!Number.isFinite(cycle)) return (area(start, to) - area(start, from)) / (to - from);
  return cycledBeamShare({ fireTime, cycle, from, to }, (c, x) => area(c === 0 ? start : restart, x));
}

/** The beam share over magazine cycles between `from` and `to`; `area(c, x)` sums cycle c's first x seconds. */
function cycledBeamShare(span: { fireTime: number; cycle: number; from: number; to: number }, area: (c: number, x: number) => number): number {
  const { fireTime, cycle, from, to } = span;
  let summed = 0;
  let fired = 0;
  for (let c = Math.floor(from / cycle); c * cycle < to; c++) {
    const lo = Math.max(from, c * cycle) - c * cycle;
    const hi = Math.min(to, c * cycle + fireTime) - c * cycle;
    if (hi <= lo) continue;
    summed += area(c, hi) - area(c, lo);
    fired += hi - lo;
  }
  return fired > 0 ? summed / fired : 1;
}

/** DoT seconds after the proc before ticking, and how long it ticks (simulate.ts). */
const DOT_TIMING: Record<string, { delay: number; length: number }> = {
  // Electricity and Gas tick at once, the others from 1 s (wiki: Damage over Time).
  slash: { delay: 1, length: 6 },
  toxin: { delay: 1, length: 6 },
  heat: { delay: 1, length: 6 },
  // A single hit: the procs of a short window 1.5 s back.
  blast: { delay: 1.5, length: 0.25 },
};

/** When a status ticks: Electricity and Gas at once, for six seconds before Status Duration. */
export const dotTimingOf = (type: string): { delay: number; length: number } => lookup(DOT_TIMING, type) ?? { delay: 0, length: 6 };

/** What every part of one hit needs: the build in this state, the target and the debuffs on it. */
interface HitContext {
  snapshot: Snapshot;
  build: ResolvedBuild;
  scaled: ScaledEnemy;
  options: HitOptions;
  warnings: string[];
  hit: HitProfile;
  healthClass: string;
  shieldType: string | null;
  totalRaw: number;
  factionMultiplier: number;
  debuffs: DotContext;
  armorAfterStatus: number;
  /** Armour damage reduction (0 without armour) and the per-type floor of 1 it brings. */
  dr: number;
  armorFloor: number;
  viral: number;
  magnetic: number;
}

/**
 * Faction damage bonus (Bane mods, Roar): multiplicative with everything else and only against
 * the matching faction. `all` is Roar, which applies to every faction.
 */
export function factionMultiplierOf(build: ResolvedBuild, faction: string | null | undefined): number {
  const factionKey = (faction ?? '').toLowerCase();
  return 1 + (lookup(build.factionBonus, factionKey) ?? 0) + (lookup(build.factionBonus, 'all') ?? 0);
}

/** Status debuffs the player keeps up on the target (and with `steadyStatus` the build's own). */

function hitContext(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions): HitContext {
  const warnings: string[] = [];
  const armor = scaled.pools.find((pool) => pool.category === 'armor');
  const shields = scaled.pools.filter((pool) => pool.category === 'shield');
  const health = scaled.pools.filter((pool) => pool.category === 'health' || pool.category === 'object');
  // Damage 3.0: the faction health class decides the modifier, once, for every pool. The
  // pools still say what exists (armour, shields, health) and how much of it, nothing else.
  if (!health.length) warnings.push('enemy has no health pool in the dataset; health damage is still reported');
  // The pool's amount is the level-1 armour, which a base-armour reduction has to be scaled by.
  const debuffs: DotContext = { ...build.debuffs, armorBase: armor?.amount };
  if (options.steadyStatus) Object.assign(debuffs, steadyStatusDebuffs(build, options.at, options.span));
  const armorAfterStatus = effectiveArmor(scaled.armor, debuffs);
  return {
    snapshot, build, scaled, options, warnings, debuffs, armorAfterStatus,
    // Head or body: the location multiplier scales every damage type, and head crits double the
    // critical multiplier (hit.ts).
    hit: hitProfile(build, scaled.enemy.faction),
    healthClass: scaled.enemy.healthClass,
    shieldType: shields.length ? shields[0].type : null,
    totalRaw: build.damage.projectileTotal || 1,
    factionMultiplier: factionMultiplierOf(build, scaled.enemy.faction),
    dr: armor ? armorDamageReduction(armorAfterStatus) : 0,
    // Wiki (Armor): "When damage is reduced from armor, each damage type has a minimum damage
    // of 1" — a Braton always does at least 3 against an armoured target. Verified in game:
    // an unmodded Soma Prime (3 damage types) deals exactly 3 to a level 101 Elite Frontier
    // Lancer, where every type would otherwise round to under 1.
    armorFloor: armor ? 1 : 0,
    // Viral amplifies all damage dealt to health, direct hits included.
    viral: viralMultiplier(debuffs.viralStacks ?? 0),
    // Magnetic amplifies damage to shields and Overguard the way Viral does health (simulate.ts).
    magnetic: viralMultiplier(debuffs.magneticStacks ?? 0),
  };
}

/** One damage type of a projectile on each layer, and its Overguard damage. */
function typeDamage(context: HitContext, type: DamageType, raw: number): { entry: TypeBreakdown; overguard: number } {
  const { snapshot, scaled, healthClass, magnetic } = context;
  const more = vulnerability(context.build, scaled.enemy, type);
  const landed = raw * context.hit.location * more;
  const healthMod = healthModifier(snapshot, type, healthClass);
  const toHealth = Math.max(landed * (1 + healthMod) * (1 - context.dr) * context.viral, context.armorFloor);
  // Overguard is a health class of its own: Void +50%, neutral to everything else, no
  // armour, and not bypassed by Toxin; Magnetic stacks amplify it.
  const overguard = landed * (1 + healthModifier(snapshot, type, 'Overguard')) * (context.build.overguardDamageMultiplier) * magnetic;
  const shieldMod = healthModifier(snapshot, type, healthClass);
  const bypassesShield = type === 'toxin' && scaled.enemy.toxinBypassesShields;
  const toShield = context.shieldType && !bypassesShield ? landed * (1 + shieldMod) * shieldTakes(scaled.enemy, type) * magnetic : 0;
  return {
    entry: { type, raw, healthMultiplier: (1 + healthMod) * more * (1 - context.dr), toHealth, toShield, procShare: raw / context.totalRaw },
    overguard,
  };
}

/** Every damage type of one projectile, summed per layer. */
function projectileDamage(context: HitContext): { breakdown: TypeBreakdown[]; shield: number; health: number; overguard: number } {
  const breakdown: TypeBreakdown[] = [];
  const { build, factionMultiplier, totalRaw } = context;
  let shield = 0;
  let health = 0;
  let overguard = 0;
  for (const type of DAMAGE_TYPES) {
    // An extra hit is a hit of its own, and rolls no status of the weapon's.
    const own = build.damage.perProjectile[type] ?? 0;
    const raw = own + extraHitDamage(build, type, factionMultiplier, context.hit);
    if (raw <= 0) continue;
    const typed = typeDamage(context, type, raw);
    typed.entry.procShare = own / totalRaw;
    overguard += typed.overguard;
    breakdown.push(typed.entry);
    health += typed.entry.toHealth;
    shield += typed.entry.toShield;
  }
  return { breakdown, shield, health, overguard };
}

/**
 * Cascadia Empowered (wiki): every proc adds flat damage of its own type; no crit, weak point
 * or mod scaling, only faction and the target's resistances. Statuses do not land on Overguard.
 */
function procDamage(context: HitContext, shots: number): { health: number; shield: number } {
  const { build, snapshot, scaled } = context;
  let health = 0;
  let shield = 0;
  if (!build.procDamage) return { health, shield };
  const procs: [DamageType, number][] = DAMAGE_TYPES
    .map((type): [DamageType, number] => [type, build.statusChance * ((build.damage.perProjectile[type] ?? 0) / context.totalRaw)]);
  for (const proc of build.forcedProcs) procs.push([proc.type, proc.chance * (proc.requiresCrit ? Math.min(1, build.critChance) : 1)]);
  for (const [type, chance] of procs) {
    if (chance <= 0) continue;
    const amount = build.procDamage * chance * shots * context.factionMultiplier;
    const modifier = (1 + healthModifier(snapshot, type, context.healthClass)) * vulnerability(build, scaled.enemy, type);
    health += amount * modifier * (1 - context.dr) * context.viral;
    if (context.shieldType && !(type === 'toxin' && scaled.enemy.toxinBypassesShields)) shield += amount * modifier * shieldTakes(scaled.enemy, type) * context.magnetic;
  }
  return { health, shield };
}

/** Damage per trigger pull on each layer, crit, multishot and faction included. */
interface ShotDamage { breakdown: TypeBreakdown[]; shield: number; health: number; overguard: number; bypass: number }

function shotDamage(context: HitContext, overguardBuild: ResolvedBuild | null): ShotDamage {
  const { build, scaled, factionMultiplier } = context;
  const projectile = projectileDamage(context);
  // Toxin that bypasses shields still eats health while shields are up.
  const bypassProjectile = projectile.breakdown
    .filter((entry) => entry.type === 'toxin' && scaled.enemy.toxinBypassesShields)
    .reduce((sum, entry) => sum + entry.toHealth, 0) * factionMultiplier;
  const shots = build.multishot;
  const procs = procDamage(context, shots);
  const critMultiplier = context.hit.averageCrit;
  const overguardCrit = overguardBuild ? hitProfile(overguardBuild, scaled.enemy.faction).averageCrit : critMultiplier;
  return {
    breakdown: projectile.breakdown,
    shield: projectile.shield * critMultiplier * shots * factionMultiplier + procs.shield,
    health: projectile.health * critMultiplier * shots * factionMultiplier + procs.health,
    overguard: projectile.overguard * overguardCrit * shots * factionMultiplier,
    bypass: bypassProjectile * critMultiplier * build.multishot,
  };
}

/** Share of a DoT's sustained ticks that land by `at` seconds into the fight. */
function dotShareAt(build: ResolvedBuild, entry: DotEntry, at: number, half = 0): number {
  const durationScale = 1 + Math.max(-0.9, build.statusDurationBonus);
  const timing = dotTimingOf(entry.type);
  const length = entry.type === 'blast' ? timing.length : timing.length * durationScale;
  // A proc ticks once a second whatever its duration, so the ticks landing by `at` are those of the
  // procs fired within its tick count, not within its stretched duration: Status Duration adds whole
  // ticks and never thins out the early ones (wiki: Damage over Time, ticks = floor(rate x (duration - delay)) + 1).
  if (entry.type !== 'heat') {
    const ticking = entry.type === 'blast' ? length : entry.ticks;
    return (firedWithin(build, at - timing.delay, ticking, half) / ticking) * seededBeam(build, at - timing.delay, ticking);
  }
  // Heat (simulate.ts): once the chain is 1 s old every stack on it ticks, and dense procs
  // keep refreshing them all: the stacks blend from the window's procs to all since it began.
  const window = entry.procsPerSecond * firedWithin(build, at, length);
  const all = entry.procsPerSecond * firedWithin(build, at, at);
  const stacks = at >= timing.delay ? window + (1 - Math.exp(-window)) * (all - window) : 0;
  return entry.procsPerSecond > 0 ? (stacks / (entry.procsPerSecond * entry.ticks)) * seededBeam(build, at, length) : 0;
}

/**
 * A beam's ramp share of the procs ticking at `seconds`: those fired in the `life` seconds before,
 * weighted by the pulls (beamShare). A proc deals the damage of the hit that seeded it, so the DoT
 * of a step takes the ramp of the fire behind it, not of the step's own fire: a step in the reload
 * with a sliver of fresh fire at its end used to price all its ticks at the restart's low share
 * (Ignis Wraith, fire rate up and slower, #352).
 */
export function seededBeam(build: ResolvedBuild, seconds: number, life: number): number {
  if (seconds <= 0 || beamStart(build) === null) return 1;
  return beamShare(build, Math.max(0, seconds - life), seconds);
}

/** The DoTs on the target; a short fight only sees the ticks that land before the kill. */
function hitDot(context: HitContext): DotEntry[] {
  const { snapshot, build, scaled, debuffs, factionMultiplier, options } = context;
  const dot = computeDot(snapshot, build, { scaled, context: debuffs, factionMultiplier });
  const { at } = options;
  // Mid-fight the share includes the beam ramp of the fire that seeded the ticks (seededBeam).
  if (!options.steadyStatus || at === undefined || at === Infinity) return dot;
  for (const entry of dot) {
    const share = dotShareAt(build, entry, at, options.span);
    entry.dps *= share;
    entry.shieldDps *= share;
  }
  return dot;
}

/** DoT damage per second on health and on shields. */
function dotRates(context: HitContext, dot: DotEntry[], beam: number): { health: number; shield: number } {
  const { scaled } = context;
  const health = beam * dot.reduce((sum, entry) => sum + entry.dps, 0);
  if (!context.shieldType) return { health, shield: 0 };
  // Ticks hit shields too, Slash included (U27.2); bypassing Toxin goes to health instead (not counted there).
  const onShield = (entry: DotEntry): number => (entry.type === 'toxin' && scaled.enemy.toxinBypassesShields ? 0
    : entry.shieldDps * shieldTakes(scaled.enemy, lookup(TICK_DAMAGE_TYPE, entry.type) ?? entry.type));
  return { health, shield: beam * context.magnetic * dot.reduce((sum, entry) => sum + onShield(entry), 0) };
}

/** `undefined` means "automatic" (Eidolons); `null`/"none" means the caller explicitly turned attenuation off. */

const perSecondCap = (attenuation: ResolvedAttenuation): number => (attenuation.mdps > 0 ? attenuation.mdps : Infinity);

/**
 * Caps a direct-damage rate before flat DR.
 *
 * Per instance, the wiki gives the hyperbolic formula used by the Hemocyte/Archon family:
 *   attenuated = damage x MDPI / (damage x multishot + MDPI)
 * which approaches MDPI/multishot per pellet as the hit grows. The per-second cap is applied
 * on top; its exponential smoothing is not modelled.
 */
function cappedDirect(attenuation: ResolvedAttenuation, build: ResolvedBuild, pullsPerSecond: number, rate: { dps: number; perShot: number }): number {
  if (attenuation.mdpi > 0 && rate.perShot > 0) {
    const pellets = Math.max(1, build.multishot);
    const perPellet = rate.perShot / pellets;
    const attenuatedPerPellet = (perPellet * attenuation.mdpi) / (perPellet * pellets + attenuation.mdpi);
    const byInstance = attenuatedPerPellet * pellets * pullsPerSecond;
    return Math.min(rate.dps, byInstance, perSecondCap(attenuation));
  }
  return Math.min(rate.dps, perSecondCap(attenuation));
}

/** A layer's attenuated rate: capped direct damage after flat DR, plus capped DoT, capped again. */
function attenuatedLayer(attenuation: ResolvedAttenuation, capped: number, dot: number): number {
  const flatFactor = 1 - attenuation.flatDr;
  const statusFactor = flatFactor * (1 - attenuation.statusDr);
  return Math.min(capped * flatFactor + Math.min(dot * statusFactor, perSecondCap(attenuation)), perSecondCap(attenuation));
}

/** Damage per second on each layer, attenuation applied. */
function layerRates(context: HitContext, shot: ShotDamage, dot: { health: number; shield: number }, firing: { pullsPerSecond: number; firePulls: number; attenuation: ResolvedAttenuation | null }): LayerDps {
  const { attenuation, pullsPerSecond, firePulls } = firing;
  const direct = { health: shot.health * firePulls, shield: shot.shield * firePulls, overguard: shot.overguard * firePulls };
  const bypass = shot.bypass * firePulls;
  if (!attenuation) return { overguard: direct.overguard, shield: direct.shield + dot.shield, health: direct.health + dot.health, bypass };
  const capped = (dps: number, perShot: number): number => cappedDirect(attenuation, context.build, pullsPerSecond, { dps, perShot });
  return {
    overguard: capped(direct.overguard, shot.overguard) * (1 - attenuation.flatDr),
    shield: attenuatedLayer(attenuation, capped(direct.shield, shot.shield), dot.shield),
    health: attenuatedLayer(attenuation, capped(direct.health, shot.health), dot.health),
    bypass,
  };
}

/** The kill: time and pulls, how many kills the run averaged over, and the simulation behind it. */
interface Kill {
  timeToKill: number | null;
  shotsToKill: number;
  runKills: number;
  simulation: SimulationResult | null;
  /** A simulated run of several kills: each one's seconds and the damage it spread, for the group clear (#240). */
  fights?: SimFight[];
  /** The room, from the simulated run's traces (HitOptions.mission). */
  mission?: { room: MissionResult; warnings: string[] };
  /** The simulated run was given up (HitOptions.giveUpSeconds). */
  gaveUp?: boolean;
}

/** One kill of a simulated run: its seconds, the damage it spread, and with `trace` the fight's trace. */
interface SimFight { seconds: number; spread: number; trace?: TracePoint[] }

/** Arcanes whose stacks move in the fight (arcaneBuildUp) and on-reload buffs (#127), with a resolve per state. */
function buildUpOf(context: HitContext, input: Build): SimulationOptions['buildUp'] {
  const { snapshot, build } = context;
  // On-kill stacks a run earns (#357) replace the arcane's decay-only source of the same name.
  const run = killsOf(context.options) > 1 ? runKillSources(snapshot, input, build) : [];
  const earned = new Set(run.map((source) => source.name));
  const sources = [...arcaneBuildUp(snapshot, input, build).filter((source) => !earned.has(source.name)), ...run];
  if (!sources.length && !build.reloadBuffSeconds.length) return undefined;
  // Ammo buffs (ammoHit) priced the ammo cost for this build: the re-resolved ones keep it.
  const resolveAt = (stacks: Record<string, number>, reloadedAgo?: number): ResolvedBuild => {
    const next = resolveBuild(snapshot, { ...input, sourceStacks: { ...(input.sourceStacks ?? {}), ...stacks }, ...(reloadedAgo === undefined ? {} : { reloadedAgo }) });
    return build.ammo.buffs.length ? { ...next, ammo: build.ammo } : next;
  };
  return { sources, resolveAt };
}

/**
 * A run of kills: each next target is shot from the trigger state the last one left. Given up between two kills once
 * the kills so far have taken longer than HitOptions.giveUpSeconds: the whole run's mean can then only be above that
 * limit / kills, also when a later kill never comes and the mean is taken over fewer of them.
 */
function killRun(context: HitContext, run: SimulationOptions, first: SimulationResult, stepped: RunFights): { seconds: number; pulls: number; done: number; fights: SimFight[]; gaveUp?: boolean } {
  const kills = killsOf(context.options);
  let seconds = first.timeToKill ?? 0;
  let pulls = first.shots;
  let done = first.timeToKill === null ? 0 : 1;
  const fights: SimFight[] = first.timeToKill === null ? [] : [{ seconds: first.timeToKill, spread: first.spreadDamage, trace: first.trace }];
  let up = run.buildUp;
  let last = first.timeToKill ?? 0;
  const allowed = context.options.giveUpSeconds ?? Infinity;
  for (let trigger = first.trigger; done > 0 && done < kills; done++) {
    if (seconds > allowed) return { seconds, pulls, done, fights, gaveUp: true };
    // Stacks the run earns: the last fight's timer took its share, this kill adds one (#357).
    const fought = last;
    if (up?.sources.some((source) => source.gains)) up = { ...up, sources: up.sources.map((source) => (source.gains ? { ...source, stacks: nextKillStacks(source, source.stacks, fought) } : source)) };
    const next = stepped.next({ ...run, trigger, buildUp: up });
    if (next.timeToKill === null) break;
    last = next.timeToKill;
    seconds += next.timeToKill;
    pulls += next.shots;
    fights.push({ seconds: next.timeToKill, spread: next.spreadDamage, trace: next.trace });
    trigger = next.trigger;
  }
  return { seconds, pulls, done, fights };
}

/** The options every fight of a simulated run is stepped with. */
function simulationOf(context: HitContext, estimate: number | null): SimulationOptions {
  const { options } = context;
  return {
    factionMultiplier: context.factionMultiplier, debuffs: context.debuffs, estimate,
    buildUp: options.input ? buildUpOf(context, options.input) : undefined,
    ...(options.mission ? { trace: true } : {}),
  };
}

/**
 * Whether no simulated run of the build can score as if it took `allowed` seconds or less, proven before any of it
 * is stepped (docs/formulas.md section 14, "A simulated run that cannot be fast enough"). A run's mean is taken over
 * the kills it finished, so for every `done` the first `done` kills must not fit in their share of the seconds: they
 * need more pulls (run-bound.ts, at the simulation's own ceiling) than the trigger fires by then.
 *
 * Nothing is claimed when the build changes inside a fight other than by the run's on-kill stacks (arcanes that build
 * up, reload buffs), nor about a fight the simulation never finishes: simulatedRunTooLong answers for that one.
 */
function stepsTooLong(context: HitContext, run: SimulationOptions, allowed: number): boolean {
  const { snapshot, build, scaled, options } = context;
  const kills = killsOf(options);
  if (kills === 1 || !Number.isFinite(allowed)) return false;
  const earned = options.input ? runKillSources(snapshot, options.input, build) : [];
  if (run.buildUp && (build.reloadBuffSeconds.length || run.buildUp.sources.length !== earned.length)) return false;
  const top = atFullStacks(snapshot, build, options.input, { run: earned });
  const ceiling = top && simulationCeiling(snapshot, top, scaled, { ...run, seconds: allowed });
  if (!ceiling) return false;
  const fresh = { ...top, startPhase: 0 };
  const each = allowed / kills;
  // The trigger runs on to the end of the step that kills: up to one step more than the fight's seconds, each kill.
  for (let done = 1; done <= kills; done++) {
    if (fewestPulls(ceiling.most, done, done * each) <= pullsBy(fresh, done * (each + ceiling.step))) return false;
  }
  return true;
}

/**
 * Whether the simulated run can be given up before its first step (HitOptions.giveUpSeconds). When the simulation
 * does not finish the first fight the steady estimate stands in for it (simulatedKill), so that has to be too slow as well.
 */
function simulatedRunTooLong(context: HitContext, steady: Kill, run: SimulationOptions): boolean {
  const allowed = context.options.giveUpSeconds ?? Infinity;
  if (steady.timeToKill === null || steady.timeToKill * killsOf(context.options) <= allowed) return false;
  return stepsTooLong(context, run, allowed);
}

/**
 * The fewest seconds the simulated run of `hitEnemy` can take, as far as that is proven before stepping it, at most
 * `limit`: 0 when nothing is. For a build the simulation prices in one run (pruning.ts simulatedOnce); tests and measurements.
 */
export function fewestSimulatedRunSeconds(snapshot: Snapshot, build: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions & { limit: number }): number {
  const { limit } = options;
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  const plain: HitOptions = { ...options, simulate: false, steadyStatus: false, giveUpSeconds: undefined, mission: undefined };
  const context = hitContext(snapshot, build, scaled, plain);
  const run = simulationOf(context, hitOnce(snapshot, build, scaled, plain).timeToKill);
  if (stepsTooLong(context, run, limit)) return limit;
  // As fewestRunSeconds: a longer run needs fewer pulls and has more.
  let low = 0;
  let high = limit;
  for (let i = 0; i < 24; i++) {
    const middle = (low + high) / 2;
    if (stepsTooLong(context, run, middle)) low = middle;
    else high = middle;
  }
  return low;
}

/** The step simulation of the fight, replacing the steady kill where it found one. */
function simulatedKill(context: HitContext, steady: Kill): Kill {
  const { snapshot, build, scaled, options, warnings } = context;
  const run = simulationOf(context, steady.timeToKill);
  if (simulatedRunTooLong(context, steady, run)) return { ...steady, timeToKill: null, simulation: null, gaveUp: true };
  const stepped = new RunFights(snapshot, build, scaled);
  const traced = stepped.next(run);
  const { seconds, pulls, done, fights, gaveUp: late } = killRun(context, run, traced, stepped);
  if (late) return { ...steady, timeToKill: null, simulation: null, gaveUp: true };
  const room = options.mission ? simulatedRoom(context, { run, first: traced, fights }, steady.timeToKill) : undefined;
  const simulation = withoutTrace(traced);
  const stacks = Object.entries(simulation.arcaneStacks ?? {});
  if (stacks.length) {
    const atKill = stacks.map(([name, value]) => `${name} ${String(value)} at the kill`).join(', ');
    warnings.push(`arcane stacks build up in the fight: ${atKill}`);
  }
  if (simulation.timeToKill !== null) {
    return { timeToKill: seconds / done, shotsToKill: pulls / done, runKills: done > 1 ? done : 1, simulation, fights, mission: room };
  }
  // Killable, but slower than the simulation's horizon: keep the steady-state estimate.
  if (steady.timeToKill !== null) warnings.push(`fight longer than the simulation horizon; time to kill is the steady-state estimate`);
  return { ...steady, simulation, mission: room };
}

/** The multi-target result so far: the factor on the primary target's damage, and that damage. */
interface Group { factor: number; dps: number | null }

/** A chaining beam (Torid's Incarnon form, Amprex, #380) hits nearby enemies at a fraction of the previous link, or of the main beam (a star: Kuva Nukor). */
function chainTargets(context: HitContext, chain: WeaponChain, targets: number, totalDps: number): Group {
  const links = Math.min(targets - 1, chain.maxTargets);
  let factor = 1;
  let share = 1;
  for (let link = 0; link < links; link++) {
    share = chain.star ? chain.falloff : share * chain.falloff;
    factor += share;
  }
  const per = `${(chain.falloff * 100).toFixed(0)}% ${chain.star ? 'of the main beam each' : 'per link'}`;
  context.warnings.push(`Chain: ${String(links)} extra target(s) at ${per}, same profile assumed`);
  return { factor, dps: totalDps * factor };
}

/** Share of the falloff range covered at `distance`: 0 up to `start`, 1 from `end`. */
function falloffProgress(distance: number, start: number, end: number): number {
  if (distance <= start) return 0;
  if (distance >= end) return 1;
  return (distance - start) / (end - start);
}

/** The Incarnon form's radial share of its first extra (the direct hit is a single point). */
function incarnonAreaShare(build: ResolvedBuild, extra: NonNullable<ResolvedBuild['weapon']['incarnonFormExtra']>[number]): number {
  const distance = build.aoeDistance ?? 0;
  const falloff = extra.falloff ? Math.max(0, 1 - extra.falloff.reduction * falloffProgress(distance, extra.falloff.start, extra.falloff.end)) : 1;
  return (1 - (build.weapon.incarnonFormDirectShare ?? 1)) * falloff;
}

/** The radial mode's damage relative to the direct hit, at the build's distance. */
function radialShare(build: ResolvedBuild): number {
  // The attack's own explosion; with no mode picked, a weapon whose first attack is radial (Talons) is all radial.
  const first = lookup(build.weapon.modes, 0);
  const radial = !build.mode && first?.trigger === 'AoE' ? first : radialOf(build.weapon, build.mode);
  if (!radial?.falloff) return 0;
  const sum = (stats: Record<string, number>): number => DAMAGE_TYPES.reduce((total, key) => total + (lookup(stats, key) ?? 0), 0);
  const radialTotal = sum(radial.stats as unknown as Record<string, number>);
  const attack = build.mode ? statsForMode(build.weapon, build.mode.name).stats : build.weapon.stats;
  const baseTotal = sum(attack as unknown as Record<string, number>);
  const distance = build.aoeDistance ?? 0;
  const { start, end, reduction } = radial.falloff;
  let falloff = 1 - reduction * ((distance - start) / (end - start));
  if (distance <= start) falloff = 1;
  else if (distance >= end) falloff = Math.max(0, 1 - reduction);
  return baseTotal > 0 ? (radialTotal / baseTotal) * falloff : 0;
}

/**
 * One AoE shot: the primary target takes the whole profile, the others only the radial share
 * (the direct hit is a single point). Same target profile and distance assumed.
 */
function areaTargets(context: HitContext, targets: number, totalDps: number): Group {
  const { build, warnings } = context;
  const extra = build.weapon.incarnonFormExtra;
  const secondaryShare = build.incarnonFormActive && extra?.length ? incarnonAreaShare(build, extra[0]) : radialShare(build);
  if (secondaryShare > 0) {
    const factor = 1 + (targets - 1) * secondaryShare;
    warnings.push(`AoE group: ${String(targets - 1)} extra target(s) at the same distance, radial share ${(secondaryShare * 100).toFixed(0)}%`);
    return { factor, dps: totalDps * factor };
  }
  if (!build.irradiateShare) warnings.push(`multi-target is not modelled for this weapon; ${String(targets)} targets ignored`);
  return { factor: 1, dps: null };
}

/**
 * Secondary Irradiate (wiki): a direct hit on a target with 10 Radiation stacks deals the
 * arcane's share of that hit to every enemy nearby. The share of hits that qualify is
 * P(N >= 10) for the steady Radiation stack count (12 s each, like Debilitate's).
 * shortcut: the spread hit is valued like the original body hit (the wiki: elemental mods 33%
 * less effective, no weak-point bonus, own crit roll); split the hit by type if it matters.
 */
function irradiate(context: HitContext, group: Group, rates: { targets: number; totalDps: number; pullsPerSecond: number; directHealthDps: number }): Group {
  const { build } = context;
  const { targets, totalDps, pullsPerSecond } = rates;
  const up = irradiatedHits(context, pullsPerSecond, Infinity);
  if (!isPositive(up)) return group;
  const dps = totalDps * group.factor + (targets - 1) * build.irradiateShare * up * rates.directHealthDps;
  context.warnings.push(`Secondary Irradiate: ${String(targets - 1)} nearby target(s) take ${(build.irradiateShare * 100).toFixed(0)}% of the direct hit, ${(up * 100).toFixed(0)}% of hits on 10 Radiation stacks`);
  return { factor: dps / totalDps, dps };
}

/** Share of the hits that land on 10 or more Radiation stacks, `seconds` into the fight. */
function irradiatedHits({ build, hit }: HitContext, pullsPerSecond: number, seconds: number): number {
  const own = procRates(build, pullsPerSecond, hit.critChance)('radiation');
  const rate = own.natural + own.forced + (arcaneProcRates(build, pullsPerSecond, () => 0).radiation ?? 0);
  return atLeastTen(rate * Math.min(seconds, 12 * (1 + Math.max(-0.9, build.statusDurationBonus))));
}

/**
 * Secondary Irradiate in the room (#389): what each enemy in its radius takes in a fight of `seconds`. The hits count as body
 * hits (wiki: no headshot or weak point multipliers) without per-status damage ("Galvanized Shot does not work on the spread
 * hit"), and at the Radiation stacks halfway through the fight.
 */
function irradiatedDamage(context: HitContext, seconds: number): number {
  if (context.build.irradiateShare <= 0) return 0;
  const build: ResolvedBuild = { ...context.build, hitZone: 'body' };
  const body = hitContext(context.snapshot, build, context.scaled, context.options);
  const pulls = sustainedPulls(build);
  return build.irradiateShare * irradiatedHits(body, pulls, seconds / 2) * shotDamage(body, null).health * build.withoutOverload * pulls * seconds;
}

/** The fight's numbers the group estimates build on. */
interface FightRates { targets: number; totalDps: number; pullsPerSecond: number; directHealthDps: number; beam: number; dot: DotEntry[] }

/**
 * Blast stacks pending at death. Stacks live one fuse (1.5 s, scaled by Status Duration), so the pending ones are the
 * procs of the trigger pulls fired in the last fuse of the kill (a kill that straddles a reload fired fewer, and a
 * kill shorter than the fuse only its own, #245), never fewer than the killing pull's own (#244). Under 10 stacks in
 * that window the pending ones burst at 300% each; at 10 or more every 10 procs burst, so all the kill's procs do.
 * The procs' counts are random, so the share of fuse windows reaching 10 (Poisson, dot.ts atLeastTen) blends the
 * two and the estimate moves smoothly with the fire rate and Status Duration instead of jumping at a mean of 10
 * (#245). The simulation (simulate.ts advanceBlast) splits its procs by the same share.
 */
export function blastPendingOf(build: ResolvedBuild, dot: DotEntry[], timeToKill: number, pullShare = 1): number {
  const blastEntry = dot.find((entry) => entry.type === 'blast');
  if (!blastEntry) return 0;
  const procsPerPull = blastEntry.procsPerSecond / sustainedPulls(build);
  const fuse = 1.5 * (1 + Math.max(-0.9, build.statusDurationBonus));
  // The pulls fired in the last fuse: a reload inside it leaves fewer (#240); a kill is at least one whole pull (wiki).
  const lastFired = pullsBy(build, timeToKill) - pullsBy(build, Math.max(0, timeToKill - fuse));
  const blastStacks = procsPerPull * Math.max(1, lastFired);
  const pending = 10 * blastEntry.damagePerProc * blastStacks;
  // Every proc of the kill, never fewer than the stacks pending (the fuse's procs are among them).
  const bursting = Math.max(pending, 10 * blastEntry.damagePerProc * blastEntry.procsPerSecond * pullShare * timeToKill);
  return blendBlast({ stacks: blastStacks, pending, bursting });
}

/** The pending stacks burst at 300% each below 10; at 10 or more every proc of the fight does: blended by the share of fuse windows reaching 10 (#245). */
export function blendBlast({ stacks, pending, bursting }: BlastFight): number {
  const reach = atLeastTen(stacks);
  return (1 - reach) * pending + reach * Math.max(pending, bursting);
}

/**
 * Residual Malodor/Viremia (build.ts residualZone): a kitgun kill leaves a zone at the kill spot
 * with 20% chance, dealing its damage per second to the enemies standing in it. In the group
 * objective the others stand together, so each kill gives each of them the zone's damage while the
 * next one dies: 20% x dps x min(zone seconds, kill time), through the enemy's health modifier,
 * armour and Viral. Single target: the next enemy is not in the zone, so nothing.
 * shortcut: a zone still up after the next kill is not counted (conservative), nor the two-zone cap
 * (rarely reached at 20%), nor Malodor's Cold combining with the weapon's elements.
 */
function residualZoneDamage(context: HitContext, timeToKill: number): number {
  const zone = context.build.residualZone;
  if (!zone) return 0;
  const perHealth = (1 + healthModifier(context.snapshot, zone.type, context.healthClass)) * (1 - context.dr) * context.viral;
  return 0.2 * zone.dps * Math.min(zone.seconds, timeToKill) * perHealth;
}

/**
 * Corecracker's overspheres (exalted.ts OVERSPHERE): each kill fires 3 beams of 7,500 Tau x Ability
 * Strength at the enemies around it, through their Tau modifier, armour and Viral. Damage per kill on
 * each neighbour, the beams shared evenly by the others; single target: no neighbour, nothing.
 * shortcut: the guaranteed Tau procs, crits on beams and oversphere kills seeding nothing are left out.
 */
function oversphereDamage(context: HitContext, targets: number): number {
  const { build } = context;
  if (!spawnsOverspheres(build.weapon) || targets < 2) return 0;
  const perHealth = (1 + healthModifier(context.snapshot, 'tau', context.healthClass)) * (1 - context.dr) * context.viral;
  return (OVERSPHERE.tau * (build.abilityStrength / 100) * OVERSPHERE.beams / (targets - 1)) * perHealth;
}

/** Exodia Force (zaw arcane): half of the status events hit every enemy within 6m for its share of the weapon's damage; per second. */
function exodiaDpsOf(build: ResolvedBuild, directHealthDps: number): number {
  return 0.5 * build.exodiaForceShare * Math.min(1, build.statusChance) * directHealthDps;
}

/** The kills' worth of time a group of `targets` takes when each kill takes `share` of every other enemy's health. The first enemy counts whole, so at least 1. */
export function groupWork(targets: number, share: number): number {
  let work = 0;
  for (let enemy = 0; enemy < targets; enemy++) work += Math.max(0, 1 - enemy * share);
  return work;
}

/**
 * Electricity chain, Gas cloud and Blast burst: each kill leaves the others with a share c of
 * their health gone, so enemy j needs only (1 - j c) of a full kill. The simulation counts the
 * spread it saw; the steady estimate takes the Electricity and Gas dps over the kill plus the
 * Blast stacks pending at death (1.5 s of procs, 300% instead of 30%).
 * shortcut: kill time scales with the health left (status ramp-up ignored); a kill inside a
 * reload or a spread past one pool's health is not refined.
 */
function groupClear(context: HitContext, group: Group, kill: Kill & { timeToKill: number }, rates: FightRates): { group: Group; groupTimeToKill: number } {
  const { build, scaled } = context;
  const { timeToKill, simulation } = kill;
  const { targets, totalDps } = rates;
  // Exodia Force (zaw arcane): half of the status events hit every enemy within 6m for its share of the weapon's damage.
  const exodiaDps = exodiaDpsOf(build, rates.directHealthDps);
  const zone = residualZoneDamage(context, timeToKill);
  const orbs = oversphereDamage(context, targets);
  // The steady fight's own kill: the pulls it fired (a first magazine fires faster than the mean over reloads) against the sustained rate the DoT rates are built on (#240).
  const { fight } = context.options;
  const pullShare = fight === undefined ? 1 : pullsBy(build, timeToKill) / (timeToKill * sustainedPulls(build));
  const chain = fight === undefined ? rates.beam * rates.dot.filter((entry) => entry.type === 'electricity' || entry.type === 'gas').reduce((sum, entry) => sum + entry.dps, 0) * timeToKill : fight.chainDamage;
  const steadySpread = orbs + zone + exodiaDps * timeToKill + chain + (fight === undefined ? blastPendingOf(build, rates.dot, timeToKill, pullShare) : fight.blast === null ? 0 : blendBlast(fight.blast));
  const spreadSeconds = simulation?.timeToKill ?? timeToKill;
  const spread = simulation?.timeToKill ? simulation.spreadDamage + orbs + residualZoneDamage(context, spreadSeconds) + exodiaDps * spreadSeconds : steadySpread;
  const carried = Math.min(1, spread / scaled.health);
  // Each simulated kill clears the group with its own spread, over its own seconds (#240).
  const { fights } = kill;
  const shares = fights && fights.length > 1
    ? fights.map((fight) => Math.min(1, (fight.spread + orbs + residualZoneDamage(context, fight.seconds) + exodiaDps * fight.seconds) / scaled.health))
    : [carried];
  const groupTimeToKill = fights && fights.length > 1
    ? fights.reduce((sum, fight, i) => sum + fight.seconds * groupWork(targets, shares[i]), 0) / fights.length
    : timeToKill * groupWork(targets, carried);
  const meanShare = shares.reduce((sum, share) => sum + share, 0) / shares.length;
  if (!isPositive(spread)) return { group, groupTimeToKill };
  const dps = (group.dps ?? totalDps) + (targets - 1) * spread / spreadSeconds;
  if (orbs > 0) context.warnings.push(`Overspheres: ${orbs.toFixed(0)} Tau damage per kill on each neighbour (3 beams of ${(OVERSPHERE.tau * context.build.abilityStrength / 100).toFixed(0)} shared by ${String(targets - 1)})`);
  if (zone > 0) context.warnings.push(`Residual zone (20% of kills): ${zone.toFixed(1)} expected damage per kill on each neighbour`);
  context.warnings.push(`Spread: Electricity/Gas/Blast take ${(meanShare * 100).toFixed(0)}% of each neighbour's health per kill; ${String(targets)} enemies cleared in ${groupTimeToKill.toFixed(1)} s`);
  return { group: { factor: dps / totalDps, dps }, groupTimeToKill };
}

/**
 * Several targets: a chain or an AoE spreads the shot, Irradiate spreads a share of the hit, and
 * Electricity/Gas/Blast spread to the next enemy (the group clear time).
 */
function multiTarget(context: HitContext, kill: Kill, rates: FightRates): { group: Group; groupTimeToKill: number | null } {
  const { build, scaled } = context;
  const { targets, totalDps } = rates;
  if (targets <= 1) return { group: { factor: 1, dps: null }, groupTimeToKill: null };
  // The primary target is unchanged; the extra targets share the same profile here, which is an
  // approximation (health types, armour and distance differ in a real group).
  const chain = activeChain(build);
  let group = chain ? chainTargets(context, chain, targets, totalDps) : areaTargets(context, targets, totalDps);
  if (build.irradiateShare > 0 && totalDps > 0) group = irradiate(context, group, rates);
  const { timeToKill } = kill;
  if (timeToKill === null || !isPositive(scaled.health)) return { group, groupTimeToKill: null };
  return groupClear(context, group, { ...kill, timeToKill }, rates);
}

/** A simulation result without the trace the mission asked for: the trace is not part of the result. */
/** The mission of a hit, with its warnings: the run's own when it priced one, else the plain hit's (which a simulation under attenuation falls back to). */
function missionOf(context: HitContext, kill: Kill, rates: { dot: DotEntry[]; totalDps: number }): { room: MissionResult; warnings: string[] } | undefined {
  const { options, warnings } = context;
  const roomed = kill.mission ?? (options.mission && !options.steadyStatus ? plainRoom(context, { kill, ...rates }) : undefined);
  if (!roomed) return undefined;
  warnings.push(...roomed.warnings);
  if (options.simulate && !kill.mission) warnings.push(PLAIN_FALLBACK);
  return roomed;
}

const PLAIN_FALLBACK = 'mission: the simulation does not model boss attenuation, so the mission is priced from the plain hit';

function withoutTrace(result: SimulationResult): SimulationResult {
  return Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'trace')) as unknown as SimulationResult;
}

function attenuationWarnings(context: HitContext, attenuation: ResolvedAttenuation | null): void {
  const { scaled, warnings } = context;
  if (scaled.overguard > 0) {
    warnings.push('Overguard: direct damage only, status DoT not applied; Magnetic amplification not modelled');
  }
  if (!attenuation) return;
  const num = (value: number): string => value.toLocaleString('en-US', { maximumFractionDigits: 0 });
  warnings.push(
    `Damage attenuation ${attenuation.id}: caps ${num(attenuation.mdpi)} per hit and `
    + `${num(attenuation.mdps)} per second applied; exponential smoothing not modelled (TTK is conservative)`,
  );
  if (automaticAttenuation(scaled.enemy) && !context.options.attenuation) {
    warnings.push('Eidolon joints and invulnerability phases are not modelled; the caps apply to the whole health pool');
  }
}

/** Highest single-type damage multiplier on health. */
function bestTypeOf(breakdown: TypeBreakdown[]): EnemyHit['bestType'] {
  return breakdown.reduce<{ type: DamageType; multiplier: number } | null>(
    (best, entry) => (!best || entry.healthMultiplier > best.multiplier ? { type: entry.type, multiplier: entry.healthMultiplier } : best),
    null,
  );
}

/** The steady kill: the layers spent at these rates, then the simulation when asked for. */
function killOf(context: HitContext, layerDps: LayerDps, pullsPerSecond: number, attenuation: ResolvedAttenuation | null): Kill {
  const { scaled } = context;
  const seconds = spendLayers({ overguard: scaled.overguard, shield: scaled.shield, health: scaled.health }, Infinity, layerDps);
  const shotsToKill = seconds === null ? Infinity : seconds * pullsPerSecond;
  const timeToKill = Number.isFinite(shotsToKill) && pullsPerSecond > 0 ? shotsToKill / pullsPerSecond : null;
  const steady: Kill = { timeToKill, shotsToKill, runKills: 1, simulation: null };
  return context.options.simulate && !attenuation ? simulatedKill(context, steady) : steady;
}

/** The build as this hit prices it: with `steadyStatus` the crit its own statuses add. */
function steadyBuilds(build: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions): { build: ResolvedBuild; overguardBuild: ResolvedBuild | null } {
  if (!options.steadyStatus) return { build, overguardBuild: null };
  const at = options.at ?? Infinity;
  // Overguard takes only Cold (at most 4 stacks), so its layer gets a crit of its own.
  const overguardBuild = scaled.overguard > 0 ? withSteadyCrit(build, at, { overguard: true, half: options.span }) : null;
  return { build: withSteadyCrit(build, at, { boss: scaled.enemy.boss === true, settledCold: options.coldBonus, half: options.span }), overguardBuild };
}

/** Pulls per second, and with the steady estimate the beam ramp and the share of them firing now. */

function hitOnce(snapshot: Snapshot, input: ResolvedBuild, scaled: ScaledEnemy, options: HitOptions): EnemyHit {
  if (options.steadyStatus && options.at === undefined) return fightLengthHit(snapshot, input, scaled, options);
  const { build, overguardBuild } = steadyBuilds(input, scaled, options);
  const context = hitContext(snapshot, build, scaled, options);
  const shot = shotDamage(context, overguardBuild);
  // Sequential kill, as rates rather than shots so status damage counts:
  // shields first (shield-capable direct damage + DoT), then health (direct + DoT).
  const dot = hitDot(context);
  // A ramping beam's hits and the procs they seed are weaker early on (steady estimate only). Mid-fight the DoT already carries the ramp of the fire that seeded it (hitDot).
  const beam = options.steadyStatus ? options.beam ?? beamShare(build, Infinity) : 1;
  const dotBeam = options.steadyStatus && options.at !== undefined && options.at !== Infinity ? 1 : beam;
  const pullsPerSecond = sustainedPulls(build);
  // Mid-fight (steady estimate): the trigger fires faster inside a magazine, not at all reloading.
  const firePulls = pullsPerSecond * (options.firing ?? 1) * beam;
  const attenuationProfile = options.attenuation === undefined ? automaticAttenuation(scaled.enemy) : options.attenuation;
  const attenuation = resolveAttenuation(attenuationProfile, scaled.health);
  // Shield-bypassing damage (Toxin) chews health while the shields are up.
  const layerDps = layerRates(context, shot, dotRates(context, dot, dotBeam), { pullsPerSecond, firePulls, attenuation });
  const kill = killOf(context, layerDps, pullsPerSecond, attenuation);
  const { timeToKill, shotsToKill } = kill;

  // Against this target: the rate that actually removes its pools, Overguard and shields
  // included. With no Overguard or shields this is the old health rate, so the documented
  // health/totalDps == timeToKill relation still holds for a plain Bombard.
  const totalPool = scaled.overguard + scaled.shield + scaled.health;
  const totalDps = timeToKill !== null && timeToKill > 0 ? totalPool / timeToKill : layerDps.health + layerDps.overguard;
  const targets = Math.max(1, Math.floor(options.targets ?? 1));
  const { group, groupTimeToKill } = multiTarget(context, options.fight === undefined ? kill : { ...kill, timeToKill: options.fight.seconds }, { targets, totalDps, pullsPerSecond, directHealthDps: shot.health * firePulls, beam: dotBeam, dot });
  attenuationWarnings(context, attenuation);
  const roomed = missionOf(context, kill, { dot, totalDps });

  return {
    level: scaled.level,
    health: scaled.health,
    shield: scaled.shield,
    // The armour actually applied, after strips: reporting the enemy's own value would make a
    // stripped target look untouched.
    armor: context.armorAfterStatus,
    breakdown: shot.breakdown,
    damagePerShotShield: shot.shield,
    damagePerShotHealth: shot.health,
    damagePerShotOverguard: shot.overguard,
    overguard: scaled.overguard,
    overguardDps: layerDps.overguard,
    layerDps,
    attenuation,
    multiTargetDps: group.dps,
    multiTargetFactor: group.factor,
    multiTargetTargets: targets,
    groupTimeToKill,
    shotsToKill,
    timeToKill,
    killsPerMinute: kill.runKills > 1 && timeToKill ? 60 / timeToKill : killRate(build, shotsToKill),
    factionMultiplier: context.factionMultiplier,
    hit: context.hit,
    simulation: kill.simulation,
    dot,
    totalDps,
    bestType: bestTypeOf(shot.breakdown),
    warnings: context.warnings,
    ...(roomed ? { mission: roomed.room } : {}),
    ...(kill.gaveUp ? { killsPerMinute: 0, gaveUp: true } : {}),
  };
}

/** Stacks `seconds` into the fight: the procs of the last `life` seconds, up to the cap. */
function stacksAt(build: ResolvedBuild, seconds: number, { procs, life, cap, half }: { procs: number; life: number; cap: number; half?: number }): number {
  // No procs, no stacks: the window is never needed (most builds lack most statuses).
  if (procs === 0) return 0;
  return Math.min(cap, procs * windowOf(build, seconds, life, half ?? 0));
}

/**
 * pulledWithin, remembered for the last step: Viral, Magnetic, Heat and Cold share one window
 * (6 s x status duration), and each step asks for the same few several times. The key is what
 * pulledWithin reads: the firing (FiringBuild), the step and the window's length.
 */
function windowOf(build: ResolvedBuild, seconds: number, life: number, half: number): number {
  const memo = windowMemo;
  if (memo.fireRate !== build.fireRate || memo.magazineSize !== build.magazineSize || memo.reloadTime !== build.reloadTime || memo.cost !== build.ammo.cost
    || memo.spoolSeconds !== build.spoolSeconds || memo.startPhase !== build.startPhase || memo.seconds !== seconds || memo.half !== half) {
    Object.assign(memo, { fireRate: build.fireRate, magazineSize: build.magazineSize, reloadTime: build.reloadTime, cost: build.ammo.cost, spoolSeconds: build.spoolSeconds, startPhase: build.startPhase, seconds, half });
    memo.values.clear();
  }
  let value = memo.values.get(life);
  if (value === undefined) {
    value = pulledWithin(build, seconds, life, half);
    memo.values.set(life, value);
  }
  return value;
}

const windowMemo = {
  fireRate: Number.NaN, magazineSize: Number.NaN, reloadTime: Number.NaN, cost: Number.NaN,
  spoolSeconds: undefined as number | undefined, startPhase: undefined as number | undefined, seconds: Number.NaN, half: Number.NaN,
  values: new Map<number, number>(),
};

/** Procs per second of each type from the build's own procs and its arcanes (Cryogenic's Cold per Puncture included). */
export function steadyProcRate(build: ResolvedBuild, pulls: number): (type: DamageType) => number {
  const rates = procRates(build, pulls, hitProfile(build, null).critChance);
  const own = (type: DamageType): number => rates(type).natural + rates(type).forced;
  const extra = arcaneProcRates(build, pulls, own);
  return (type) => own(type) + (extra[type] ?? 0);
}

/** Where the steady crit is priced: Overguard (Cold only, 4 stacks), a boss (Cold to 4, no freeze), and a settled Cold bonus to use instead. */
interface SteadyCritTarget { overguard?: boolean; boss?: boolean; settledCold?: number; half?: number }

/**
 * Puncture, Cold and Tau from the build's own procs, as the simulation applies them (simulate.ts),
 * all additive after mods: Puncture +5% crit chance per stack (5 plus punctureCapBonus, 10 s); Cold +0.1, then +0.05 per
 * stack, to the crit multiplier (+0.5 at 9, 6 s; Cryogenic adds stacks per Puncture proc); Tau
 * +10% status chance per stack (10, 8 s). Ten Cold procs in a window freeze the target: +1.0 for
 * 3 s, then 3 stacks back and 7 more procs to the next freeze. On Overguard only Cold lands, at
 * most 4 stacks and no freeze (simulate.ts); a boss takes all statuses but Cold to 4, no freeze.
 */
function withSteadyCrit(build: ResolvedBuild, seconds: number, target: SteadyCritTarget): ResolvedBuild {
  const overguard = target.overguard === true;
  const canFreeze = !overguard && target.boss !== true;
  const duration = 1 + Math.max(-0.9, build.statusDurationBonus);
  const rate = steadyProcRate(build, sustainedPulls(build));
  const window = (procs: number, life: number, cap: number): number => stacksAt(build, seconds, { procs, life, cap, half: target.half });
  const puncture = overguard ? 0 : window(rate('puncture'), 10 * duration, 5 + build.punctureCapBonus);
  const coldRate = rate('cold');
  const cold = window(coldRate, 6 * duration, canFreeze ? Infinity : COLD_OVERGUARD_CAP);
  const tau = overguard ? 0 : window(rate('tau'), 8 * duration, 10);
  if (puncture <= 0 && cold <= 0 && tau <= 0) return build;
  const coldBonus = target.settledCold !== undefined && canFreeze ? target.settledCold : coldCritBonus(cold, coldRate, duration, canFreeze);
  const critChance = build.critChance + 0.05 * puncture;
  const critMultiplier = build.critMultiplier + coldBonus;
  const statusChance = build.statusChance * (1 + Math.min(1, 0.1 * tau));
  // Once the stacks stop rising the steps ask for the same build again: hand back the copy made
  // last time (each copy is a whole build; the garbage slows parallel search threads down, #374).
  const same = steadyCopies.find((copy) => copy.from === build && Object.is(copy.out.critChance, critChance) && Object.is(copy.out.critMultiplier, critMultiplier) && Object.is(copy.out.statusChance, statusChance));
  if (same) return same.out;
  const out = { ...build, critChance, critMultiplier, statusChance };
  steadyCopies[steadyNext] = { from: build, out };
  steadyNext = (steadyNext + 1) % 2;
  return out;
}

/** withSteadyCrit's last two copies (a step makes one for Overguard and one for the rest). */
const steadyCopies: { from: ResolvedBuild; out: ResolvedBuild }[] = [];
let steadyNext = 0;

/**
 * Cold's crit multiplier bonus from `procs` in its window: +0.1, then +0.05 per stack to +0.5 at 9.
 * Once ten land, the frozen share of each freeze cycle gets +1.0 and the rest the average of
 * stacks 3-9 (+0.35). Mirrored in src/web/gpu-search.js.
 */
export function coldCritBonus(procs: number, rate: number, duration: number, canFreeze: boolean): number {
  if (!isPositive(procs)) return 0;
  if (!canFreeze || procs < 10) return Math.min(0.5, 0.1 + 0.05 * (procs - 1));
  const frozen = 3 * duration / (3 * duration + 7 / rate);
  return frozen + (1 - frozen) * 0.35;
}

/** Cold procs per trigger pull from the build's own procs (Cryogenic's included), as withSteadyCrit counts them. */
function coldProcsPerPull(build: ResolvedBuild): number {
  const pulls = sustainedPulls(build);
  return steadyProcRate(build, pulls)('cold') / pulls;
}

/**
 * Cold's crit multiplier bonus averaged over the shots of a settled magazine cycle, by stepping
 * the stacks the way the simulation does: procs while the trigger is held, a 6 s window, the
 * freeze at 10 (+1.0 for 3 s, no new procs, 3 stacks back after). Stacks peak inside a magazine
 * and fall in the reload, so the freeze and the +0.5 cap bite there even where the mean over the
 * cycle stays below them (Soma Prime: mean 8 stacks, froze 36% of the shots, #68). Null: no Cold.
 */
function settledColdBonus(build: ResolvedBuild, cycle: number): number | null {
  const perPull = coldProcsPerPull(build);
  if (!isPositive(perPull) || !Number.isFinite(cycle) || !isPositive(cycle)) return null;
  const duration = 1 + Math.max(-0.9, build.statusDurationBonus);
  const dt = Math.max(0.05, cycle / 200);
  const steps = Math.ceil((8 * cycle) / dt);
  const recordFrom = Math.floor(steps / 2);
  const cold: ColdWindow = {
    procs: new Float64Array(steps), total: 0, frozenUntil: -1,
    window: Math.max(1, Math.round((6 * duration) / dt)), freezeSeconds: COLD_FREEZE_SECONDS * duration,
  };
  let weighted = 0;
  let pulls = 0;
  for (let i = 0; i < steps; i++) {
    const t = i * dt;
    stepColdWindow(cold, i, t);
    const frozen = cold.frozenUntil >= 0;
    const fired = pullsBy(build, t + dt) - pullsBy(build, t);
    if (i >= recordFrom) {
      weighted += fired * coldBonusAt(cold.total, frozen);
      pulls += fired;
    }
    if (!frozen) {
      cold.procs[i] += fired * perPull;
      cold.total += fired * perPull;
    }
  }
  return pulls > 0 ? weighted / pulls : null;
}

/**
 * Cold through one fight, stepped as the simulation steps it (settledColdBonus's window and freeze)
 * from the fight's start on a fixed 0.05 s grid, with the crit bonus summed over the shots. A step
 * of the steady fight takes the bonus its shots average: the freeze and the +0.5 cap act on the
 * stacks inside each magazine, which their mean over the step never reaches (Soma Prime Gas + Cold:
 * 36% of the shots frozen, #68). The grid is the time alone, so the stats do not move it (#352).
 */
class ColdTimeline {
  static readonly DT = 0.05;
  /** At most this many grid steps of window (25.5 s, Status Duration over +325%): the GPU shader's rings hold 512 (gpu-search.js COLD_RING). */
  static readonly WINDOW_CAP = 511;
  readonly build: ResolvedBuild;
  readonly perPull: number;
  readonly cold: ColdWindow;
  /** At grid point i: the shots fired since the start, and the bonus summed over them. */
  readonly pulls: number[] = [0];
  readonly weighted: number[] = [0];
  /** The bonus at each grid step, for a step with no shots in it. */
  readonly bonusAt: number[] = [];

  static of(build: ResolvedBuild): ColdTimeline | null {
    const perPull = coldProcsPerPull(build);
    return isPositive(perPull) ? new ColdTimeline(build, perPull) : null;
  }

  constructor(build: ResolvedBuild, perPull: number) {
    this.build = build;
    this.perPull = perPull;
    const duration = 1 + Math.max(-0.9, build.statusDurationBonus);
    this.cold = { procs: new Float64Array(64), total: 0, frozenUntil: -1, window: Math.min(ColdTimeline.WINDOW_CAP, Math.max(1, Math.floor((6 * duration) / ColdTimeline.DT + 0.5))), freezeSeconds: COLD_FREEZE_SECONDS * duration };
  }

  /** Steps the stacks up to grid point `n`. */
  extend(n: number): void {
    const { DT } = ColdTimeline;
    while (this.bonusAt.length < n) {
      const i = this.bonusAt.length;
      if (i + 1 >= this.cold.procs.length) {
        const grown = new Float64Array(this.cold.procs.length * 2);
        grown.set(this.cold.procs);
        this.cold.procs = grown;
      }
      const t = i * DT;
      stepColdWindow(this.cold, i, t);
      const frozen = this.cold.frozenUntil >= 0;
      const bonus = coldBonusAt(this.cold.total, frozen);
      const fired = pullsBy(this.build, t + DT) - pullsBy(this.build, t);
      this.bonusAt.push(bonus);
      this.pulls.push(this.pulls[i] + fired);
      this.weighted.push(this.weighted[i] + fired * bonus);
      if (!frozen) {
        this.cold.procs[i] += fired * this.perPull;
        this.cold.total += fired * this.perPull;
      }
    }
  }

  /** A running sum read between grid points (linear inside a grid step). */
  static read(sums: number[], x: number): number {
    const i = Math.floor(x);
    return sums[i] + (sums[i + 1] - sums[i]) * (x - i);
  }

  /** The bonus the shots between `a` and `b` seconds average; with no shots, its mean over the time. */
  bonus(a: number, b: number): number {
    const { DT } = ColdTimeline;
    this.extend(Math.ceil(b / DT) + 1);
    const pulled = ColdTimeline.read(this.pulls, b / DT) - ColdTimeline.read(this.pulls, a / DT);
    if (pulled > 1e-9) return (ColdTimeline.read(this.weighted, b / DT) - ColdTimeline.read(this.weighted, a / DT)) / pulled;
    return this.bonusAt[Math.min(this.bonusAt.length - 1, Math.floor((a + b) / 2 / DT))];
  }
}

/** Cold stacks by step over the window, and the freeze. */
interface ColdWindow { procs: Float64Array<ArrayBuffer>; total: number; frozenUntil: number; window: number; freezeSeconds: number }

/** Step `i` (`t` seconds): old procs leave the window, a freeze ends (3 stacks back) or 10 stacks start one. */
function stepColdWindow(cold: ColdWindow, i: number, t: number): void {
  if (i >= cold.window) cold.total -= cold.procs[i - cold.window];
  if (cold.frozenUntil >= 0 && t >= cold.frozenUntil) {
    cold.frozenUntil = -1;
    cold.procs[i] += COLD_AFTER_FREEZE;
    cold.total += COLD_AFTER_FREEZE;
  }
  if (cold.frozenUntil < 0 && cold.total >= COLD_FREEZE_STACKS) {
    cold.frozenUntil = t + cold.freezeSeconds;
    cold.procs.fill(0, Math.max(0, i - cold.window), i + 1);
    cold.total = 0;
  }
}

/** The crit multiplier bonus a shot gets at these Cold stacks. */
function coldBonusAt(total: number, frozen: boolean): number {
  if (frozen) return COLD_FROZEN_BONUS;
  return Math.max(0, Math.min(0.5, total > 0 ? 0.1 + 0.05 * (total - 1) : 0));
}

const COLD_FREEZE_STACKS = 10;
const COLD_FREEZE_SECONDS = 3;
const COLD_FROZEN_BONUS = 1;
const COLD_AFTER_FREEZE = 3;

/** Cold stacks an Overguarded target or a boss takes (simulate.ts COLD_OVERGUARD_CAP). */
export const COLD_OVERGUARD_CAP = 4;

/** Heat's armour strip rises by these every 0.5 s of the chain, to 50% (simulate.ts). */
export const HEAT_RAMP_STEPS = [0.15, 0.15, 0.1, 0.1];

/** Expected status procs per trigger pull, by damage type. */
export function statusProcs(build: ResolvedBuild): { type: DamageType; procs: number }[] {
  const totalRaw = build.damage.projectileTotal || 1;
  const perShot = build.statusChance * build.multishot;
  return (Object.entries(build.damage.perProjectile) as [DamageType, number][])
    .filter(([, amount]) => amount > 0)
    .map(([type, amount]) => ({ type, procs: perShot * (amount / totalRaw) }));
}

/**
 * Status stacks a build keeps up on its own at a steady rate of fire (procs per second x the
 * status duration, capped), for the `steadyStatus` option. Player-given stacks are a floor.
 * With a time into the fight, the state by then: stacks rise at the proc rate from 0, and Heat's
 * strip climbs 15/30/40/50% every 0.5 s (simulate.ts).
 */
export function steadyStatusDebuffs(build: ResolvedBuild, seconds = Infinity, half = 0): Pick<DotContext, 'viralStacks' | 'magneticStacks' | 'corrosiveStacks' | 'heatStrip'> {
  const pulls = sustainedPulls(build);
  const duration = 1 + Math.max(-0.9, build.statusDurationBonus);
  const rates = procRates(build, pulls, hitProfile(build, null).critChance);
  const rate = (type: DamageType): number => rates(type).natural + rates(type).forced;
  // Arcanes add procs: Encumber's random statuses, Debilitate's base statuses (dot.ts).
  const extra = arcaneProcRates(build, pulls, rate);
  const stacks = (procs: number, life: number, cap: number): number => stacksAt(build, seconds, { procs, life, cap, half });
  const viral = stacks(rate('viral') + (extra.viral ?? 0), 6 * duration, 10);
  const magnetic = stacks(rate('magnetic') + (extra.magnetic ?? 0), 6 * duration, 10);
  const corrosive = stacks(rate('corrosive') + (extra.corrosive ?? 0), 8 * duration, 10 + (build.corrosiveCapBonus));
  const ramp = HEAT_RAMP_STEPS.reduce((sum, rise, i) => sum + rise * rampAt(seconds, 0.5 * (i + 1) * duration, 0), 0);
  const heat = ramp * (1 - Math.exp(-stacks(rate('heat') + (extra.heat ?? 0), 6 * duration, Infinity)));
  return {
    viralStacks: Math.max(viral, build.debuffs.viralStacks ?? 0),
    magneticStacks: magnetic,
    corrosiveStacks: Math.max(corrosive, build.debuffs.corrosiveStacks ?? 0),
    heatStrip: heat,
  };
}
