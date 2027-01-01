/**
 * GPU pre-filter for the brute force (WebGPU, so AMD, Nvidia, Intel and Apple alike).
 *
 * The exact engine (build.ts + damage.ts) is too branchy for a shader, so the GPU scores every
 * combination with a reduced model and keeps the best few thousand; the server then scores those
 * exactly (bruteForceFromCombinations). This file is that reduced model, written twice: `proxyScore`
 * in JS (tests, CPU fallback, and a runtime check of the shader) and the WGSL in `shaderSource`.
 * Both read the same flat layout, defined once here and also used by src/engine/gpu-model.ts.
 *
 * Every mod is a vector of additive channels, valued by the engine itself at 1 and 2 status types
 * (A + B x status types), so ranks, conditions, stacks and bow doubling are the engine's.
 * Left out of the model (the exact pass still has them): attenuation caps, proc damage,
 * conversions, the shot-by-shot simulation, bonuses for not critting (Cull the Weak).
 */

export const DAMAGE_TYPES = ['impact', 'puncture', 'slash', 'heat', 'cold', 'electricity', 'toxin', 'blast',
  'corrosive', 'gas', 'magnetic', 'radiation', 'viral', 'true', 'void', 'tau', 'bind', 'marrow', 'rend'];
const T = Object.fromEntries(DAMAGE_TYPES.map((type, index) => [type, index]));
/** Damage types: the length of every per-type array and loop. */
const NT = DAMAGE_TYPES.length;
/** No Tau pairing (build.ts pairTau); 0-2 pair Tau with Impact, Puncture or Slash mods into Bind, Marrow or Rend. */
const NO_TAU_PAIR = 3;

/** Channel names; 4 + type index is that type's bonus (base elements: their elemental mod bonus). */
export const CHANNELS = [
  'baseDamage', 'overloadAdd', 'directDamage', 'damageMultiplier',
  ...DAMAGE_TYPES.map((type) => `type:${type}`),
  'critChance', 'critChanceFlat', 'critDamage', 'critDamageFlat', 'statusChance', 'statusChanceFlat',
  'multishot', 'multishotLock', 'fireRate', 'fireRateLock', 'reloadSpeed', 'magazine', 'statusDamage', 'statusDuration',
  'faction', 'weakPointDamage', 'headshotMultiplier', 'bodyshotMultiplier', 'weakPointCritChance',
  ...DAMAGE_TYPES.map((type) => `forcedCrit:${type}`),
  ...DAMAGE_TYPES.map((type) => `forced:${type}`),
  'vigilante', 'gladiator', 'baseDamageFlat',
  // Internal Bleeding / Hemorrhage (Slash) and Magnetic Welt: raw chance per Impact proc (build.ts impactProcs).
  'impactProc:slash', 'impactProc:magnetic',
  // Wind Up Speed (Killing Blow): shortens a heavy attack's wind-up, P.windUp (build.ts heavyRateOf).
  'heavyAttackSpeed',
  // The share of type:impact/puncture/slash from mods and the riven, the part a Tau mod pairs with (build.ts pairTau).
  'physicalMod:impact', 'physicalMod:puncture', 'physicalMod:slash',
  // Mods (count) and the riven (1) that can lead the Tau pairing with that type (build.ts physicalLeads).
  'tauLead:impact', 'tauLead:puncture', 'tauLead:slash', 'tauLeadRiven:impact', 'tauLeadRiven:puncture', 'tauLeadRiven:slash',
  // Puncture stacks above 5 (Piercing Caliber family), rank-scaled shares: a whole stack per mod (build.ts punctureCapBonusOf).
  'punctureStacks',
  // Pieces of the model's amplify set (Kinbound, Sacrificial): at P.setThreshold the set vector joins the sums.
  'setAmplify',
  // Of a magazine's first shot or of slams: multiplies all of the damage (build.ts ATTACK_ONLY).
  'attackDamage',
];
export const CH = Object.fromEntries(CHANNELS.map((name, index) => [name, index]));
// Two melee channels carry a gun's Primary Compression (its damage bonus, which Firestorm raises) and Primary Plated Round
// (seconds after a reload): no channel more for every other build to add up. A gun has no wind-up and no combo to read them by.
CH.compression = CH.heavyAttackSpeed;
CH.plated = CH.gladiator;
const NC = CHANNELS.length;
/** Floats per candidate: A channels, B channels, half drain, base element index (-1 none). */
export const STRIDE = 2 * NC + 2;

/**
 * Timed ammo buffs of the fixed part (ammo.ts): slots of chance, seconds, refresh, efficiency
 * (1: Infinite Ammo), events per trigger and 1 when a kill triggers it. Mods with only ammo
 * effects are never candidates (searchableMods), so candidates carry no ammo channels.
 */
export const AMMO_SLOTS = 3;
export const AMMO_FIELDS = 6;
/**
 * Arcanes whose stacks build up in a fight (arcanes.ts arcaneBuildUp): slots of kind (UP), status
 * type index, chance per trigger, seconds and the stacks counted. Each slot's channels at those
 * stacks follow the base A and B halves in `params` (2 x NC per slot). The base carries them at
 * the counted stacks, the candidates at 0 (so a candidate's vector never holds an arcane's share).
 */
export const UP_SLOTS = 3;
export const UP_FIELDS = 5;
export const UP = { status: 1, anyStatus: 2, crit: 3, hit: 4, kill: 5 };
/**
 * On-reload buffs (#127, build.ts reloadGate): slots of in use (RELOAD_RULE), the item it comes with (-1: the
 * fixed part), the buff's seconds (RELOAD_FOREVER: until the next reload) and the long-fight share
 * the vectors carry. Each slot's channels with the buff fully on minus off follow the build-up
 * slots in `params` (2 x NC per slot). A slot is active when its item is in the combination.
 * shortcut: RELOAD_SLOTS reload items per model (a pool rarely has more than three); the rest keep the long-fight share.
 */
export const RELOAD_SLOTS = 4;
export const RELOAD_FIELDS = 4;
export const RELOAD_FOREVER = 1e30;
/**
 * A reload slot's first field, when it is in use: what the first pass (the buff at its long-fight share) says about the
 * later ones. timed: nothing. limit: no later pass scores higher (rule R). plated: also, they all are the first pass as
 * long as Primary Plated Round still covers the magazine (rule S). src/engine/gpu-limits.ts decides; the proofs are in
 * docs/performance_research.md, appendix J.
 */
export const RELOAD_RULE = { timed: 1, limit: 2, plated: 3 };
/** Most passes scoreAmmo runs with an active reload buff: the first one and damage.ts settleReloads' rounds (RELOAD_ROUNDS). */
const RELOAD_PASSES = 7;
/** The passes end once the run's seconds move by less than this share (damage.ts settleReloads). */
const SETTLED = 0.005;
/** Additive Ammo Efficiency cap (ammo.ts AMMO_EFFICIENCY_CAP). */
const AMMO_CAP = 0.75;

/** Offsets into `params`. */
export const P = (() => {
  const layout = {};
  let at = 0;
  const field = (name, size = 1) => { layout[name] = at; at += size; };
  field('stats', NT); field('critChance'); field('critMultiplier'); field('statusChance'); field('multishot');
  field('fireRate'); field('reloadTime'); field('comboFactor'); field('windUp');
  field('healthMod', NT); field('overguardMod', NT);
  field('armor'); field('armored'); field('health'); field('shield'); field('overguard'); field('toxinBypass');
  field('head'); field('headShare'); field('weakPointBase'); field('critHeadshot'); field('weakPointOverride');
  field('viralFloor'); field('corrosiveFloor'); field('corrosiveCap'); field('toxinStatusBonus'); field('overguardMultiplier');
  field('fixedStatusTypes'); field('extraStatusTypes'); field('requireMask'); field('fixedElementMask'); field('tailElements');
  field('vigilante', 8); field('gladiator', 8); field('capacityHalf'); field('steady');
  field('timedSeconds'); field('timedFireRate'); field('kpm');
  field('reloadFixed'); field('reloadPerShell'); field('rechargePerRound'); field('shellMagazine'); field('cryogenic'); field('madurai');
  field('ammoEfficiency'); field('ammoScale'); field('plainAmmoScale'); field('killBuffs');
  field('ammoBuffs', AMMO_SLOTS * AMMO_FIELDS); field('beamStart'); field('encumber'); field('scourge'); field('debilitate'); field('boss'); field('continuity'); field('vitality');
  field('quantize'); field('spoolSum'); field('shieldTakes', NT); field('kills'); field('buildUp', UP_SLOTS * UP_FIELDS); field('upPrune');
  // Resupply's extra hit: its share of every hit's damage, and its type (dot.ts extraHitDamage).
  field('extraHit'); field('extraHitType');
  field('reload', RELOAD_SLOTS * RELOAD_FIELDS); field('tauRivenSlot'); field('setThreshold');
  // Per damage type: the fixed build's multiplier on the final damage (build.ts elementMultipliers: Accelerant, Fornax Ante).
  field('typeMult', NT);
  // The base elements the weapon brings itself, a primary's violet shard Electricity included (build.ts innateElements).
  field('innate', 4);
  // Where `single` is on: the explosion in `stats` that multishot does not repeat (traits.ts ignoresMultishot).
  field('single'); field('radial', NT);
  // compressionAdd and compressionScale: how CH.compression counts, 1 or 0; compressionAmmo: Ammo Efficiency per CH.compression; plated: whether CH.plated is Plated Round's.
  field('sniperCombo'); field('compressionAdd'); field('compressionScale'); field('compressionAmmo'); field('plated'); field('perShot'); field('fireRateMult'); field('headshotFactor');
  // Changes to the crit, status and multishot after their sums (gpu-model.ts lateParams); all skipped unless lateStats is on.
  field('lateStats'); field('doughty'); field('duplicate'); field('enervate'); field('enervatePellets');
  field('nextChance'); field('nextOnCrit'); field('nextCrit'); field('nextStatus'); field('gatedBelow'); field('gatedMultiplier'); field('gatedBonus');
  // The enemies of the group objective, 0 for another one.
  field('group');
  layout.size = at;
  return layout;
})();

/** Which combined element two base elements (heat 0, cold 1, electricity 2, toxin 3) make. */
const COMBINE = [
  [-1, T.blast, T.radiation, T.gas],
  [T.blast, -1, T.magnetic, T.viral],
  [T.radiation, T.magnetic, -1, T.corrosive],
  [T.gas, T.viral, T.corrosive, -1],
];
/**
 * Per DoT type: coefficient, ticks (0: one per second of the stretched duration, dot.ts dotTicks), seconds
 * before it ticks, seconds it ticks (Blast: a short window, unscaled).
 */
const DOT = [[T.slash, 0.35, 0, 1, 6], [T.heat, 0.5, 0, 1, 6], [T.toxin, 0.5, 0, 1, 6], [T.electricity, 0.5, 0, 0, 6], [T.gas, 0.5, 0, 0, 6], [T.blast, 0.3, 1, 1.5, 0.25]];
/** Two DOT rows with the same timing: ticks and delay (Blast's length goes with its one tick). */
const sameTiming = (a, b) => a[2] === b[2] && a[3] === b[3];
/** One DOT row per different timing. */
const DOT_TIMINGS = DOT.filter((row, i) => DOT.findIndex((other) => sameTiming(row, other)) === i);
/** Gas stacks on a target (dot.ts GAS_CAP). */
const GAS_CAP = 10;
/** The steady fight's first step, and the longest one early in the fight (damage.ts, #352). */
const FIRST_STEP = 0.05;
const LONGEST_STEP = 0.5;
/** The shader gives a fight up only this far below the bar, so that rounding never drops a build at it. */
const STOP_MARGIN = 0.9999;
/** Plated Round's seconds x fire rate over the magazine from which rule S counts it as covered: a little over 1, so that rounding never does. */
const COVERED = 1.000001;
/** Beam ramp (simulate.ts): climb to full over this many seconds of fire, decay after a pause. */
const BEAM_RAMP_TIME = 0.6;
const BEAM_DECAY_DELAY = 0.8;
const BEAM_DECAY_TIME = 2;
/** Magazines one integration step may span for the beam ramp (steps are a few seconds at most). */
const BEAM_CYCLES = 64;
/** Heat's armour strip rises by these every 0.5 s of the chain (damage.ts HEAT_RAMP_STEPS). */
const HEAT_RAMP = [0.15, 0.15, 0.1, 0.1];

/** Below this mean atLeastTen adds the chance up from 10 on (dot.ts RARE_TEN); in the shader's single precision rounding noise reaches further. */
const RARE_TEN = 0.5;
const RARE_TEN_SINGLE = 2;
/** Chance a Poisson count with this mean is 10 or more (dot.ts atLeastTen). */
export function atLeastTen(mean) {
  if (!(mean > 0)) return 0;
  let term = Math.exp(-mean);
  let below = term;
  for (let i = 1; i < 10; i++) { term *= mean / i; below += term; }
  if (mean >= RARE_TEN) return Math.max(0, 1 - below);
  let reached = 0;
  for (let i = 10; i < 24; i++) { term *= mean / i; reached += term; }
  return reached;
}

/** Combined statuses Primed Debilitate splits: [combined, part, part, seconds a stack lasts] (dot.ts COMBINED_PARTS). */
const DEBILITATE = [[T.viral, T.cold, T.toxin, 6], [T.corrosive, T.electricity, T.toxin, 8], [T.magnetic, T.cold, T.electricity, 6],
  [T.gas, T.heat, T.toxin, 6], [T.blast, T.heat, T.cold, 1.5], [T.radiation, T.heat, T.electricity, 12]];
/** Statuses Secondary Encumber picks from: every type up to Viral (dot.ts ENCUMBER_TYPES). */
const ENCUMBER_COUNT = T.viral + 1;

/** Types an Impact proc can add (CHANNELS impactProc:*). */
const IMPACT_PROC_TYPES = ['slash', 'magnetic'];

/**
 * Chance per Impact proc of each IMPACT_PROC_TYPES entry (build.ts impactProcs): doubled below 2.5
 * fire rate, minus the hits a forced proc of the same type already covers.
 * shortcut: forced chances are summed per channel, not multiplied per source as build.ts does; same for one source.
 */
function impactChances(S, fireRate, pCrit) {
  return IMPACT_PROC_TYPES.map((type) => Math.min(1, S[CH[`impactProc:${type}`]] * (fireRate < 2.5 ? 2 : 1))
    * (1 - Math.min(1, S[CH[`forced:${type}`]])) * (1 - Math.min(1, S[CH[`forcedCrit:${type}`]] * pCrit)));
}

/**
 * Hits with an Impact proc per Impact proc (dot.ts impactHitRatio): one roll per hit, not one per
 * proc. `share` is Impact's share of the damage, `procs` the Impact procs a second, forced ones
 * included, from `pellets` a second; forced Impact procs beyond one a hit are a second damage instance.
 */
function impactHitRatio(chance, share, procs, pellets) {
  if (procs <= 0 || pellets <= 0) return 1;
  const perPellet = procs / pellets;
  const whole = Math.floor(chance);
  const forced = Math.max(0, perPellet - chance * share);
  const sameHit = Math.min(1, forced);
  const none = (1 - sameHit) * Math.pow(1 - share, whole) * (1 - (chance - whole) * share);
  return Math.min(1, (1 - none + forced - sameHit) / perPellet);
}

/**
 * Procs per second Encumber, Primed Debilitate, the Archon mods and Impact-proc mods add on top of
 * `rateOf` (dot.ts arcaneProcRates): Encumber at most one random status per pull, Debilitate a base
 * status on combined procs that land on 10+ stacks, `impact` the impactChances.
 */
function arcaneExtra(params, rateOf, chance, multishot, pulls, duration, impact = [0, 0], impactShare = 0) {
  const extra = new Array(NT).fill(0);
  const encumber = Math.min(1, params[P.encumber]);
  // Melee Scourge: random statuses per hit on top of Encumber's (dot.ts addEncumber).
  const random = (encumber > 0 && chance > 0 ? 1 - Math.pow(1 - encumber * Math.min(1, chance), Math.max(1, multishot)) : 0) + params[P.scourge];
  if (random > 0) {
    for (let t = 0; t < ENCUMBER_COUNT; t++) extra[t] = (pulls * random) / ENCUMBER_COUNT;
  }
  const debilitate = Math.min(1, params[P.debilitate]);
  if (debilitate > 0) {
    for (const [combined, a, b, seconds] of DEBILITATE) {
      const rate = rateOf(combined) + extra[combined];
      const added = (rate * debilitate * atLeastTen(rate * seconds * duration)) / 2;
      extra[a] += added;
      extra[b] += added;
    }
  }
  // Archon Continuity / Vitality on an exalted weapon's frame (dot.ts arcaneProcRates).
  if (params[P.continuity] > 0) extra[T.corrosive] += rateOf(T.toxin) + extra[T.toxin];
  if (params[P.vitality] > 0) extra[T.heat] += rateOf(T.heat) + extra[T.heat];
  const impactRate = rateOf(T.impact) * impactHitRatio(Math.max(0, chance), impactShare, rateOf(T.impact), multishot * pulls) + extra[T.impact];
  IMPACT_PROC_TYPES.forEach((type, i) => { extra[T[type]] += impact[i] * impactRate; });
  return extra;
}

/** Cold's crit multiplier bonus, freeze cycle included (damage.ts coldCritBonus). */
function coldBonus(procs, rate, duration, canFreeze) {
  if (!(procs > 0)) return 0;
  if (!canFreeze || procs < 10) return Math.min(0.5, 0.1 + 0.05 * (procs - 1));
  const frozen = (3 * duration) / (3 * duration + 7 / rate);
  return frozen + (1 - frozen) * 0.35;
}

/** Step `i` (`t` seconds) of Cold's window: old procs leave, a freeze ends (3 stacks back) or 10 stacks start one (damage.ts stepColdWindow). */
function stepColdWindow(cold, i, t) {
  if (i + 1 >= cold.procs.length) {
    const grown = new Float64Array(cold.procs.length * 2);
    grown.set(cold.procs);
    cold.procs = grown;
  }
  if (i >= cold.window) cold.total -= cold.procs[i - cold.window];
  if (cold.frozenUntil >= 0 && t >= cold.frozenUntil) {
    cold.frozenUntil = -1;
    cold.procs[i] += 3;
    cold.total += 3;
  }
  if (cold.frozenUntil < 0 && cold.total >= 10) {
    cold.frozenUntil = t + cold.freezeSeconds;
    cold.procs.fill(0, Math.max(0, i - cold.window), i + 1);
    cold.total = 0;
  }
}

/** The crit multiplier bonus a shot gets at these Cold stacks (damage.ts coldBonusAt). */
function coldBonusAt(total, frozen) {
  if (frozen) return 1;
  return Math.max(0, Math.min(0.5, total > 0 ? 0.1 + 0.05 * (total - 1) : 0));
}

/** Grid step of Cold's timeline (damage.ts ColdTimeline.DT). */
const COLD_DT = 0.05;
/** Slots of the shader's Cold rings: the window is capped one below (25.5 s, Status Duration over +325%). */
const COLD_RING = 512;
/** Cold's window in grid steps (damage.ts coldWindow): 6 s x duration, at most COLD_RING - 1. */
const coldWindow = (duration) => Math.min(COLD_RING - 1, Math.max(1, Math.floor((6 * duration) / COLD_DT + 0.5)));

/**
 * Cold through one fight from its start, stepped as the simulation steps it (damage.ts
 * ColdTimeline, #68/#352): a 6 s x duration window of procs, the freeze at 10 stacks (+1.0 for
 * 3 s x duration, no procs, 3 stacks back after). Returns the crit bonus the shots between `a` and
 * `b` seconds average (with none, the bonus at the middle).
 */
export function coldTimeline(firedBy, perPull, duration) {
  const cold = { procs: new Float64Array(64), total: 0, frozenUntil: -1, window: coldWindow(duration), freezeSeconds: 3 * duration };
  const pulled = [0];
  const weighted = [0];
  const bonusAt = [];
  const extend = (n) => {
    while (bonusAt.length < n) {
      const i = bonusAt.length;
      const t = i * COLD_DT;
      stepColdWindow(cold, i, t);
      const frozen = cold.frozenUntil >= 0;
      const bonus = coldBonusAt(cold.total, frozen);
      const fired = firedBy(t + COLD_DT) - firedBy(t);
      bonusAt.push(bonus);
      pulled.push(pulled[i] + fired);
      weighted.push(weighted[i] + fired * bonus);
      if (!frozen) {
        cold.procs[i] += fired * perPull;
        cold.total += fired * perPull;
      }
    }
  };
  const read = (sums, x) => {
    const i = Math.floor(x);
    return sums[i] + (sums[i + 1] - sums[i]) * (x - i);
  };
  return (a, b) => {
    extend(Math.ceil(b / COLD_DT) + 1);
    const shots = read(pulled, b / COLD_DT) - read(pulled, a / COLD_DT);
    if (shots > 1e-9) return (read(weighted, b / COLD_DT) - read(weighted, a / COLD_DT)) / shots;
    return bonusAt[Math.min(bonusAt.length - 1, Math.floor((a + b) / 2 / COLD_DT))];
  };
}

const armorReduction = (armor) => (armor <= 0 ? 0 : armor <= 2700 ? Math.min(0.9, 0.9 * Math.sqrt(armor / 2700)) : armor / (armor + 300));
/** Average crit multiplier, each tier floored at 0 on its own (hit.ts critTierAverage). */
export function critTierAverage(crit, tier, perTier) {
  const p = Math.max(0, Math.min(1, crit));
  const low = Math.max(1, Math.floor(crit));
  const upper = crit > 1 ? crit - low : 0;
  const at = (t) => Math.max(0, 1 + t * perTier);
  const withBonus = (t) => (1 - tier) * at(t) + tier * at(t + 1);
  return 1 - p + p * ((1 - upper) * withBonus(low) + upper * withBonus(low + 1));
}
const viralMultiplier = (stacks) => (stacks <= 0 ? 1 : 1 + Math.min(3.25, 1 + 0.25 * (stacks - 1)));
const corrosiveMultiplier = (stacks) => (stacks <= 0 ? 1 : 1 - Math.min(1, 0.26 + 0.06 * (stacks - 1)));

/**
 * The orders of the elements in `mask` (bits 0-3) that pair up differently: composition reads an order only
 * as pairs, and a pair makes the same element either way round. So one order for up to two elements, and three
 * for three (which one is left for the elements behind them) and for four (which pairs), not 6 and 24.
 */
