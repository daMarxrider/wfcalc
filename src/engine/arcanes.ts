/**
 * Arcane rules the card text alone does not give the engine (all from wiki.warframe.com).
 *
 *   - Rank values: arcanes do not all scale linearly with rank. Merciless gets its +30% Reload
 *     Speed only at max rank, Doughty goes 0.5x..1.0x. Every parsed effect is read off the text
 *     of the equipped rank instead of being scaled from max rank.
 *   - Weapon scope: Warframe arcanes that buff one weapon class (Arcane Fury: melee only).
 *   - Curated effects: arcanes whose text the parser cannot map, written out per rank. Some use
 *     targets that build.ts turns into a mechanic of their own (Doughty, Duplicate, Plated Round,
 *     Fortifier, Empowered, Enervate).
 */
import type { ArcaneData, DamageType, Effect, Snapshot, WeaponData } from '../types.ts';
import type { Build, ResolvedBuild } from './build.ts';
import { normalizeName } from '../data.ts';
import { lookup } from '../lookup.ts';
import { isPositive } from '../numbers.ts';

/** Operator energy at or below this counts as depleted (wiki: Eternal Onslaught). */
const ENERGY_DEPLETED_AT = 25;
const ENERGY_DEPLETED_SECONDS = 8;

/**
 * Share of an amp's shots that get Eternal Onslaught (wiki: crit chance for 8 s after energy drops to
 * 25, kept up while it stays below). Nonstop fire drains the pool over `fire` seconds; the last
 * 25 / pool of them are below 25. The buff then holds through the recharge delay and the refill back
 * over 25, and runs out 8 s after that: whatever of those 8 s the rest of the refill does not use
 * carries into the next magazine. Only shots count (crit is per shot), so the share is
 * (fire below 25 + carry) / fire, at most 1. 1 for a weapon without an energy pool.
 * `ammoCost` is the energy per shot as a share of the base (Ammo Efficiency: Eternal Logistics, Void
 * Fuel): the pool drains that much slower, so `fire` stretches by 1 / ammoCost; at 0 (infinite ammo)
 * the pool never drains and the buff never starts.
 * shortcut: the first magazine (full energy, no buff yet) and fire rate / regeneration arcanes are ignored.
 */
export function energyDepletedUptime(stats: { energyPool?: number; magazineSize?: number; fireRate?: number; reloadTime?: number; reloadDelay?: number }, ammoCost = 1): number {
  const pool = stats.energyPool ?? 0;
  const magazine = stats.magazineSize ?? NaN;
  const fireRate = stats.fireRate ?? NaN;
  if (pool <= ENERGY_DEPLETED_AT || !isPositive(magazine) || !isPositive(fireRate)) return 1;
  const refill = Math.max(0, (stats.reloadTime ?? 0) - (stats.reloadDelay ?? 0));
  return depletedShotShare(magazine / ammoCost / fireRate, refill * (1 - ENERGY_DEPLETED_AT / pool), ENERGY_DEPLETED_AT / pool);
}

/** energyDepletedUptime's share: `fire` seconds of shots, `below` of them under the threshold, `refillAbove` seconds of refill past it. */
function depletedShotShare(fire: number, refillAbove: number, below: number): number {
  if (!Number.isFinite(fire)) return 0;
  const carry = Math.max(0, ENERGY_DEPLETED_SECONDS - refillAbove);
  return Math.min(1, below + carry / fire);
}

/** A weapon whose magazine outlasts any fight (Arquebex: 1,000,000 rounds) never reloads, so reload triggers never fire. */
const NEVER_RELOADS_AFTER = 3600;

/** A reload buff's seconds ("... for 9s"); Infinity when the text gives none (up until the next reload). */
export function reloadBuffSeconds(raw: string): number {
  return Number(/for (\d+(?:\.\d+)?)\s*s\b/i.exec(raw)?.[1] ?? Infinity);
}

/**
 * Share of a firing cycle a reload-triggered buff is up ("On Reload From Empty: +220% Damage for
 * 16.5s", "On Reload: ... for 9s", reloadBuffSeconds): the buff starts when the reload finishes and runs `seconds`,
 * the next empty magazine refreshes it. A buff text without a duration lasts until the next reload.
 * 0 for a weapon that never reloads in a fight, whatever the stack mode says: it cannot happen.
 * This is the long-fight share; a fight starts on a full magazine with no buff (reloadUptimeIn).
 * shortcut: mods that change the magazine, fire rate or reload speed are ignored, like energyDepletedUptime.
 */
export function reloadConditionUptime(stats: { magazineSize?: number; fireRate?: number; reloadTime?: number }, seconds: number): number {
  const fire = (stats.magazineSize ?? 0) / Math.max(0.01, stats.fireRate ?? 0);
  if (!Number.isFinite(fire) || fire > NEVER_RELOADS_AFTER || !isPositive(stats.magazineSize ?? NaN)) return 0;
  const cycle = fire + Math.max(0, stats.reloadTime ?? 0);
  return Math.min(1, seconds / cycle);
}

/**
 * Share of the first `fight` seconds a reload buff lasting `seconds` is up, the fight starting on a
 * full magazine (#127): the first reload ends at `first` (that magazine fires without the buff),
 * each later one `cycle` seconds after the last, so nothing is up before `first`. Tends to
 * min(seconds, cycle) / cycle in a long fight. The GPU pre-filter mirrors it (gpu-search.js reloadShare).
 */
export function reloadUptimeIn(fight: number, first: number, cycle: number, seconds: number): number {
  if (!(fight > 0) || !(first > 0) || !Number.isFinite(first) || fight < first) return 0;
  const up = Math.min(seconds, cycle);
  const reloads = 1 + (cycle > 0 && Number.isFinite(cycle) ? Math.floor((fight - first) / cycle) : 0);
  const lastEnd = first + (reloads - 1) * cycle;
  return ((reloads - 1) * up + Math.min(fight - lastEnd, up)) / fight;
}

