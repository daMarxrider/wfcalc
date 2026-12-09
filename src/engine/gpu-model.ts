/**
 * Turns a brute-force request into the flat arrays the GPU pre-filter reads (src/web/gpu-search.js).
 *
 * Each candidate becomes a vector of additive channels, read off the engine itself: the build's
 * summed bonuses with the candidate minus without it, at 1 and at 2 status types, so per-status
 * bonuses (Galvanized Aptitude, Condition Overload) scale with each combination's own types.
 */
import type { BuildMod } from './build.ts';
import { quantizeCritBase, resolveBuild, resolveCounted } from './build.ts';
import { arcaneBuildUp, reloadConditionUptime, type BuildUpSource } from './arcanes.ts';
import { exilusCost, gpuPlan, modElement, twinRequirements, type BruteForcePlan, type BruteForceRequest } from './bruteforce.ts';
import { MAX_KILLS, roomAreaHit } from './damage.ts';
import { clearWork, roomEnemies, roomPositions } from './room.ts';
import { effectiveArmor, shieldTakes } from './dot.ts';
import { scaleEnemy, type ScaledEnemy } from './enemy.ts';
import { hitProfile, weakPointBase } from './hit.ts';
import { rivenAsMod, type RivenSpec } from './riven.ts';
import { beamStart } from './simulate.ts';
import { spoolSeconds } from './traits.ts';
import { BASE_ELEMENTS, DAMAGE_TYPES, type EnemyData, type Snapshot, type WeaponData } from '../types.ts';
import { AMMO_FIELDS, AMMO_SLOTS, CH, CHANNELS, P, RELOAD_FIELDS, RELOAD_FOREVER, RELOAD_SLOTS, ROOM, ROOM_SPREAD, STRIDE, UP, UP_FIELDS, UP_SLOTS, binomial } from '../web/gpu-search.js';
import { lookup } from '../lookup.ts';

export interface GpuModel {
  candidates: string[];
  /** Mods per combination. */
  slots: number;
  /** How many of the best combinations come back for the exact pass. */
  keep: number;
  combinations: number;
  params: number[];
  vectors: number[];
  clash: number[];
  /** Per candidate, the candidate it needs beside it (a drawback twin's clean mod), or -1. */
  requires: number[];
}

const NC = CHANNELS.length;
const SETS = { vigilante: 'Vigilante Set', gladiator: 'Gladiator Set' } as const;

/**
 * `reloadTiming` turns on the reload buffs' timing in the pre-filter (#127: off until the first
 * reload). Off, they keep their long-fight share there, as before: the timing costs up to 3x the
 * GPU time on a pool with a reload mod. The exact pass times them either way.
 */
export function gpuModel(snapshot: Snapshot, request: BruteForceRequest, keep = 20_000, { reloadTiming = false } = {}): GpuModel {
  const plan = gpuPlan(snapshot, request);
  return vectorModel(snapshot, plan, plan.candidates.map((name) => ({ name, mods: [{ name }] })), { keep, requires: twinRequirements(snapshot, plan), reloadTiming });
}

/** What a model needs from a plan: the target, the fixed loadout and the capacity. */
export type ModelPlan = Pick<BruteForcePlan, 'weapon' | 'enemy' | 'fixed' | 'exilus' | 'base' | 'level' | 'eximus'
  | 'overguard' | 'steelPath' | 'simulate' | 'objective' | 'kills' | 'density' | 'requireStatus' | 'capacity' | 'maxForma' | 'freeSlots'>;

/** One vector of the model: a mod, or a riven stat (as a one-stat riven with the given value). */
export interface ModelItem {
  name: string;
  mods?: BuildMod[];
  riven?: RivenSpec;
  /** Base element index for the elemental order (heat 0 ... toxin 3), when not read off the mod. */
  element?: number;
}

/** Bonus totals copied channel for channel. */
const SUMMED_CHANNELS = ['baseDamage', 'overloadAdd', 'directDamage', 'critChance', 'critChanceFlat', 'critDamage', 'critDamageFlat',
  'statusChance', 'statusChanceFlat', 'multishot', 'fireRate', 'fireRateLock', 'reloadSpeed', 'magazine', 'statusDamage',
  'statusDuration', 'weakPointDamage', 'headshotMultiplier', 'bodyshotMultiplier', 'weakPointCritChance', 'baseDamageFlat', 'blastRadius', 'heavyAttackSpeed'];