export function pairings(mask) {
  const items = [0, 1, 2, 3].filter((bit) => mask & (1 << bit));
  if (items.length < 3) return [items];
  const [a, b, c, ...last] = items;
  return last.length ? [[a, b, c, ...last], [a, c, b, ...last], [b, c, a, ...last]] : [[a, b, c], [a, c, b], [b, c, a]];
}

/**
 * Damage per projectile by type (pre-crit) for one order, with `db` as the base damage bonus. An
 * order is the elements in hierarchy order and the physical type a Tau mod pairs with (NO_TAU_PAIR: none).
 */
function composition(params, S, { db, order, stats, innate }) {
  const baseTotal = stats.reduce((sum, value) => sum + value, 0);
  const damage = new Array(NT).fill(0);
  // A physical malus never takes a type below 0 (build.ts physicalDamage).
  for (let t = 0; t < 3; t++) damage[t] = Math.max(0, stats[t] * (1 + S[4 + t]) * db);
  // Madurai Phoenix Talons (build.ts): a share of the whole base, split by the modded physical weights.
  const physical = damage[0] + damage[1] + damage[2];
  if (params[P.madurai] > 0 && physical > 0) {
    const added = baseTotal * params[P.madurai] * db;
    for (let t = 0; t < 3; t++) damage[t] += (added * damage[t]) / physical;
  }
  for (let t = 7; t < NT; t++) damage[t] = stats[t] * db + baseTotal * S[4 + t] * db;
  // Tau pairing (build.ts pairTau): the mods' Tau and the pair's mod share of its physical type.
  if (order.pair !== NO_TAU_PAIR) {
    const tau = baseTotal * S[4 + T.tau] * db;
    const moved = Math.min(Math.max(0, damage[order.pair]), stats[order.pair] * S[CH['physicalMod:impact'] + order.pair] * db);
    if (tau > 0) {
      damage[order.pair] -= moved;
      damage[T.tau] -= tau;
      damage[T.bind + order.pair] += moved + tau;
    }
  }
  const amount = [0, 1, 2, 3].map((e) => baseTotal * S[4 + 3 + e] * db + innate[e] * db);
  const hierarchy = [...order.elements];
  // The fixed arcanes' elements after the mods' (build.ts combineElements), then the innate ones.
  for (let code = params[P.tailElements]; code > 0; code = Math.floor(code / 5)) {
    const e = (code % 5) - 1;
    if (!hierarchy.includes(e)) hierarchy.push(e);
  }
  for (let e = 0; e < 4; e++) if (!hierarchy.includes(e) && innate[e] > 0) hierarchy.push(e);
  for (let i = 0; i < hierarchy.length; i += 2) {
    const first = hierarchy[i];
    if (i + 1 >= hierarchy.length) { damage[3 + first] += amount[first]; continue; }
    damage[COMBINE[first][hierarchy[i + 1]]] += amount[first] + amount[hierarchy[i + 1]];
  }
  // Quantization (build.ts): each type rounds to 1/32 of the modded base damage. It moves small
  // types' status shares, which against heavy armour (Slash ticks) is worth ~2% of the kill time.
  const quantum = (baseTotal * db) / 32;
  if (params[P.quantize] > 0 && quantum > 0) for (let t = 0; t < NT; t++) damage[t] = Math.floor(damage[t] / quantum + 0.5) * quantum;
  return damage;
}

/**
 * Where the amplify set's A and B channels sit in `params`, after the reload slots: what the full
 * set adds over its pieces one by one (build.ts amplifyFor), added once the pieces reach P.setThreshold.
 */
export const SET_VECTOR = P.size + 2 * NC * (1 + UP_SLOTS + RELOAD_SLOTS);

/** Sums the A and B halves of base + chosen candidates, plus the amplify set's bonus when complete. */
function sums(model, combo) {
  const A = model.params.slice(P.size, P.size + NC);
  const B = model.params.slice(P.size + NC, P.size + 2 * NC);
  for (const i of combo) {
    const at = i * STRIDE;
    for (let c = 0; c < NC; c++) { A[c] += model.vectors[at + c]; B[c] += model.vectors[at + NC + c]; }
  }
  const threshold = model.params[P.setThreshold];
  if (threshold > 0 && A[CH.setAmplify] > threshold - 0.5) {
    for (let c = 0; c < NC; c++) { A[c] += model.params[SET_VECTOR + c]; B[c] += model.params[SET_VECTOR + NC + c]; }
  }
  return { A, B };
}

/**
 * Proxy score (higher is better: 1 / seconds to kill) of one combination of candidate indices. 0 = infeasible.
 * With `limit` this copy takes the shader's short cuts too: a build that cannot beat `limit.bar` may come back as any
 * score up to it, and `limit.fights` counts the fights priced. Without it every pass of every order is priced in full,
 * which is what the short cuts and the shader are checked against.
 */
export function proxyScore(model, combo, limit = null) {
  const params = model.params;
  // Incompatible pairs and the drain lower bound (every mod in a matching slot).
  let half = 0;
  for (const i of combo) {
    half += model.vectors[i * STRIDE + 2 * NC];
    for (const j of combo) {
      if (j !== i && (j < 32 ? model.clash[2 * i] & (1 << j) : model.clash[2 * i + 1] & (1 << (j - 32)))) return 0;
    }
  }
  if (half > params[P.capacityHalf]) return 0;
  // A drawback twin (Heavy Caliber) only next to its clean mod (Serration).
  if (combo.some((i) => (model.requires?.[i] ?? -1) >= 0 && !combo.includes(model.requires[i]))) return 0;
  const { A, B } = sums(model, combo);
  let mask = params[P.fixedElementMask];
  for (const i of combo) {
    const element = model.vectors[i * STRIDE + 2 * NC + 1];
    if (element >= 0) mask |= 1 << element;
  }
  const reloads = reloadMask(params, combo);
  let best = 0;
  for (const pair of tauPairs(params, A, B)) {
    for (const elements of pairings(mask)) best = Math.max(best, scoreOrder(params, A, B, { elements, pair }, { reloads, limit, best }));
  }
  return best;
}

/**
 * Physical types a Tau mod may pair with, as the exact pass reaches them (build.ts pairTau takes
 * the first lead in slot order; the brute force puts each mod's lead first, bruteforce.ts
 * tauPairings): the mods' leads; the riven's in the first slot (P.tauRivenSlot 0), or with no
 * mod leading after the mods (-1). In a later slot it leads when no physical mod sits before it,
 * which depends on the slot order the model does not have: both are offered and the best taken,
 * so the proxy can score above the exact pass there, never below. NO_TAU_PAIR alone when there is no Tau mod or nothing to pair. Mirrored in WGSL bestScore.
 */
function tauPairs(params, A, B) {
  if (A[4 + T.tau] + B[4 + T.tau] <= 0) return [NO_TAU_PAIR];
  const leads = (channel) => [0, 1, 2].filter((p) => A[CH[channel] + p] + B[CH[channel] + p] > 0);
  const mods = leads('tauLead:impact');
  const riven = leads('tauLeadRiven:impact');
  const slot = params[P.tauRivenSlot];
  let pairs = mods;
  if (riven.length && (slot === 0 || !mods.length)) pairs = riven;
  else if (slot > 0) pairs = [...new Set([...mods, ...riven])];
  return pairs.length ? pairs : [NO_TAU_PAIR];
}

/** Bit j set when reload slot j is in use and its item is in the combination (or is the fixed part). */
export function reloadMask(params, items) {
  let mask = 0;
  for (let j = 0; j < RELOAD_SLOTS; j++) {
    const at = P.reload + j * RELOAD_FIELDS;
    if (params[at] > 0 && (params[at + 1] < 0 || items.includes(params[at + 1]))) mask |= 1 << j;
  }
  return mask;
}

/** How many passes scoreAmmo prices, the RELOAD_RULE of its reload slots, and whether no later pass can score higher than the first. */
function passesOf(params, ups, plain, { reloads, limit }) {
  const timed = reloads && params[P.steady] > 0 && !plain;
  if (timed) {
    const rule = limit ? reloadRule(params, reloads) : RELOAD_RULE.timed;
    return { passes: RELOAD_PASSES, rule, limits: rule >= RELOAD_RULE.limit };
  }
  return { passes: params[P.killBuffs] > 0 || ups > 0 ? 2 : 1, rule: RELOAD_RULE.timed, limits: params[P.upPrune] > 0 && !reloads };
}

/** Whether every shot of the magazine still has Plated Round at these shares: then the later passes are the first one (rule S). */
const platedStays = (rule, reloads, shares, plated) => rule === RELOAD_RULE.plated && shares.every((share, j) => !(reloads & (1 << j)) || plated * share >= COVERED);

/** What the first pass says about the later ones with these reload slots active: the least of their RELOAD_RULEs. */
function reloadRule(params, reloads) {
  let rule = RELOAD_RULE.plated;
  for (let j = 0; j < RELOAD_SLOTS; j++) if (reloads & (1 << j)) rule = Math.min(rule, params[P.reload + j * RELOAD_FIELDS]);
  return rule;
}

/** Where reload slot j's A half starts in `params` (its B half follows). */
const reloadVector = (j) => P.size + 2 * NC * (1 + UP_SLOTS + j);

/**
 * Share of the first `fight` seconds a reload buff of `seconds` is up when the first reload ends at
 * `first` and the next ones every `cycle` (arcanes.ts reloadUptimeIn).
 */
function reloadShare(fight, first, cycle, seconds) {
  if (!(fight > 0) || !(first > 0) || !Number.isFinite(first) || fight < first) return 0;
  const up = Math.min(seconds, cycle);
  const reloads = 1 + (cycle > 0 && Number.isFinite(cycle) ? Math.floor((fight - first) / cycle) : 0);
  const lastEnd = first + (reloads - 1) * cycle;
  return ((reloads - 1) * up + Math.min(fight - lastEnd, up)) / fight;
}

/** A half (offset 0: A, NC: B) with each active reload slot moved from its long-fight share to `shares`. */
function withReloads(params, half, offset, reloads, shares) {
  if (!shares) return half;
  const out = [...half];
  for (let j = 0; j < RELOAD_SLOTS; j++) {
    if (!(reloads & (1 << j))) continue;
    const f = shares[j] - params[P.reload + j * RELOAD_FIELDS + 3];
    for (let c = 0; c < NC; c++) out[c] += f * params[reloadVector(j) + offset + c];
  }
  return out;
}

/** A heavy attack winds up first, shortened by Wind Up Speed only (build.ts heavyRateOf). */
function heavyRate(params, S, swingRate) {
  const windUp = params[P.windUp];
  return windUp > 0 ? 1 / (windUp / Math.max(0.01, 1 + S[CH.heavyAttackSpeed]) + 1 / swingRate) : swingRate;
}

/**
 * The share of time each of Melee Scourge's random status types is up: each type the build does not
 * proc itself counts that much (build.ts ownStatusTypes), at the A channels' swing rate.
 * shortcut: a melee swing rate without reloads; the per-status-type channels are left out of it.
 */
function scourgeUpShare(params, A) {
  if (params[P.scourge] <= 0) return 0;
  const swing = A[CH.fireRateLock] > 0 ? params[P.fireRate] : Math.max(0.05, params[P.fireRate] * (1 + A[CH.fireRate]) * params[P.fireRateMult]);
  const duration = 1 + Math.max(-0.9, A[CH.statusDuration]);
  return 1 - Math.exp((-heavyRate(params, A, swing) * params[P.scourge] * 6 * duration) / ENCUMBER_COUNT);
}

/** The fire rate with every active reload buff off, from the long-fight state `out` (damage.ts: the first magazine). */
function offFireRate(params, out, reloads) {
  if (out.fireRateLocked) return out.fireRate;
  let share = 0;
  for (let j = 0; j < RELOAD_SLOTS; j++) {
    if (reloads & (1 << j)) share += params[P.reload + j * RELOAD_FIELDS + 3] * params[reloadVector(j) + CH.fireRate];
  }
  return Math.max(0.05, out.fireRate - params[P.fireRate] * params[P.fireRateMult] * share);
}

/**
 * A timed trait buff (Athodai's Overdrive, damage.ts hitEnemy): the kill speed with it and without
 * it, blended by its uptime, seconds / (seconds + kill time at the plain rate).
 * With a bar (rule T, docs/performance_research.md, appendix J): the blend is a weighted mean, so two fights under
 * the bar are a blend under it; and with one of them known, plainBar says what the plain one has to reach.
 */
function scoreOrder(params, A, B, order, { reloads, limit, best }) {
  const bar = limit ? Math.max(limit.bar, best) * STOP_MARGIN : 0;
  const price = (plain, stop) => {
    const run = { reloads, limit, stop, stopped: false };
    return { score: scoreAmmo(params, A, B, order, plain, run), stopped: run.stopped };
  };
  const first = price(false, bar);
  const seconds = params[P.timedSeconds];
  if (!(seconds > 0) || (first.score <= 0 && !first.stopped)) return first.score;
  const plain = price(true, first.stopped ? bar : plainBar(first.score, bar, seconds)).score;
  // The buffed fight was given up, but the plain one reaches the bar: the blend needs the buffed one whole.
  const on = first.stopped && plain > 0 ? price(false, 0).score : first.score;
  if (!(on > 0)) return on;
  const uptime = plain > 0 ? seconds / (seconds + 1 / plain) : 0;
  return uptime * on + (1 - uptime) * plain;
}

/**
 * The plain kill speed at which the blend above reaches `bar`: it is plain x (seconds x on + 1) / (seconds x plain + 1),
 * which rises with plain. 0 (no limit) when no plain speed is enough.
 */
function plainBar(on, bar, seconds) {
  const room = seconds * (on - bar) + 1;
  return room > 0 ? bar / room : 0;
}

/**
 * Ammo buffs a kill triggers (Arcane Pistoleer) need the kill spacing: scored once without them,
 * then again with that spacing (damage.ts ammoHit repeats this until it settles).
 * shortcut: one round, and 1 / score as the spacing (exact: shots to kill at the sustained rate).
 * Build-up arcanes the same way (damage.ts builtUpHit): first at the stacks counted, then at the
 * stacks halfway through that kill (upFraction). Active reload buffs (#127) move from their
 * long-fight share to their share of the fight each pass saw, the first reload at the fire rate
 * without them (damage.ts builtUpHit: the same rounds, damped from the third).
 * For a group the score is the kill speed over the kills' worth of time the whole group takes (clearWork).
 * `run.stop` is the score to reach; 0 prices every pass in full.
 */
function scoreAmmo(params, A, B, order, plain, run) {
  const { reloads, limit, stop } = run;
  const ups = upCount(params);
  const { passes, rule, limits } = passesOf(params, ups, plain, run);
  const kills = Math.max(1, Math.floor(params[P.kills]) || 1);
  let fractions = new Array(ups).fill(1);
  let shares = null;
  let spacing = 0;
  let score = 0;
  let seconds = 0;
  let firstReload = 0;
  let cycle = 0;
  for (let k = 0; k < passes; k++) {
    // The pass whose score is the answer may stop at a fight too slow to matter, and so may a first pass that
    // limits the others; any other pass feeds the next one.
    const last = k === passes - 1;
    const out = { stop: last || (k === 0 && limits) ? stop : 0, stopped: false, limit: 0, leastWork: 1, clearWork: () => 1 };
    if (limit) limit.fights++;
    const a = withReloads(params, withUps(params, A, 0, fractions), 0, reloads, shares);
    const b = withReloads(params, withUps(params, B, NC, fractions), NC, reloads, shares);
    const speed = scoreState(params, a, b, order, plain, spacing, out);
    score = speed / out.clearWork();
    run.stopped = out.stopped;
    if (!(score > 0) || last) break;
    if (k === 0) {
      if (limits && Math.max(speed / out.leastWork, out.limit) <= stop) break;
      if (params[P.killBuffs] > 0) spacing = 1 / speed;
      fractions = fractions.map((_, i) => upFraction(params, i, plain, out));
      cycle = out.cycle;
      firstReload = out.magazine / offFireRate(params, out, reloads) + out.pause;
    }
    if (!reloads || !(out.kill > 0)) continue;
    const taken = kills * out.kill;
    if (k > 0 && Math.abs(taken / seconds - 1) < SETTLED) break;
    seconds = k <= 1 ? taken : (seconds + taken) / 2;
    shares = Array.from({ length: RELOAD_SLOTS }, (_, j) => reloadShare(seconds, firstReload, cycle, params[P.reload + j * RELOAD_FIELDS + 2]));
    if (k === 0 && platedStays(rule, reloads, shares, out.plated)) break;
  }
  return score;
}

/** The kills' worth of time a group takes when each kill takes `share` of every other enemy's health (damage.ts groupWork). */
function groupWork(targets, share) {
  let work = 0;
  for (let enemy = 0; enemy < targets; enemy++) work += Math.max(0, 1 - enemy * Math.min(1, share));
  return work;
}

/** Build-up slots in use. */
function upCount(params) {
  let ups = 0;
  for (let i = 0; i < UP_SLOTS; i++) if (params[P.buildUp + i * UP_FIELDS] > 0) ups = i + 1;
  return ups;
}

/** A half (offset 0: A, NC: B) with each build-up slot moved from the counted stacks to its share of them. */
function withUps(params, half, offset, fractions) {
  if (fractions.every((f) => f === 1)) return half;
  return half.map((value, c) => fractions.reduce((sum, f, i) => sum + (f - 1) * params[P.size + 2 * NC * (i + 1) + offset + c], value));
}

/**
 * Share of the counted stacks a build-up slot holds halfway through the kill `out` describes
 * (arcanes.ts buildUpStacksAt). Without the build-up (simulate off, or the plain state of a
 * timed buff) the counted stacks, or none when the build never triggers it (build.ts resolveGated).
 */
function upFraction(params, i, plain, out) {
  const at = P.buildUp + i * UP_FIELDS;
  const [kind, , chance, life, cap] = params.slice(at, at + UP_FIELDS);
  const perPull = out.perPull[i];
  if (!(params[P.steady] > 0) || plain) return kind === UP.kill || perPull > 0 ? 1 : 0;
  const seconds = out.kill / 2;
  if (kind === UP.kill) return Math.max(0, cap - Math.floor(seconds / life)) / cap;
  const rate = perPull * chance;
  const gained = rate * out.firedBy(seconds);
  const window = gained - rate * out.firedBy(seconds - life);
  return gained > 0 ? ((1 - Math.exp(-window)) * Math.min(cap, Math.max(1, gained))) / cap : 0;
}

/** Each build-up slot's triggers per trigger pull (damage.ts triggersPerPull). */
function upPerPull(params, damage, total, status, multishot, pCrit, forcedOf) {
  return Array.from({ length: UP_SLOTS }, (_, i) => {
    const kind = params[P.buildUp + i * UP_FIELDS];
    if (kind === UP.crit) return multishot * pCrit;
    if (kind === UP.hit) return multishot;
    if (kind !== UP.status && kind !== UP.anyStatus) return 0;
    let procs = 0;
    for (let t = 0; t < NT; t++) {
      if (kind === UP.anyStatus || t === params[P.buildUp + i * UP_FIELDS + 1]) procs += (status * damage[t]) / total + forcedOf(t, pCrit);
    }
    return 1 - Math.exp(-multishot * procs);
  });
}

/** Share of the time a timed ammo buff is up at `interval` seconds between its events (ammo.ts ammoBuffUptime). */
function ammoUptime(chance, seconds, refresh, interval) {
  const c = Math.min(1, Math.max(0, chance));
  if (!(c > 0) || !(interval > 0) || !Number.isFinite(interval)) return 0;
  if (refresh) return c >= 1 ? 1 : 1 - Math.pow(1 - c, seconds / interval);
  return seconds / (seconds + interval / c);
}

/**
 * Average ammo per shot (ammo.ts expectedAmmoCost): the fixed part's Ammo Efficiency, capped, times the
 * multiplicative sources, with the timed buffs at their uptimes. Hit-triggered buffs depend on the
 * pellet rate, which depends on the cost: iterated as damage.ts ammoHit does.
 */
function ammoCostOf(params, S, plain, { shells, fireRate, reload, multishot }, killSpacing) {
  const scale = params[plain ? P.plainAmmoScale : P.ammoScale];
  const efficiency = params[P.ammoEfficiency] + S[CH.compression] * params[P.compressionAmmo];
  const costWith = (extra) => (1 - Math.min(AMMO_CAP, Math.max(0, efficiency + extra))) * scale;
  const slot = (i, field) => params[P.ammoBuffs + i * AMMO_FIELDS + field];
  const chances = Array.from({ length: AMMO_SLOTS }, (_, i) => slot(i, 0));
  let cost = costWith(0);
  if (!chances.some((c) => c > 0) || !(reload > 0)) return cost;
  let uptimes = chances.map(() => 0);
  for (let round = 0; round < 20; round++) {
    const shots = Math.max(1, shells) / Math.max(1e-6, cost);
    const pellets = (cost > 1e-9 ? shots / (shots / Math.max(0.01, fireRate) + reload) : fireRate) * Math.max(1, multishot);
    const next = chances.map((c, i) => ammoUptime(c, slot(i, 1), slot(i, 2) > 0, slot(i, 5) > 0 ? killSpacing : (slot(i, 4) || 1) / pellets));
    if (next.every((u, i) => Math.abs(u - uptimes[i]) < 1e-6)) break;
    uptimes = next;
    cost = 0;
    for (let mask = 0; mask < 1 << AMMO_SLOTS; mask++) {
      let odds = 1;
      let extra = 0;
      let free = false;
      for (let i = 0; i < AMMO_SLOTS; i++) {
        const on = (mask >> i) & 1;
        odds *= on ? uptimes[i] : 1 - uptimes[i];
        if (on && slot(i, 3) >= 1) free = true;
        else if (on) extra += slot(i, 3);
      }
      if (odds > 0 && !free) cost += odds * costWith(extra);
    }
  }
  return cost;
}

/** Pellets a shot, with the floors of build.ts: not below 1 (a held beam: 0). */
function multishotOf(params, S) {
  const floor = params[P.beamStart] > 0 ? 0 : Math.min(1, params[P.multishot]);
  return S[CH.multishotLock] > 0 ? params[P.multishot] : Math.max(floor, params[P.multishot] * (1 + S[CH.multishot]));
}

/**
 * The attack's base damage per pellet. An explosion that ignores multishot is shared out over the pellets (build.ts resolveOnce);
 * `directScale` is how much larger the direct hit's share of a pellet gets by that.
 */