/** Warframe arcanes that buff one weapon class only. Absent: every weapon. */
const WEAPON_SCOPE: Record<string, { label: string; fits: (weapon: WeaponData) => boolean }> = {
  'Arcane Acceleration': { label: 'primary weapons except shotguns', fits: (w) => w.category === 'primary' && w.type !== 'Shotgun' },
  'Arcane Arachne': { label: 'primary and secondary weapons', fits: (w) => w.category === 'primary' || w.category === 'secondary' },
  'Arcane Awakening': { label: 'secondary weapons', fits: (w) => w.category === 'secondary' },
  'Arcane Blade Charger': { label: 'melee weapons', fits: (w) => w.category === 'melee' },
  'Arcane Fury': { label: 'melee weapons', fits: (w) => w.category === 'melee' },
  'Arcane Momentum': { label: 'sniper rifles', fits: (w) => w.type === 'Sniper' },
  'Arcane Pistoleer': { label: 'secondary weapons', fits: (w) => w.category === 'secondary' },
  'Arcane Precision': { label: 'secondary weapons', fits: (w) => w.category === 'secondary' },
  'Arcane Primary Charger': { label: 'primary weapons', fits: (w) => w.category === 'primary' },
  'Arcane Rage': { label: 'primary weapons', fits: (w) => w.category === 'primary' },
  'Arcane Rise': { label: 'primary weapons', fits: (w) => w.category === 'primary' },
  'Arcane Strike': { label: 'melee weapons', fits: (w) => w.category === 'melee' },
  'Arcane Tempo': { label: 'shotguns', fits: (w) => w.type === 'Shotgun' },
  'Arcane Velocity': { label: 'secondary weapons', fits: (w) => w.category === 'secondary' },
  // Companion weapons (category 'sentinel', Stena-Zix included).
  'Arcane Rapport': { label: 'companion weapons', fits: (w) => w.category === 'sentinel' },
};

/**
 * Dual-wielded sidearms. The data types only some of them "Dual Pistols" (Akstiletto Prime and
 * Twin Rogga come as "Pistol"), but every one is named Ak..., Twin ... or Dual ... (or Afuris).
 */
export const isDualPistols = (weapon: WeaponData): boolean => weapon.category === 'secondary'
  && (weapon.type === 'Dual Pistols' || /^(?:(?:Kuva|Prisma|Telos|Tenet|Dex) )?(?:Ak[a-z]|Twin |Dual |Afuris)/.test(weapon.name));

/** Akimbo Slip Shot also goes on the Dual Decurion arch-guns (wiki; Update 40.0.3). */
export const takesSlipShot = (weapon: WeaponData): boolean => isDualPistols(weapon) || /\bDual Decurion/.test(weapon.name);

/** Which weapons a Warframe arcane buffs, or null when it buffs this one. */
export function arcaneScopeMiss(name: string, weapon: WeaponData): string | null {
  const scope = lookup(WEAPON_SCOPE, name);
  return scope && !scope.fits(weapon) ? scope.label : null;
}

const pct = (value: number): string => `${String(Math.round(value * 10000) / 100)}%`;
const effect = (target: string, value: number, raw: string, extra: Partial<Effect> = {}): Effect => ({ target, op: 'add', value, raw, ...extra });

/** Effects at rank `r` (0..max) for arcanes the parser cannot read, per the wiki's rank tables. */
/** Elements a Residual Arcane's zone carries, for the Theorem arcanes (wiki: Residual Arcanes). */
export const RESIDUAL_ELEMENTS = ['heat', 'cold', 'electricity', 'toxin'] as const;
export type ResidualElement = typeof RESIDUAL_ELEMENTS[number];
/** The element each kitgun Residual Arcane's zone applies to the Theorem arcanes. */
export const RESIDUAL_ARCANE_ELEMENT: Record<string, ResidualElement> = {
  'Residual Boils': 'heat', 'Residual Malodor': 'cold', 'Residual Shock': 'electricity', 'Residual Viremia': 'toxin',
};
export interface ArcaneContext {
  heavyAttack: boolean;
  /** The Residual zone the player stands in (Theorem Demulcent); Toxin (Residual Viremia) when unset. */
  residualElement?: ResidualElement;
  /** Akimbo Slip Shot works on the weapon (takesSlipShot). */
  dualPistols?: boolean;
  /** Melee combo multiplier of the attack (Melee Scourge works below 6x); 1 when unset. */
  comboMultiplier?: number;
}

/** Why a gated CURATED arcane gives no effects on this attack, for a warning. */
const GATED_OFF: Record<string, string> = {
  'Melee Scourge': 'off at 6x combo or more (searches assume 12x when combo is unset; set 1-99 hits)',
  'Akimbo Slip Shot': 'off: it needs a pair of pistols',
  'Melee Animosity': 'off: it counts on heavy attacks only',
  'Melee Assimilation': 'off: it counts on heavy attacks only',
};

/** Arcanes without effects here that do something elsewhere: compressionOf, and the zone's element for the Theorem arcanes. */
const HANDLED_APART = new Set(['Primary Compression', ...Object.keys(RESIDUAL_ARCANE_ELEMENT)]);

/** The warning for an arcane that gives no effects here (#466): why it is off, or that the app knows none; null when it needs none. */
export function noEffectWarning(name: string): string | null {
  const gatedOff = lookup(GATED_OFF, name);
  if (gatedOff) return `${name} is ${gatedOff}`;
  return HANDLED_APART.has(name) ? null : `${name}: the app knows no effect of this arcane on the damage, so it changes nothing`;
}

const dexterity = (rank: number): Effect[] => [
  effect('baseDamage', 0.1 * (rank + 1), `On Melee Kill: +${pct(0.1 * (rank + 1))} Damage for 20s, up to 6x`, { condition: 'onMeleeKill', maxStacks: 6 }),
  ...(rank === 5 ? [effect('comboCount', 7.5, '+7.5s Combo Duration', { flat: true })] : []),
];