type Resolved = ReturnType<typeof resolveBuild>;

/** The damage-type channels: physical bonuses, added elements and the weapon's element bonus. */
function typeChannels(out: number[], resolved: Resolved): void {
  const totals = resolved.bonusTotals;
  for (const type of ['impact', 'puncture', 'slash'] as const) out[CH[`type:${type}`]] = totals[type] ?? 0;
  for (const type of DAMAGE_TYPES) {
    if (totals[`element:${type}`]) out[CH[`type:${type}`]] += totals[`element:${type}`];
  }
  for (const element of BASE_ELEMENTS) out[CH[`type:${element}`]] += resolved.elementBonuses[element] ?? 0;
}

/** Set pieces among the mods. */
function setCount(snapshot: Snapshot, mods: BuildMod[], set: string): number {
  return mods.filter((mod) => lookup(snapshot.mods, mod.name)?.set === set).length;
}

/** One build's channels (see CHANNELS in src/web/gpu-search.js). */
function channelsOf(snapshot: Snapshot, resolved: Resolved, mods: BuildMod[], faction: string): number[] {
  const totals = resolved.bonusTotals;
  const out = new Array<number>(NC).fill(0);
  for (const name of SUMMED_CHANNELS) out[CH[name]] = totals[name] ?? 0;
  // A product of (1 + x) factors, not a sum: kept as its excess over 1.
  out[CH.damageMultiplier] = (lookup(totals, 'damageMultiplier') ?? 1) - 1;
  typeChannels(out, resolved);
  out[CH.faction] = (lookup(resolved.factionBonus, faction) ?? 0) + (lookup(resolved.factionBonus, 'all') ?? 0);
  for (const proc of resolved.forcedProcs) out[CH[`${proc.requiresCrit ? 'forcedCrit' : 'forced'}:${proc.type}`]] += proc.chance;
  out[CH.vigilante] = setCount(snapshot, mods, SETS.vigilante);
  out[CH['impactProc:slash']] = totals['impactProc:slash'] ?? 0;
  out[CH['impactProc:magnetic']] = totals['impactProc:magnetic'] ?? 0;
  out[CH.gladiator] = setCount(snapshot, mods, SETS.gladiator);
  return out;
}

/** An item's element index for the elemental order, -1 for none. */
function elementIndex(snapshot: Snapshot, item: ModelItem): number {
  if (item.element !== undefined) return item.element;
  const element = item.mods?.length === 1 ? modElement(snapshot.mods[item.mods[0].name]) : null;
  return element ? BASE_ELEMENTS.indexOf(element) : -1;
}

interface Baseline { mods: BuildMod[]; a: number[]; b: number[] }

/** Each item's vector: its channels at 1 and 2 status types over the baseline's, its drain lower bound and its element. */
function itemVectors(snapshot: Snapshot, items: ModelItem[], channels: (mods: BuildMod[], statusTypes: number, riven?: RivenSpec) => number[], base: Baseline): number[] {
  const halfCost = (name: string): number => {
    const mod = snapshot.mods[name];
    return Math.ceil(((mod.baseDrain) + mod.maxRank) / 2);
  };
  const vectors: number[] = [];
  for (const item of items) {
    const mods = [...base.mods, ...(item.mods ?? [])];
    let a: number[];
    let b: number[];
    let drain = (item.mods ?? []).reduce((sum, mod) => sum + halfCost(mod.name), 0);
    try {
      a = channels(mods, 1, item.riven);
      b = channels(mods, 2, item.riven).map((value, c) => value - a[c] - base.b[c]);
      a = a.map((value, c) => value - base.a[c]);
    } catch {
      // The engine refuses this mod with the fixed ones: it can never be part of a build.
      a = new Array<number>(NC).fill(0);
      b = new Array<number>(NC).fill(0);
      drain = 1e9;
    }
    vectors.push(...a, ...b, drain, elementIndex(snapshot, item));
  }
  if (vectors.length !== items.length * STRIDE) throw new Error('gpu model: vector size mismatch');
  return vectors;
}