function attackAt(params, multishot) {
  const stats = params.slice(P.stats, P.stats + NT);
  const innate = params.slice(P.innate, P.innate + 4);
  if (params[P.single] === 0) return { stats, innate, directScale: 1 };
  const less = 1 - params[P.multishot] / multishot;
  const sum = (values) => values.reduce((all, value) => all + value, 0);
  const shared = stats.map((value, t) => value - params[P.radial + t] * less);
  return { stats: shared, innate: innate.map((value, e) => value - params[P.radial + 3 + e] * less), directScale: sum(stats) / sum(shared) };
}

/** Rounds fired while Primary Plated Round is up, in magazines: from 1 on every shot has it. */
const platedCover = (params, S, shells, fireRate) => (S[CH.plated] * fireRate * params[P.perShot]) / shells;

/** Primary Plated Round's share of the base damage bucket (build.ts platedRoundOf). */
function platedRound(params, S, shells, fireRate) {
  return params[P.plated] > 0 ? 0.15 * Math.sqrt(5 * shells) * Math.min(1, platedCover(params, S, shells, fireRate)) : 0;
}

/** Shots after which an Enervate cycle is cut off; it ends long before (each adds up to 10% crit chance). */
const ENERVATE_SHOTS = 400;
/** Secondary Enervate resets after its rank + 1 big crits (arcanes.ts). */
const ENERVATE_RESETS = 6;

/** The average crit chance over a Secondary Enervate cycle (arcanes.ts enervateCritChance, enervateHitsPerShot). */
function enervateCrit(params, critChance, pellets, fireRate) {
  const resets = Math.round(params[P.enervate]);
  const hits = Math.min(params[P.enervatePellets] > 0 ? Math.max(1, pellets) : 1, 30 / Math.max(0.01, fireRate));
  const running = new Array(resets).fill(0);
  running[0] = 1;
  let shots = 0;
  let sum = 0;
  for (let k = 0; k < ENERVATE_SHOTS; k++) {
    const alive = running.reduce((all, p) => all + p, 0);
    if (alive <= 1e-7) break;
    const chance = critChance + 0.1 * hits * k;
    const big = 1 - Math.pow(1 - Math.min(1, Math.max(0, chance - 1)), Math.max(1, pellets));
    shots += alive;
    sum += alive * chance;
    for (let b = resets - 1; b >= 0; b--) running[b] = running[b] * (1 - big) + (b > 0 ? running[b - 1] * big : 0);
  }
  return sum / shots;
}

/** Enervate, the "next shot" traits, Prelude of Might, Melee Doughty and Melee Duplicate, in the engine's order (build.ts chancesOf to shotOf). */
function lateStats(params, S, { critBase, critMods, status, multishot, fireRate, puncture }) {
  const rolled = params[P.enervate] > 0 ? enervateCrit(params, critBase, multishot, fireRate) : critBase;
  const next = params[P.nextChance] * Math.min(1, params[P.nextOnCrit] > 0 ? rolled : status);
  const crit = params[P.nextCrit] >= 0 ? (1 - next) * rolled + next * params[P.nextCrit] : rolled;
  const chance = params[P.nextStatus] >= 0 ? (1 - next) * status + next * params[P.nextStatus] : status;
  const gated = Math.max(0, crit) < params[P.gatedBelow] ? params[P.gatedMultiplier] * (1 + S[CH.critDamage] + params[P.gatedBonus]) + S[CH.critDamageFlat] : critMods;
  const doughty = Math.min(50, Math.floor(puncture * chance * 100 * params[P.doughty] + 0.5) / 10);
  const yellow = crit < 1 ? Math.max(0, crit) : Math.max(0, 2 - crit);
  return { critBase: crit, critMods: gated + doughty, status: chance, multishot: multishot * (1 + params[P.duplicate] * yellow) };
}

/**
 * Kill speed with the timed buff on, or `plain` without its fire rate and Infinite Ammo;
 * `killSpacing` seconds between kills for kill-triggered ammo buffs (0: off).
 */
function scoreState(params, A, B, order, plain, killSpacing, out = {}) {
  // Status types: the build's own (types it deals, forced ones) plus the extra ones, unless pinned.
  const oneType = A.map((a, c) => a + B[c]);
  const shape = composition(params, oneType, { ...attackAt(params, multishotOf(params, oneType)), db: 1, order });
  const status0 = params[P.statusChance] * (1 + A[CH.statusChance] + B[CH.statusChance]) + A[CH.statusChanceFlat] + B[CH.statusChanceFlat];
  let own = 0;
  const scourge = scourgeUpShare(params, A);
  for (let t = 0; t < NT; t++) {
    const forced = A[CH['forcedCrit:impact'] + t] + A[CH['forced:impact'] + t] > 0;
    if ((status0 > 0 && t !== T.true && shape[t] > 0) || forced) own++;
    else if (t < ENCUMBER_COUNT) own += scourge;
  }
  const types = params[P.fixedStatusTypes] >= 0 ? params[P.fixedStatusTypes] : Math.max(1, own + params[P.extraStatusTypes]);
  const S = A.map((a, c) => a + B[c] * (types - 1));
  let multishot = multishotOf(params, S);
  const attack = attackAt(params, multishot);
  const { stats, directScale } = attack;
  // What only the direct hit gets (Galvanized Aptitude) counts for more once the explosion is the smaller part of a pellet.
  if (directScale !== 1) {
    S[CH.baseDamage] += S[CH.overloadAdd] * (directScale - 1);
    S[CH.overloadAdd] *= directScale;
  }

  // Floor as in build.ts: a damage bonus of -100% or worse deals no damage, so the build scores nothing.
  const swingRate = S[CH.fireRateLock] > 0 ? params[P.fireRate] : Math.max(0.05, params[P.fireRate] * (1 + S[CH.fireRate] - (plain ? params[P.timedFireRate] : 0)) * params[P.fireRateMult]);
  const fireRate = heavyRate(params, S, swingRate);
  // Shell-by-shell reloads load the real capacity, not the Ammo Efficiency stretched magazine.
  const shells = Math.max(1, Math.round(params[P.shellMagazine] * (1 + S[CH.magazine])));
  const bucket = 1 + S[CH.baseDamage] + S[CH.compression] * params[P.compressionAdd] + platedRound(params, S, shells, fireRate);
  if (bucket <= 0) return 0;
  const compressed = 1 + S[CH.compression] * params[P.compressionScale];
  const db = bucket * compressed;
  const overloadShare = S[CH.overloadAdd] / bucket;
  const finalFactor = (1 - overloadShare) * (1 + S[CH.damageMultiplier]) + overloadShare;
  const directDamage = 1 + S[CH.directDamage];
  const attackFactor = 1 + S[CH.attackDamage];
  const direct = directDamage * finalFactor * attackFactor * params[P.sniperCombo];
  const damage = composition(params, S, { ...attack, db, order }).map((value) => value * direct);
  const baseTotal = stats.reduce((sum, value) => sum + value, 0);
  // An evolution's damage takes a multiplying per-status bonus and not an adding one (build.ts moddedDamage).
  const flatDamage = S[CH.baseDamageFlat] * Math.max(0, bucket - S[CH.overloadAdd]) * compressed * attackFactor;
  const flat = flatDamage * directDamage;
  let total = damage.reduce((sum, value) => sum + value, 0);
  if (flat > 0 && total > 0) {
    const grow = 1 + flat / total;
    for (let t = 0; t < NT; t++) damage[t] *= grow;
    total *= grow;
  }
  // Per-type multipliers last, as build.ts applyElementMultipliers.
  total = 0;
  for (let t = 0; t < NT; t++) { damage[t] *= params[P.typeMult + t]; total += damage[t]; }
  const require = params[P.requireMask];
  for (let t = 0; t < NT; t++) if ((require & (1 << t)) && !(damage[t] > 0)) return 0;
  if (!(total > 0)) return 0;

  const pieces = (table, count) => params[table + Math.min(7, Math.max(0, Math.round(count)))];
  let critBase = params[P.critChance] * (1 + S[CH.critChance] + pieces(P.gladiator, S[CH.gladiator]) * params[P.comboFactor]) + S[CH.critChanceFlat];
  let critMods = params[P.critMultiplier] * (1 + S[CH.critDamage]) + S[CH.critDamageFlat];
  const timedReload = (params[P.reloadTime] + params[P.reloadPerShell] * shells) / (1 + S[CH.reloadSpeed]);
  // Pax Charge battery (build.ts batteryCycle): delay at least 0.5 s, then the refill per round.
  const reload = params[P.reloadFixed] + (params[P.rechargePerRound] > 0 ? Math.max(0.5, timedReload) + params[P.rechargePerRound] * shells : timedReload);
  // Ammo Efficiency stretches the magazine: shots per reload.
  // Spool-up (traits.ts) restarts with every magazine: a pause of its own, like the reload.
  const pause = reload + params[P.spoolSum] / Math.max(0.01, fireRate);
  const magazine = shells / Math.max(1e-6, ammoCostOf(params, S, plain, { shells, fireRate, reload: pause, multishot }, killSpacing));
  let status = Math.max(0, params[P.statusChance] * (1 + S[CH.statusChance]) + S[CH.statusChanceFlat]);
  if (params[P.lateStats] > 0) ({ critBase, critMods, status, multishot } = lateStats(params, S, { critBase, critMods, status, multishot, fireRate, puncture: damage[T.puncture] / total }));
  const tier = pieces(P.vigilante, S[CH.vigilante]);
  const head = params[P.head] > 0;
  // Radial damage gets no headshot bonus (hit.ts hitProfile): the head share is the direct hit's,
  // `headWeight` its share of the damage; the body share keeps plain crits.
  const share = head ? params[P.headShare] * directScale : 0;
  const bodyLocation = Math.max(0, 1 + S[CH.bodyshotMultiplier]);
  const headLocation = ((params[P.weakPointOverride] || params[P.weakPointBase]) + 1.5 * S[CH.weakPointDamage]) * (1 + S[CH.headshotMultiplier]) * params[P.headshotFactor];
  const location = share * headLocation + (1 - share) * bodyLocation;
  const headWeight = location > 0 ? (share * headLocation) / location : share;
  const headCrit0 = Math.max(0, critBase + params[P.critChance] * S[CH.weakPointCritChance]);
  const bodyCrit0 = Math.max(0, critBase);
  const crit0 = headWeight * headCrit0 + (1 - headWeight) * bodyCrit0;
  const faction = 1 + S[CH.faction];
  const extraHit = params[P.extraHit] * total * faction;

  const fireTime = magazine / Math.max(0.01, fireRate);
  const cycle = fireTime + pause;
  const pulls = magazine / cycle;
  // For the reload buffs' passes (scoreAmmo).
  Object.assign(out, { cycle, magazine, pause, fireRate, fireRateLocked: S[CH.fireRateLock] > 0, plated: platedCover(params, S, shells, fireRate) });
  const duration = 1 + Math.max(-0.9, S[CH.statusDuration]);
  const forcedOf = (t, pCrit) => S[CH['forcedCrit:impact'] + t] * pCrit + S[CH['forced:impact'] + t];
  // build.ts gates the overlap on the body-shot crit chance.
  const impact = impactChances(S, fireRate, Math.min(1, Math.max(0, critBase)));
  out.perPull = upPerPull(params, damage, total, status, multishot, Math.min(1, crit0), forcedOf);
  // Without the status build-up (simulate off) only the player's own stacks count.
  const steady = params[P.steady] > 0;
  const seed = (baseTotal * db * finalFactor * attackFactor + flatDamage * (1 + S[CH.damageMultiplier])) * params[P.sniperCombo];
  // Pulls fired in the first `seconds`: a magazine at the fire rate, then the reload (damage.ts pullsBy).
  const firedBy = (seconds) => {
    if (!(seconds > 0)) return 0;
    const cycles = Math.floor(seconds / cycle);
    return (cycles * fireTime + Math.min(fireTime, seconds - cycles * cycle)) * fireRate;
  };
  out.firedBy = firedBy;
  // firedBy integrated from 0 to `seconds`, in closed form per cycle (dot.ts pullsIntegral).
  const pullsArea = (seconds) => {
    if (!(seconds > 0)) return 0;
    const n = Math.floor(seconds / cycle);
    const left = seconds - n * cycle;
    const whole = fireTime * cycle * ((n * (n - 1)) / 2) + n * ((fireTime * fireTime) / 2 + fireTime * (cycle - fireTime));
    const part = n * fireTime * left + (left <= fireTime ? (left * left) / 2 : (fireTime * fireTime) / 2 + fireTime * (left - fireTime));
    return (whole + part) * fireRate;
  };
  // Seconds of sustained fire in the `life` seconds up to `at` (damage.ts firedWithin); with `half`,
  // averaged over the step [at - half, at + half] (#352).
  const within = (at, life, half = 0) => {
    if (at === Infinity) return life;
    if (!(half > 0) || life === Infinity) return (firedBy(at) - firedBy(at - life)) / pulls;
    const area = (a, b) => pullsArea(b) - pullsArea(a);
    return (area(at - half, at + half) - area(at - half - life, at + half - life)) / (2 * half) / pulls;
  };
  // The same averaged over the step's pulls (damage.ts pulledWithin): what its hits see.
  const pulledWithin = (at, life, half) => {
    if (at === Infinity) return life;
    if (!(half > 0) || life === Infinity) return within(at, life);
    const from = at - half;
    const to = at + half;
    const pulled = firedBy(to) - firedBy(from);
    if (!(pulled > 0)) return within(at, life, half);
    let behind = 0;
    // The firing stretches of the step (dot.ts firingStretches): pulls land only there.
    for (let k = Math.floor(Math.max(0, from) / cycle); k * cycle < to; k++) {
      const a = Math.max(Math.max(0, from), k * cycle);
      const b = Math.min(to, k * cycle + fireTime);
      if (b > a) behind += fireRate * (pullsArea(b - life) - pullsArea(a - life));
    }
    return ((firedBy(to) ** 2 - firedBy(from) ** 2) / 2 - behind) / pulled / pulls;
  };
  // Beam ramp averaged over the fire between `from` and `to` (damage.ts beamShare).
  const start = params[P.beamStart];
  const restart = Math.max(start, 1 - ((1 - start) * Math.max(0, pause - BEAM_DECAY_DELAY)) / BEAM_DECAY_TIME);
  const area = (level, x) => {
    const rising = Math.min(x, ((1 - level) * BEAM_RAMP_TIME) / (1 - start));
    return rising * level + ((1 - start) * rising * rising) / (2 * BEAM_RAMP_TIME) + (x - rising);
  };
  const beamShare = (from, to) => {
    if (!(start > 0 && start < 1) || !steady) return 1;
    if (from === Infinity) return area(restart, fireTime) / fireTime;
    let summed = 0;
    let fired = 0;
    for (let c = Math.floor(from / cycle); c * cycle < to && c < Math.floor(from / cycle) + BEAM_CYCLES; c++) {
      const lo = Math.max(from, c * cycle) - c * cycle;
      const hi = Math.min(to, c * cycle + fireTime) - c * cycle;
      if (hi <= lo) continue;
      summed += area(c === 0 ? start : restart, hi) - area(c === 0 ? start : restart, lo);
      fired += hi - lo;
    }
    return fired > 0 ? summed / fired : 1;
  };
  // The ramp of the procs fired in the `life` seconds before `seconds` (damage.ts seededBeam, #352).
  const seededBeam = (seconds, life) => (seconds > 0 && start > 0 ? beamShare(Math.max(0, seconds - life), seconds) : 1);

  // 1 / seconds to kill with the target's state `at` seconds in, the trigger at `firing` x the
  // sustained pull rate (damage.ts hitOnce in steady mode: withSteadyCrit, steadyStatusDebuffs).
  // Cold procs per pull before the build-up (damage.ts coldProcsPerPull), set by layerDps.
  let coldPerPull = 0;
  // What spreads to the enemies beside the target (damage.ts groupClear), set by layerDps: the Electricity and Gas damage a second,
  // and per pull the Blast stacks and their damage if they burst.
  let spread = { chain: 0, burst: 0, stacks: 0 };
  // `coldStep`: mid-fight, the Cold bonus the step's shots average on Cold's timeline (coldTimeline).
  const layerDps = (at, firing, beam, half = 0, coldStep = undefined) => {
    const stacks = (rate, life, cap) => (steady ? Math.min(cap, rate * pulledWithin(at, life, half)) : 0);
    const rateAt = (t, chance, pCrit) => multishot * pulls * (chance * (damage[t] / total) + forcedOf(t, pCrit));
    const pCrit0 = Math.min(1, crit0);
    // Encumber and Debilitate procs, at the crit and status before the build-up (damage.ts withSteadyCrit).
    const extra0 = arcaneExtra(params, (t) => rateAt(t, status, pCrit0), status, multishot, pulls, duration, impact, damage[T.impact] / total);
    const puncture = stacks(rateAt(T.puncture, status, pCrit0) + extra0[T.puncture], 10 * duration, 5 + Math.ceil(Math.max(0, S[CH.punctureStacks]) - 1e-6));
    // Secondary Cryogenic: Cold stacks per Puncture proc.
    const coldRate = rateAt(T.cold, status, pCrit0) + extra0[T.cold] + params[P.cryogenic] * (rateAt(T.puncture, status, pCrit0) + extra0[T.puncture]);
    coldPerPull = coldRate / pulls;
    // A boss takes at most 4 Cold stacks and never freezes (damage.ts withSteadyCrit).
    const boss = params[P.boss] > 0;
    const cold = stacks(coldRate, 6 * duration, boss ? 4 : Infinity);
    const tau = stacks(rateAt(T.tau, status, pCrit0), 8 * duration, 10);
    const crit = crit0 + 0.05 * puncture;
    // Not below zero (build.ts): under 1x a crit deals less than a plain hit; each tier no less than nothing (critTierAverage).
    const critDamage = Math.max(0, critMods + (coldStep !== undefined && !boss ? coldStep : coldBonus(cold, coldRate, duration, !boss)));
    const chance = status * (1 + Math.min(1, 0.1 * tau));
    // Average crit and crit-on-crit of each share (hit.ts profileCrit), critical headshots on the head share.
    const doubled = head && params[P.critHeadshot] > 0;
    const averageOf = (c, cd, dbl) => critTierAverage(c, tier, dbl ? 2 * cd - 1 : cd - 1);
    const onCritOf = (c, cd, dbl) => {
      const p = Math.min(1, c);
      if (p > 0) return (averageOf(c, cd, dbl) - (1 - p)) / p;
      return dbl ? 2 * cd : cd;
    };
    const blend = (of, cd, add) => (headWeight > 0 ? headWeight * of(headCrit0 + add, cd, doubled) : 0) + (headWeight < 1 ? (1 - headWeight) * of(bodyCrit0 + add, cd, false) : 0);
    const averageCrit = blend(averageOf, critDamage, 0.05 * puncture);
    // On Overguard only Cold lands: at most 4 stacks, no freeze, no Puncture (damage.ts withSteadyCrit).
    const guardCritDamage = Math.max(0, critMods + coldBonus(stacks(coldRate, 6 * duration, 4), coldRate, duration, false));
    const guardCrit = blend(averageOf, guardCritDamage, 0);
    const pCrit = Math.min(1, crit);
    const critOnCrit = blend(onCritOf, critDamage, 0.05 * puncture);
    // With the build-up's crit and status (damage.ts steadyStatusDebuffs, computeDot).
    const extra = arcaneExtra(params, (t) => rateAt(t, chance, pCrit), chance, multishot, pulls, duration, impact, damage[T.impact] / total);
    const rate = (t) => rateAt(t, chance, pCrit) + extra[t];
    const viral = viralMultiplier(Math.max(params[P.viralFloor], stacks(rate(T.viral), 6 * duration, 10)));
    // Magnetic amplifies damage to shields and Overguard like Viral does health (damage.ts hitOnce).
    const magnetic = viralMultiplier(stacks(rate(T.magnetic), 6 * duration, 10));
    const corrosive = Math.max(params[P.corrosiveFloor], stacks(rate(T.corrosive), 8 * duration, params[P.corrosiveCap]));
    const ramp = at === Infinity ? 0.5 : HEAT_RAMP.reduce((sum, rise, i) => sum + (at >= 0.5 * (i + 1) * duration ? rise : 0), 0);
    const heat = ramp * (1 - Math.exp(-stacks(rate(T.heat), 6 * duration, Infinity)));
    const armored = params[P.armored] > 0;
    const dr = armored ? armorReduction(params[P.armor] * corrosiveMultiplier(corrosive) * (1 - heat)) : 0;

    let health = 0;
    let shield = 0;
    let overguard = 0;
    let bypass = 0;
    for (let t = 0; t < NT; t++) {
      const raw = damage[t] + (t === params[P.extraHitType] ? extraHit : 0);
      if (!(raw > 0)) continue;
      const landed = raw * location;
      const toHealth = Math.max(landed * (1 + params[P.healthMod + t]) * (1 - dr) * viral, armored ? 1 : 0);
      health += toHealth;
      const bypasses = t === T.toxin && params[P.toxinBypass] > 0;
      if (params[P.shield] > 0 && !bypasses) shield += landed * (1 + params[P.healthMod + t]) * params[P.shieldTakes + t] * magnetic;
      if (bypasses) bypass += toHealth;
      overguard += landed * (1 + params[P.overguardMod + t]) * params[P.overguardMultiplier] * magnetic;
    }
    const perShot = averageCrit * multishot * faction;

    // Status DoT (dot.ts computeDot), only the ticks that land by `at`.
    const midFight = steady && at !== Infinity;
    // Mid-fight the ticks carry their own beam ramp (seededBeam); settled they take the magazine's mean.
    const dotBeam = midFight ? 1 : beam;
    let dotDps = 0;
    let dotShield = 0;
    spread = { chain: 0, burst: 0, stacks: 0 };
    for (const [t, coefficient, fixedTicks, delay, length] of DOT) {
      const ticks = fixedTicks || Math.max(1, Math.floor(6 * duration + 1e-9));
      const share = damage[t] / total;
      const forcedCrit = multishot * pulls * S[CH['forcedCrit:impact'] + t] * pCrit;
      const forcedPlain = multishot * pulls * S[CH['forced:impact'] + t];
      if (!(share > 0) && forcedCrit + forcedPlain + extra[t] <= 0) continue;
      const natural = chance * share * multishot * pulls + extra[t];
      const weighted = (natural + forcedPlain) * averageCrit + forcedCrit * critOnCrit;
      const elemental = t >= T.heat && t <= T.toxin ? S[4 + t] : 0;
      const typeBonus = t === T.toxin ? 1 + params[P.toxinStatusBonus] : 1;
      const scale = coefficient * (1 + elemental) * (1 + S[CH.statusDamage]) * typeBonus * faction;
      // Heat and Gas stacks tick together: one +1 per tick while any is up (dot.ts MERGED_TICKS).
      const merged = t === T.heat || t === T.gas;
      const raw = (seed * faction + (merged || t === T.blast ? 0 : 1)) * scale; // Blast is one hit: no +1
      const trueDamage = t === T.slash;
      const toShield = location * (1 + (trueDamage ? 0 : params[P.healthMod + t]));
      const toHealth = (1 - (trueDamage ? 0 : dr)) * viral;
      const span = t === T.blast ? length : length * duration;
      // A proc ticks once a second whatever its duration: the window is its ticks (damage.ts dotShareAt, #352).
      const ticking = t === T.blast ? length : ticks;
      // Mid-fight a beam's ticks take the ramp of the fire that seeded them (damage.ts seededBeam).
      let landed = midFight ? (within(at - delay, ticking, half) / ticking) * seededBeam(at - delay, ticking) : 1;
      const procs = natural + forcedPlain + forcedCrit;
      if (t === T.heat && midFight) {
        // A refreshing Heat chain ticks every stack it has once 1 s old (damage.ts hitOnce).
        const windowed = procs * within(at, span);
        const stacks = at >= delay ? windowed + (1 - Math.exp(-windowed)) * (procs * within(at, at) - windowed) : 0;
        landed = procs > 0 ? (stacks / (procs * ticks)) * seededBeam(at, span) : 0;
      }
      const active = procs * 6 * duration;
      const kept = t === T.gas && active > GAS_CAP ? GAS_CAP / active : 1;
      const plusOne = merged ? (1 - Math.exp(-active)) * scale : 0;
      // The extra hit's guaranteed proc is seeded by that hit (dot.ts extraHitWorth).
      const more = t === params[P.extraHitType] ? multishot * pulls * averageCrit * (extraHit - seed) * faction * scale : 0;
      const sustained = ((weighted * raw + more) * ticks * kept + plusOne) * toShield;
      const attacker = sustained * landed;
      dotDps += attacker * toHealth * dotBeam;
      if (t === T.electricity || t === T.gas) spread.chain += attacker * toHealth * dotBeam;
      // A burst deals 300% where the proc deals 30%, with the beam ramp of the hit (damage.ts blastStretchOf).
      if (t === T.blast) { spread.burst = (10 * sustained * toHealth * beam) / pulls; spread.stacks = procs / pulls; }
      // Slash ticks are True damage (dot.ts TICK_DAMAGE_TYPE).
      if (params[P.shield] > 0 && !(t === T.toxin && params[P.toxinBypass] > 0)) dotShield += attacker * dotBeam * magnetic * params[P.shieldTakes + (t === T.slash ? T.true : t)];
    }

    // Sequential kill: Overguard, then shields (Toxin chewing health meanwhile), then health.
    const fired = perShot * pulls * firing * beam;
    const healthDps = health * fired + dotDps;
    const shieldDps = shield * fired + dotShield;
    const overguardDps = overguard * guardCrit * multishot * faction * pulls * firing * beam;
    return [overguardDps, shieldDps, healthDps, bypass * fired];
  };

  // Kill progress summed over time steps, as damage.ts fightLengthHit does.
  let pools = [params[P.overguard], params[P.shield], params[P.health]];
  const pooled = pools[0] + pools[1] + pools[2];
  const full = layerDps(Infinity, 1, beamShare(Infinity));
  const killTime = spendLayers([...pools], Infinity, full);
  const group = params[P.group];
  // The least clearWork can get, however the fight goes on: a kill per enemy when nothing spreads, else one (docs/performance_research.md, appendix J).
  out.leastWork = spread.chain > 0 || spread.stacks > 0 ? 1 : Math.max(1, group);
  // What each enemy beside the target had taken at the last step's start (as if all Blast procs burst), and the seconds the fight ends at (finish).
  let before = { seconds: 0, chain: 0, bursts: 0 };
  let end = killTime;
  /** The kills' worth of time the group takes with the fight over at `end` (damage.ts groupClear, blastFightOf, blendBlast); 1 for another objective. */
  out.clearWork = () => {
    if (group === 0) return 1;
    const since = Math.max(0, end - before.seconds);
    let health = before.chain + spread.chain * since;
    if (spread.stacks > 0) {
      const fired = steady ? firedBy(end) - firedBy(before.seconds) : pulls * since;
      const lastFuse = Math.max(1, firedBy(end) - firedBy(end - 1.5 * duration));
      const pending = lastFuse * spread.burst;
      const reach = atLeastTen(lastFuse * spread.stacks);
      health += (1 - reach) * pending + reach * Math.max(pending, before.bursts + spread.burst * fired);
    }
    return groupWork(group, health / params[P.health]);
  };
  if (!(killTime > 0)) return 0;
  if (!steady) return 1 / killTime;
  // Kills per minute (damage.ts killRate): pulls per second over the pulls the kill took, so a
  // kill inside the first magazine does not get the reloads' credit 1 / seconds would give it.
  // A run of kills (damage.ts HitOptions.kills): the pulls this kill took, N times over, fired through
  // the magazine cycle with whole reloads, per kill: a reload is paid by the kills it serves, so a kill
  // at a magazine's end no longer jumps by a whole reload.
  const kills = Math.max(1, Math.floor(params[P.kills]) || 1);
  const finish = (seconds) => {
    end = seconds;
    // Seconds per kill, for the build-up arcanes (upFraction).
    out.kill = kills > 1 ? secondsToFire(kills * firedBy(seconds)) / kills : seconds;
    if (kills > 1) return kills / secondsToFire(kills * firedBy(seconds));
    return params[P.kpm] > 0 ? pulls / firedBy(seconds) : 1 / seconds;
  };
  let after = pools;
  // Cold stepped through the fight (damage.ts SteadyFight.cold); null without Cold procs.
  const coldAt = steady && coldPerPull > 0 ? coldTimeline(firedBy, coldPerPull, duration) : null;
  let rates = full;
  const progress = (a, b) => {
    after = [...pools];
    const coldStep = coldAt ? coldAt(a, b) : undefined;
    rates = layerDps((a + b) / 2, (firedBy(b) - firedBy(a)) / ((b - a) * pulls), beamShare(a, b), (b - a) / 2, coldStep);
    return spendLayers(after, b - a, rates);
  };
  // How long the pools last at the rates of the step from `t` cut at `end` (killIn).
  const lastsFrom = (t) => (end) => {
    progress(t, t + end);
    return spendLayers([...pools], Infinity, rates) ?? Infinity;
  };
  // A refreshing Heat chain keeps growing: with Heat, step to the kill (damage.ts fightLengthHit).
  const heatChain = status * damage[T.heat] > 0 || S[CH['forced:impact'] + T.heat] + S[CH['forcedCrit:impact'] + T.heat] > 0
    || arcaneExtra(params, (t) => multishot * pulls * status * (damage[t] / total), status, multishot, pulls, duration)[T.heat] > 0;
  const settled = heatChain ? Infinity : 8 * duration + 1.5;
  // Steps end where the state jumps; Heat's strip steps only with a Heat chain (damage.ts fightLengthHit).
  const breaks = [...(heatChain ? [0.5 * duration, duration, 1.5 * duration, 2 * duration] : []), 1, 1.5, 1.75].sort((x, y) => x - y);
  // Seconds to fire `p` pulls with whole reloads (damage.ts secondsToFire).
  const secondsToFire = (p) => {
    // Whole magazines (a kill during a reload) must not round up to one reload more.
    const cycles = Math.max(0, Math.ceil(p / magazine - 1e-9) - 1);
    return cycles * cycle + (p - cycles * magazine) / fireRate;
  };
  let t = 0;
  // The grid depends on the time alone (damage.ts SteadyFight.stepEnd, #352).
  let step = FIRST_STEP;
  let checked = false;
  for (let i = 0; i < 48; i++) {
    // The kill comes after t, and a later kill never scores higher.
    if (out.stop > 0 && t > 0 && finish(t) / out.leastWork < out.stop) { out.stopped = true; return 0; }
    // The grid runs to the kill; a build whose settled rate never kills stops (damage.ts run, #352).
    if (t >= settled && !checked) {
      checked = true;
      if (spendLayers([...pools], Infinity, full) === null) break;
    }
    let next = Math.min(t + Math.min(step, Math.max(FIRST_STEP, t), Math.max(LONGEST_STEP, t / 8)), breaks.find((x) => x > t + 1e-9) ?? Infinity);
    const kill = progress(t, next);
    if (kill !== null) {
      // A state with less damage is alive at t too, so no kill of its own scores above this (rule R).
      out.limit = t > 0 ? finish(t) / out.leastWork : Infinity;
      return finish(t + killIn(lastsFrom(t), next - t, kill));
    }
    pools = after;
    if (pools[0] + pools[1] + pools[2] <= 1e-3 * pooled) return finish(next);
    before = { seconds: next, chain: before.chain + spread.chain * (next - t), bursts: before.bursts + spread.burst * (firedBy(next) - firedBy(t)) };
    t = next;
    step *= 1.6;
  }
  const rest = spendLayers(pools, Infinity, full);
  if (rest === null) return 0; // the settled rates never kill (WGSL: rest < 0)
  return finish(secondsToFire(firedBy(t) + rest * pulls));
}

