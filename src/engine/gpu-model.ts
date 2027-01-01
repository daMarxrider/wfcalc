/**
 * Turns a brute-force request into the flat arrays the GPU pre-filter reads (src/web/gpu-search.js).
 *
 * Each candidate becomes a vector of additive channels, read off the engine itself: the build's
 * summed bonuses with the candidate minus without it, at 1 and at 2 status types, so per-status
 * bonuses (Galvanized Aptitude, Condition Overload) scale with each combination's own types.
 */
import type { BuildMod } from './build.ts';
import { extraStatusTypesOf, framePiecesOf, quantizeCritBase, resolveBuild, resolveCounted } from './build.ts';
import { arcaneBuildUp, enervateHitsPerShot, meanRunStacks, reloadConditionUptime, runKillSources, type BuildUpSource } from './arcanes.ts';
import { exilusCost, gpuPlan, twinRequirements, type BruteForcePlan, type BruteForceRequest } from './bruteforce.ts';
import { modElement } from './element-orders.ts';
import { MAX_KILLS } from './damage.ts';
import { effectiveArmor, shieldTakes, vulnerability } from './dot.ts';
import { scaleEnemy, type ScaledEnemy } from './enemy.ts';
import { headBaseOf, hitProfile } from './hit.ts';
import { rivenAsMod, type RivenSpec } from './riven.ts';
import { beamStart } from './simulate.ts';
import { shardEffects } from './shards.ts';
import { NEXT_SHOT, spoolSeconds } from './traits.ts';
import { BASE_ELEMENTS, DAMAGE_TYPES, type BaseElement, type EnemyData, type Snapshot, type WeaponData } from '../types.ts';
import { AMMO_FIELDS, AMMO_SLOTS, CH, CHANNELS, P, RELOAD_FIELDS, RELOAD_FOREVER, RELOAD_SLOTS, SET_VECTOR, STRIDE, UP, UP_FIELDS, UP_SLOTS, binomial } from '../web/gpu-search.js';
import { lookup } from '../lookup.ts';
import { reloadRules, stacksOnlyAddDamage } from './gpu-limits.ts';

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
 * GPU time on a pool with a reload mod. The exact pass times them either way. Primary Plated Round is timed in any case (#457).
 */
export function gpuModel(snapshot: Snapshot, request: BruteForceRequest, keep = 20_000, { reloadTiming = false } = {}): GpuModel {
  const plan = gpuPlan(snapshot, request);
  return vectorModel(snapshot, plan, plan.candidates.map((name) => ({ name, mods: [{ name }] })), { keep, requires: twinRequirements(snapshot, plan), reloadTiming });
}

/** What a model needs from a plan: the target, the fixed loadout and the capacity. */
export type ModelPlan = Pick<BruteForcePlan, 'weapon' | 'enemy' | 'fixed' | 'exilus' | 'base' | 'level' | 'eximus'
  | 'overguard' | 'steelPath' | 'simulate' | 'objective' | 'kills' | 'requireStatus' | 'capacity' | 'maxForma' | 'freeSlots'>;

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
  'statusChance', 'statusChanceFlat', 'multishot', 'multishotLock', 'fireRate', 'fireRateLock', 'reloadSpeed', 'magazine', 'statusDamage',
  'statusDuration', 'weakPointDamage', 'headshotMultiplier', 'bodyshotMultiplier', 'weakPointCritChance', 'baseDamageFlat', 'heavyAttackSpeed',
  'physicalMod:impact', 'physicalMod:puncture', 'physicalMod:slash', 'punctureStacks', 'attackDamage'];

type Resolved = ReturnType<typeof resolveBuild>;