/** Incompatible pairs as two 32-bit masks per candidate, set both ways whichever mod names the other. */
function clashMasks(snapshot: Snapshot, names: string[]): number[] {
  const index = new Map(names.map((name, i) => [name, i]));
  const clash = new Array<number>(2 * names.length).fill(0);
  const mark = (i: number, j: number): void => {
    const word = 2 * i + (j < 32 ? 0 : 1);
    clash[word] = (clash[word] | (1 << (j % 32))) >>> 0;
  };
  const markPair = (first: number, second: number): void => {
    mark(first, second);
    mark(second, first);
  };
  names.forEach((name, i) => {
    for (const other of lookup(snapshot.mods, name)?.incompatible ?? []) {
      const j = index.get(other);
      if (j !== undefined) markPair(i, j);
    }
  });
  return clash;
}

/** What the shader parameters are read from: the fixed build, the scaled target and the plan. */
interface ParamSource {
  snapshot: Snapshot;
  plan: ModelPlan;
  weapon: WeaponData;
  enemy: EnemyData;
  zero: Resolved;
  scaled: ScaledEnemy;
  params: number[];
}

/** Per damage type: the weapon's base damage and the target's modifiers. */
function damageParams({ snapshot, enemy, zero, params }: ParamSource): void {
  const stats = zero.baseStats;
  const modifier = (type: string, healthClass: string): number => (lookup(snapshot.modifiers, type)?.[healthClass] ?? 0) / 100;
  DAMAGE_TYPES.forEach((type, t) => {
    params[P.stats + t] = lookup(stats, type) ?? 0;
    params[P.healthMod + t] = modifier(type, enemy.healthClass);
    params[P.overguardMod + t] = modifier(type, 'Overguard');
    params[P.shieldTakes + t] = shieldTakes(enemy, type);
  });
}

/** The fixed build's crit, status, fire rate and reload. */
/** Pax Charge (build.ts batteryRefill): seconds of refill per round, not shortened by reload speed; 0 without a battery. */
function rechargePerRound(zero: Resolved): number {
  const rate = zero.baseStats.rechargeRate ?? 0;
  return (lookup(zero.bonusTotals, 'battery') ?? 0) > 0 && rate > 0 ? 1 / rate : 0;
}

function weaponParams({ plan, weapon, zero, params }: ParamSource): void {
  const stats = zero.baseStats;
  params[P.critChance] = stats.critChance;
  // The exact pass quantizes damage and the base crit multiplier unless told not to (build.ts).
  const quantize = plan.base.quantize !== false;
  params[P.critMultiplier] = quantize ? quantizeCritBase(stats.critMultiplier) : stats.critMultiplier;
  params[P.quantize] = quantize ? 1 : 0;
  // Spool-up seconds x fire rate, so each combination divides by its own rate (traits.ts spoolSeconds).
  // shortcut: summed over the fixed build's magazine; only a magazine shorter than the ramp (a few shots) differs.
  params[P.spoolSum] = spoolSeconds(weapon.name, Math.max(1, stats.magazineSize), 1);
  params[P.statusChance] = stats.statusChance;
  params[P.multishot] = stats.multishot;
  params[P.fireRate] = stats.fireRate;
  params[P.windUp] = zero.windUp;
  // Shell-by-shell reloads (traits.ts): the delay here, the per-shell part scales with the capacity.
  params[P.reloadFixed] = zero.shellReload ? 0 : stats.reloadDelay ?? 0;
  params[P.reloadTime] = (zero.shellReload ? zero.shellReload.delay : stats.reloadTime) - params[P.reloadFixed];
  params[P.reloadPerShell] = zero.shellReload?.perShell ?? 0;
  params[P.rechargePerRound] = rechargePerRound(zero);
  params[P.shellMagazine] = stats.magazineSize;
}

/**
 * A timed trait buff (Athodai's Overdrive) is in the fixed part: the shader blends it by uptime.
 * Ammo (ammo.ts): the fixed part's Ammo Efficiency, its multiplicative sources (Overdrive's
 * Infinite Ammo is one, gone in the plain state) and its timed buffs.
 */