/**
 * Where a step cut at `end` seconds kills exactly at its end (damage.ts killRoot, #352): the root of
 * end - lasts(end), lasts being how long the pools last at the rates of the step cut there.
 * Fixed-point steps until the root is bracketed, then Illinois regula falsi, to a millionth of the step.
 * A try that would take longer than the step halves the bracket; with no exact time, its upper end (#420).
 */
function killIn(lasts, length, kill) {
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
  return high;
}

/**
 * Spends `seconds` at the rates [overguard, shield, health, bypass] on the pools [overguard,
 * shield, health] in order (damage.ts spendLayers): the kill's seconds into it, or null with the
 * pools reduced in place.
 */
function spendLayers(pools, seconds, rates) {
  let used = 0;
  for (let layer = 0; layer < 3; layer++) {
    if (!(pools[layer] > 0)) continue;
    const need = rates[layer] > 0 ? pools[layer] / rates[layer] : Infinity;
    const left = Math.min(need, seconds - used);
    if (layer === 1 && rates[3] > 0) {
      if (pools[2] / rates[3] <= left) return used + pools[2] / rates[3];
      pools[2] -= left * rates[3];
    }
    if (!(rates[layer] > 0 && need <= seconds - used)) {
      if (rates[layer] > 0) pools[layer] -= left * rates[layer];
      return null;
    }
    pools[layer] = 0;
    used += need;
  }
  return used;
}

/** n choose k as a float (exact below 2^53). */
export function binomial(n, k) {
  if (k < 0 || k > n) return 0;
  let result = 1;
  for (let i = 1; i <= k; i++) result = (result * (n - k + i)) / i;
  return Math.round(result);
}

/**
 * Keeps the `limit` best (score, combination) pairs. `threshold` is the score to beat once full,
 * which the GPU uses to skip writing everything below it.
 *
 * Order: score descending, and on exactly equal scores the sorted mod names, as byScore in
 * src/sort.ts does (this file is plain browser JS and cannot import that TypeScript, so the rule is
 * mirrored here: a combination is a set of indices, so there is no slot order left to break). The
 * names are looked up only on exact score ties; without `names` the indices stand in. So which of
 * several tied combinations is kept does not depend on the order they arrive in.
 */
export class TopList {
  constructor(limit, names = null) {
    this.limit = limit; this.names = names; this.items = []; this.threshold = 0; this.worst = null;
  }
  /** Negative when a ranks before b. */
  compare(a, b) {
    if (a.score !== b.score) return b.score - a.score;
    const x = this.keyOf(a.combo);
    const y = this.keyOf(b.combo);
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
    return x.length - y.length;
  }
  keyOf(combo) {
    const { names } = this;
    return names ? combo.map((index) => names[index]).sort() : [...combo].sort((p, q) => p - q);
  }
  add(score, combo) {
    if (score < this.threshold || (score === this.threshold && !this.worst)) return;
    const item = { score, combo };
    if (this.worst && score === this.threshold && this.compare(item, this.worst) >= 0) return;
    this.items.push(item);
    if (this.items.length >= 2 * this.limit) this.trim();
  }
  trim() {
    this.items.sort((a, b) => this.compare(a, b));
    if (this.items.length > this.limit) this.items.length = this.limit;
    if (this.items.length === this.limit) {
      this.worst = this.items[this.limit - 1];
      this.threshold = this.worst.score;
    }
  }
  result() { this.trim(); return this.items; }
}

/**
 * The float32 just below a positive score. The shader writes hits strictly above its threshold, so
 * asking for "above the one below" also brings back combinations that tie the TopList's last score,
 * which the tie-break must be able to see.
 */
export function justBelow(score) {
  if (score <= 0 || Number.isNaN(score)) return score; // only positive scores are stepped down
  const cell = new Float32Array([score]);
  const bits = new Uint32Array(cell.buffer);
  bits[0] -= 1;
  return cell[0];
}

/**
 * The next bar after a dispatch overflowed the hit buffer: always above `threshold`, so the loop
 * ends. The float32 below the K-th best of the hits (keeps its ties) when that is above the bar,
 * else the K-th best itself (strict), else a small bump.
 */
export function raisedThreshold(threshold, scores, keep) {
  const sorted = [...scores].sort((a, b) => b - a);
  const kth = sorted[Math.min(keep, sorted.length) - 1];
  const inclusive = justBelow(kth);
  if (inclusive > threshold) return inclusive;
  return kth > threshold ? kth : Math.max(threshold * 1.0001, threshold + 1e-30);
}

/** Builds from the top of each shortlist that setMargin looks for the set's best ratio in. */
const MARGIN_SAMPLE = 50;

/**
 * How far an all-rounder's per-enemy shortlists reach: above 1, no build outside all of them can be the set's best by
 * the reduced model. Such a build scores at most the last kept score on every enemy, so its mean of best / score is at
 * least the mean of best / last kept score. That limit is divided by the best mean found among the kept builds; any
 * kept build's mean will do, so a sample is enough.
 *
 * `lists`: per enemy its model, its shortlist (best first) and its weight. Each model has its own candidate order, so
 * builds go from one to the next by mod name. Capped at 1e9 (a shortlist that is not full holds every build).
 */
export function setMargin(lists) {
  const mean = (values) => values.reduce((sum, value, i) => sum + value * lists[i].weight, 0) / lists.reduce((sum, { weight }) => sum + weight, 0);
  if (lists.some(({ winners }) => !winners.length)) return 0;
  const outside = mean(lists.map(({ model, winners }) => (winners.length < model.keep ? Infinity : winners[0].score / winners[winners.length - 1].score)));
  const indices = lists.map(({ model }) => new Map(model.candidates.map((name, i) => [name, i])));
  let inside = Infinity;
  for (const { model, winners } of lists) {
    for (const { combo } of winners.slice(0, MARGIN_SAMPLE)) {
      const names = combo.map((i) => model.candidates[i]);
      if (!indices.every((index) => names.every((name) => index.has(name)))) continue;
      inside = Math.min(inside, mean(lists.map((list, e) => list.winners[0].score / proxyScore(list.model, names.map((name) => indices[e].get(name))))));
    }
  }
  return Number.isFinite(inside) ? Math.min(outside / inside, 1e9) : 0;
}

/** Every combination of `k` of `n` indices, in colex order. */
function* combinations(n, k) {
  const combo = Array.from({ length: k }, (_, i) => i);
  if (k > n) return;
  for (;;) {
    yield combo;
    let i = 0;
    while (i < k - 1 && combo[i] + 1 === combo[i + 1]) { combo[i] = i; i++; }
    if (i === k - 1 && combo[i] + 1 >= n) return;
    combo[i]++;
  }
}

/** The same pre-filter on the CPU: for tests, and for browsers without WebGPU (small searches). */
export function cpuSearch(model, limit = model.keep) {
  const top = new TopList(limit, model.candidates);
  for (const combo of combinations(model.candidates.length, model.slots)) top.add(proxyScore(model, combo), [...combo]);
  return top.result();
}

/**
 * The damage model in WGSL, shared by both searches; layout constants baked in. `unroll` writes
 * layerDps's two loops out per type: 1.7x faster on hardware GPUs in Chromium and Firefox, but
 * SwiftShader's compiler needs over 5 GB for it, so software adapters get the loops.
 * `single` and `group` add what only an explosion that ignores multishot and the group objective need.
 */