/** Damage vulnerability per Void Sling, by rank (wiki: Magus Accelerant, Magus Destruct). */
const SLING_VULNERABILITY = [0.12, 0.25, 0.37, 0.5, 0.6, 0.65];
/**
 * What each Void Sling at the target adds to the damage it takes of one type, from every source and for good. The slings add
 * up "with no limit": the cap here is only the stack picker's. One is counted unless the player gives a number.
 */
export const slingVulnerability = (element: DamageType, rank = SLING_VULNERABILITY.length - 1): Effect =>
  effect('vulnerability', SLING_VULNERABILITY[rank], `Per Void Sling at the target: +${pct(SLING_VULNERABILITY[rank])} ${element} damage taken (not Eidolons)`, { element, condition: 'voidSlings', maxStacks: 99 });

const CURATED: Record<string, (r: number, context: ArcaneContext) => Effect[]> = {
  'Arcane Awakening': (r) => [effect('baseDamage', 0.25 * (r + 1), `On Reload: +${pct(0.25 * (r + 1))} Damage to Pistols`, { condition: 'onReload' })],
  'Arcane Primary Charger': (r) => [effect('baseDamage', 0.5 * (r + 1), `On Melee Kill: +${pct(0.5 * (r + 1))} Primary Weapon Damage`, { condition: 'onMeleeKill' })],
  'Arcane Tempo': (r) => [effect('fireRate', 0.15 * (r + 1), `On Critical Hit: +${pct(0.15 * (r + 1))} Fire Rate to Shotguns`, { condition: 'on_critical_hit' })],
  'Arcane Velocity': (r) => [effect('fireRate', 0.2 * (r + 1), `On Critical Hit: +${pct(0.2 * (r + 1))} Fire Rate to Pistols`, { condition: 'on_critical_hit' })],
  // Value = chance per weak-point kill; damage.ts turns it into an uptime (ammo.ts). A proc does
  // not refresh a running buff (wiki).
  'Arcane Pistoleer': (r) => [effect('ammoBuff', 0.1 * (r + 1), `On Pistol Weak Point Kill: ${pct(0.1 * (r + 1))} chance for Infinite Ammo for 12s`, { condition: 'onWeakPointKill', ammoBuff: { seconds: 12, trigger: 'weakPointKill', refresh: false, efficiency: 1 } })],
  'Akimbo Slip Shot': (r, { dualPistols }) => (dualPistols
    ? [effect('ammoEfficiency', 0.15 + 0.1 * r, `While sliding or aim gliding: +${pct(0.15 + 0.1 * r)} Ammo Efficiency with Dual Pistols`, { condition: 'sliding' })]
    : []),
  'Arcane Hot Shot': (r) => [effect('critChance', 0.01 * (r + 1), `Ability Heat procs: +${pct(0.01 * (r + 1))} Critical Chance per stack, up to 50x`, { condition: 'onAbilityHeatProc', maxStacks: 50 })],
  // "Final" critical damage: added to the finished multiplier, after mods.
  'Arcane Crepuscular': (r) => [
    effect('critDamage', 0.5 * (r + 1), `While invisible: +${String(0.5 * (r + 1))}x Final Critical Damage`, { op: 'flat', condition: 'whileInvisible' }),
    effect('abilityStrength', 0.05 * (r + 1), `While invisible: +${pct(0.05 * (r + 1))} Ability Strength`, { condition: 'whileInvisible' }),
  ],
  'Cascadia Accuracy': (r) => [effect('weakPointCritChance', 0.5 * (r + 1), `On Roll: +${pct(0.5 * (r + 1))} Critical Chance on Weak Point Hits`, { condition: 'onRoll' })],
  'Melee Animosity': (r, { heavyAttack }) => (heavyAttack
    ? [effect('critChance', 0.07 * (r + 1), `Per melee hit: +${pct(0.07 * (r + 1))} Critical Chance on the next Heavy Attack, up to 10x`, { condition: 'onMeleeHit', maxStacks: 10 })]
    : []),
  'Melee Assimilation': (r, { heavyAttack }) => (heavyAttack
    ? [effect('baseDamage', 0.25 * (r + 1), `On Shield Break: +${pct(0.25 * (r + 1))} Melee Damage on Heavy Attack`, { condition: 'onShieldBreak' })]
    : []),
  // A multiplier of its own ("x2.5"), against fully frozen targets (10 Cold stacks).
  'Melee Careen': (r) => [effect('damageMultiplier', 0.25 * (r + 1), `x${String(1 + 0.25 * (r + 1))} Melee Damage against Frozen enemies`, { op: 'mult', condition: 'enemyFrozen' })],
  'Melee Doughty': (r) => [effect('doughty', 0.5 + 0.1 * r, `+${String(0.5 + 0.1 * r)}x Critical Damage per 10% Puncture status chance`)],
  'Melee Duplicate': (r) => [effect('duplicateChance', 0.25 + 0.15 * r, `On Base Critical Hits: ${pct(0.25 + 0.15 * r)} chance to strike a second time`)],
  // Stacks = whole 200s of current Shields; the cap is 420% at every rank.
  'Melee Retaliation': (r) => [effect('baseDamage', 0.05 * (r + 1), `+${pct(0.05 * (r + 1))} Melee Damage per 200 Shields, up to 420%`, { condition: 'per200Shields', maxStacks: 420 / (5 * (r + 1)) })],
  // Stacks = armour points past 1,000; the bonus stops at 1,500 armour at every rank.
  'Primary Bulwark': (r) => [effect('baseDamage', 0.005 + 0.001 * r, `+${pct(0.005 + 0.001 * r)} damage per armour point past 1,000, up to 500 points`, { condition: 'armorOver1000', maxStacks: 500 })],
  'Primary Crux': (r) => [
    effect('statusChance', 0.05 * (r + 1), `On Weak Point Hit: +${pct(0.05 * (r + 1))} Status Chance, up to 10x`, { condition: 'onWeakPointHit', maxStacks: 10 }),
    effect('ammoEfficiency', 0.01 * (r + 1), `On Weak Point Hit: +${pct(0.01 * (r + 1))} Ammo Efficiency, up to 10x`, { condition: 'onWeakPointHit', maxStacks: 10 }),
  ],
  // Stacks = max Energy (at 90% Energy or more); 35% of it as Multishot, capped per rank.
  'Primary Overcharge': (r) => [effect('multishot', 0.0035, `At 90%+ Energy: 35% of Max Energy as Multishot, up to ${pct(1 + 0.5 * r)}`, { condition: 'maxEnergy', maxStacks: (1 + 0.5 * r) / 0.0035 })],
  // Value = buff duration in seconds; build.ts turns it into the magazine-based bonus.
  'Primary Plated Round': (r) => [effect('platedRound', [3, 4, 5, 6, 8, 10][r], `On Reload: damage per round loaded for ${String([3, 4, 5, 6, 8, 10][r])}s`, { condition: 'onReload' })],
  // Value = chance to add a base status on 10+ stacks of a combined one; dot.ts and simulate.ts apply it.
  'Primary Debilitate': (r) => [effect('debilitate', 0.5 + 0.1 * r, `On 10 stacks of a combined status: ${pct(0.5 + 0.1 * r)} chance for one of its base statuses`)],
  // Added to the elemental mods of the zone's element and combined like them (wiki example:
  // Cryo Rounds + Residual Viremia = Viral).
  'Theorem Demulcent': (r, { residualElement = 'toxin' }) => [effect('element', 0.02 * (r + 1), `In a Residual ${residualElement} zone: +${pct(0.02 * (r + 1))} ${residualElement} damage per second, up to 15x`, { condition: 'inResidualZone', maxStacks: 15, element: residualElement as DamageType })],
  // Value = share of the weapon's damage a status event deals to enemies within 6m, at 50% chance (damage.ts: group objective).
  'Exodia Force': (r) => [effect('exodiaForce', 0.5 * (r + 1), `On Status Effect: 50% chance to deal ${pct(0.5 * (r + 1))} Weapon Damage to enemies within 6m`)],
  // Value = metres around the enemy hit; the 20% chance and what spreads are room-only (damage.ts influencePullOf, #389).
  'Melee Influence': (r) => [
    effect('influence', 10 + 2 * r, `On a Melee Electricity Status Effect: 20% chance for ${String(3 * (r + 1))}s that elemental Melee Status Effects also apply to enemies within ${String(10 + 2 * r)}m (missions only)`),
    effect('influenceSeconds', 3 * (r + 1), `Melee Influence lasts ${String(3 * (r + 1))}s and cannot be refreshed`),
  ],
  'Secondary Encumber': (r) => [effect('encumber', 0.04 * (r + 1), `On Status Effect: +${pct(0.04 * (r + 1))} chance for a second random status`)],
  'Secondary Cryogenic': (r) => [effect('cryogenic', [1, 1, 2, 2, 3, 3][r], `On Puncture: ${String([1, 1, 2, 2, 3, 3][r])} Cold stacks on the target and enemies nearby`)],
  // Value = share of the hit dealt to nearby enemies; damage.ts adds it to the multi-target figure.
  'Secondary Irradiate': (r) => [effect('irradiate', 0.8 + 0.2 * r, `On hitting enemies with 10 Radiation stacks: ${pct(0.8 + 0.2 * r)} of the hit to enemies within ${String(4.5 + 0.5 * r)}m`)],
  // +0.5% per point of Energy, accumulating over casts up to the cap; multiplicative with Hornet
  // Strike (wiki). Only the next shot: the "surgeShot" switch, never assumed by max mode.
  'Secondary Surge': (r) => [effect('damageMultiplier', 0.005, `On Ability Cast: next shot +0.5% damage per Energy, up to x${String(r + 3)}`, { op: 'mult', condition: 'surgeShot', maxStacks: (r + 2) / 0.005 })],
  'Secondary Enervate': (r) => [effect('enervateResets', r + 1, `On Hit: +10% Critical Chance, resets after ${String(r + 1)} Big Critical Hits`)],
  'Secondary Fortifier': (r) => [effect('overguardDamage', 3 + r, `x${String(3 + r)} damage to Overguard`)],
  'Cascadia Empowered': (r) => [effect('procDamage', 250 + 100 * r, `On Status Effect: +${String(250 + 100 * r)} damage of that status's type`)],
  // No global cap on the wiki; 24 is the largest buff count it lists (Jade, Octavia).
  'Secondary Kinship': (r) => [effect('critChance', [0.0334, 0.0667, 0.1002, 0.1336, 0.167, 0.2004][r], `Per ally buff: +${pct([0.0334, 0.0667, 0.1002, 0.1336, 0.167, 0.2004][r])} Critical Chance`, { condition: 'allyBuffs', maxStacks: 24 })],
  'Secondary Outburst': (r) => {
    const value = [0.05, 0.07, 0.09, 0.12, 0.16, 0.2][r];
    return [
      effect('critChance', value, `Per combo multiplier consumed: +${pct(value)} Critical Chance`, { condition: 'comboConsumed', maxStacks: 12 }),
      effect('critDamage', value, `Per combo multiplier consumed: +${pct(value)} Critical Damage`, { condition: 'comboConsumed', maxStacks: 12 }),
    ];
  },
  // Amp arcanes (wiki: Virtuos/Eternal Arcanes). The Virtuos converters turn the amp's Void into
  // an element, which then combines with other elements like a mod would.
  // Max rank is 96%, "not 98% as shown in-game" (wiki); two share the damage (build.ts combineElements).
  // shortcut: converts every damage type, not only Void; amp attacks are all Void except the
  // Dissic/Exard scaffolds' small Impact direct hit.
  ...Object.fromEntries(([['Forge', 'heat'], ['Spike', 'puncture'], ['Surge', 'electricity'], ['Trojan', 'viral']] as const).map(([name, element]) => [
    `Virtuos ${name}`,
    (r: number) => [effect('element', 0.24 * (r + 1), `On Hit: converts ${pct(0.24 * (r + 1))} Void Damage to ${element}`, { op: 'convert', element: 'void', convertsTo: element })],
  ])),
  'Eternal Eradicate': (r) => [effect('baseDamage', 0.1 * (r + 1), `On Operator Ability: +${pct(0.1 * (r + 1))} Damage to Amps for 8s`, { condition: 'onAbilityCast' })],
  'Eternal Logistics': (r) => [effect('ammoEfficiency', 0.125 * (r + 1), `On Void Sling: +${pct(0.125 * (r + 1))} Amp Ammo Efficiency for 8s`, { condition: 'onVoidSling' })],
  // Energy regeneration is reload speed on the refill only: the amp's recharge delay is fixed (reloadDelay).
  'Virtuos Null': (r) => [effect('reloadSpeed', 0.05 * (r + 1), `On Kill: +${pct(0.05 * (r + 1))} Amp Energy Regeneration for 4s`, { condition: 'onKill' })],
  // Multiplies the Heat the amp deals (a Virtuos Forge conversion).
  'Magus Melt': (r) => [effect('elementMultiplier', 0.3, `On Void Sling: +30% Heat Damage in Operator Mode for 15s, up to ${String(r + 2)}x`, { op: 'mult', element: 'heat', condition: 'onVoidSling', maxStacks: r + 2 })],
  'Magus Accelerant': (r) => [slingVulnerability('heat', r)],
  'Magus Destruct': (r) => [slingVulnerability('puncture', r)],
  // Kitgun arcanes (DE's ExportArcanes, wiki Pax Charge / Residual Malodor / Residual Viremia).
  // Pax Charge: the magazine becomes a battery. Its recharge delay is the reload time over (1 + this
  // + reload speed mods); the refill rate is the chamber's (modular.ts KITGUN_RECHARGE). build.ts
  // turns 'battery' into the refill and switches reload-triggered effects off.
  'Pax Charge': (r) => [
    effect('reloadSpeed', 0.125 * (r + 1), `Battery Recharge Delay is reduced by ${pct(0.125 * (r + 1))}`),
    effect('battery', 1, 'Battery magazine: refills at the chamber\'s rate after the delay; reload-triggered effects never fire'),
  ],
  // On kitgun kill, 20% chance of a zone dealing damage per second for 3/6/9/12 s (damage.ts groupClear).
  // Residual Boils (80 Heat per hive explosion) and Shock (200 Electricity per zap) give no rate, so no zone damage.
  ...Object.fromEntries((['Malodor', 'Viremia'] as const).map((name) => [
    `Residual ${name}`,
    (r: number) => [
      effect('residualZone', 40, `On kitgun kill: 20% chance of a ${String(3 * (r + 1))}s zone dealing 40 ${name === 'Malodor' ? 'Cold' : 'Toxin'} Damage/s`),
      effect('residualZoneSeconds', 3 * (r + 1), `Residual zone lasts ${String(3 * (r + 1))}s`),
    ],
  ])),
  // Update 45 arcanes, rank tables from DE's ExportRelicArcane (patch notes 45.0 give max rank).
  // One stack per pickup for 20 s, up to 10x: the stacks are the pickup rate the player sets. The two "do not combine with any
  // damage types already present on the weapon, nor do they combine with each other" (wiki).
  'Arcane Thermodynamic': (r) => [
    effect('element', 0.04 * (r + 1), `On Energy Pickup: +${pct(0.04 * (r + 1))} Weapon Cold Damage, up to 10x`, { condition: 'onEnergyPickup', maxStacks: 10, element: 'cold', separate: true }),
    effect('element', 0.04 * (r + 1), `On Health Pickup: +${pct(0.04 * (r + 1))} Weapon Heat Damage, up to 10x`, { condition: 'onHealthPickup', maxStacks: 10, element: 'heat', separate: true }),
  ],
  // Needs invisibility and an Overguard target: a played condition, "max" never assumes it.
  // shortcut: once triggered the buff counts for the whole fight; at low ranks it lasts 4-20 s.
  'Primary Darkshot': (r) => [effect('critChance', 0.5 * (r + 1), `While invisible, on damaging Overguard: +${pct(0.5 * (r + 1))} Critical Chance for ${String(4 * (r + 1))}s`, { condition: 'invisibleOverguard' })],
  // Reworked in Update 45.0.4 (wiki): two buffs of 5 s, each up while shots keep landing `8 - r` pellets on a weak point, or
  // off one. The pellets are counted after multishot mods. The engine hits all-head or all-body, so one of the two is up; one
  // stack in the picker puts up both, for a player who mixes the hits.
  // shortcut: the average pellets of a shot have to be enough; a shot with only a chance of the last pellet counts as without.
  'Shotgun Chipflip': (r) => [
    effect('critChance', 1.5, `On a weak point hit with ${String(8 - r)} pellets: +150% Critical Chance for 5s`, { condition: 'onWeakPointHit', minPellets: 8 - r }),
    effect('critDamage', 1.5, `On a hit off the weak point with ${String(8 - r)} pellets: +150% Critical Damage for 5s`, { condition: 'onBodyHit', minPellets: 8 - r }),
  ],
  // A multiplier of its own, which leaves the part of Galvanized Aptitude alone where that adds (wiki): "[(1 + Serration) x
  // (1 + Longbow Sharpshot)] + Galvanized Aptitude".
  // shortcut: up for every shot at the head; the first one of a fight does not have it.
  'Longbow Sharpshot': (r) => [effect('damageMultiplier', 0.5 * (r + 1), `On Weak Point Hit: +${pct(0.5 * (r + 1))} damage on the next shot`, { op: 'mult', condition: 'onWeakPointHit' })],
  // "On Melee Kill" on a gun's arcane: its own kills do not count (wiki). A melee mod's card says the same and means its own weapon.
  'Primary Dexterity': dexterity,
  'Secondary Dexterity': dexterity,
  // Ability Strength (buffs.ts addArcaneStrength counts it, at the stacks the player gives).
  // Bellicose: 1% steps, rounded (wiki: 2,980 health are enough for 72%); build.ts frameStrengthOf fills in the health.
  'Arcane Bellicose': (r) => [effect('abilityStrength', (r + 1) / 25000, `+${String(r + 1)}% Ability Strength per 250 Max Health, up to ${String(12 * (r + 1))}%`, { condition: 'maxHealth', maxStacks: 3000 })],
  'Arcane Power Ramp': (r) => {
    const value = [0.02, 0.03, 0.045, 0.06, 0.075, 0.09][r];
    return [effect('abilityStrength', value, `On Ability Cast: +${pct(value)} Ability Strength on the next ability, up to 4x`, { condition: 'onAbilityCast', maxStacks: 4 })];
  },
  'Arcane Camisado': (r) => [effect('abilityStrength', 0.01 * (r + 1), `Per attack of a summoned minion: +${String(r + 1)}% Ability Strength on the next ability, up to 10x`, { condition: 'onMinionAttack', maxStacks: 10 })],
  'Molt Vigor': (r) => [effect('abilityStrength', 0.15 + 0.06 * r, `On Operator Ability: +${pct(0.15 + 0.06 * r)} Ability Strength on the next ability`, { condition: 'onOperatorAbility' })],
  // One stack per status type the abilities apply; the wiki lists 18 that count.
  'Arcane Impetus': (r) => [
    effect('abilityStrength', 0.01 * (r + 1), `Per status type from abilities: +${String(r + 1)}% Ability Strength for 20s`, { condition: 'onAbilityStatus', maxStacks: 18 }),
    effect('abilityEfficiency', 0.005 * (r + 1), `Per status type from abilities: +${pct(0.005 * (r + 1))} Ability Efficiency for 20s`, { condition: 'onAbilityStatus', maxStacks: 18 }),
  ],
  'Pax Bolt': (r) => ['abilityStrength', 'abilityEfficiency'].map((target) =>
    effect(target, 0.075 * (r + 1), `On Headshot Kill: +${pct(0.075 * (r + 1))} ${target === 'abilityStrength' ? 'Ability Strength' : 'Ability Efficiency'} on the next ability within 4s`, { condition: 'onWeakPointKill' })),
  // 200% of the 3..18 Overguard consumed per hit as flat base damage; needs the player's own Overguard.
  'Secondary Dauntless': (r) => [effect('baseDamage', 6 * (r + 1), `Consume ${String(3 * (r + 1))} Overguard per hit: +${String(6 * (r + 1))} Base Damage`, { flat: true, condition: 'playerOverguard' })],
  // Value = random statuses per hit (15% chance of 2..7); dot.ts and simulate.ts add them like Encumber's.
  // The card says below 5x; "being at 5x combo does not prevent triggering", 6x does (wiki).
  'Melee Scourge': (r, { comboMultiplier = 1 }) => (comboMultiplier < 6
    ? [effect('scourge', 0.15 * (r + 2), `On Melee Hit: 15% chance to apply ${String(r + 2)} random Status Effects below 6x Combo`)]
    : []),
  // Assumed additive with damage mods (Serration's bucket): the text does not say.
  'Arcane Rapport': (r) => [effect('baseDamage', 0.5 * (r + 1), `On Ability Blast Damage: +${pct(0.5 * (r + 1))} Companion Weapon Damage for 5s`, { condition: 'onAbilityBlast' })],
  // Per Cold stack on the target (10 at most); additive to Hornet Strike.
  'Secondary Shiver': (r) => [effect('baseDamage', 0.075 * (r + 1), `+${pct(0.075 * (r + 1))} damage per Cold stack on the target`, { condition: 'on_cold_status_effect', maxStacks: 10, overloadBucket: true })],
};