function ammoParams({ zero, params }: ParamSource): void {
  const timed = zero.timedBuff;
  const plain = timed?.off;
  params[P.timedSeconds] = timed?.off ? timed.seconds : 0;
  params[P.timedFireRate] = plain ? (lookup(zero.bonusTotals, 'fireRate') ?? 0) - (lookup(plain.bonusTotals, 'fireRate') ?? 0) : 0;
  const scale = (multipliers: number[]) => multipliers.reduce((cost, value) => cost * (1 - Math.min(1, value)), 1);
  params[P.ammoEfficiency] = zero.ammo.efficiency;
  params[P.ammoScale] = scale(zero.ammo.multipliers);
  params[P.plainAmmoScale] = scale((plain ?? zero).ammo.multipliers);
  // shortcut: the first AMMO_SLOTS timed buffs only (no build has more today); a bigger table if one does.
  const ammoSlots = zero.ammo.buffs.slice(0, AMMO_SLOTS);
  ammoSlots.forEach((buff, i) => {
    const at = P.ammoBuffs + i * AMMO_FIELDS;
    params[at] = buff.chance;
    params[at + 1] = buff.seconds;
    params[at + 2] = buff.refresh ? 1 : 0;
    params[at + 3] = buff.efficiency;
    params[at + 4] = buff.every ?? 1;
    params[at + 5] = buff.trigger === 'weakPointKill' ? 1 : 0;
  });
  params[P.killBuffs] = ammoSlots.some((buff) => buff.trigger === 'weakPointKill') ? 1 : 0;
}

/** Arcanes, beam ramp, Madurai and combo of the fixed build. */
function extraParams({ enemy, zero, params }: ParamSource): void {
  params[P.cryogenic] = zero.cryogenicStacks;
  params[P.encumber] = zero.encumberChance;
  params[P.boss] = enemy.boss ? 1 : 0;
  params[P.debilitate] = zero.debilitateChance;
  params[P.continuity] = zero.archonContinuity ? 1 : 0;
  params[P.vitality] = zero.archonVitality ? 1 : 0;
  // A held beam's starting share of full damage (simulate.ts), 0 for anything else.
  params[P.beamStart] = beamStart(zero) ?? 0;
  params[P.madurai] = lookup(zero.bonusTotals, 'maduraiPhysical') ?? 0;
  params[P.comboFactor] = Math.max(0, zero.comboMultiplier - 1);
}

/** The target: armour after the player's strips, pools, zones and status floors. */
function targetParams({ enemy, zero, scaled, params }: ParamSource): void {
  const armorPool = scaled.pools.find((pool) => pool.category === 'armor');
  const hasShield = scaled.pools.some((pool) => pool.category === 'shield');
  // The player's strips are fixed; Corrosive and Heat build up per combination, in the shader.
  params[P.armor] = effectiveArmor(scaled.armor, { ...zero.debuffs, armorBase: armorPool?.amount, corrosiveStacks: 0, heatStrip: 0 });
  params[P.armored] = armorPool ? 1 : 0;
  params[P.health] = scaled.health;
  params[P.shield] = hasShield ? scaled.shield : 0;
  params[P.overguard] = scaled.overguard;
  params[P.toxinBypass] = enemy.toxinBypassesShields ? 1 : 0;
  params[P.head] = zero.hitZone === 'head' ? 1 : 0;
  params[P.headShare] = zero.headShare;
  params[P.weakPointBase] = weakPointBase(enemy.faction);
  params[P.critHeadshot] = hitProfile({ ...zero, hitZone: 'head' }, enemy.faction).critHeadshot ? 1 : 0;
  params[P.weakPointOverride] = zero.weakPointOverride;
  params[P.viralFloor] = zero.debuffs.viralStacks ?? 0;
  params[P.corrosiveFloor] = zero.debuffs.corrosiveStacks ?? 0;
  params[P.corrosiveCap] = 10 + (zero.corrosiveCapBonus);
  params[P.toxinStatusBonus] = zero.toxinStatusDamageBonus;
  params[P.overguardMultiplier] = zero.overguardDamageMultiplier;
}

/** Status-type counts, required types, the fixed mods' elements and the set bonus tables. */
function statusParams({ snapshot, plan, params }: ParamSource): void {
  params[P.fixedStatusTypes] = plan.base.conditions?.statusTypes !== undefined ? Number(plan.base.conditions.statusTypes) : -1;
  params[P.extraStatusTypes] = Math.max(0, plan.base.extraStatusTypes ?? 0);
  params[P.requireMask] = plan.requireStatus.reduce((mask, type) => mask | (1 << DAMAGE_TYPES.indexOf(type)), 0);
  params[P.fixedElementMask] = plan.fixed.reduce((mask, mod) => {
    const element = modElement(snapshot.mods[mod.name]);
    return element ? mask | (1 << BASE_ELEMENTS.indexOf(element)) : mask;
  }, 0);
  for (const [key, set] of Object.entries(SETS)) {
    const table = lookup(snapshot.setBonuses, set)?.table ?? {};
    for (let count = 0; count < 8; count++) {
      const reached = lookup(Object.keys(table).map(Number).filter((pieces) => pieces <= count).sort((a, b) => b - a), 0);
      params[P[key] + count] = reached !== undefined ? lookup(table, String(reached)) ?? 0 : 0;
    }
  }
}