function scoringWgsl(unroll, single, group) {
  // The base damage of a pellet; only the few weapons with an explosion that ignores multishot pay for the difference (JS attackAt).
  const base = (t) => (single ? `(params[${P.stats}u + ${t}] - params[${P.radial}u + ${t}] * kLess)` : `params[${P.stats}u + ${t}]`);
  const innate = (e) => (single ? `(params[${P.innate}u + ${e}] - params[${P.radial + 3}u + ${e}] * kLess)` : `params[${P.innate}u + ${e}]`);
  const repeat = (name, values, body) => (unroll
    ? values.map((value) => `{ let ${name} = ${value}u; ${body} }`).join('\n  ')
    : `for (var ${name} = 0u; ${name} < ${values.length}u; ${name}++) { ${body} }`);
  // The orders of 0 to 4 elements that pair up differently, rows of 4 (unused entries 0).
  const orders = [0, 1, 3, 7, 15].map((mask) => pairings(mask));
  const rows = orders.flat().map((order) => [...order, 0, 0, 0, 0].slice(0, 4));
  const starts = orders.map((_, count) => orders.slice(0, count).flat().length);
  return /* wgsl */ `
const NC: u32 = ${NC}u;
const NT: u32 = ${NT}u;
const STRIDE: u32 = ${STRIDE}u;
@group(0) @binding(0) var<storage, read> params: array<f32>;
@group(0) @binding(1) var<storage, read> vectors: array<f32>;

var<private> PERMS: array<u32, ${rows.length * 4}> = array<u32, ${rows.length * 4}>(${rows.flat().map((v) => `${v}u`).join(',')});
var<private> COMBINE: array<i32, 16> = array<i32, 16>(${COMBINE.flat().join(',')});
var<private> PERM_START: array<u32, 5> = array<u32, 5>(${starts.map((v) => `${v}u`).join(', ')});
var<private> PERM_COUNT: array<u32, 5> = array<u32, 5>(${orders.map((list) => `${list.length}u`).join(', ')});

fn armorDr(a: f32) -> f32 {
  if (a <= 0.0) { return 0.0; }
  if (a <= 2700.0) { return min(0.9, 0.9 * sqrt(a / 2700.0)); }
  return a / (a + 300.0);
}
fn critTiers(crit: f32, tier: f32, perTier: f32) -> f32 {
  let p = clamp(crit, 0.0, 1.0);
  let low = max(1.0, floor(crit));
  let upper = select(0.0, crit - low, crit > 1.0);
  let lowAt = (1.0 - tier) * max(0.0, 1.0 + low * perTier) + tier * max(0.0, 1.0 + (low + 1.0) * perTier);
  let highAt = (1.0 - tier) * max(0.0, 1.0 + (low + 1.0) * perTier) + tier * max(0.0, 1.0 + (low + 2.0) * perTier);
  return 1.0 - p + p * ((1.0 - upper) * lowAt + upper * highAt);
}
fn viralMul(s: f32) -> f32 { if (s <= 0.0) { return 1.0; } return 1.0 + min(3.25, 1.0 + 0.25 * (s - 1.0)); }
fn corrMul(s: f32) -> f32 { if (s <= 0.0) { return 1.0; } return 1.0 - min(1.0, 0.26 + 0.06 * (s - 1.0)); }
fn coldCrit(procs: f32, rate: f32, d: f32, canFreeze: bool) -> f32 {
  if (!(procs > 0.0)) { return 0.0; }
  if (!canFreeze || procs < 10.0) { return min(0.5, 0.1 + 0.05 * (procs - 1.0)); }
  let frozen = 3.0 * d / (3.0 * d + 7.0 / rate);
  return frozen + (1.0 - frozen) * 0.35;
}
fn pieces(table: u32, count: f32) -> f32 { return params[table + u32(clamp(round(count), 0.0, 7.0))]; }

var<private> S: array<f32, ${NC}>;
var<private> A: array<f32, ${NC}>;
var<private> B: array<f32, ${NC}>;
var<private> dmg: array<f32, ${NT}>;
// The physical type a Tau mod pairs with in this order (JS composition, NO_TAU_PAIR: none); bestScore sets it.
var<private> tauPair: u32;

// Pellets a shot (JS multishotOf).
fn multishotOf() -> f32 {
  if (S[${CH.multishotLock}u] > 0.0) { return params[${P.multishot}u]; }
  var multishotFloor = min(1.0, params[${P.multishot}u]);
  if (params[${P.beamStart}u] > 0.0) { multishotFloor = 0.0; }
  return max(multishotFloor, params[${P.multishot}u] * (1.0 + S[${CH.multishot}u]));
}
${single ? `
// The explosion that ignores multishot, shared out over the pellets (JS attackAt).
var<private> kLess: f32;
var<private> kDirectScale: f32;
fn shareExplosion() {
  kLess = 1.0 - params[${P.multishot}u] / multishotOf();
  var whole = 0.0;
  var perPellet = 0.0;
  for (var t = 0u; t < NT; t++) { whole += params[${P.stats}u + t]; perPellet += ${base('t')}; }
  kDirectScale = whole / perPellet;
}
` : ''}
fn compose(db: f32, orderIn: array<u32, 4>, len: u32) {
  var order = orderIn;
  var baseTotal = 0.0;
  for (var t = 0u; t < NT; t++) { baseTotal += ${base('t')}; dmg[t] = 0.0; }
  for (var t = 0u; t < 3u; t++) { dmg[t] = max(0.0, ${base('t')} * (1.0 + S[4u + t]) * db); }
  let physical = dmg[0] + dmg[1] + dmg[2];
  if (params[${P.madurai}u] > 0.0 && physical > 0.0) {
    let added = baseTotal * params[${P.madurai}u] * db;
    for (var t = 0u; t < 3u; t++) { dmg[t] += added * dmg[t] / physical; }
  }
  for (var t = 7u; t < NT; t++) { dmg[t] = ${base('t')} * db + baseTotal * S[4u + t] * db; }
  if (tauPair != ${NO_TAU_PAIR}u) {
    let tauAdd = baseTotal * S[${4 + T.tau}u] * db;
    let moved = min(max(0.0, dmg[tauPair]), ${base('tauPair')} * S[${CH['physicalMod:impact']}u + tauPair] * db);
    if (tauAdd > 0.0) {
      dmg[tauPair] -= moved;
      dmg[${T.tau}u] -= tauAdd;
      dmg[${T.bind}u + tauPair] += moved + tauAdd;
    }
  }
  var hierarchy: array<u32, 4>;
  var used = 0u;
  var n = 0u;
  for (var i = 0u; i < len; i++) { hierarchy[n] = order[i]; n++; used |= 1u << order[i]; }
  // The fixed arcanes' elements after the mods' (JS composition), then the innate ones.
  var code = u32(params[${P.tailElements}u]);
  loop {
    if (code == 0u) { break; }
    let e = code % 5u - 1u;
    if ((used & (1u << e)) == 0u) { hierarchy[n] = e; n++; used |= 1u << e; }
    code = code / 5u;
  }
  for (var e = 0u; e < 4u; e++) {
    if ((used & (1u << e)) == 0u && ${innate('e')} > 0.0) { hierarchy[n] = e; n++; }
  }
  var i = 0u;
  loop {
    if (i >= n) { break; }
    let first = hierarchy[i];
    let a = baseTotal * S[7u + first] * db + ${innate('first')} * db;
    if (i + 1u >= n) { dmg[3u + first] += a; break; }
    let second = hierarchy[i + 1u];
    let b = baseTotal * S[7u + second] * db + ${innate('second')} * db;
    dmg[u32(COMBINE[first * 4u + second])] += a + b;
    i += 2u;
  }
  // Quantization (JS composition).
  let quantum = baseTotal * db / 32.0;
  if (params[${P.quantize}u] > 0.0 && quantum > 0.0) {
    for (var t = 0u; t < NT; t++) { dmg[t] = floor(dmg[t] / quantum + 0.5) * quantum; }
  }
}

// A timed trait buff (Athodai's Overdrive): on and plain kill speeds blended by uptime (JS scoreOrder).
// Turn 0 prices the fight with the buff, turn 1 without it, each up to the score it has to reach (rule T, JS plainBar).
// Turn 2 prices the first again, whole: it was given up, but the plain one reaches the bar. One call site in a loop:
// the compiler copies the whole fight per call site, and with two every search was slower (docs/performance.md).
fn scoreOrder(order: array<u32, 4>, len: u32) -> f32 {
  let seconds = params[${P.timedSeconds}u];
  let bar = max(kBound, kBest) * ${STOP_MARGIN};
  var on = 0.0;
  var plain = 0.0;
  var givenUp = false;
  kBar = bar;
  for (var turn = 0u; turn < 3u; turn++) {
    kStopped = false;
    let score = scoreAmmo(order, len, turn == 1u);
    if (turn == 1u) {
      plain = score;
      if (!(givenUp && plain > 0.0)) { break; }
      kBar = 0.0;
      continue;
    }
    on = score;
    givenUp = kStopped;
    if (!(seconds > 0.0) || (!(on > 0.0) && !givenUp)) { return on; }
    if (turn == 2u) { break; }
    if (!givenUp) {
      let room = seconds * (on - bar) + 1.0;
      kBar = 0.0;
      if (room > 0.0) { kBar = bar / room; }
    }
  }
  var uptime = 0.0;
  if (plain > 0.0) { uptime = seconds / (seconds + 1.0 / plain); }
  return uptime * on + (1.0 - uptime) * plain;
}

// Kill-triggered ammo buffs: scored without them, then with that kill spacing; build-up arcanes at
// the stacks counted, then halfway through that kill; active reload buffs moved to their share of
// each pass's fight (JS scoreAmmo).
// One call site in a loop: the compiler inlines scoreState at each call (SwiftShader took 19x longer with two).
fn scoreAmmo(order: array<u32, 4>, len: u32, plain: bool) -> f32 {
  kUps = 0u;
  for (var i = 0u; i < ${UP_SLOTS}u; i++) {
    kUpFrac[i] = 1.0;
    if (params[${P.buildUp}u + i * ${UP_FIELDS}u] > 0.0) { kUps = i + 1u; }
  }
  let timed = kReloads != 0u && params[${P.steady}u] > 0.0 && !plain;
  var passes = 1u;
  if (params[${P.killBuffs}u] > 0.0 || kUps > 0u) { passes = 2u; }
  if (timed) { passes = ${RELOAD_PASSES}u; }
  var rule = ${RELOAD_RULE.timed}.0;
  if (timed) { rule = reloadRule(); }
  // Whether no later pass can score higher than the first one.
  let limits = rule >= ${RELOAD_RULE.limit}.0 || (params[${P.upPrune}u] > 0.0 && kReloads == 0u);
  let kills = max(1.0, floor(params[${P.kills}u]));
  var score = 0.0;
  var spacing = 0.0;
  var seconds = 0.0;
  var firstReload = 0.0;
  var cycle = 0.0;
  var moved = false;
  for (var k = 0u; k < passes; k++) {
    if (k >= 1u) { applyUps(1.0); }
    if (moved) { applyReloads(1.0); }
    // The pass whose score is the answer may stop at a fight too slow to matter, and so may a first pass that
    // limits the others; any other pass feeds the next one.
    let last = k + 1u >= passes;
    kLimits = k == 0u && !last && limits;
    kLimit = 0.0;
    kStop = 0.0;
    if (last || kLimits) { kStop = kBar; }
    score = scoreState(order, len, plain, spacing);
${group ? `    let speed = score;
    if (speed > 0.0) {
      score = speed / clearWork();
      if (kLimits) { kLimit = max(kLimit, speed / kLeastWork); }
    }
` : ''}    if (k >= 1u) { applyUps(-1.0); }
    if (moved) { applyReloads(-1.0); }
    if (!(score > 0.0) || last) { break; }
    if (k == 0u) {
      // Fewer stacks of a build-up arcane that only adds (upPrune), or less of a reload buff that only raises the
      // damage (rule R), never score higher: an order that cannot reach the bar here is dropped. So its score differs
      // from the JS copy's, but both are under the bar.
      if (kLimits && max(score, kLimit) <= kBar) { break; }
      if (params[${P.killBuffs}u] > 0.0) { spacing = 1.0 / ${group ? 'speed' : 'score'}; }
      for (var i = 0u; i < kUps; i++) { kUpFrac[i] = upFraction(i, plain); }
      cycle = kCycle;
      firstReload = kMagazine / offFireRate() + (kCycle - kFireTime);
    }
    if (kReloads == 0u || !(kKill > 0.0)) { continue; }
    let taken = kills * kKill;
    if (k > 0u && abs(taken / seconds - 1.0) < ${SETTLED}) { break; }
    if (k <= 1u) { seconds = taken; } else { seconds = (seconds + taken) / 2.0; }
    for (var j = 0u; j < ${RELOAD_SLOTS}u; j++) {
      kShare[j] = reloadShare(seconds, firstReload, cycle, params[${P.reload}u + j * ${RELOAD_FIELDS}u + 2u]);
    }
    // Every shot of the magazine still has Plated Round: the later passes are this one (rule S).
    if (k == 0u && rule == ${RELOAD_RULE.plated}.0 && platedStays()) { break; }
    moved = true;
  }
  return score;
}

// What the first pass says about the later ones: the least RELOAD_RULE of the active slots (JS reloadRule).
fn reloadRule() -> f32 {
  var rule = ${RELOAD_RULE.plated}.0;
  for (var j = 0u; j < ${RELOAD_SLOTS}u; j++) {
    if (((kReloads >> j) & 1u) == 1u) { rule = min(rule, params[${P.reload}u + j * ${RELOAD_FIELDS}u]); }
  }
  return rule;
}
fn platedStays() -> bool {
  for (var j = 0u; j < ${RELOAD_SLOTS}u; j++) {
    if (((kReloads >> j) & 1u) == 1u && !(kPlatedCover * kShare[j] >= ${COVERED})) { return false; }
  }
  return true;
}

// Moves the active reload slots from their long-fight share to kShare (sign 1), or back (sign -1).
fn applyReloads(sign: f32) {
  for (var j = 0u; j < ${RELOAD_SLOTS}u; j++) {
    if (((kReloads >> j) & 1u) == 0u) { continue; }
    let at = ${P.size + 2 * NC * (1 + UP_SLOTS)}u + 2u * NC * j;
    let f = sign * (kShare[j] - params[${P.reload}u + j * ${RELOAD_FIELDS}u + 3u]);
    for (var c = 0u; c < NC; c++) { A[c] += f * params[at + c]; B[c] += f * params[at + NC + c]; }
  }
}

// The fire rate with every active reload buff off, from the long-fight pass (JS offFireRate).
fn offFireRate() -> f32 {
  if (S[${CH.fireRateLock}u] > 0.0) { return kFireRate; }
  var share = 0.0;
  for (var j = 0u; j < ${RELOAD_SLOTS}u; j++) {
    if (((kReloads >> j) & 1u) == 0u) { continue; }
    share += params[${P.reload}u + j * ${RELOAD_FIELDS}u + 3u] * params[${P.size + 2 * NC * (1 + UP_SLOTS)}u + 2u * NC * j + ${CH.fireRate}u];
  }
  return max(0.05, kFireRate - params[${P.fireRate}u] * params[${P.fireRateMult}u] * share);
}

// Share of the first fight seconds a reload buff is up (JS reloadShare, arcanes.ts reloadUptimeIn).
fn reloadShare(fight: f32, first: f32, cycle: f32, seconds: f32) -> f32 {
  if (!(fight > 0.0) || !(first > 0.0) || first > 1e29 || fight < first) { return 0.0; }
  let up = min(seconds, cycle);
  var reloads = 1.0;
  if (cycle > 0.0 && cycle < 1e29) { reloads += floor((fight - first) / cycle); }
  let lastEnd = first + (reloads - 1.0) * cycle;
  return ((reloads - 1.0) * up + min(fight - lastEnd, up)) / fight;
}

// Reload slot j's item: -1 the fixed part, -2 an unused slot (JS reloadMask).
fn reloadSlotOn(j: u32) -> i32 {
  let at = ${P.reload}u + j * ${RELOAD_FIELDS}u;
  if (!(params[at] > 0.0)) { return -2; }
  return i32(params[at + 1u]);
}

// Moves the build-up slots in A and B from the counted stacks (the base) to kUpFrac of them (sign 1), or back (sign -1).
fn applyUps(sign: f32) {
  for (var i = 0u; i < kUps; i++) {
    let at = ${P.size}u + 2u * NC * (i + 1u);
    let f = sign * (kUpFrac[i] - 1.0);
    for (var c = 0u; c < NC; c++) { A[c] += f * params[at + c]; B[c] += f * params[at + NC + c]; }
  }
}

// Share of the counted stacks a build-up slot holds halfway through the last kill (JS upFraction).
fn upFraction(i: u32, plain: bool) -> f32 {
  let at = ${P.buildUp}u + i * ${UP_FIELDS}u;
  let kind = params[at];
  let perPull = kUpPerPull[i];
  if (!kSteady || plain) { return select(0.0, 1.0, kind == ${UP.kill}.0 || perPull > 0.0); }
  let chance = params[at + 2u];
  let life = params[at + 3u];
  let cap = params[at + 4u];
  let seconds = kKill / 2.0;
  if (kind == ${UP.kill}.0) { return max(0.0, cap - floor(seconds / life)) / cap; }
  let rate = perPull * chance;
  let gained = rate * firedBy(seconds);
  let window = gained - rate * firedBy(seconds - life);
  if (!(gained > 0.0)) { return 0.0; }
  return (1.0 - exp(-window)) * min(cap, max(1.0, gained)) / cap;
}

fn ammoUptime(chance: f32, seconds: f32, refreshes: bool, interval: f32) -> f32 {
  let c = clamp(chance, 0.0, 1.0);
  if (!(c > 0.0) || !(interval > 0.0) || interval > 1e30) { return 0.0; }
  if (refreshes) {
    if (c >= 1.0) { return 1.0; }
    return 1.0 - pow(1.0 - c, seconds / interval);
  }
  return seconds / (seconds + interval / c);
}
fn ammoSlot(i: u32, field: u32) -> f32 { return params[${P.ammoBuffs}u + i * ${AMMO_FIELDS}u + field]; }
fn ammoCostWith(extra: f32, plain: bool) -> f32 {
  var scale = params[${P.ammoScale}u];
  if (plain) { scale = params[${P.plainAmmoScale}u]; }
  return (1.0 - min(${AMMO_CAP}, max(0.0, params[${P.ammoEfficiency}u] + S[${CH.compression}u] * params[${P.compressionAmmo}u] + extra))) * scale;
}
// Average ammo per shot with the timed buffs at their uptimes (JS ammoCostOf).
fn ammoCost(plain: bool, shells: f32, fireRate: f32, reload: f32, multishot: f32, killSpacing: f32) -> f32 {
  var chances: array<f32, ${AMMO_SLOTS}>;
  var hasBuff = false;
  for (var i = 0u; i < ${AMMO_SLOTS}u; i++) {
    chances[i] = ammoSlot(i, 0u);
    if (chances[i] > 0.0) { hasBuff = true; }
  }
  var cost = ammoCostWith(0.0, plain);
  if (!hasBuff || !(reload > 0.0)) { return cost; }
  var uptimes: array<f32, ${AMMO_SLOTS}>;
  for (var tries = 0u; tries < 20u; tries++) {
    let shots = max(1.0, shells) / max(1e-6, cost);
    var pellets = fireRate;
    if (cost > 1e-9) { pellets = shots / (shots / max(0.01, fireRate) + reload); }
    pellets *= max(1.0, multishot);
    var settled = true;
    var next: array<f32, ${AMMO_SLOTS}>;
    for (var i = 0u; i < ${AMMO_SLOTS}u; i++) {
      var interval = killSpacing;
      if (ammoSlot(i, 5u) <= 0.0) {
        var every = ammoSlot(i, 4u);
        if (every == 0.0) { every = 1.0; }
        interval = every / pellets;
      }
      next[i] = ammoUptime(chances[i], ammoSlot(i, 1u), ammoSlot(i, 2u) > 0.0, interval);
      if (abs(next[i] - uptimes[i]) >= 1e-6) { settled = false; }
    }
    if (settled) { break; }
    uptimes = next;
    cost = 0.0;
    for (var mask = 0u; mask < ${1 << AMMO_SLOTS}u; mask++) {
      var odds = 1.0;
      var extra = 0.0;
      var free = false;
      for (var i = 0u; i < ${AMMO_SLOTS}u; i++) {
        if (((mask >> i) & 1u) == 1u) {
          odds *= uptimes[i];
          if (ammoSlot(i, 3u) >= 1.0) { free = true; } else { extra += ammoSlot(i, 3u); }
        } else {
          odds *= 1.0 - uptimes[i];
        }
      }
      if (odds > 0.0 && !free) { cost += odds * ammoCostWith(extra, plain); }
    }
  }
  return cost;
}

// The average crit chance over a Secondary Enervate cycle (JS enervateCrit).
fn enervateCrit(critChance: f32) -> f32 {
  let resets = u32(round(params[${P.enervate}u]));
  var hits = 1.0;
  if (params[${P.enervatePellets}u] > 0.0) { hits = max(1.0, kMultishot); }
  hits = min(hits, 30.0 / max(0.01, kFireRate));
  var running: array<f32, ${ENERVATE_RESETS}>;
  running[0] = 1.0;
  var shots = 0.0;
  var sum = 0.0;
  for (var k = 0u; k < ${ENERVATE_SHOTS}u; k++) {
    var alive = 0.0;
    for (var b = 0u; b < resets; b++) { alive += running[b]; }
    if (alive <= 1e-7) { break; }
    let chance = critChance + 0.1 * hits * f32(k);
    let big = 1.0 - pow(1.0 - clamp(chance - 1.0, 0.0, 1.0), max(1.0, kMultishot));
    shots += alive;
    sum += alive * chance;
    for (var b = resets; b > 0u; b--) {
      var moved = 0.0;
      if (b > 1u) { moved = running[b - 2u] * big; }
      running[b - 1u] = running[b - 1u] * (1.0 - big) + moved;
    }
  }
  return sum / shots;
}

// JS lateStats: changes kStatus, kCritMods and kMultishot, returns the crit chance.
fn lateStats(critBase: f32, puncture: f32) -> f32 {
  var crit = critBase;
  if (params[${P.enervate}u] > 0.0) { crit = enervateCrit(critBase); }
  let trigger = select(kStatus, crit, params[${P.nextOnCrit}u] > 0.0);
  let next = params[${P.nextChance}u] * min(1.0, trigger);
  if (params[${P.nextCrit}u] >= 0.0) { crit = (1.0 - next) * crit + next * params[${P.nextCrit}u]; }
  if (params[${P.nextStatus}u] >= 0.0) { kStatus = (1.0 - next) * kStatus + next * params[${P.nextStatus}u]; }
  if (max(0.0, crit) < params[${P.gatedBelow}u]) { kCritMods = params[${P.gatedMultiplier}u] * (1.0 + S[${CH.critDamage}u] + params[${P.gatedBonus}u]) + S[${CH.critDamageFlat}u]; }
  kCritMods += min(50.0, floor(puncture * kStatus * 100.0 * params[${P.doughty}u] + 0.5) / 10.0);
  let yellow = select(max(0.0, 2.0 - crit), max(0.0, crit), crit < 1.0);
  kMultishot *= 1.0 + params[${P.duplicate}u] * yellow;
  return crit;
}

fn scoreState(order: array<u32, 4>, len: u32, plain: bool, killSpacing: f32) -> f32 {
  for (var c = 0u; c < NC; c++) { S[c] = A[c] + B[c]; }
  // Round 0: the damage shape at one status type, to count the build's types; round 1: the real
  // damage. One compose call site, since the compiler copies a function per call site.
  var db = 1.0;
  var bucket = 1.0;
  var shells = 1.0;
${single ? `  shareExplosion();
` : ''}  for (var round2 = 0u; round2 < 2u; round2++) {
    compose(db, order, len);
    if (round2 == 1u) { break; }
    let status0 = params[${P.statusChance}u] * (1.0 + S[${CH.statusChance}u]) + S[${CH.statusChanceFlat}u];
    var own = 0.0;
    // Melee Scourge's random statuses by the share of time each is up (JS scourgeUpShare).
    var scourge = 0.0;
    if (params[${P.scourge}u] > 0.0) {
      var swing = params[${P.fireRate}u];
      if (A[${CH.fireRateLock}u] <= 0.0) { swing = max(0.05, swing * (1.0 + A[${CH.fireRate}u]) * params[${P.fireRateMult}u]); }
      if (params[${P.windUp}u] > 0.0) { swing = 1.0 / (params[${P.windUp}u] / max(0.01, 1.0 + A[${CH.heavyAttackSpeed}u]) + 1.0 / swing); }
      let duration = 1.0 + max(-0.9, A[${CH.statusDuration}u]);
      scourge = 1.0 - exp(-swing * params[${P.scourge}u] * 6.0 * duration / ${ENCUMBER_COUNT}.0);
    }
    for (var t = 0u; t < NT; t++) {
      let forced = A[${CH['forcedCrit:impact']}u + t] + A[${CH['forced:impact']}u + t] > 0.0;
      if ((status0 > 0.0 && t != ${T.true}u && dmg[t] > 0.0) || forced) { own += 1.0; }
      else if (t < ${ENCUMBER_COUNT}u) { own += scourge; }
    }
    var types = max(1.0, own + params[${P.extraStatusTypes}u]);
    if (params[${P.fixedStatusTypes}u] >= 0.0) { types = params[${P.fixedStatusTypes}u]; }
    for (var c = 0u; c < NC; c++) { S[c] = A[c] + B[c] * (types - 1.0); }
${single ? `    shareExplosion();
    S[${CH.baseDamage}u] += S[${CH.overloadAdd}u] * (kDirectScale - 1.0);
    S[${CH.overloadAdd}u] *= kDirectScale;
` : ''}    var timedFireRate = 0.0;
    if (plain) { timedFireRate = params[${P.timedFireRate}u]; }
    kFireRate = max(0.05, params[${P.fireRate}u] * (1.0 + S[${CH.fireRate}u] - timedFireRate) * params[${P.fireRateMult}u]);
    if (S[${CH.fireRateLock}u] > 0.0) { kFireRate = params[${P.fireRate}u]; }
    // A heavy attack winds up first (JS fireRate).
    if (params[${P.windUp}u] > 0.0) { kFireRate = 1.0 / (params[${P.windUp}u] / max(0.01, 1.0 + S[${CH.heavyAttackSpeed}u]) + 1.0 / kFireRate); }
    // Half a round goes up, as in the engine: round() goes to the even number, and in single precision 45 x 1.3 is just below 58.5.
    shells = max(1.0, floor(params[${P.shellMagazine}u] * (1.0 + S[${CH.magazine}u]) * 1.000001 + 0.5));
    // Floor as in build.ts: a damage bonus of -100% or worse deals no damage (the JS mirror).
    bucket = 1.0 + S[${CH.baseDamage}u] + S[${CH.compression}u] * params[${P.compressionAdd}u];
    // Primary Plated Round (JS platedRound).
    if (params[${P.plated}u] > 0.0) {
      kPlatedCover = S[${CH.plated}u] * kFireRate * params[${P.perShot}u] / shells;
      bucket += 0.15 * sqrt(5.0 * shells) * min(1.0, kPlatedCover);
    }
    if (!(bucket > 0.0)) { return 0.0; }
    db = bucket * (1.0 + S[${CH.compression}u] * params[${P.compressionScale}u]);
  }
  let overloadShare = S[${CH.overloadAdd}u] / bucket;
  let finalFactor = (1.0 - overloadShare) * (1.0 + S[${CH.damageMultiplier}u]) + overloadShare;
  let directDamage = 1.0 + S[${CH.directDamage}u];
  let attackFactor = 1.0 + S[${CH.attackDamage}u];
  let direct = directDamage * finalFactor * attackFactor * params[${P.sniperCombo}u];
  var baseTotal = 0.0;
  var total = 0.0;
  for (var t = 0u; t < NT; t++) { baseTotal += ${base('t')}; dmg[t] *= direct; total += dmg[t]; }
  // An evolution's damage takes a multiplying per-status bonus and not an adding one (JS flatDamage).
  let flatDamage = S[${CH.baseDamageFlat}u] * max(0.0, bucket - S[${CH.overloadAdd}u]) * (1.0 + S[${CH.compression}u] * params[${P.compressionScale}u]) * attackFactor;
  let flatAdd = flatDamage * directDamage;
  if (flatAdd > 0.0 && total > 0.0) {
    let grow = 1.0 + flatAdd / total;
    for (var t = 0u; t < NT; t++) { dmg[t] *= grow; }
    total *= grow;
  }
  // Per-type multipliers last (JS scoreState).
  total = 0.0;
  for (var t = 0u; t < NT; t++) { dmg[t] *= params[${P.typeMult}u + t]; total += dmg[t]; }
  let needed = u32(params[${P.requireMask}u]);
  for (var t = 0u; t < NT; t++) { if ((needed & (1u << t)) != 0u && !(dmg[t] > 0.0)) { return 0.0; } }
  if (!(total > 0.0)) { return 0.0; }

  var critBase = params[${P.critChance}u] * (1.0 + S[${CH.critChance}u] + pieces(${P.gladiator}u, S[${CH.gladiator}u]) * params[${P.comboFactor}u]) + S[${CH.critChanceFlat}u];
  kCritMods = params[${P.critMultiplier}u] * (1.0 + S[${CH.critDamage}u]) + S[${CH.critDamageFlat}u];
  kMultishot = multishotOf();
  var reload = (params[${P.reloadTime}u] + params[${P.reloadPerShell}u] * shells) / (1.0 + S[${CH.reloadSpeed}u]);
  if (params[${P.rechargePerRound}u] > 0.0) { reload = max(0.5, reload) + params[${P.rechargePerRound}u] * shells; }
  reload += params[${P.reloadFixed}u];
  // Spool-up restarts with every magazine (JS pause).
  let pause = reload + params[${P.spoolSum}u] / max(0.01, kFireRate);
  let magazine = shells / max(1e-6, ammoCost(plain, shells, kFireRate, pause, kMultishot, killSpacing));
  kStatus = max(0.0, params[${P.statusChance}u] * (1.0 + S[${CH.statusChance}u]) + S[${CH.statusChanceFlat}u]);
  if (params[${P.lateStats}u] > 0.0) { critBase = lateStats(critBase, dmg[${T.puncture}] / total); }
  kTier = pieces(${P.vigilante}u, S[${CH.vigilante}u]);
  kHead = params[${P.head}u] > 0.0;
  kZoneMul = max(0.0, 1.0 + S[${CH.bodyshotMultiplier}u]);
  kCrit0 = max(0.0, critBase);
  // Impact-proc mods (JS impactChances, body-shot crit for the overlap).
  let pBody = min(1.0, max(0.0, critBase));
  let impactDouble = select(1.0, 2.0, kFireRate < 2.5);
  kImpact = vec2<f32>(
    min(1.0, S[${CH['impactProc:slash']}u] * impactDouble) * (1.0 - min(1.0, S[${CH['forced:impact'] + T.slash}u])) * (1.0 - min(1.0, S[${CH['forcedCrit:impact'] + T.slash}u] * pBody)),
    min(1.0, S[${CH['impactProc:magnetic']}u] * impactDouble) * (1.0 - min(1.0, S[${CH['forced:impact'] + T.magnetic}u])) * (1.0 - min(1.0, S[${CH['forcedCrit:impact'] + T.magnetic}u] * pBody)));
  // Radial damage gets no headshot bonus (JS head share): blend the head and body shares by damage.
  kCritBody0 = kCrit0;
  kCritHead0 = max(0.0, critBase + params[${P.critChance}u] * S[${CH.weakPointCritChance}u]);
  kHeadWeight = 0.0;
  if (kHead) {
    var wp = params[${P.weakPointOverride}u];
    if (wp == 0.0) { wp = params[${P.weakPointBase}u]; }
    let headLocation = (wp + 1.5 * S[${CH.weakPointDamage}u]) * (1.0 + S[${CH.headshotMultiplier}u]) * params[${P.headshotFactor}u];
    let share = params[${P.headShare}u]${single ? ' * kDirectScale' : ''};
    let blended = share * headLocation + (1.0 - share) * kZoneMul;
    kHeadWeight = share;
    if (blended > 0.0) { kHeadWeight = share * headLocation / blended; }
    kZoneMul = blended;
    kCrit0 = kHeadWeight * kCritHead0 + (1.0 - kHeadWeight) * kCritBody0;
  }
  kFaction = 1.0 + S[${CH.faction}u];
  kTotal = total;
  kExtraHit = params[${P.extraHit}u] * total * kFaction;
  kFireTime = magazine / max(0.01, kFireRate);
  kCycle = kFireTime + pause;
  kPulls = magazine / kCycle;
  kDuration = 1.0 + max(-0.9, S[${CH.statusDuration}u]);
  kSteady = params[${P.steady}u] > 0.0;
  kSeed = (baseTotal * db * finalFactor * attackFactor + flatDamage * (1.0 + S[${CH.damageMultiplier}u])) * params[${P.sniperCombo}u];
  kMagazine = magazine;
  kBeamStart = params[${P.beamStart}u];
  kRestart = max(kBeamStart, 1.0 - (1.0 - kBeamStart) * max(0.0, pause - ${BEAM_DECAY_DELAY.toFixed(2)}) / ${BEAM_DECAY_TIME.toFixed(2)});
  // Build-up arcanes' triggers per pull (JS upPerPull).
  let pUp = min(1.0, kCrit0);
  for (var i = 0u; i < kUps; i++) {
    let kind = params[${P.buildUp}u + i * ${UP_FIELDS}u];
    var perPull = 0.0;
    if (kind == ${UP.crit}.0) { perPull = kMultishot * pUp; }
    if (kind == ${UP.hit}.0) { perPull = kMultishot; }
    if (kind == ${UP.status}.0 || kind == ${UP.anyStatus}.0) {
      var procs = 0.0;
      for (var t = 0u; t < NT; t++) {
        if (kind == ${UP.anyStatus}.0 || f32(t) == params[${P.buildUp}u + i * ${UP_FIELDS}u + 1u]) {
          procs += kStatus * dmg[t] / total + S[${CH['forcedCrit:impact']}u + t] * pUp + S[${CH['forced:impact']}u + t];
        }
      }
      perPull = 1.0 - exp(-kMultishot * procs);
    }
    kUpPerPull[i] = perPull;
  }

  // Kill progress summed over time steps, as damage.ts fightLengthHit does.
  let start = vec3<f32>(params[${P.overguard}u], params[${P.shield}u], params[${P.health}u]);
  let pooled = start.x + start.y + start.z;
  // Turn 0 prices the settled rates, the turns after it the steps: progress and the layerDps in it have one
  // call site, since the compiler copies a function per call site.
  var full = vec4<f32>(0.0);
  var settled = 8.0 * kDuration + 1.5;
  // A refreshing Heat chain keeps growing: with Heat, step to the kill (JS heatChain).
  // Encumber can proc Heat; Debilitate does on Gas, Blast or Radiation procs.
  let debilitateHeat = params[${P.debilitate}u] > 0.0 && kStatus * (dmg[${T.gas}u] + dmg[${T.blast}u] + dmg[${T.radiation}u]) > 0.0;
  if (kStatus * dmg[${T.heat}u] > 0.0 || S[${CH['forced:impact']}u + ${T.heat}u] + S[${CH['forcedCrit:impact']}u + ${T.heat}u] > 0.0
    || (params[${P.encumber}u] > 0.0 && kStatus > 0.0) || params[${P.scourge}u] > 0.0 || debilitateHeat) { settled = 1e30; }
  var t = 0.0;
  var pools = start;
  // The grid depends on the time alone (JS, damage.ts SteadyFight.stepEnd, #352).
  let heatChain = settled > 1e29;
  var step = ${FIRST_STEP};
  // The JS loop with its inner shrink loop, flattened. Each turn spends the step on a copy.
  var next = min(t + min(min(step, max(${FIRST_STEP}, t)), max(${LONGEST_STEP}, t / 8.0)), nextBreak(t, heatChain));
  var steps = 0u;
  var shrinks = 0u;
  // A step that kills is cut where it kills exactly at its end (JS killIn, damage.ts killRoot, #352):
  // the root of end - lasts(end), fixed-point tries until bracketed, then Illinois regula falsi.
  var rooting = false;
  var rootLength = 0.0;
  var rootLow = 0.0;
  var rootLowF = 0.0;
  var hasLow = false;
  var rootHigh = 0.0;
  var rootHighF = 0.0;
  var side = 0;
  var checked = false;
${group ? `  kTaken = vec2<f32>(0.0);
  kSince = 0.0;
` : ''}  for (var turn = 0u; turn <= 240u; turn++) {
    // The kill comes after t (and after the root's lower end), and a later kill never scores higher. A fight that
    // limits other passes counts from t: they are proven alive there, but not at a time inside the step (rule R).
    var alive = t + rootLow;
    if (kLimits) { alive = t; }
    if (kStop > 0.0 && alive > 0.0 && finish(alive)${group ? ' / kLeastWork' : ''} < kStop) { kStopped = true; return 0.0; }
    kPools = pools;
    let kill = progress(t, next, turn == 0u);
    if (turn == 0u) {
      full = kRates;
      if (!(kill > 0.0)) { return 0.0; }
${group ? `      // A kill per enemy when nothing spreads, else at least one (JS leastWork).
      kLeastWork = select(params[${P.group}u], 1.0, kSpread.x > 0.0 || kSpread.z > 0.0);
      kEnd = kill;
` : ''}      if (!kSteady) { return 1.0 / kill; }
      coldStart();
      continue;
    }
    if (!rooting && kill >= 0.0) {
      rooting = true;
      if (kLimits) { kLimit = 1e30; if (t > 0.0) { kLimit = finish(t)${group ? ' / kLeastWork' : ''}; } }
      rootLength = next - t;
      rootHigh = rootLength;
      rootHighF = rootLength - kill;
      next = t + kill;
      continue;
    }
    if (rooting) {
      kPools = pools;
      var found = spendLayers(1e30, kRates);
      if (found < 0.0) { found = 1e30; }
      let end = next - t;
      let f = end - found;
      shrinks++;
      if (abs(f) <= 1e-6 * rootLength) { return finish(t + found); }
      if (f > 0.0) {
        rootHigh = end; rootHighF = f;
        if (side > 0) { rootLowF /= 2.0; }
        side = 1;
      } else {
        rootLow = end; rootLowF = f; hasLow = true;
        if (side < 0) { rootHighF /= 2.0; }
        side = -1;
      }
      // No exact time: the upper end, by which the target is dead (#420).
      if (shrinks >= 16u || rootHigh - rootLow <= 1e-6 * rootLength) { return finish(t + rootHigh); }
      var nextEnd = found;
      // A try during a reload only says "later": halve the bracket (JS killIn, #420).
      if (hasLow && rootLowF <= -rootLength) { nextEnd = (rootLow + rootHigh) / 2.0; }
      else if (hasLow) { nextEnd = (rootLow * rootHighF - rootHigh * rootLowF) / (rootHighF - rootLowF); }
      next = t + nextEnd;
      continue;
    }
    pools = kPools;
    if (pools.x + pools.y + pools.z <= 1e-3 * pooled) { return finish(next); }
    if (cOn) { coldCommit(); }
${group ? `    kTaken += vec2<f32>(kSpread.x * (next - t), kSpread.y * (firedBy(next) - firedBy(t)));
    kSince = next;
` : ''}    t = next;
    step *= 1.6;
    steps++;
    shrinks = 0u;
    if (steps >= 48u) { break; }
    // The grid runs to the kill; a build whose settled rate never kills stops (JS checked, #352).
    if (t >= settled && !checked) {
      checked = true;
      kPools = pools;
      let left = spendLayers(1e30, full);
      if (left < 0.0) { break; }
      kPools = pools;
    }
    next = min(t + min(min(step, max(${FIRST_STEP}, t)), max(${LONGEST_STEP}, t / 8.0)), nextBreak(t, heatChain));
  }
  kPools = pools;
  let rest = spendLayers(1e30, full);
  if (rest < 0.0) { return 0.0; }
  return finish(secondsToFire(firedBy(t) + rest * kPulls));
}
${group ? `
// What spreads to the enemies beside the target at the last step's state (JS spread): Electricity and Gas damage a second, and
// per pull the Blast damage if it bursts and the Blast stacks.
var<private> kSpread: vec3<f32>;
// The last step's start, and the Electricity and Gas and the Blast bursts each of them had taken by then (JS before).
var<private> kSince: f32;
var<private> kTaken: vec2<f32>;
// The seconds the fight ends at (finish), and the least clearWork can get.
var<private> kEnd: f32;
var<private> kLeastWork: f32;
fn groupWork(share: f32) -> f32 {
  var work = 0.0;
  for (var enemy = 0.0; enemy < params[${P.group}u]; enemy += 1.0) { work += max(0.0, 1.0 - enemy * min(1.0, share)); }
  return work;
}
// The kills' worth of time the group takes with the fight over at kEnd (JS clearWork).
fn clearWork() -> f32 {
  let since = max(0.0, kEnd - kSince);
  var health = kTaken.x + kSpread.x * since;
  if (kSpread.z > 0.0) {
    var fired = kPulls * since;
    if (kSteady) { fired = firedBy(kEnd) - firedBy(kSince); }
    let lastFuse = max(1.0, firedBy(kEnd) - firedBy(kEnd - 1.5 * kDuration));
    let pending = lastFuse * kSpread.y;
    let reach = atLeastTen(lastFuse * kSpread.z);
    health += (1.0 - reach) * pending + reach * max(pending, kTaken.y + kSpread.y * fired);
  }
  return groupWork(health / params[${P.health}u]);
}
` : ''}
// Steps end where the state jumps: the DoT delays, Blast's window, and with a Heat chain its strip steps (JS breaks).
fn nextBreak(t: f32, heat: bool) -> f32 {
  var best = 1e30;
  if (heat) {
    best = laterBreak(best, 0.5 * kDuration, t);
    best = laterBreak(best, kDuration, t);
    best = laterBreak(best, 1.5 * kDuration, t);
    best = laterBreak(best, 2.0 * kDuration, t);
  }
  best = laterBreak(best, 1.0, t);
  best = laterBreak(best, 1.5, t);
  return laterBreak(best, 1.75, t);
}
fn laterBreak(best: f32, x: f32, t: f32) -> f32 { return select(best, min(best, x), x > t + 1e-6); }
// Seconds to fire p pulls with whole reloads (JS secondsToFire).
fn secondsToFire(p: f32) -> f32 {
  // Single precision: whole magazines come out up to a few 1e-7 off, relative.
  let cycles = max(0.0, ceil(p / kMagazine * (1.0 - 1e-6)) - 1.0);
  return cycles * kCycle + (p - cycles * kMagazine) / kFireRate;
}
// The beam ramp summed over the first x seconds of a magazine that starts at level.
fn beamArea(level: f32, x: f32) -> f32 {
  let rising = min(x, (1.0 - level) * ${BEAM_RAMP_TIME.toFixed(2)} / (1.0 - kBeamStart));
  return rising * level + (1.0 - kBeamStart) * rising * rising / (2.0 * ${BEAM_RAMP_TIME.toFixed(2)}) + (x - rising);
}
// Beam ramp averaged over the fire between a and b (inf: a later magazine; JS beamShare).
fn beamShare(a: f32, b: f32, inf: bool) -> f32 {
  if (!(kBeamStart > 0.0 && kBeamStart < 1.0) || !kSteady) { return 1.0; }
  if (inf) { return beamArea(kRestart, kFireTime) / kFireTime; }
  var summed = 0.0;
  var fired = 0.0;
  let first = floor(a / kCycle);
  for (var c = first; c * kCycle < b && c < first + ${BEAM_CYCLES}.0; c += 1.0) {
    let lo = max(a, c * kCycle) - c * kCycle;
    let hi = min(b, c * kCycle + kFireTime) - c * kCycle;
    if (hi <= lo) { continue; }
    var level = kRestart;
    if (c == 0.0) { level = kBeamStart; }
    summed += beamArea(level, hi) - beamArea(level, lo);
    fired += hi - lo;
  }
  if (fired > 0.0) { return summed / fired; }
  return 1.0;
}

// The ramp of the procs fired in the life seconds before t (JS seededBeam, #352).
fn seededBeam(t: f32, life: f32) -> f32 {
  if (!(t > 0.0) || !(kBeamStart > 0.0)) { return 1.0; }
  return beamShare(max(0.0, t - life), t, false);
}

// 1 / kill time, or kills per second at the sustained pull rate (proxyScore's finish).
fn finish(seconds: f32) -> f32 {
  // A run of kills (JS finish): N times the pulls this kill took, with whole reloads, per kill.
  let kills = max(1.0, floor(params[${P.kills}u]));
${group ? `  kEnd = seconds;
` : ''}  kKill = seconds;
  if (kills > 1.0) { kKill = secondsToFire(kills * firedBy(seconds)) / kills; }
  if (kills > 1.0) { return kills / secondsToFire(kills * firedBy(seconds)); }
  if (params[${P.kpm}u] > 0.0) { return kPulls / firedBy(seconds); }
  return 1.0 / seconds;
}

// What scoreOrder's kill rate needs that does not change during the fight.
var<private> kTotal: f32;
var<private> kExtraHit: f32;
var<private> kCrit0: f32;
var<private> kCritHead0: f32;
var<private> kCritBody0: f32;
var<private> kHeadWeight: f32;
var<private> kCritMods: f32;
var<private> kMultishot: f32;
var<private> kFireRate: f32;
var<private> kImpact: vec2<f32>;
var<private> kFireTime: f32;
var<private> kCycle: f32;
var<private> kPulls: f32;
var<private> kStatus: f32;
var<private> kTier: f32;
var<private> kHead: bool;
var<private> kZoneMul: f32;
var<private> kFaction: f32;
var<private> kDuration: f32;
var<private> kSteady: bool;
var<private> kSeed: f32;
var<private> kMagazine: f32;
var<private> kBeamStart: f32;
var<private> kRestart: f32;
// The target's Overguard, shields and health still standing (spendLayers).
var<private> kPools: vec3<f32>;
// Build-up arcanes: triggers per pull, and the seconds per kill finish saw (JS out).
var<private> kUpPerPull: array<f32, ${UP_SLOTS}>;
// Build-up slots in use and each one's share of its counted stacks (scoreAmmo).
var<private> kUps: u32;
var<private> kUpFrac: array<f32, ${UP_SLOTS}>;
// The score an order must beat to matter: the shortlist's threshold, and the best order so far (upPrune).
var<private> kBound: f32;
var<private> kBest: f32;
// The score this state has to reach (scoreOrder), and the one below which this pass's fight is given up; 0 runs it to the
// kill (scoreAmmo). kStopped: whether a fight was.
var<private> kBar: f32;
var<private> kStop: f32;
var<private> kStopped: bool;
// Whether this fight limits the later passes, and the most a pass that kills in the same step can score (scoreAmmo).
var<private> kLimits: bool;
var<private> kLimit: f32;
// Rounds fired while Plated Round is up, in magazines (JS platedCover).
var<private> kPlatedCover: f32;
var<private> kKill: f32;
// Active reload slots (bit j) and each one's share of the fight in the current pass (scoreAmmo).
var<private> kReloads: u32;
var<private> kShare: array<f32, ${RELOAD_SLOTS}>;

// Pulls fired in the first s seconds: a magazine at the fire rate, then the reload (damage.ts pullsBy).
fn firedBy(s: f32) -> f32 {
  if (!(s > 0.0)) { return 0.0; }
  let cycles = floor(s / kCycle);
  return (cycles * kFireTime + min(kFireTime, s - cycles * kCycle)) * kFireRate;
}
// firedBy integrated from 0 to s, in closed form per cycle (dot.ts pullsIntegral).
fn pullsArea(s: f32) -> f32 {
  if (!(s > 0.0)) { return 0.0; }
  let n = floor(s / kCycle);
  let left = s - n * kCycle;
  let whole = kFireTime * kCycle * (n * (n - 1.0) / 2.0) + n * (kFireTime * kFireTime / 2.0 + kFireTime * (kCycle - kFireTime));
  var part = n * kFireTime * left + left * left / 2.0;
  if (left > kFireTime) { part = n * kFireTime * left + kFireTime * kFireTime / 2.0 + kFireTime * (left - kFireTime); }
  return (whole + part) * kFireRate;
}
// Half the current step (progress sets it, 0 elsewhere): the windows are averaged over the step (#352).
var<private> kHalf: f32;
// Seconds of sustained fire in the life seconds up to at (damage.ts firedWithin); with half > 0
// averaged over [at - half, at + half].
fn within(at: f32, life: f32, inf: bool, half: f32) -> f32 {
  if (inf) { return life; }
  if (!(half > 0.0)) { return (firedBy(at) - firedBy(at - life)) / kPulls; }
  let fired = (pullsArea(at + half) - pullsArea(at - half)) - (pullsArea(at + half - life) - pullsArea(at - half - life));
  return fired / (2.0 * half) / kPulls;
}
// The same averaged over the step's pulls (damage.ts pulledWithin): what its hits see.
fn pulledWithin(at: f32, life: f32, inf: bool, half: f32) -> f32 {
  if (inf || !(half > 0.0)) { return within(at, life, inf, 0.0); }
  let lo = at - half;
  let to = at + half;
  let pulled = firedBy(to) - firedBy(lo);
  if (!(pulled > 0.0)) { return within(at, life, false, half); }
  var behind = 0.0;
  // The firing stretches of the step (dot.ts firingStretches).
  var k = floor(max(0.0, lo) / kCycle);
  for (var i = 0u; i < 256u && k * kCycle < to; i++) {
    let a = max(max(0.0, lo), k * kCycle);
    let b = min(to, k * kCycle + kFireTime);
    if (b > a) { behind += kFireRate * (pullsArea(b - life) - pullsArea(a - life)); }
    k += 1.0;
  }
  return ((firedBy(to) * firedBy(to) - firedBy(lo) * firedBy(lo)) / 2.0 - behind) / pulled / kPulls;
}
fn stacksAt(rate: f32, life: f32, cap: f32, at: f32, inf: bool) -> f32 {
  if (!kSteady) { return 0.0; }
  return min(cap, rate * pulledWithin(at, life, inf, kHalf));
}
var<private> extraProc: array<f32, ${NT}>;
fn atLeastTen(mean: f32) -> f32 {
  if (!(mean > 0.0)) { return 0.0; }
  var term = exp(-mean);
  var below = term;
  for (var i = 1u; i < 10u; i++) { term *= mean / f32(i); below += term; }
  if (mean >= ${RARE_TEN_SINGLE.toFixed(1)}) { return max(0.0, 1.0 - below); }
  var reached = 0.0;
  for (var i = 10u; i < 24u; i++) { term *= mean / f32(i); reached += term; }
  return reached;
}
var<private> DEB_TYPES: array<u32, ${DEBILITATE.length * 3}> = array<u32, ${DEBILITATE.length * 3}>(${DEBILITATE.flatMap(([c, a, b]) => [c, a, b]).map((v) => `${v}u`).join(', ')});
var<private> DEB_SECONDS: array<f32, ${DEBILITATE.length}> = array<f32, ${DEBILITATE.length}>(${DEBILITATE.map(([, , , sec]) => sec.toFixed(1)).join(', ')});
// Encumber and Primed Debilitate procs per second into extraProc (JS arcaneExtra).
fn arcaneExtra(chance: f32, pCrit: f32) {
  for (var t = 0u; t < NT; t++) { extraProc[t] = 0.0; }
  let encumber = min(1.0, params[${P.encumber}u]);
  var perPull = 0.0;
  if (encumber > 0.0 && chance > 0.0) {
    let miss = 1.0 - encumber * min(1.0, chance);
    perPull = 1.0;
    if (miss > 0.0) { perPull = 1.0 - pow(miss, max(1.0, kMultishot)); }
  }
  // Melee Scourge's random statuses per hit (JS arcaneExtra).
  perPull += params[${P.scourge}u];
  if (perPull > 0.0) {
    for (var t = 0u; t < ${ENCUMBER_COUNT}u; t++) { extraProc[t] = kPulls * perPull / ${ENCUMBER_COUNT}.0; }
  }
  let debilitate = min(1.0, params[${P.debilitate}u]);
  if (debilitate > 0.0) {
    for (var j = 0u; j < ${DEBILITATE.length}u; j++) {
      let combined = DEB_TYPES[3u * j];
      let rate = rateAt(combined, chance, pCrit) + extraProc[combined];
      let added = rate * debilitate * atLeastTen(rate * DEB_SECONDS[j] * kDuration) / 2.0;
      extraProc[DEB_TYPES[3u * j + 1u]] += added;
      extraProc[DEB_TYPES[3u * j + 2u]] += added;
    }
  }
  // Archon Continuity / Vitality (JS arcaneExtra).
  if (params[${P.continuity}u] > 0.0) { extraProc[${T.corrosive}u] += rateAt(${T.toxin}u, chance, pCrit) + extraProc[${T.toxin}u]; }
  if (params[${P.vitality}u] > 0.0) { extraProc[${T.heat}u] += rateAt(${T.heat}u, chance, pCrit) + extraProc[${T.heat}u]; }
  // Impact-proc mods (JS arcaneExtra).
  // One roll per hit with an Impact proc, not one per proc (the JS impactHitRatio).
  let impactShare = dmg[${T.impact}u] / kTotal;
  let procChance = max(0.0, chance);
  let forcedImpact = max(0.0, S[${CH['forcedCrit:impact'] + T.impact}u] * pCrit + S[${CH['forced:impact'] + T.impact}u]);
  let perPellet = procChance * impactShare + forcedImpact;
  let sameHit = min(1.0, forcedImpact);
  let none = (1.0 - sameHit) * pow(1.0 - impactShare, floor(procChance)) * (1.0 - fract(procChance) * impactShare);
  var hitRatio = 1.0;
  if (perPellet > 0.0) { hitRatio = min(1.0, (1.0 - none + forcedImpact - sameHit) / perPellet); }
  let impactRate = rateAt(${T.impact}u, chance, pCrit) * hitRatio + extraProc[${T.impact}u];
  extraProc[${T.slash}u] += kImpact.x * impactRate;
  extraProc[${T.magnetic}u] += kImpact.y * impactRate;
}
fn rateAt(t: u32, chance: f32, pCrit: f32) -> f32 {
  return kMultishot * kPulls * (chance * (dmg[t] / kTotal) + S[${CH['forcedCrit:impact']}u + t] * pCrit + S[${CH['forced:impact']}u + t]);
}
// The step from a to b spent on kPools (spendLayers), or with inf a fight at the settled rates.
fn progress(a: f32, b: f32, inf: bool) -> f32 {
  var at = 0.0;
  var firing = 1.0;
  var seconds = 1e30;
  kHalf = 0.0;
  kColdStep = -1.0;
  if (!inf) {
    at = (a + b) / 2.0;
    firing = (firedBy(b) - firedBy(a)) / ((b - a) * kPulls);
    seconds = b - a;
    kHalf = seconds / 2.0;
    if (cOn) { kColdStep = coldStepBonus(a, b); }
  }
  kRates = layerDps(at, firing, inf, beamShare(a, b, inf));
  return spendLayers(seconds, kRates);
}

// Cold through the fight on a ${COLD_DT} s grid (JS coldTimeline, damage.ts ColdTimeline): coldA holds
// the window's procs up to the committed grid index cBase, coldB those of the step being tried, so a
// shrunk kill step can be tried again from the same state; coldCommit keeps a step that did not kill.
var<private> coldA: array<f32, ${COLD_RING}>;
var<private> coldB: array<f32, ${COLD_RING}>;
var<private> cOn: bool;
var<private> kColdStep: f32;
// The layer rates of the last step progress priced (the kill root reads how long the pools last at them).
var<private> kRates: vec4<f32>;
var<private> kColdPerPull: f32;
var<private> cWindow: i32;
var<private> cBase: i32;
var<private> cTotal: f32;
var<private> cFrozen: f32;
var<private> cCleared: i32;
var<private> cP: f32;
var<private> cW: f32;
// The state at the last tried step's end grid index (what coldCommit keeps).
var<private> rIdx: i32;
var<private> rTotal: f32;
var<private> rFrozen: f32;
var<private> rCleared: i32;
var<private> rP: f32;
var<private> rW: f32;
fn coldStart() {
  cOn = kSteady && kColdPerPull > 0.0;
  kColdStep = -1.0;
  cWindow = min(${COLD_RING - 1}, max(1, i32(floor(6.0 * kDuration / ${COLD_DT} + 0.5))));
  cBase = 0; cTotal = 0.0; cFrozen = -1.0; cCleared = 0; cP = 0.0; cW = 0.0; rIdx = 0;
}
// Procs of grid step j: nothing before a freeze cleared it, coldA below cBase, coldB from there.
fn coldEntry(j: i32, cleared: i32) -> f32 {
  if (j < cleared || j < 0) { return 0.0; }
  if (j < cBase) { return coldA[u32(j) % ${COLD_RING}u]; }
  return coldB[u32(j) % ${COLD_RING}u];
}
// The Cold crit bonus the shots between a (the committed time) and b average (JS coldTimeline).
fn coldStepBonus(a: f32, b: f32) -> f32 {
  let ia = i32(floor(a / ${COLD_DT}));
  let ib = i32(floor(b / ${COLD_DT}));
  let im = i32(floor((a + b) / 2.0 / ${COLD_DT}));
  let n = i32(ceil(b / ${COLD_DT})) + 1;
  var total = cTotal;
  var frozen = cFrozen;
  var cleared = cCleared;
  var sumP = cP;
  var sumW = cW;
  var pa = vec2<f32>(0.0); var wa = vec2<f32>(0.0); var pb = vec2<f32>(0.0); var wb = vec2<f32>(0.0);
  var mid = 0.0;
  for (var i = cBase; i <= n; i++) {
    // The running sums before step i (JS pulled[i], weighted[i]).
    if (i == ia) { pa.x = sumP; wa.x = sumW; }
    if (i == ia + 1) { pa.y = sumP; wa.y = sumW; }
    if (i == ib) { pb.x = sumP; wb.x = sumW; rIdx = i; rTotal = total; rFrozen = frozen; rCleared = cleared; rP = sumP; rW = sumW; }
    if (i == ib + 1) { pb.y = sumP; wb.y = sumW; }
    if (i == n) { break; }
    let t = f32(i) * ${COLD_DT};
    if (i >= cWindow) { total -= coldEntry(i - cWindow, cleared); }
    var entry = 0.0;
    // A freeze often ends exactly on a grid step: in single precision it must not slip to the next one.
    if (frozen >= 0.0 && t >= frozen - 1e-4) { frozen = -1.0; entry = 3.0; total += 3.0; }
    if (frozen < 0.0 && total >= 10.0) { frozen = t + 3.0 * kDuration; cleared = i + 1; total = 0.0; entry = 0.0; }
    let isFrozen = frozen >= 0.0;
    var bonus = 1.0;
    if (!isFrozen) { bonus = max(0.0, min(0.5, select(0.0, 0.1 + 0.05 * (total - 1.0), total > 0.0))); }
    if (i == im) { mid = bonus; }
    let fired = firedBy(t + ${COLD_DT}) - firedBy(t);
    sumP += fired;
    sumW += fired * bonus;
    if (!isFrozen) { entry += fired * kColdPerPull; total += fired * kColdPerPull; }
    coldB[u32(i) % ${COLD_RING}u] = entry;
  }
  let fa = a / ${COLD_DT} - f32(ia);
  let fb = b / ${COLD_DT} - f32(ib);
  let shots = (pb.x + (pb.y - pb.x) * fb) - (pa.x + (pa.y - pa.x) * fa);
  if (shots > 1e-9) { return ((wb.x + (wb.y - wb.x) * fb) - (wa.x + (wa.y - wa.x) * fa)) / shots; }
  return mid;
}
// Keeps the last tried step: its procs move to coldA and the state at its end becomes the committed one.
fn coldCommit() {
  for (var j = max(cBase, rIdx - cWindow); j < rIdx; j++) { coldA[u32(j) % ${COLD_RING}u] = coldB[u32(j) % ${COLD_RING}u]; }
  cBase = rIdx; cTotal = rTotal; cFrozen = rFrozen; cCleared = rCleared; cP = rP; cW = rW;
}

// Damage per second on each layer (overguard, shield, health, bypass) with the target's state at
// seconds in (inf: settled), the trigger at firing x the sustained pull rate (the JS layerDps).
fn layerDps(at: f32, firing: f32, inf: bool, beam: f32) -> vec4<f32> {
  let d = kDuration;
  let pCrit0 = min(1.0, kCrit0);
  // Encumber and Debilitate procs before the build-up (JS extra0), then with it (JS extra): one
  // call site in a loop, since the compiler copies a function per call site.
  var puncture = 0.0;
  var coldRate = 0.0;
  var tau = 0.0;
  var chance = kStatus;
  var pCrit = pCrit0;
  for (var round2 = 0u; round2 < 2u; round2++) {
    arcaneExtra(chance, pCrit);
    if (round2 == 1u) { break; }
    puncture = stacksAt(rateAt(${T.puncture}u, kStatus, pCrit0) + extraProc[${T.puncture}u], 10.0 * d, 5.0 + ceil(max(0.0, S[${CH.punctureStacks}u]) - 1e-4), at, inf);
    coldRate = rateAt(${T.cold}u, kStatus, pCrit0) + extraProc[${T.cold}u] + params[${P.cryogenic}u] * (rateAt(${T.puncture}u, kStatus, pCrit0) + extraProc[${T.puncture}u]);
    kColdPerPull = coldRate / kPulls;
    tau = stacksAt(rateAt(${T.tau}u, kStatus, pCrit0), 8.0 * d, 10.0, at, inf);
    chance = kStatus * (1.0 + min(1.0, 0.1 * tau));
    pCrit = min(1.0, kCrit0 + 0.05 * puncture);
  }
  // A boss takes at most 4 Cold stacks and never freezes (JS layerDps).
  let boss = params[${P.boss}u] > 0.0;
  let cold = stacksAt(coldRate, 6.0 * d, select(1e30, 4.0, boss), at, inf);
  let crit = kCrit0 + 0.05 * puncture;
  // Not below zero, each tier no less than nothing (JS critTierAverage).
  // Mid-fight the step's shots average Cold's timeline instead (JS coldStep).
  var coldPart = coldCrit(cold, coldRate, d, !boss);
  if (kColdStep >= 0.0 && !boss) { coldPart = kColdStep; }
  let critDamage = max(0.0, kCritMods + coldPart);
  // On Overguard only Cold lands: at most 4 stacks, no freeze, no Puncture (JS layerDps).
  let guardCritDamage = max(0.0, kCritMods + coldCrit(stacksAt(coldRate, 6.0 * d, 4.0, at, inf), coldRate, d, false));
  // Each share's average crit and crit-on-crit (JS blend), critical headshots on the head share only.
  let doubled = kHead && params[${P.critHeadshot}u] > 0.0;
  let w = kHeadWeight;
  let add = 0.05 * puncture;
  let cH = kCritHead0 + add;
  let cB = kCritBody0 + add;
  var headTier = critDamage - 1.0;
  var guardHeadTier = guardCritDamage - 1.0;
  if (doubled) { headTier = 2.0 * critDamage - 1.0; guardHeadTier = 2.0 * guardCritDamage - 1.0; }
  let bodyTier = critDamage - 1.0;
  let avgH = critTiers(cH, kTier, headTier);
  let avgB = critTiers(cB, kTier, bodyTier);
  let guardH = critTiers(kCritHead0, kTier, guardHeadTier);
  let guardB = critTiers(kCritBody0, kTier, guardCritDamage - 1.0);
  var onH = 1.0 + headTier;
  if (min(1.0, cH) > 0.0) { onH = (avgH - (1.0 - min(1.0, cH))) / min(1.0, cH); }
  var onB = 1.0 + bodyTier;
  if (min(1.0, cB) > 0.0) { onB = (avgB - (1.0 - min(1.0, cB))) / min(1.0, cB); }
  let guardCrit = w * guardH + (1.0 - w) * guardB;
  let averageCrit = w * avgH + (1.0 - w) * avgB;
  let critOnCrit = w * onH + (1.0 - w) * onB;
  let viral = viralMul(max(params[${P.viralFloor}u], stacksAt(rateAt(${T.viral}u, chance, pCrit) + extraProc[${T.viral}u], 6.0 * d, 10.0, at, inf)));
  // Magnetic amplifies damage to shields and Overguard (JS layerDps).
  let magnetic = viralMul(stacksAt(rateAt(${T.magnetic}u, chance, pCrit) + extraProc[${T.magnetic}u], 6.0 * d, 10.0, at, inf));
  let corrosive = max(params[${P.corrosiveFloor}u], stacksAt(rateAt(${T.corrosive}u, chance, pCrit) + extraProc[${T.corrosive}u], 8.0 * d, params[${P.corrosiveCap}u], at, inf));
  var ramp = 0.5;
  if (!inf) {
    ramp = select(0.0, 0.15, at >= 0.5 * d) + select(0.0, 0.15, at >= 1.0 * d) + select(0.0, 0.1, at >= 1.5 * d) + select(0.0, 0.1, at >= 2.0 * d);
  }
  let heat = ramp * (1.0 - exp(-stacksAt(rateAt(${T.heat}u, chance, pCrit) + extraProc[${T.heat}u], 6.0 * d, 1e30, at, inf)));
  let armored = params[${P.armored}u] > 0.0;
  var dr = 0.0;
  if (armored) { dr = armorDr(params[${P.armor}u] * corrMul(corrosive) * (1.0 - heat)); }

  var health = 0.0;
  var shield = 0.0;
  var overguard = 0.0;
  var bypass = 0.0;
  ${repeat('t', Array.from({ length: NT }, (_, t) => t), `if (dmg[t] > 0.0 || f32(t) == params[${P.extraHitType}u]) {
    var landed = dmg[t];
    if (f32(t) == params[${P.extraHitType}u]) { landed += kExtraHit; }
    landed *= kZoneMul;
    var minimum = 0.0;
    if (armored) { minimum = 1.0; }
    let toHealth = max(landed * (1.0 + params[${P.healthMod}u + t]) * (1.0 - dr) * viral, minimum);
    health += toHealth;
    let bypasses = t == ${T.toxin}u && params[${P.toxinBypass}u] > 0.0;
    if (params[${P.shield}u] > 0.0 && !bypasses) { shield += landed * (1.0 + params[${P.healthMod}u + t]) * params[${P.shieldTakes}u + t] * magnetic; }
    if (bypasses) { bypass += toHealth; }
    overguard += landed * (1.0 + params[${P.overguardMod}u + t]) * params[${P.overguardMultiplier}u] * magnetic;
  }`)}
  let perShot = averageCrit * kMultishot * kFaction;

  var dotDps = 0.0;
${group ? `  kSpread = vec3<f32>(0.0);
` : ''}  // Mid-fight the ticks carry their own beam ramp (seededBeam); settled they take the magazine's mean.
  var dotBeam = beam;
  if (kSteady && !inf) { dotBeam = 1.0; }
  var dotShield = 0.0;
  var dotTypes = array<u32, 6>(${DOT.map(([t]) => `${t}u`).join(', ')});
  var dotC = array<f32, 6>(${DOT.map(([, c]) => c.toFixed(2)).join(', ')});
  var dotTicks = array<f32, 6>(${DOT.map(([, , n]) => n.toFixed(1)).join(', ')});
  var dotDelay = array<f32, 6>(${DOT.map(([, , , delay]) => delay.toFixed(2)).join(', ')});
  var dotLength = array<f32, 6>(${DOT.map(([, , , , length]) => length.toFixed(2)).join(', ')});
  // The share of a type's ticks that land mid-fight, with the beam ramp of the fire that seeded them (JS
  // seededBeam). It depends on the type's timing alone, and the types share ${DOT_TIMINGS.length} timings.
  var landedShares: array<f32, ${DOT_TIMINGS.length}>;
  var timingDelay = array<f32, ${DOT_TIMINGS.length}>(${DOT_TIMINGS.map(([, , , delay]) => delay.toFixed(2)).join(', ')});
  var timingWindow = array<f32, ${DOT_TIMINGS.length}>(${DOT_TIMINGS.map(([, , ticks, , length]) => (ticks ? length : 0).toFixed(2)).join(', ')});
  for (var w2 = 0u; w2 < ${DOT_TIMINGS.length}u; w2++) {
    landedShares[w2] = 1.0;
    if (!kSteady || inf) { continue; }
    // A proc ticks once a second whatever its duration: the window is its ticks (JS layerDps, #352).
    var ticking = timingWindow[w2];
    if (ticking == 0.0) { ticking = max(1.0, floor(6.0 * d + 1e-6)); }
    let seeded = at - timingDelay[w2];
    landedShares[w2] = within(seeded, ticking, false, kHalf) / ticking * seededBeam(seeded, ticking);
  }
  var dotTiming = array<u32, 6>(${DOT.map((row) => `${DOT_TIMINGS.findIndex((timing) => sameTiming(row, timing))}u`).join(', ')});
  ${repeat('e', DOT.map((_, e) => e), `
    let t = dotTypes[e];
    let share = dmg[t] / kTotal;
    let forcedCrit = kMultishot * kPulls * S[${CH['forcedCrit:impact']}u + t] * pCrit;
    let forcedPlain = kMultishot * kPulls * S[${CH['forced:impact']}u + t];
    if (!(!(share > 0.0) && forcedCrit + forcedPlain + extraProc[t] <= 0.0)) {
    let natural = chance * share * kMultishot * kPulls + extraProc[t];
    let weighted = (natural + forcedPlain) * averageCrit + forcedCrit * critOnCrit;
    var elemental = 0.0;
    if (t >= ${T.heat}u && t <= ${T.toxin}u) { elemental = S[4u + t]; }
    var typeBonus = 1.0;
    if (t == ${T.toxin}u) { typeBonus = 1.0 + params[${P.toxinStatusBonus}u]; }
    let scale = dotC[e] * (1.0 + elemental) * (1.0 + S[${CH.statusDamage}u]) * typeBonus * kFaction;
    let merged = t == ${T.heat}u || t == ${T.gas}u;
    var plusOne = 1.0;
    if (merged || t == ${T.blast}u) { plusOne = 0.0; }
    let rawTick = (kSeed * kFaction + plusOne) * scale;
    var hm = params[${P.healthMod}u + t];
    var tdr = dr;
    if (t == ${T.slash}u) { hm = 0.0; tdr = 0.0; }
    var span = dotLength[e] * d;
    if (t == ${T.blast}u) { span = dotLength[e]; }
    var ticks = dotTicks[e];
    if (ticks == 0.0) { ticks = max(1.0, floor(6.0 * d + 1e-6)); }
    var landedShare = landedShares[dotTiming[e]];
    let procs = natural + forcedPlain + forcedCrit;
    if (t == ${T.heat}u && kSteady && !inf) {
      // A refreshing Heat chain ticks every stack it has once 1 s old (JS layerDps).
      let windowed = procs * within(at, span, false, 0.0);
      var heatStacks = 0.0;
      if (at >= dotDelay[e]) { heatStacks = windowed + (1.0 - exp(-windowed)) * (procs * within(at, at, false, 0.0) - windowed); }
      landedShare = 0.0;
      if (procs > 0.0) { landedShare = heatStacks / (procs * ticks) * seededBeam(at, span); }
    }
    let stacked = (natural + forcedPlain + forcedCrit) * 6.0 * d;
    var kept = 1.0;
    if (t == ${T.gas}u && stacked > ${GAS_CAP.toFixed(1)}) { kept = ${GAS_CAP.toFixed(1)} / stacked; }
    var mergedOne = 0.0;
    if (merged) { mergedOne = (1.0 - exp(-stacked)) * scale; }
    // The extra hit's guaranteed proc is seeded by that hit (JS layerDps).
    var seeded = weighted * rawTick;
    if (f32(t) == params[${P.extraHitType}u]) { seeded += kMultishot * kPulls * averageCrit * (kExtraHit - kSeed) * kFaction * scale; }
    let landed = (seeded * ticks * kept + mergedOne) * kZoneMul * (1.0 + hm) * landedShare;
    dotDps += landed * (1.0 - tdr) * viral * dotBeam;
${group ? `    if (t == ${T.electricity}u || t == ${T.gas}u) { kSpread.x += landed * (1.0 - tdr) * viral * dotBeam; }
    // A burst deals 300% where the proc deals 30%, with the beam ramp of the hit (JS layerDps).
    if (t == ${T.blast}u) {
      kSpread.y = 10.0 * seeded * kZoneMul * (1.0 + hm) * (1.0 - tdr) * viral * beam / kPulls;
      kSpread.z = procs / kPulls;
    }
` : ''}    var tickType = t;
    if (t == ${T.slash}u) { tickType = ${T.true}u; }
    if (params[${P.shield}u] > 0.0 && !(t == ${T.toxin}u && params[${P.toxinBypass}u] > 0.0)) { dotShield += landed * dotBeam * magnetic * params[${P.shieldTakes}u + tickType]; }
  }`)}

  let fired = perShot * kPulls * firing * beam;
  let healthDps = health * fired + dotDps;
  let shieldDps = shield * fired + dotShield;
  let overguardDps = overguard * guardCrit * kMultishot * kFaction * kPulls * firing * beam;
  return vec4<f32>(overguardDps, shieldDps, healthDps, bypass * fired);
}

// Spends seconds at the rates (overguard, shield, health, bypass) on kPools in order (JS
// spendLayers): the kill's seconds into it, or -1 with kPools reduced.
fn spendLayers(seconds: f32, r: vec4<f32>) -> f32 {
  var used = 0.0;
  for (var layer = 0u; layer < 3u; layer++) {
    if (!(kPools[layer] > 0.0)) { continue; }
    var need = 1e30;
    if (r[layer] > 0.0) { need = kPools[layer] / r[layer]; }
    let left = min(need, seconds - used);
    if (layer == 1u && r.w > 0.0) {
      if (kPools.z / r.w <= left) { return used + kPools.z / r.w; }
      kPools.z -= left * r.w;
    }
    if (!(r[layer] > 0.0 && need <= seconds - used)) {
      if (r[layer] > 0.0) { kPools[layer] -= left * r[layer]; }
      return -1.0;
    }
    kPools[layer] = 0.0;
    used += need;
  }
  return used;
}

// The best score over the orders of the distinct elements in mask that pair up differently (JS pairings), for each
// physical type a Tau mod may pair with (JS tauPairs; tauPair = ${NO_TAU_PAIR}: none).
fn bestScore(mask: u32) -> f32 {
  // The amplify set's bonus once its pieces are all there (the JS sums).
  let threshold = params[${P.setThreshold}u];
  if (threshold > 0.0 && A[${CH.setAmplify}u] > threshold - 0.5) {
    for (var c = 0u; c < NC; c++) { A[c] += params[${SET_VECTOR}u + c]; B[c] += params[${SET_VECTOR}u + NC + c]; }
  }
  var count = 0u;
  for (var e = 0u; e < 4u; e++) { if ((mask & (1u << e)) != 0u) { count++; } }
  var items: array<u32, 4>;
  var n = 0u;
  for (var e = 0u; e < 4u; e++) { if ((mask & (1u << e)) != 0u) { items[n] = e; n++; } }
  var pairs = 0u;
  if (A[${4 + T.tau}u] + B[${4 + T.tau}u] > 0.0) {
    var mods = 0u;
    var riven = 0u;
    for (var q = 0u; q < 3u; q++) {
      if (A[${CH['tauLead:impact']}u + q] + B[${CH['tauLead:impact']}u + q] > 0.0) { mods |= 1u << q; }
      if (A[${CH['tauLeadRiven:impact']}u + q] + B[${CH['tauLeadRiven:impact']}u + q] > 0.0) { riven |= 1u << q; }
    }
    let slot = params[${P.tauRivenSlot}u];
    pairs = mods;
    if (riven != 0u && (slot == 0.0 || mods == 0u)) { pairs = riven; } else if (slot > 0.0) { pairs = mods | riven; }
  }
  if (pairs == 0u) { pairs = 1u << ${NO_TAU_PAIR}u; }
  // One scoreOrder call site: the compiler copies a function per call site.
  let orders = PERM_COUNT[count];
  var best = 0.0;
  for (var q = 0u; q < 4u; q++) {
    if ((pairs & (1u << q)) == 0u) { continue; }
    tauPair = q;
    for (var p = 0u; p < orders; p++) {
      var order: array<u32, 4>;
      for (var j = 0u; j < count; j++) { order[j] = items[PERMS[(PERM_START[count] + p) * 4u + j]]; }
      kBest = best;
      best = max(best, scoreOrder(order, count));
    }
  }
  return best;
}

`;
}