/** The damage-type channels: physical bonuses, added elements and the weapon's element bonus. */
function typeChannels(out: number[], resolved: Resolved): void {
  const totals = resolved.bonusTotals;
  for (const type of ['impact', 'puncture', 'slash'] as const) out[CH[`type:${type}`]] = totals[type] ?? 0;
  for (const type of DAMAGE_TYPES) {
    if (totals[`element:${type}`]) out[CH[`type:${type}`]] += totals[`element:${type}`];
  }
  // Those that combine with nothing are in P.separate: only the fixed part has them.
  for (const element of BASE_ELEMENTS) out[CH[`type:${element}`]] += (resolved.elementBonuses[element] ?? 0) - (resolved.separateElements[element] ?? 0);
}

/** Set pieces among the mods. */
function setCount(snapshot: Snapshot, mods: BuildMod[], set: string): number {
  return mods.filter((mod) => lookup(snapshot.mods, mod.name)?.set === set).length;
}

/** Who the channels are read for: the target's faction and the model's amplify set, if any. */
interface ChannelTarget { faction: string; amplifySet?: string }

/** One build's channels (see CHANNELS in src/web/gpu-search.js). */
function channelsOf(snapshot: Snapshot, resolved: Resolved, mods: BuildMod[], { faction, amplifySet }: ChannelTarget): number[] {
  const totals = resolved.bonusTotals;
  const out = new Array<number>(NC).fill(0);
  for (const name of SUMMED_CHANNELS) out[CH[name]] = totals[name] ?? 0;
  // Flat rounds (Stinging Truth) as the share of the weapon's own magazine they are.
  out[CH.magazine] += (lookup(totals, 'magazineFlat') ?? 0) / Math.max(1, resolved.baseStats.magazineSize);
  // The Incarnon form's charges are no magazine: mods do not change them (build.ts firingOf, #141).
  if (resolved.incarnonFormActive) out[CH.magazine] = 0;
  // A product of (1 + x) factors, not a sum: kept as its excess over 1.
  out[CH.damageMultiplier] = (lookup(totals, 'damageMultiplier') ?? 1) - 1;
  // Covenant on a shot that also explodes: flat, where the channel is a share of the weapon's own crit chance.
  const headCrit = lookup(totals, 'weakPointCritChanceFlat') ?? 0;
  if (headCrit) out[CH.weakPointCritChance] += headCrit / resolved.baseStats.critChance;
  typeChannels(out, resolved);
  out[CH.faction] = (lookup(resolved.factionBonus, faction) ?? 0) + (lookup(resolved.factionBonus, 'all') ?? 0);
  for (const proc of resolved.forcedProcs) out[CH[`${proc.requiresCrit ? 'forcedCrit' : 'forced'}:${proc.type}`]] += proc.chance;
  out[CH.vigilante] = setCount(snapshot, mods, SETS.vigilante);
  out[CH['impactProc:slash']] = totals['impactProc:slash'] ?? 0;
  out[CH['impactProc:magnetic']] = totals['impactProc:magnetic'] ?? 0;
  out[CH.gladiator] = setCount(snapshot, mods, SETS.gladiator);
  // On a gun these two channels are free (gpu-search.js CH.compression, CH.plated).
  if (!resolved.weapon.category.includes('melee')) {
    out[CH.compression] = compressionChannel(resolved);
    out[CH.plated] = lookup(totals, 'platedRound') ?? 0;
  }
  if (amplifySet) out[CH.setAmplify] = setCount(snapshot, mods, amplifySet);
  for (const lead of resolved.physicalLeads) out[CH[`${lead.kind === 'riven' ? 'tauLeadRiven' : 'tauLead'}:${lead.type}`]] += 1;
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
function damageParams({ snapshot, plan, weapon, enemy, zero, params }: ParamSource): void {
  const stats = zero.baseStats;
  const modifier = (type: string, healthClass: string): number => (lookup(snapshot.modifiers, type)?.[healthClass] ?? 0) / 100;
  DAMAGE_TYPES.forEach((type, t) => {
    params[P.stats + t] = lookup(stats, type) ?? 0;
    params[P.healthMod + t] = (1 + modifier(type, enemy.healthClass)) * vulnerability(zero, enemy, type) - 1;
    params[P.overguardMod + t] = (1 + modifier(type, 'Overguard')) * vulnerability(zero, enemy, type) - 1;
    params[P.shieldTakes + t] = shieldTakes(enemy, type);
    params[P.typeMult + t] = lookup(zero.elementMultipliers, type) ?? 1;
  });
  // Violet shards on a primary: Electricity that pairs like the weapon's own, but is no base damage (build.ts innateElements).
  const violet = shardEffects(plan.base.shards, weapon.category).electricity * DAMAGE_TYPES.reduce((sum, type) => sum + (lookup(stats, type) ?? 0), 0);
  BASE_ELEMENTS.forEach((element, e) => { params[P.innate + e] = (lookup(stats, element) ?? 0) + (element === 'electricity' ? violet : 0); });
  // An explosion that ignores multishot: whole here, shared out over the pellets by the shader (gpu-search.js single).
  const single = zero.singleExplosion;
  if (single) DAMAGE_TYPES.forEach((type, t) => { params[P.radial + t] = lookup(single, type) ?? 0; });
  params[P.single] = single ? 1 : 0;
  params[P.sniperCombo] = zero.sniperComboMultiplier;
  params[P.compressionAdd] = zero.compression.add > 0 ? 1 : 0;
  params[P.compressionScale] = zero.compression.multiplier > 1 ? 1 : 0;
  params[P.plated] = platedRoundOn(zero) ? 1 : 0;
  params[P.perShot] = zero.ammo.perShot;
}

/** Pax Charge (build.ts batteryRefill): seconds of refill per round, not shortened by reload speed; 0 without a battery. */
function rechargePerRound(zero: Resolved): number {
  const rate = zero.baseStats.rechargeRate ?? 0;
  return (lookup(zero.bonusTotals, 'battery') ?? 0) > 0 && rate > 0 ? 1 / rate : 0;
}

/** The fixed build's crit, status, fire rate and reload. */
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
  params[P.fireRateMult] = lookup(zero.bonusTotals, 'fireRateMult') ?? 1;
  params[P.windUp] = zero.windUp;
  // Shell-by-shell reloads (traits.ts): the delay here, the per-shell part scales with the capacity.
  params[P.reloadFixed] = zero.shellReload ? 0 : stats.reloadDelay ?? 0;
  params[P.reloadTime] = (zero.shellReload ? zero.shellReload.delay : stats.reloadTime) - params[P.reloadFixed];
  params[P.reloadPerShell] = zero.shellReload?.perShell ?? 0;
  params[P.rechargePerRound] = rechargePerRound(zero);
  params[P.shellMagazine] = stats.magazineSize;
}