/**
 * Drain lower bound (every mod in a matching slot): exact with unlimited Forma, a pre-filter
 * with a Forma budget (the exact pass checks the real placement). Then the objective's switches.
 */
function capacityParams({ snapshot, plan, weapon, params }: ParamSource): void {
  const rivenMod = plan.base.riven ? rivenAsMod(plan.base.riven) : null;
  const fixedHalf = [
    ...plan.fixed.map((mod) => snapshot.mods[mod.name].baseDrain + (mod.rank ?? 0)),
    ...(rivenMod ? [rivenMod.baseDrain] : []),
  ].reduce((sum, full) => sum + Math.ceil(full / 2), 0);
  const exilusDrain = exilusCost(snapshot, weapon, plan.exilus, plan.maxForma).drain;
  params[P.capacityHalf] = plan.capacity - exilusDrain - fixedHalf;
  // The exact ranking estimates the status build-up only when the fight is simulated.
  params[P.steady] = plan.simulate ? 1 : 0;
  params[P.kpm] = plan.objective === 'kpm' ? 1 : 0;
  params[P.kills] = Math.min(MAX_KILLS, Math.max(1, Math.floor(plan.kills)));
}

/** Enemies within `radius` of each enemy in the room, on average. */
function neighbours(positions: [number, number][], radius: number): number {
  let count = 0;
  for (const [x, y] of positions) for (const [u, v] of positions) if (Math.hypot(x - u, y - v) <= radius) count++;
  return (count - positions.length) / positions.length;
}

/**
 * The room clear (#119): its work in kills per blast radius bonus and spread share (gpu-search.js
 * ROOM), from the fixed build's radial hit and chain plus a spread at 6 m; the neighbours within
 * each spread radius; Exodia Force's share.
 */
function roomParams({ plan, zero, params }: ParamSource): void {
  if (plan.objective !== 'group') return;
  params[P.room] = 1;
  const positions = roomPositions(roomEnemies(plan.density));
  // Each ROOM_SPREAD entry's neighbours per stack count, then those within ROOM.reach.
  ROOM_SPREAD.forEach((entry, i) => {
    for (let k = 0; k < ROOM.stacks; k++) params[P.roomNear + i * ROOM.stacks + k] = neighbours(positions, entry.radius + entry.growth * k);
  });
  params[P.roomNear + ROOM.near - 1] = neighbours(positions, ROOM.reach);
  params[P.exodia] = 0.5 * zero.exodiaForceShare;
  // Without a radial hit every row is the same.
  const rows = roomAreaHit(zero, 1).aoe ? ROOM.size : 1;
  for (let i = 0; i < ROOM.size; i++) {
    const bonus = ROOM.from + i * ROOM.step;
    const area = roomAreaHit(zero, Math.max(0, 1 + bonus) * zero.compressionRadius);
    for (let c = 0; c < ROOM.spread; c++) {
      const share = (c / (ROOM.spread - 1)) ** 2;
      params[P.roomWork + i * ROOM.spread + c] = i < rows
        ? clearWork({ ...area, spread: [{ radius: ROOM.reach, share, byTime: true }] }, positions)
        : params[P.roomWork + c];
    }
  }
}

/** A build-up arcane's slot fields (gpu-search.js UP_FIELDS): kind, status type, chance, seconds, stacks. */
function upFields(up: BuildUpSource): number[] {
  const { trigger } = up;
  if (typeof trigger !== 'object') return [UP[trigger], 0, up.chance, up.seconds, up.stacks];
  if (trigger.status === 'any') return [UP.anyStatus, 0, up.chance, up.seconds, up.stacks];
  return [UP.status, DAMAGE_TYPES.indexOf(trigger.status), up.chance, up.seconds, up.stacks];
}