/** Mod slots a search fills at most. */
const MAX_SLOTS = 8;

/** WGSL for the combination search, the same for every model: a compile takes tens of seconds on some drivers. */
export function shaderSource(unroll = true, single = false, group = false) {
  return scoringWgsl(unroll, single, group) + /* wgsl */ `
struct Batch { top: u32, base: u32, count: u32, threshold: f32, slots: u32 }
struct Hit { score: f32, rank: u32 }
@group(0) @binding(2) var<storage, read> clash: array<u32>;
@group(0) @binding(3) var<storage, read> choose: array<u32>;
@group(0) @binding(4) var<uniform> batch: Batch;
@group(0) @binding(5) var<storage, read_write> counter: atomic<u32>;
@group(0) @binding(6) var<storage, read_write> hits: array<Hit>;
@group(0) @binding(7) var<storage, read> twinOf: array<i32>;

fn binom(n: u32, r: u32) -> u32 { return choose[n * 9u + r]; }

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) groups: vec3<u32>) {
  let idx = gid.x + gid.y * groups.x * 256u;
  if (idx >= batch.count) { return; }
  // Unrank (colex): the top element is fixed per batch, the other K-1 come from [0, top).
  let K = batch.slots;
  var combo: array<u32, ${MAX_SLOTS}>;
  combo[K - 1u] = batch.top;
  var r = batch.base + idx;
  var c = batch.top;
  for (var i = K - 1u; i >= 1u; i--) {
    c -= 1u;
    while (binom(c, i) > r) { c -= 1u; }
    r -= binom(c, i);
    combo[i - 1u] = c;
  }
  var drain = 0.0;
  var lo = 0u;
  var hi = 0u;
  for (var i = 0u; i < K; i++) {
    let m = combo[i];
    if (m < 32u) {
      if ((lo & clash[2u * m]) != 0u || (hi & clash[2u * m + 1u]) != 0u) { return; }
      lo |= 1u << m;
    } else {
      if ((lo & clash[2u * m]) != 0u || (hi & clash[2u * m + 1u]) != 0u) { return; }
      hi |= 1u << (m - 32u);
    }
    drain += vectors[m * STRIDE + 2u * NC];
  }
  if (drain > params[${P.capacityHalf}u]) { return; }
  // A drawback twin (Heavy Caliber) only next to its clean mod (Serration).
  for (var i = 0u; i < K; i++) {
    let need = twinOf[combo[i]];
    if (need < 0) { continue; }
    let bit = u32(need);
    if (bit < 32u && (lo & (1u << bit)) == 0u) { return; }
    if (bit >= 32u && (hi & (1u << (bit - 32u))) == 0u) { return; }
  }
  for (var c2 = 0u; c2 < NC; c2++) { A[c2] = params[${P.size}u + c2]; B[c2] = params[${P.size}u + NC + c2]; }
  var mask = u32(params[${P.fixedElementMask}u]);
  for (var i = 0u; i < K; i++) {
    let at = combo[i] * STRIDE;
    // Dense on purpose: summing only the non-zero channels (A[channel] at a data-dependent index)
    // measured 1.7x slower on an RTX 3050 Ti.
    for (var c2 = 0u; c2 < NC; c2++) { A[c2] += vectors[at + c2]; B[c2] += vectors[at + NC + c2]; }
    let element = vectors[at + 2u * NC + 1u];
    if (element >= 0.0) { mask |= 1u << u32(element); }
  }
  kReloads = 0u;
  for (var j = 0u; j < ${RELOAD_SLOTS}u; j++) {
    let item = reloadSlotOn(j);
    if (item == -1) { kReloads |= 1u << j; }
    for (var i = 0u; i < K; i++) { if (item >= 0 && combo[i] == u32(item)) { kReloads |= 1u << j; } }
  }
  kBound = batch.threshold;
  let best = bestScore(mask);
  if (best > batch.threshold) {
    let slot = atomicAdd(&counter, 1u);
    if (slot < arrayLength(&hits)) { hits[slot] = Hit(best, batch.base + idx); }
  }
}
`;
}