const clean = (text: string): string => text.replace(/<[^<>]*>/g, '').replace(/\\n|\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
const NUMBER = /\d+(?:\.\d+)?/g;
const scaleCache = new Map<string, number>();

/**
 * How much of an effect's max-rank value applies at `rank`, read from that rank's own text:
 * the effect's line with its numbers as wildcards. Absent at that rank (a max-rank-only line)
 * means 0. When the line cannot be found even at max rank, the linear (rank + 1) / (max + 1).
 */
export function arcaneRankScale(arcane: ArcaneData, line: Effect, rank: number): number {
  const top = arcane.maxRank;
  if (rank >= top || top <= 0) return 1;
  const linear = (rank + 1) / (top + 1);
  if (arcane.levels?.length !== top + 1) return linear;
  const key = `${arcane.name}\u0000${line.raw}\u0000${String(rank)}`;
  const cached = scaleCache.get(key);
  if (cached !== undefined) return cached;
  const scale = scaleFromText(arcane.levels, line.raw, rank, linear);
  scaleCache.set(key, scale);
  return scale;
}

/** The effect's line found in the rank's text, its number over the max rank's; `linear` when the line is not in the max rank's text. */
function scaleFromText(levels: string[], line: string, rank: number, linear: number): number {
  const top = levels.length - 1;
  // Only the stat itself: a shared tail ("for 12s. Stacks up to 40x.") sits after the last of two stats.
  // clean() leaves single spaces.
  const raw = clean(line).replace(/ for \d.*$/i, '');
  const value = Number(raw.match(NUMBER)?.[0] ?? NaN);
  const pattern = new RegExp(raw.split(NUMBER).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(\\d+(?:\\.\\d+)?)'));
  if (!isPositive(value) || !pattern.test(clean(levels[top]))) return linear;
  const match = pattern.exec(clean(levels[rank]));
  return match ? Number(match[1]) / value : 0;
}

/** An arcane's effects at the equipped rank (default max), values already scaled. */
export function arcaneEffectsAt(arcane: ArcaneData, rank: number | undefined, context: ArcaneContext = { heavyAttack: false }): Effect[] {
  const at = Math.max(0, Math.min(arcane.maxRank, rank ?? arcane.maxRank));
  const curated = lookup(CURATED, arcane.name);
  if (curated) return curated(at, context);
  return arcane.effects
    .map((line) => ({ ...line, value: line.value * arcaneRankScale(arcane, line, at) }))
    .filter((line) => line.value !== 0)
    .map((line) => ({ ...line, ...stackCapAt(arcane, line, at) }));
}

/**
 * The stack cap in the rank's own text, where the arcane has one: Arcane Ice Storm goes from 10 stacks at rank 0 to 20 at rank 5,
 * and Melee Exposure stops at 240% at every rank, which is 24 stacks of 10%, 4.8 of 50% or 4 of 60%. Nothing where the text gives none.
 */
function stackCapAt(arcane: ArcaneData, line: Effect, rank: number): { maxStacks?: number } {
  const cap = line.maxStacks === undefined ? null : /stacks up to (\d+(?:\.\d+)?)\s*([x%])/i.exec(clean(arcane.levels?.[rank] ?? ''));
  if (!cap) return {};
  return { maxStacks: cap[2] === '%' ? Math.round(Number(cap[1]) * 1e4 / line.value) / 1e6 : Number(cap[1]) };
}

/**
 * Secondary Enervate (wiki): every shot adds +10% flat crit chance, and the bonus resets after
 * `resets` Big Critical Hits (tier 2 and up, i.e. the part of crit chance above 100%). Damage is
 * linear in crit chance, so the average crit chance over a reset cycle gives the average damage.
 * The cycle is walked exactly: on shot k the bonus is (k-1) x `hitsPerShot` x 10%, and the cycle
 * ends with the `resets`-th big crit. Pellets of one shot land in one tick and count as one big
 * crit at most. See `enervateHitsPerShot` for how many hits a shot is.
 */
export function enervateCritChance(critChance: number, resets: number, pellets = 1, hitsPerShot = 1): number {
  let bigs = [1]; // bigs[b]: chance the cycle is still running with b big crits so far
  let shots = 0;
  let total = 0;
  let k = 0;
  while (bigs.some((p) => p > 1e-12)) {
    const chance = critChance + 0.1 * hitsPerShot * k;
    const big = 1 - Math.pow(1 - Math.min(1, Math.max(0, chance - 1)), Math.max(1, pellets));
    const alive = bigs.reduce((sum, p) => sum + p, 0);
    shots += alive;
    total += alive * chance;
    const next = new Array<number>(resets).fill(0);
    bigs.forEach((p, b) => {
      next[b] += p * (1 - big);
      if (b + 1 < resets) next[b + 1] += p * big;
    });
    bigs = next;
    k++;
  }
  return total / shots;
}

/**
 * Hits one shot counts for an on-hit stack (wiki: Secondary Enervate). Hitscan multishot and AoE
 * are one hit, projectile multishot is one hit per pellet, a shotgun sidearm's pellets are one
 * hit, and the arcane triggers at most 30 times a second.
 */
export function enervateHitsPerShot(weapon: WeaponData, trigger: string | null | undefined, multishot: number, fireRate: number): number {
  const hits = /projectile/i.test(trigger ?? '') && !weapon.shotgunSidearm ? Math.max(1, multishot) : 1;
  return Math.min(hits, 30 / Math.max(0.01, fireRate));
}

/**
 * An arcane whose stacks change during one fight (simulate.ts). The wiki (Primary Frostbite,
 * Cascadia Flare, Primary Crux, Primary Merciless) gives two kinds:
 *   - triggered by this fight's hits: each trigger adds a stack and refreshes the timer; when the
 *     timer runs out every stack is lost. Starts at 0, grows to `stacks`.
 *   - on kill: no kills while one target is fought, so the stacks the build counted (`stacks`)
 *     only decay, one each time the timer runs out.
 */
export interface BuildUpSource {
  name: string;
  /** A status type ('any' for every status), every critical hit, every hit; or a kill (decay only). */
  trigger: { status: DamageType | 'any' } | 'crit' | 'hit' | 'kill';
  /** Chance per trigger ("30% chance for ..."), 1 when the text gives none. */
  chance: number;
  /** Buff duration in seconds. */
  seconds: number;
  /** Most stacks in the fight: what the build counted for the source (with `gains`, what the fight starts with). */
  stacks: number;
  /** With `gains`: the source's own cap, which the run's kills build toward. */
  cap?: number;
  /** A run of kills earns its stacks (runKillSources): each kill adds one up to `cap`. */
  gains?: boolean;
}

/**
 * A build-up source's stacks `seconds` into one fight, in closed form (simulate.ts
 * advanceBuildUp): kill ones lose one per timer; the others hold the triggers so far (at least
 * one, at most the cap) while the last timer window saw a trigger. `perPull` is the triggers one
 * pull gives before the source's chance, `firedBy` the pulls fired by a time. The GPU pre-filter
 * mirrors it (src/web/gpu-search.js upStacks).
 */
export function buildUpStacksAt(source: BuildUpSource, perPull: number, firedBy: (seconds: number) => number, seconds: number): number {
  if (source.trigger === 'kill') return Math.max(0, source.stacks - Math.floor(seconds / source.seconds));
  const rate = perPull * source.chance;
  const gained = rate * firedBy(seconds);
  const window = gained - rate * firedBy(seconds - source.seconds);
  return gained > 0 ? (1 - Math.exp(-window)) * Math.min(source.stacks, Math.max(1, gained)) : 0;
}

const TRIGGERS: [RegExp, (match: RegExpExecArray) => BuildUpSource['trigger']][] = [
  [/^on_status_effect$/, () => ({ status: 'any' })],
  [/^on_(\w+)_status_effect$/, (match) => ({ status: match[1] as DamageType })],
  [/^on_critical_hit$/, () => 'crit'],
  // Head hits are every hit once the build aims at the head (the resolve gates them otherwise).
  [/^(?:onHit|onWeakPointHit)$/, () => 'hit'],
  [/kill/i, () => 'kill'],
];

/**
 * The build's arcanes that build up or decay in a fight. A stack count the player pinned for the
 * source stays fixed, and so do arcanes with any other trigger (ability casts, reloads...).
 */
export function arcaneBuildUp(snapshot: Snapshot, build: Build, resolved: ResolvedBuild): BuildUpSource[] {
  const equipped = [...(build.arcanes ?? []), ...(build.warframeArcanes ?? [])]
    .map((entry) => (typeof entry === 'string' ? { name: entry } : entry));
  return resolved.conditionalSources
    .filter((source) => /arcane/i.test(source.kind) && source.stacks > 0 && build.sourceStacks?.[source.name] === undefined && source.conditions.length === 1)
    .flatMap((source) => buildUpOf(snapshot, source, equipped) ?? []);
}

/**
 * Sources whose stacks a run of kills earns (#357): the weapon's own mods and arcanes with a plain
 * on-kill effect and a duration ("for 20s"). Each kill adds a stack up to the cap and resets the
 * timer; when the timer runs out one stack is lost and the timer starts again (wiki: Galvanized
 * Chamber). `stacks` is what the first kill starts with: the On-kill condition, as counted. A count
 * the player pinned for the source stays fixed, and stack mode "none" earns nothing. Headshot,
 * melee and ability kills, and the Warframe's sources, keep their counted stacks.
 */
export function runKillSources(snapshot: Snapshot, build: Build, resolved: ResolvedBuild): BuildUpSource[] {
  if (build.stackMode === 'none') return [];
  const arcanes = (build.arcanes ?? []).map((entry) => (typeof entry === 'string' ? { name: entry } : entry));
  return resolved.conditionalSources
    .filter((source) => (source.kind === 'mod' || source.kind === 'weaponArcane') && source.conditions.length === 1 && source.conditions[0] === 'onKill'
      && build.sourceStacks?.[source.name] === undefined)
    .flatMap((source): BuildUpSource[] => {
      const seconds = onKillEffects(snapshot, source, arcanes).map((effect) => Number(DURATION.exec(effect.raw)?.[1])).find(isPositive);
      return seconds === undefined ? [] : [{ name: source.name, trigger: 'kill', chance: 1, seconds, stacks: source.stacks, cap: source.cap, gains: true }];
    });
}

/**
 * A run source's mean stacks over `kills` kills that each fit inside its timer: the first starts
 * with `stacks`, each next one with one more, up to the cap (the GPU pre-filter's stand-in for the
 * run's kill-by-kill stacks, gpu-model.ts).
 */
export function meanRunStacks(source: BuildUpSource, kills: number): number {
  let stacks = source.stacks;
  let sum = 0;
  for (let kill = 0; kill < kills; kill++) {
    sum += stacks;
    stacks = Math.min(source.cap ?? source.stacks, stacks + 1);
  }
  return sum / kills;
}

const DURATION = /\bfor (\d+(?:\.\d+)?)\s*s\b/i;

/** A mod's or weapon arcane's on-kill effects, the arcane's at its equipped rank. */
function onKillEffects(snapshot: Snapshot, source: ResolvedBuild['conditionalSources'][number], equipped: { name: string; rank?: number }[]): Effect[] {
  let effects: Effect[] = [];
  if (source.kind === 'mod') effects = lookup(snapshot.mods, source.name)?.effects ?? [];
  else {
    const arcane = lookup(snapshot.arcanes, source.name);
    const rank = equipped.find((entry) => normalizeName(entry.name) === normalizeName(source.name))?.rank;
    if (arcane) effects = arcaneEffectsAt(arcane, Math.max(0, Math.min(arcane.maxRank, rank ?? arcane.maxRank)));
  }
  return effects.filter((effect) => effect.condition === 'onKill');
}

/** One conditional arcane as a build-up source, or null when its trigger or duration is unknown. */
function buildUpOf(snapshot: Snapshot, source: ResolvedBuild['conditionalSources'][number], equipped: { name: string; rank?: number }[]): BuildUpSource | null {
  const rule = TRIGGERS.map(([re, make]) => { const match = re.exec(source.conditions[0]); return match && make(match); }).find(Boolean);
  const arcane = lookup(snapshot.arcanes, source.name);
  if (!rule || !arcane) return null;
  const rank = Math.max(0, Math.min(arcane.maxRank, equipped.find((entry) => normalizeName(entry.name) === normalizeName(source.name))?.rank ?? arcane.maxRank));
  const text = clean(arcane.levels?.[rank] ?? arcane.description);
  const seconds = Number(/\bfor (\d+(?:\.\d+)?)\s*s\b/i.exec(text)?.[1]);
  if (!isPositive(seconds)) return null;
  // Not inside a longer number: "12.5% chance" is read from its first digit.
  const chance = /(?<![\d.])(\d+(?:\.\d+)?)% chance/i.exec(text);
  return { name: source.name, trigger: rule, chance: chance ? Number(chance[1]) / 100 : 1, seconds, stacks: source.stacks };
}