/** One reload slot (gpu-search.js RELOAD_SLOTS): its item (-1: the fixed part), seconds, long-fight share and on-minus-off channels. */
interface ReloadSlot { item: number; seconds: number; share: number; vector: number[] }

/**
 * On-reload buffs (#127): the fixed part's and each item's A and B channels with the buffs fully on
 * (Build.reloadedAgo 0) minus off (Infinity), an item's over the fixed part's. A slot needs a
 * channel that moves (Plated Round's damage is not a channel, so it keeps its long-fight share).
 * shortcut: one duration per slot, the first the item brings; no mod has two.
 */
function reloadSlots({ items, baseMods, zero, resolve, secondsOf }: {
  items: ModelItem[];
  baseMods: BuildMod[];
  zero: Resolved;
  resolve: (mods: BuildMod[], statusTypes: number, riven: RivenSpec | undefined, reloadedAgo: number) => number[];
  secondsOf: (mods: BuildMod[], riven: RivenSpec | undefined) => number[];
}): ReloadSlot[] {
  const delta = (mods: BuildMod[], riven?: RivenSpec): number[] => {
    const [a0, b0, a1, b1] = [resolve(mods, 1, riven, Infinity), resolve(mods, 2, riven, Infinity), resolve(mods, 1, riven, 0), resolve(mods, 2, riven, 0)];
    return [...a1.map((value, c) => value - a0[c]), ...b1.map((value, c) => value - a1[c] - (b0[c] - a0[c]))];
  };
  const slotOf = (item: number, seconds: number | undefined, vector: number[]): ReloadSlot | null => (seconds === undefined || vector.every((value) => value === 0) ? null
    : { item, seconds: Number.isFinite(seconds) ? seconds : RELOAD_FOREVER, share: reloadConditionUptime(zero.baseStats, seconds), vector });
  const fixed = zero.reloadBuffSeconds.length ? delta(baseMods) : new Array<number>(2 * NC).fill(0);
  const slots = [slotOf(-1, zero.reloadBuffSeconds.at(0), fixed)];
  items.forEach((item, i) => {
    const mods = [...baseMods, ...(item.mods ?? [])];
    let added: number | undefined;
    try {
      added = secondsOf(mods, item.riven).find((seconds) => !zero.reloadBuffSeconds.includes(seconds));
    } catch {
      return; // itemVectors marks it unbuildable
    }
    if (added !== undefined) slots.push(slotOf(i, added, delta(mods, item.riven).map((value, c) => value - fixed[c])));
  });
  return slots.filter((slot): slot is ReloadSlot => slot !== null).slice(0, RELOAD_SLOTS);
}

/** The flat arrays for a set of items over a plan's fixed loadout (see src/web/gpu-search.js). */
/**
 * Pruning the second pass needs a slot that only adds; a kill buff's spacing or a timed trait's
 * blend can raise it, and with the room each order's score is divided by its own work after it.
 */
function canPruneUps(plan: ModelPlan, ups: BuildUpSource[], upVectors: number[][], params: number[]): boolean {
  return plan.objective !== 'group' && ups.length > 0 && upVectors.flat().every((value) => value >= 0)
    && !(params[P.killBuffs] > 0) && !(params[P.timedSeconds] > 0);
}