/** Primary Plated Round; it does nothing on a bow (build.ts platedRoundOf). */
const platedRoundOn = (zero: Resolved): boolean => zero.weapon.type !== 'Bow' && (lookup(zero.bonusTotals, 'platedRound') ?? 0) > 0;

/**
 * What changes the crit chance, the crit multiplier, the status chance or the multishot after their sums (build.ts chancesOf,
 * finalChances, critMultiplierOf, shotOf). P.lateStats is on when the fixed build has one of them: the shader skips the rest without it.
 * shortcut: one crit chance limit; only Prelude of Might has one.
 */
function lateParams({ plan, weapon, zero, params }: ParamSource): void {
  const total = (key: string): number => lookup(zero.bonusTotals, key) ?? 0;
  const next = lookup(NEXT_SHOT, weapon.name);
  params[P.doughty] = total('doughty');
  params[P.duplicate] = Math.min(1, total('duplicateChance'));
  params[P.enervate] = total('enervateResets');
  // Pellets that are hits of their own: two of them count two.
  params[P.enervatePellets] = enervateHitsPerShot(weapon, zero.mode?.trigger ?? weapon.modes[0]?.trigger, 2, 1) > 1 ? 1 : 0;
  params[P.nextChance] = next?.chance ?? 0;
  params[P.nextOnCrit] = next?.trigger === 'crit' ? 1 : 0;
  params[P.nextCrit] = next?.sets === 'critChance' ? next.value : -1;
  params[P.nextStatus] = next?.sets === 'statusChance' ? next.value : -1;
  const sum = (base: boolean): number => zero.gatedCrit.filter((add) => add.base === base).reduce((all, add) => all + add.value, 0);
  const critBase = zero.baseStats.critMultiplier + sum(true);
  params[P.gatedBelow] = zero.gatedCrit.at(0)?.below ?? 0;
  params[P.gatedMultiplier] = plan.base.quantize === false ? critBase : quantizeCritBase(critBase);
  params[P.gatedBonus] = sum(false);
  params[P.lateStats] = [P.doughty, P.duplicate, P.enervate, P.nextChance, P.gatedBelow].some((at) => params[at] > 0) ? 1 : 0;
}