/**
 * WGSL for the riven picker: thread (riven r, slot i) scores the build without its mod i plus the
 * riven's four stat vectors (candidates slots + ... in the model; an empty one for a stat it lacks).
 */
export function rivenShaderSource(unroll = true, single = false, group = false) {
  return scoringWgsl(unroll, single, group) + /* wgsl */ `
struct RivenBatch { base: u32, count: u32, slots: u32, pad: u32 }
@group(0) @binding(2) var<storage, read> rivens: array<u32>;
@group(0) @binding(3) var<uniform> rivenBatch: RivenBatch;
@group(0) @binding(4) var<storage, read_write> scores: array<f32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) groups: vec3<u32>) {
  let idx = gid.x + gid.y * groups.x * 256u;
  if (idx >= rivenBatch.count) { return; }
  let job = rivenBatch.base + idx;
  let riven = job / rivenBatch.slots;
  let replaced = job % rivenBatch.slots;
  for (var c2 = 0u; c2 < NC; c2++) { A[c2] = params[${P.size}u + c2]; B[c2] = params[${P.size}u + NC + c2]; }
  var mask = u32(params[${P.fixedElementMask}u]);
  kReloads = 0u;
  for (var k = 0u; k < rivenBatch.slots + 4u; k++) {
    var m = k;
    if (k == replaced) { continue; }
    if (k >= rivenBatch.slots) { m = rivens[riven * 4u + (k - rivenBatch.slots)]; }
    let at = m * STRIDE;
    for (var c2 = 0u; c2 < NC; c2++) { A[c2] += vectors[at + c2]; B[c2] += vectors[at + NC + c2]; }
    let element = vectors[at + 2u * NC + 1u];
    if (element >= 0.0) { mask |= 1u << u32(element); }
    for (var j = 0u; j < ${RELOAD_SLOTS}u; j++) { if (reloadSlotOn(j) == i32(m)) { kReloads |= 1u << j; } }
  }
  for (var j = 0u; j < ${RELOAD_SLOTS}u; j++) { if (reloadSlotOn(j) == -1) { kReloads |= 1u << j; } }
  kBound = -1.0;
  scores[idx] = bestScore(mask);
}
`;
}