export function vectorModel(snapshot: Snapshot, plan: ModelPlan, items: ModelItem[], selection: { keep: number; requires: number[]; reloadTiming?: boolean }): GpuModel {
  const weapon = snapshot.weapons[plan.weapon];
  const enemy = snapshot.enemies[plan.enemy];
  const baseMods: BuildMod[] = [...plan.fixed, ...(plan.exilus ? [plan.exilus] : [])];
  const faction = (enemy.faction ?? '').toLowerCase();
  const resolve = (mods: BuildMod[], statusTypes: number, riven?: RivenSpec, stacks: Record<string, number> = {}, reloadedAgo?: number): Resolved => resolveBuild(snapshot, {
    ...plan.base, weapon: weapon.name, mods, quantize: false, ...(riven ? { riven } : {}),
    conditions: { ...(plan.base.conditions ?? {}), statusTypes },
    sourceStacks: { ...(plan.base.sourceStacks ?? {}), ...stacks },
    ...(reloadedAgo === undefined ? {} : { reloadedAgo }),
  });
  const channelsAt = (stacks: Record<string, number>) => (mods: BuildMod[], statusTypes: number, riven?: RivenSpec): number[] => channelsOf(snapshot, resolve(mods, statusTypes, riven, stacks), mods, faction);
  const zeros = (sources: BuildUpSource[]): Record<string, number> => Object.fromEntries(sources.map((up) => [up.name, 0]));
  /** A build-up arcane's A and B channels at its counted stacks over the base with `pinned` at 0. */
  const upVector = (up: BuildUpSource, pinned: Record<string, number>): number[] => {
    const at = (stacks: Record<string, number>, types: number): number[] => channelsAt(stacks)(baseMods, types);
    const [a0, b0, a, b] = [at(pinned, 1), at(pinned, 2), at({ ...pinned, [up.name]: up.stacks }, 1), at({ ...pinned, [up.name]: up.stacks }, 2)];
    return [...a.map((value, c) => value - a0[c]), ...b.map((value, c) => value - a[c] - (b0[c] - a0[c]))];
  };

  // Build-up arcanes (gpu-search.js UP_SLOTS): every vector at 0 of their stacks, each one's own
  // channels apart. Found without the gating, which drops one the fixed mods alone never trigger;
  // one that moves no channel (Arcane Pistoleer's ammo buff) stays counted.
  const probe = { ...plan.base, weapon: weapon.name, mods: baseMods, quantize: false };
  const found = arcaneBuildUp(snapshot, probe, resolveCounted(snapshot, probe));
  const ups = found.filter((up) => upVector(up, zeros(found)).some((value) => value !== 0)).slice(0, UP_SLOTS);
  const atZero = zeros(ups);
  const channels = channelsAt(atZero);
  const baseA = channels(baseMods, 1);
  const baseB = channels(baseMods, 2).map((value, c) => value - baseA[c]);
  const upVectors = Array.from({ length: UP_SLOTS }, (_, i) => {
    const up = ups.at(i);
    return up ? upVector(up, atZero) : new Array<number>(2 * NC).fill(0);
  });
  const vectors = itemVectors(snapshot, items, channels, { mods: baseMods, a: baseA, b: baseB });
  const names = items.map((item) => item.name);
  const clash = clashMasks(snapshot, names);

  const zero = resolve(baseMods, Number(plan.base.conditions?.statusTypes ?? 1), undefined, atZero);
  const reloads = !selection.reloadTiming ? [] : reloadSlots({
    items, baseMods, zero,
    resolve: (mods, types, riven, reloadedAgo) => channelsOf(snapshot, resolve(mods, types, riven, atZero, reloadedAgo), mods, faction),
    secondsOf: (mods, riven) => resolve(mods, 1, riven, atZero).reloadBuffSeconds,
  });
  const scaled = scaleEnemy(snapshot, enemy, plan.level, { eximus: plan.eximus, overguard: plan.overguard, steelPath: plan.steelPath });
  const source: ParamSource = { snapshot, plan, weapon, enemy, zero, scaled, params: new Array<number>(P.size).fill(0) };
  for (const fill of [damageParams, weaponParams, ammoParams, extraParams, targetParams, statusParams, capacityParams, roomParams]) fill(source);
  ups.forEach((up, i) => { source.params.splice(P.buildUp + i * UP_FIELDS, UP_FIELDS, ...upFields(up)); });
  reloads.forEach((slot, j) => { source.params.splice(P.reload + j * RELOAD_FIELDS, RELOAD_FIELDS, 1, slot.item, slot.seconds, slot.share); });
  source.params[P.upPrune] = canPruneUps(plan, ups, upVectors, source.params) ? 1 : 0;

  const slots = Math.min(plan.freeSlots, items.length);
  return {
    candidates: names,
    slots,
    keep: selection.keep,
    combinations: binomial(items.length, slots),
    // The base at the counted stacks: gpu-search.js scores those first, then moves to the share reached.
    params: [...source.params, ...baseA.map((value, c) => upVectors.reduce((sum, up) => sum + up[c], value)),
      ...baseB.map((value, c) => upVectors.reduce((sum, up) => sum + up[NC + c], value)), ...upVectors.flat(),
      ...Array.from({ length: RELOAD_SLOTS }, (_, j) => reloads.at(j)?.vector ?? new Array<number>(2 * NC).fill(0)).flat()],
    vectors,
    clash,
    requires: selection.requires,
  };
}