/** Primary Compression's damage bonus, or its Ammo Efficiency on the weapons where that is all it gives (build.ts compressionOf). */
const compressionChannel = ({ compression }: Resolved): number => compression.add + compression.multiplier - 1 || compression.ammo;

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
  // Primary Compression's part grows with the radius, like its damage bonus: counted from that channel.
  const bonus = compressionChannel(zero);
  params[P.compressionAmmo] = bonus > 0 ? zero.compression.ammo / bonus : 0;
  params[P.ammoEfficiency] = zero.ammo.efficiency - params[P.compressionAmmo] * bonus;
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
  params[P.scourge] = zero.scourgeProcs;
  params[P.boss] = enemy.boss ? 1 : 0;
  params[P.debilitate] = zero.debilitateChance;
  params[P.continuity] = zero.archonContinuity ? 1 : 0;
  params[P.vitality] = zero.archonVitality ? 1 : 0;
  // A held beam's starting share of full damage (simulate.ts), 0 for anything else.
  params[P.beamStart] = beamStart(zero) ?? 0;
  params[P.madurai] = lookup(zero.bonusTotals, 'maduraiPhysical') ?? 0;
  params[P.comboFactor] = Math.max(0, zero.comboMultiplier - 1);
  // The extra hits; their statuses are in the forced channels.
  for (const { type, share } of zero.extraHits) params[P.extraHit + DAMAGE_TYPES.indexOf(type)] += share;
  for (const proc of zero.forcedProcs) if (proc.extraHit !== undefined) params[P.extraProcs + DAMAGE_TYPES.indexOf(proc.type)] += 1;
  BASE_ELEMENTS.forEach((element, e) => { params[P.separate + e] = zero.separateElements[element] ?? 0; });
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
  params[P.weakPointBase] = headBaseOf(zero, enemy.faction);
  params[P.critHeadshot] = hitProfile({ ...zero, hitZone: 'head' }, enemy.faction).critHeadshot ? 1 : 0;
  params[P.weakPointOverride] = zero.weakPointOverride;
  params[P.headshotFactor] = zero.headshotFactor;
  params[P.viralFloor] = zero.debuffs.viralStacks ?? 0;
  params[P.corrosiveFloor] = zero.debuffs.corrosiveStacks ?? 0;
  params[P.corrosiveCap] = 10 + (zero.corrosiveCapBonus);
  params[P.toxinStatusBonus] = zero.toxinStatusDamageBonus;
  params[P.overguardMultiplier] = zero.overguardDamageMultiplier;
}