/** Colex unrank of the K-1 lower elements of a batch combination (mirror of the shader). */
function unrank(top, rank, k) {
  const combo = new Array(k);
  combo[k - 1] = top;
  let r = rank;
  let c = top;
  for (let i = k - 1; i >= 1; i--) {
    c -= 1;
    while (binomial(c, i) > r) c -= 1;
    r -= binomial(c, i);
    combo[i - 1] = c;
  }
  return combo;
}

/**
 * The GPU to use, or null. A software fallback adapter (SwiftShader) is refused unless asked for:
 * it runs on the CPU and is slower than the server's own brute force.
 */
const isFallback = (adapter) => Boolean(adapter.isFallbackAdapter || adapter.info?.isFallbackAdapter);

export async function gpuAdapter(allowFallback = false) {
  if (typeof navigator === 'undefined' || !navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null);
  if (!adapter || (!allowFallback && isFallback(adapter))) return null;
  return adapter;
}

/** A short name for an adapter, for the settings and the result notes. Brave's Shields blank it out. */
export const adapterName = (adapter) => [adapter?.info?.vendor, adapter?.info?.architecture, adapter?.info?.description]
  .filter(Boolean).join(' ') || 'a hardware GPU (the browser hides its name)';

/**
 * Runs the pre-filter on the GPU. Resolves to the best `model.keep` combinations (candidate
 * indices) and a check of the shader against `proxyScore` on the winners.
 */
// A device and its compiled shader are kept between searches with the same shader source: compiling
// and waking the GPU otherwise cost a good part of a short search. One per source (the brute force's and the riven
// picker's): each search keeps its own device, so one never ends the other (#457).
const pipelines = new Map();

export function devicePipeline(adapter, code) {
  let made = pipelines.get(code);
  if (!made) {
    const forget = () => { if (pipelines.get(code) === made) pipelines.delete(code); };
    made = compilePipeline(adapter, code, forget);
    pipelines.set(code, made);
    made.catch(forget);
  }
  return made;
}

async function compilePipeline(adapter, code, onLost) {
  const device = await adapter.requestDevice({
    requiredLimits: { maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize },
  });
  device.lost.then(onLost);
  const module = device.createShaderModule({ code });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter((message) => message.type === 'error');
  if (errors.length) {
    device.destroy();
    throw new Error(`WebGPU shader: ${errors.map((message) => `${message.lineNum}: ${message.message}`).join('; ')}`);
  }
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } });
  return { device, pipeline };
}

export async function gpuSearch(model, { onProgress, signal, allowFallback = false } = {}) {
  const adapter = await gpuAdapter(allowFallback);
  if (!adapter) throw new Error('WebGPU: no hardware GPU adapter in this browser');
  // Every slot is fixed: one build, nothing to dispatch. The exact pass scores it.
  if (model.slots === 0) return { winners: [{ score: proxyScore(model, []), combo: [] }], drift: 0, adapter: adapterName(adapter), timing: { dispatches: 0, waitMs: 0, setupMs: 0 } };
  const setupStarted = performance.now();
  const { device, pipeline } = await devicePipeline(adapter, shaderSource(!isFallback(adapter), model.params[P.single] > 0, model.params[P.group] > 0));
  const setupMs = performance.now() - setupStarted;
  const buffers = [];
  try {
    const n = model.candidates.length;
    const k = model.slots;
    const keep = model.keep;
    const capacity = Math.max(4 * keep, 1 << 16);
    const track = (buffer) => { buffers.push(buffer); return buffer; };
    const storage = (data, usage = GPUBufferUsage.STORAGE) => {
      const buffer = track(device.createBuffer({ size: Math.max(16, data.byteLength), usage: usage | GPUBufferUsage.COPY_DST }));
      device.queue.writeBuffer(buffer, 0, data);
      return buffer;
    };
    const choose = new Uint32Array(65 * 9);
    for (let a = 0; a <= 64; a++) for (let b = 0; b <= 8; b++) choose[a * 9 + b] = Math.min(binomial(a, b), 0xffffffff);
    const params = storage(new Float32Array(model.params));
    const vectors = storage(new Float32Array(model.vectors));
    const clash = storage(new Uint32Array(model.clash));
    const chooseBuffer = storage(choose);
    const requiresBuffer = storage(new Int32Array(model.requires ?? new Array(n).fill(-1)));
    const uniform = track(device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
    const counter = track(device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }));
    const hits = track(device.createBuffer({ size: capacity * 8, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC }));
    const readCounter = track(device.createBuffer({ size: 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
    const readHits = track(device.createBuffer({ size: capacity * 8, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [params, vectors, clash, chooseBuffer, uniform, counter, hits, requiresBuffer].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });

    const top = new TopList(keep, model.candidates);
    const total = binomial(n, k);
    let done = 0;
    const timing = { dispatches: 0, waitMs: 0, setupMs };
    // Batches: one top element at a time (its lower elements count C(top, k-1), always < 2^32),
    // split into dispatches of 4M threads: short enough for the driver watchdog on a slow GPU.
    const perDispatch = 1 << 22;
    const run = async (topIndex, base, count, threshold) => {
      device.queue.writeBuffer(uniform, 0, new Uint32Array([topIndex, base, count, 0]));
      device.queue.writeBuffer(uniform, 12, new Float32Array([threshold]));
      device.queue.writeBuffer(uniform, 16, new Uint32Array([k]));
      device.queue.writeBuffer(counter, 0, new Uint32Array([0]));
      const groups = Math.ceil(count / 256);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.min(groups, 65535), Math.ceil(groups / 65535));
      pass.end();
      encoder.copyBufferToBuffer(counter, 0, readCounter, 0, 4);
      encoder.copyBufferToBuffer(hits, 0, readHits, 0, capacity * 8);
      device.queue.submit([encoder.finish()]);
      const waited = performance.now();
      await readCounter.mapAsync(GPUMapMode.READ);
      timing.waitMs += performance.now() - waited;
      timing.dispatches++;
      const found = new Uint32Array(readCounter.getMappedRange().slice(0))[0];
      readCounter.unmap();
      await readHits.mapAsync(GPUMapMode.READ, 0, Math.min(found, capacity) * 8 || 8);
      const raw = readHits.getMappedRange(0, Math.min(found, capacity) * 8 || 8).slice(0);
      readHits.unmap();
      const scores = new Float32Array(raw);
      const ranks = new Uint32Array(raw);
      const entries = [];
      for (let i = 0; i < Math.min(found, capacity); i++) entries.push([scores[2 * i], ranks[2 * i + 1]]);
      return { found, entries };
    };
    for (let topIndex = k - 1; topIndex < n; topIndex++) {
      const count = binomial(topIndex, k - 1);
      for (let base = 0; base < count; base += perDispatch) {
        signal?.throwIfAborted();
        const size = Math.min(perDispatch, count - base);
        let threshold = justBelow(top.threshold);
        let result = await run(topIndex, base, size, threshold);
        // More hits than the buffer holds: the K-th best of the ones we got is a safe higher bar
        // (it cannot exceed the true K-th best), so rerun with it until everything fits.
        while (result.found > capacity) {
          threshold = raisedThreshold(threshold, result.entries.map(([score]) => score), keep);
          result = await run(topIndex, base, size, threshold);
        }
        for (const [score, rank] of result.entries) top.add(score, unrank(topIndex, rank, k));
        done += size;
        onProgress?.(done, total);
      }
    }
    const winners = top.result();
    // The shader and proxyScore must agree; a drift between the two copies shows up here.
    const drift = winners.slice(0, 50).reduce((worst, { score, combo }) => {
      const expected = proxyScore(model, combo);
      return Math.max(worst, Math.abs(score - expected) / Math.max(1e-12, expected));
    }, 0);
    return { winners, drift, adapter: adapterName(adapter), timing };
  } finally {
    for (const buffer of buffers) buffer.destroy();
  }
}

/** How many rivens gpuRivenSearch checks the shader on, spread over all of them. */
const DRIFT_SAMPLE = 400;

/**
 * How far the shader is from proxyScore, as a share of the score: the gap 95% of a sample of the
 * rivens stay within. The score has steps (a fire-rate cycle that ends exactly with the fight counts
 * or not), and single precision can land on the other side of one: 1-2% of the rivens on Soma Prime and
 * Hek, up to 0.7% apart. Every stat is on more than 5% of the rivens, so an error in one still shows.
 */
export function rivenDrift(model, { bestScore, bestSlot }) {
  const rivens = bestScore.length;
  const sample = Math.min(rivens, DRIFT_SAMPLE);
  const gaps = Array.from({ length: sample }, (_, k) => {
    const riven = Math.floor((k * rivens) / sample);
    const kept = Array.from({ length: model.slots }, (_unused, slot) => slot).filter((slot) => slot !== bestSlot[riven]);
    const expected = proxyScore({ ...model, requires: undefined }, [...kept, ...model.rivenIndex.slice(riven * 4, riven * 4 + 4)]);
    return Math.abs(bestScore[riven] - expected) / Math.max(1e-12, expected);
  });
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(0.95 * (sample - 1))];
}

/** The riven at a position of the model, read back from its vectors' names ("+viral +2 -1", "-zoom +3 -1", "none"). */
export function rivenAt(model, riven) {
  const names = model.rivenIndex.slice(riven * 4, riven * 4 + 4).map((index) => model.candidates[index].split(' ')[0]);
  const malus = names.find((name) => name.startsWith('-'))?.slice(1);
  return { stats: names.filter((name) => name.startsWith('+')).map((name) => name.slice(1)), ...(malus ? { malus } : {}) };
}

/**
 * The riven picker on the GPU: every riven against every replaceable mod (thread = riven x slot),
 * scored with the reduced model. Returns, per riven, its best score and the slot it replaces.
 */
export async function gpuRivenSearch(model, { onProgress, signal, allowFallback = false } = {}) {
  const adapter = await gpuAdapter(allowFallback);
  if (!adapter) throw new Error('WebGPU: no hardware GPU adapter in this browser');
  const started = performance.now();
  const { device, pipeline } = await devicePipeline(adapter, rivenShaderSource(!isFallback(adapter), model.params[P.single] > 0, model.params[P.group] > 0));
  const buffers = [];
  try {
    const slots = model.slots;
    const rivens = model.rivenIndex.length / 4;
    const total = rivens * slots;
    const perDispatch = 1 << 22;
    const storage = (data) => {
      const buffer = device.createBuffer({ size: Math.max(16, data.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(buffer, 0, data);
      buffers.push(buffer);
      return buffer;
    };
    const params = storage(new Float32Array(model.params));
    const vectors = storage(new Float32Array(model.vectors));
    const indices = storage(new Uint32Array(model.rivenIndex));
    const uniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const scores = device.createBuffer({ size: perDispatch * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const readback = device.createBuffer({ size: perDispatch * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    buffers.push(uniform, scores, readback);
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [params, vectors, indices, uniform, scores].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    const bestScore = new Float32Array(rivens).fill(-1);
    const bestSlot = new Uint8Array(rivens);
    for (let base = 0; base < total; base += perDispatch) {
      signal?.throwIfAborted();
      const count = Math.min(perDispatch, total - base);
      device.queue.writeBuffer(uniform, 0, new Uint32Array([base, count, slots, 0]));
      const groups = Math.ceil(count / 256);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.min(groups, 65535), Math.ceil(groups / 65535));
      pass.end();
      encoder.copyBufferToBuffer(scores, 0, readback, 0, count * 4);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ, 0, count * 4);
      const values = new Float32Array(readback.getMappedRange(0, count * 4).slice(0));
      readback.unmap();
      for (let k = 0; k < count; k++) {
        const job = base + k;
        const riven = Math.floor(job / slots);
        if (values[k] > bestScore[riven]) { bestScore[riven] = values[k]; bestSlot[riven] = job % slots; }
      }
      onProgress?.(Math.min(total, base + count), total);
    }
    // The shader and proxyScore must agree.
    const drift = rivenDrift(model, { bestScore, bestSlot });
    return { bestScore, bestSlot, drift, adapter: adapterName(adapter), elapsedMs: performance.now() - started };
  } finally {
    for (const buffer of buffers) buffer.destroy();
  }
}