/** Status-type counts, required types, the fixed mods' elements and the set bonus tables. */
function statusParams({ snapshot, plan, zero, params }: ParamSource): void {
  params[P.fixedStatusTypes] = plan.base.conditions?.statusTypes !== undefined ? Number(plan.base.conditions.statusTypes) : -1;
  params[P.extraStatusTypes] = extraStatusTypesOf(zero.from);
  // Where the riven sits decides when it leads the Tau pairing (gpu-search.js tauPairs); -1: after the mods.
  params[P.tauRivenSlot] = plan.base.rivenSlot ?? -1;
  params[P.requireMask] = plan.requireStatus.reduce((mask, type) => mask | (1 << DAMAGE_TYPES.indexOf(type)), 0);
  const combining = (element: BaseElement): number => (zero.elementBonuses[element] ?? 0) - (zero.separateElements[element] ?? 0);
  params[P.fixedElementMask] = plan.fixed.reduce((mask, mod) => {
    const element = modElement(snapshot.mods[mod.name]);
    // One that waits for a switch (Proton Snap) may add nothing.
    return element && combining(element) > 0 ? mask | (1 << BASE_ELEMENTS.indexOf(element)) : mask;
  }, 0);
  // Base elements of the fixed part's arcanes and buffs (Theorem Demulcent, Blazing Glory), paired after
  // every mod's in source order (build.ts combineElements): base-5 digits of element index + 1, first lowest.
  // elementBonuses keeps first-appearance order (build.ts elementBonusTotals), the fixed mods' first.
  params[P.tailElements] = (Object.keys(zero.elementBonuses) as BaseElement[])
    .map((element) => (combining(element) > 0 ? BASE_ELEMENTS.indexOf(element) : -1))
    .filter((e) => e >= 0 && !(params[P.fixedElementMask] & (1 << e)))
    .reduceRight((code, e) => code * 5 + e + 1, 0);
  for (const [key, set] of Object.entries(SETS)) {
    const table = lookup(snapshot.setBonuses, set)?.table ?? {};
    const worn = framePiecesOf(snapshot, zero.from, zero.weapon, set);
    for (let count = 0; count < 8; count++) {
      const reached = lookup(Object.keys(table).map(Number).filter((pieces) => pieces <= count + worn).sort((a, b) => b - a), 0);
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

/** A build-up arcane's slot fields (gpu-search.js UP_FIELDS): kind, status type, chance, seconds, stacks. */
function upFields(up: BuildUpSource): number[] {
  const { trigger } = up;
  if (typeof trigger !== 'object') return [UP[trigger], 0, up.chance, up.seconds, up.stacks];
  if (trigger.status === 'any') return [UP.anyStatus, 0, up.chance, up.seconds, up.stacks];
  return [UP.status, DAMAGE_TYPES.indexOf(trigger.status), up.chance, up.seconds, up.stacks];
}

/** One reload slot (gpu-search.js RELOAD_SLOTS): its item (-1: the fixed part), seconds, long-fight share and on-minus-off channels. */
export interface ReloadSlot { item: number; seconds: number; share: number; vector: number[] }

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
    : { item, seconds: Number.isFinite(seconds) ? seconds : RELOAD_FOREVER, share: reloadConditionUptime({ ...zero.baseStats, magazineSize: zero.baseStats.magazineSize / zero.ammo.perShot }, seconds), vector });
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

/** An amplify set (Kinbound, Sacrificial) and the pieces that complete it: fixed mods count, then candidates. */
interface AmplifySet { name: string; threshold: number; members: BuildMod[] }

/**
 * The model's amplify set: the one whose pieces among the fixed mods and the candidates reach its
 * first threshold. shortcut: one such set per model, and only its first threshold (both sets in the
 * data have two pieces); a second set in the same pool is scored without its bonus by the proxy.
 */
function amplifySetOf(snapshot: Snapshot, fixed: BuildMod[], items: ModelItem[]): AmplifySet | null {
  const candidates = items.filter((item) => item.mods?.length === 1 && !item.riven).map((item) => (item.mods ?? [])[0]);
  for (const mod of [...fixed, ...candidates]) {
    const name = lookup(snapshot.mods, mod.name)?.set;
    const bonus = name ? lookup(snapshot.setBonuses, name) : undefined;
    if (!name || bonus?.kind !== 'amplify') continue;
    const threshold = Math.min(...Object.keys(bonus.amplify ?? {}).map(Number));
    const fixedPieces = fixed.filter((entry) => lookup(snapshot.mods, entry.name)?.set === name).length;
    const members = candidates.filter((entry) => lookup(snapshot.mods, entry.name)?.set === name).slice(0, threshold - fixedPieces);
    if (Number.isFinite(threshold) && fixedPieces + members.length >= threshold) return { name, threshold, members };
  }
  return null;
}

/** What the complete set adds over its pieces one by one, as A and B halves (gpu-search.js SET_VECTOR). */
function amplifyVector(set: AmplifySet, baseMods: BuildMod[], channels: (mods: BuildMod[], statusTypes: number) => number[]): number[] {
  const halves = (mods: BuildMod[]): number[] => {
    const a = channels(mods, 1);
    return [...a, ...channels(mods, 2).map((value, c) => value - a[c])];
  };
  const base = halves(baseMods);
  const whole = halves([...baseMods, ...set.members]);
  const pieces = set.members.map((member) => halves([...baseMods, member]));
  // whole - base - sum(piece - base): the interaction the set bonus brings, nothing else.
  return whole.map((value, c) => pieces.reduce((rest, piece) => rest - (piece[c] - base[c]), value - base[c]));
}

/**
 * On-kill stacks a run of kills earns (arcanes.ts runKillSources, #357), for the fixed loadout and each
 * item: every such source at its mean stacks over the run. The proxy fires the run as one fight, so
 * it prices the run at that mean instead of kill by kill. Only the estimate of a simulated search
 * runs kills (damage.ts fightRun); one kill keeps the counted stacks.
 */
function runStacks(snapshot: Snapshot, plan: ModelPlan, items: ModelItem[], baseMods: BuildMod[]): Record<string, number> {
  const kills = Math.min(MAX_KILLS, Math.max(1, Math.floor(plan.kills)));
  if (!plan.simulate || kills === 1) return {};
  const stacks: Record<string, number> = {};
  for (const mods of [baseMods, ...items.filter((item) => item.mods?.length).map((item) => [...baseMods, ...(item.mods ?? [])])]) {
    const probe = { ...plan.base, weapon: plan.weapon, mods, quantize: false };
    try {
      for (const source of runKillSources(snapshot, probe, resolveCounted(snapshot, probe))) stacks[source.name] = meanRunStacks(source, kills);
    } catch {
      continue; // itemVectors marks it unbuildable
    }
  }
  return stacks;
}

/** The flat arrays for a set of items over a plan's fixed loadout (see src/web/gpu-search.js). */
export function vectorModel(snapshot: Snapshot, plan: ModelPlan, items: ModelItem[], selection: { keep: number; requires: number[]; reloadTiming?: boolean }): GpuModel {
  const weapon = snapshot.weapons[plan.weapon];
  const enemy = snapshot.enemies[plan.enemy];
  const baseMods: BuildMod[] = [...plan.fixed, ...(plan.exilus ? [plan.exilus] : [])];
  const faction = (enemy.faction ?? '').toLowerCase();
  const amplifySet = amplifySetOf(snapshot, baseMods, items);
  const target: ChannelTarget = { faction, amplifySet: amplifySet?.name };
  const resolve = (mods: BuildMod[], statusTypes: number, riven?: RivenSpec, stacks: Record<string, number> = {}, reloadedAgo?: number): Resolved => resolveBuild(snapshot, {
    ...plan.base, weapon: weapon.name, mods, quantize: false, explosionPerPellet: 1, ...(riven ? { riven } : {}),
    // The vectors add up, so Shotgun Chipflip cannot wait for the modded pellets: taken as enough, the exact pass counts them.
    conditions: { pelletsPerShot: Infinity, ...(plan.base.conditions ?? {}), statusTypes },
    sourceStacks: { ...(plan.base.sourceStacks ?? {}), ...stacks },
    ...(reloadedAgo === undefined ? {} : { reloadedAgo }),
  });
  const channelsAt = (stacks: Record<string, number>) => (mods: BuildMod[], statusTypes: number, riven?: RivenSpec): number[] => channelsOf(snapshot, resolve(mods, statusTypes, riven, stacks), mods, target);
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
  // A source a run of kills earns sits at its mean stacks over the run instead (runStacks).
  const earned = runStacks(snapshot, plan, items, baseMods);
  const probe = { ...plan.base, weapon: weapon.name, mods: baseMods, quantize: false };
  const found = arcaneBuildUp(snapshot, probe, resolveCounted(snapshot, probe)).filter((up) => !(up.name in earned));
  const ups = found.filter((up) => upVector(up, { ...zeros(found), ...earned }).some((value) => value !== 0)).slice(0, UP_SLOTS);
  const atZero = { ...zeros(ups), ...earned };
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
  // Plated Round is nothing before the first reload and up to several times the damage after it, so it is always timed.
  const reloads = !selection.reloadTiming && !platedRoundOn(zero) ? [] : reloadSlots({
    items, baseMods, zero,
    resolve: (mods, types, riven, reloadedAgo) => channelsOf(snapshot, resolve(mods, types, riven, atZero, reloadedAgo), mods, target),
    secondsOf: (mods, riven) => resolve(mods, 1, riven, atZero).reloadBuffSeconds,
  });
  const scaled = scaleEnemy(snapshot, enemy, plan.level, { eximus: plan.eximus, overguard: plan.overguard, steelPath: plan.steelPath });
  const source: ParamSource = { snapshot, plan, weapon, enemy, zero, scaled, params: new Array<number>(P.size).fill(0) };
  for (const fill of [damageParams, weaponParams, lateParams, ammoParams, extraParams, targetParams, statusParams, capacityParams]) fill(source);
  ups.forEach((up, i) => { source.params.splice(P.buildUp + i * UP_FIELDS, UP_FIELDS, ...upFields(up)); });
  source.params[P.setThreshold] = amplifySet?.threshold ?? 0;
  // Pruning the second pass needs a slot that only adds; a kill buff's spacing or a timed trait's blend can raise it, and
  // more crit chance or multishot can lose damage to Enervate, Duplicate or Prelude of Might (lateParams).
  source.params[P.upPrune] = ups.length && stacksOnlyAddDamage(upVectors) && !(source.params[P.killBuffs] > 0) && !(source.params[P.timedSeconds] > 0) && source.params[P.lateStats] === 0 && !zero.singleExplosion ? 1 : 0;

  const setVector = amplifySet ? amplifyVector(amplifySet, baseMods, channels) : new Array<number>(2 * NC).fill(0);
  const rules = reloadRules(reloads, { params: source.params, base: [...baseA, ...baseB], setVector, items, vectors });
  reloads.forEach((slot, j) => { source.params.splice(P.reload + j * RELOAD_FIELDS, RELOAD_FIELDS, rules[j], slot.item, slot.seconds, slot.share); });

  const slots = Math.min(plan.freeSlots, items.length);
  const params = [...source.params, ...baseA.map((value, c) => upVectors.reduce((sum, up) => sum + up[c], value)),
    ...baseB.map((value, c) => upVectors.reduce((sum, up) => sum + up[NC + c], value)), ...upVectors.flat(),
    ...Array.from({ length: RELOAD_SLOTS }, (_, j) => reloads.at(j)?.vector ?? new Array<number>(2 * NC).fill(0)).flat(),
    ...setVector];
  if (params.length !== SET_VECTOR + 2 * NC) throw new Error('gpu model: params layout mismatch');
  return {
    candidates: names,
    slots,
    keep: selection.keep,
    combinations: binomial(items.length, slots),
    // The base at the counted stacks: gpu-search.js scores those first, then moves to the share reached.
    params,
    vectors,
    clash,
    requires: selection.requires,
  };
}
