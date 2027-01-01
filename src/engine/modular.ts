/**
 * Modular weapons: every zaw, kitgun and amp part combination assembled into a normal weapon,
 * so the rest of the engine (build, search, brute force, riven picker) needs no special case.
 * Part data is the wiki's (snapshot.modular, tools/fetch-modular.ts); the combination rules are
 * the wiki's own Module:Modular:
 *
 *   Zaw     damage = (strike damage + grip + link) x strike multiplier for the grip's hand type,
 *           split over the strike's damage types in proportion (Plague strikes: a quarter of the
 *           change to each type); speed = strike + grip + link; crit/status = strike + link.
 *   Kitgun  damage and fire rate come from the chamber's table for the grip; crit/status/crit
 *           damage = chamber + loader; magazine = the chamber's size for the loader's class;
 *           reload = loader.
 *   Amp     the prism's attack (its explosion included) with the brace's bonuses; the scaffold's
 *           attack is a second fire mode. Energy works as a magazine: pool / energy per shot
 *           shots, refilled after the recharge delay at the recharge rate.
 *
 *           The Slide Attack mode is the total damage x the strike's Slide multiplier for the grip's
 *           hand type (the wiki's SlideDamage), with the same crit, status and speed. Slam and Heavy
 *           Slam Attack are the radial hits of the strike's melee class template (slamModes).
 *
 * Kitgun explosions are modelled where the wiki gives numbers: Tombfinger's quick and charged
 * explosions as extra AoE modes, Gaze's 3 m field as a second hit of the beam's damage.
 * Not modelled: Sporelacer and Tombfinger secondary explosions (no damage numbers; the chamber's
 * elemental part may already be the explosion, unconfirmed), chain tendrils (#9), the Leap and
 * Wall multipliers in Module:Modular/data (the wiki never uses them), amp energy regeneration while
 * firing. Zaw heavy attacks take their class default (ZAW_HEAVY), like the slams.
 */
import type { AmpPart, DamageType, KitgunChamber, KitgunLoader, KitgunParts, ModularKind, ModularSource, Snapshot, WeaponData, WeaponMode, WeaponStats, WikiAttack, WikiDamage } from '../types.ts';
import { lookup } from '../lookup.ts';
import { byCodeUnit } from '../sort.ts';
import { firedRate } from './attacks.ts';

/** Amp braces (wiki: Amp, and each brace's page). Crit/status are flat additions. */
export const AMP_BRACES: Record<string, { pool?: number; delay?: number; rate?: number; crit?: number; status?: number }> = {
  'Clapkra Brace': { pool: 40 },
  'Juttni Brace': { delay: -1 },
  'Lohrin Brace': { crit: 0.12, status: 0.12 },
  'Anspatha Brace': { pool: 20, rate: 15 },
  'Suo Brace': { pool: 100, delay: 2 },
  'Plaga Brace': { pool: -20, delay: -1.5 },
  'Certus Brace': { crit: 0.2 },
};

/** Primary kitgun classes (wiki Module:Modular/generator); every secondary kitgun is a Pistol. */
const PRIMARY_KITGUN_TYPE: Record<string, string> = { Catchmoon: 'Shotgun', Sporelacer: 'Shotgun', Tombfinger: 'Launcher' };

/**
 * Tombfinger primary explosions per grip (wiki Tombfinger, Notes): [quick, charged] Radiation.
 * Radius 1.7 m falling to 75% (quick), 6.2 m to 30% (charged); the explosion's headshot multiplier
 * is 1x, as for all radial damage (build.ts radialAsBody). The wiki table is quick-shot data; the
 * charged column is its own note.
 */
const TOMBFINGER_AOE: Record<string, [number, number]> = {
  Brash: [30, 412], Palmaris: [35, 417], Shrewd: [40, 422], Steadyslam: [79, 461], Tremor: [108, 490],
};
const TOMBFINGER_RADIUS = { quick: { radius: 1.7, reduction: 0.25 }, charged: { radius: 6.2, reduction: 0.7 } };
/**
 * Pax Charge battery refill per chamber, rounds per second: [primary, secondary] (wiki Pax Charge,
 * after Update 24.2). Mods and abilities do not change it.
 */
const KITGUN_RECHARGE: Record<string, [number, number]> = {
  Catchmoon: [5, 50], Gaze: [50, 50], Rattleguts: [50, 50], Sporelacer: [5, 25], Tombfinger: [50, 50], Vermisplicer: [50, 25],
};
/**
 * Beam chambers (#465): the wiki's FireRate table for them holds the beam's range ("the Grip chosen with the Gaze affects the
 * range of the beam, and not the fire rate"). It gives no fire rate; Overframe's builds show 12 for both chambers.
 */
const BEAM_CHAMBERS = new Set(['Gaze', 'Vermisplicer']);
const BEAM_FIRE_RATE = 12;
/** Gaze primary: a 3 m field at the impact point deals the beam's damage again, unaffected by multishot (wiki Gaze). */
const GAZE_FIELD_RADIUS = 3;

/**
 * Zaw slam radii per melee class (the strike's class for the grip's hand type): [slam, heavy slam]
 * in metres. shortcut: class defaults, not per-zaw values (no source has zaw slams). DE's Public
 * Export and the wiki's weapon data agree on these for almost every ordinary weapon of the class;
 * upgrade if an in-game zaw check ever differs.
 */
const ZAW_SLAM_RADIUS: Record<string, [number, number]> = {
  Dagger: [5, 6], Machete: [8, 9], Rapier: [6, 7], Sword: [7, 8], Nikana: [6, 7],
  Scythe: [8, 9], Staff: [6, 7], Polearm: [7, 8], Hammer: [9, 10], 'Heavy Blade': [8, 9],
};

/**
 * Zaw heavy attacks per melee class (the strike's class for the grip's hand type): [multiple of the
 * total damage, wind-up seconds]. shortcut: the class's usual value over ordinary weapons in DE's
 * Public Export and the wiki's weapon data (#24), not per-zaw values (no source has zaw heavies).
 */
const ZAW_HEAVY: Record<string, [number, number]> = {
  Dagger: [2, 0.4], Machete: [6, 0.7], Rapier: [4.5, 0.5], Sword: [5, 0.6], Nikana: [5, 0.5],
  Scythe: [6, 1], Staff: [5, 0.5], Polearm: [6, 0.9], Hammer: [6, 1.2], 'Heavy Blade': [6, 1.1],
};

const DAMAGE_KEYS: DamageType[] = ['impact', 'puncture', 'slash', 'heat', 'cold', 'electricity', 'toxin', 'blast', 'corrosive', 'gas', 'magnetic', 'radiation', 'viral', 'true', 'void', 'tau'];

function stats(damage: WikiDamage, rest: Omit<WeaponStats, DamageType>): WeaponStats {
  const out = Object.fromEntries(DAMAGE_KEYS.map((key) => [key, 0])) as unknown as WeaponStats;
  for (const [type, value] of Object.entries(damage)) {
    const key = type.toLowerCase() as DamageType;
    if (key in out) out[key] += value || 0;
  }
  return Object.assign(out, rest);
}

const sum = (damage: Record<string, number>): number => Object.values(damage).reduce((total, value) => total + value, 0);

function weapon(name: string, kind: ModularKind, parts: string[], fields: Pick<WeaponData, 'category' | 'type' | 'modClasses' | 'stats' | 'modes'> & Partial<WeaponData>): WeaponData {
  return {
    id: name,
    name,
    masteryRank: 0,
    // Every modular part carries the flat 1.2 disposition on the wiki (Module:Weapons/data/modular).
    disposition: 4,
    dispositionMultiplier: 1.2,
    polarities: [],
    exilusPolarity: null,
    hasRivenSlot: kind !== 'amp',
    stancePolarity: null,
    image: null,
    modular: { kind, parts },
    ...fields,
  };
}

export function assembleZaw(source: ModularSource, strikeName: string, gripName: string, linkName: string): WeaponData {
  const strike = source.Zaw.Strike[strikeName];
  const grip = source.Zaw.Grip[gripName];
  const link = source.Zaw.Link[linkName];
  const base = sum(strike.Damage);
  const total = (base + grip.Damage + link.Damage) * strike.Multi[grip.Type].Base;
  const plague = strikeName.startsWith("Plague ");
  const split = (amount: number): Record<string, number> => Object.fromEntries(Object.entries<number>(strike.Damage).map(([type, value]) => [
    type,
    plague ? value + (amount - base) / 4 : (value * amount) / base,
  ]));
  const rest = {
    critChance: strike.CritChance + (link.CritChance ?? 0),
    critMultiplier: strike.CritMultiplier + (link.CritMultiplier ?? 0),
    statusChance: strike.StatusChance + (link.StatusChance ?? 0),
    fireRate: Math.round((strike.Speed + grip.Speed + link.Speed) * 1000) / 1000,
    multishot: 1,
    magazineSize: 0,
    reloadTime: 0,
  };
  const own = stats(split(total), rest);
  const slide = stats(split(total * strike.Multi[grip.Type].Slide), rest);
  const name = `${strikeName} / ${gripName} / ${linkName}`;
  const heavy = lookup(ZAW_HEAVY, strike.Type[grip.Type]);
  return weapon(name, 'zaw', [strikeName, gripName, linkName], {
    ...(heavy ? { heavyAttack: total * heavy[0], windUp: heavy[1] } : {}),
    category: 'melee',
    type: 'Melee',
    modClasses: ['Melee'],
    trigger: '',
    description: `Zaw: ${strike.Type[grip.Type]} (${grip.Type === 'TwoHanded' ? 'two' : 'one'}-handed).`,
    stats: own,
    modes: [
      { name: 'Normal Attack', stats: own, trigger: null },
      { name: 'Slide Attack', stats: slide, trigger: null },
      ...slamModes(strike.Type[grip.Type], total, rest),
    ],
  });
}

/**
 * Slam and Heavy Slam radial hits from the class template, the way the wiki lists them for ordinary
 * melee: 2x total damage as Impact (Blast for polearms) to 50% at the edge, 3x as Blast to 70%, 10%
 * status, crit and speed of the normal attack. The direct slam hit is left out, as for ordinary melee.
 */
function slamModes(meleeClass: string, total: number, rest: Omit<WeaponStats, DamageType>): WeaponMode[] {
  const radius = lookup(ZAW_SLAM_RADIUS, meleeClass);
  if (!radius) return [];
  const aoe = { ...rest, statusChance: 0.1 };
  const slam = (name: string, damage: WikiDamage, end: number, reduction: number): WeaponMode => ({
    name, stats: stats(damage, aoe), trigger: 'AoE', falloff: { start: 0, end, reduction },
  });
  return [
    slam('Slam Attack', { [meleeClass === 'Polearm' ? 'Blast' : 'Impact']: total * 2 }, radius[0], 0.5),
    slam('Heavy Slam Attack', { Blast: total * 3 }, radius[1], 0.3),
  ];
}

/** Crit, status, fire rate, multishot, magazine and reload of a chamber with a grip and a loader. */
function kitgunStats(chamber: KitgunChamber, loader: KitgunLoader, gripName: string, rechargeRate: number | undefined): WeaponStats {
  return stats(chamberDamage(chamber, gripName), {
    ...(rechargeRate ? { rechargeRate } : {}),
    critChance: chamber.CritChance + loader.CritChance,
    critMultiplier: chamber.CritMultiplier + loader.CritMultiplier,
    statusChance: chamber.StatusChance + loader.StatusChance,
    fireRate: BEAM_CHAMBERS.has(chamber.Name) ? BEAM_FIRE_RATE : lookup(chamber.FireRate, gripName) ?? 1,
    multishot: chamber.Multishot ?? 1,
    magazineSize: lookup(chamber.Magazine, loader.Magazine) ?? 1,
    reloadTime: loader.Reload,
  });
}

/** The chamber's damage with a grip: the grip's own row, or the Base row. */
function chamberDamage(chamber: KitgunChamber, gripName: string): WikiDamage {
  return lookup(chamber.Damage, gripName) ?? chamber.Damage.Base;
}

/** Tombfinger's quick and charged explosions (TOMBFINGER_AOE) as extra AoE modes. */
function tombfingerModes(chamber: KitgunChamber, own: WeaponStats, gripName: string, [quick, charged]: [number, number]): WeaponMode[] {
  const rest = Object.fromEntries(Object.entries(own).filter(([key]) => !DAMAGE_KEYS.includes(key as DamageType))) as Omit<WeaponStats, DamageType>;
  // Crit and status are the chamber's (assumed for the explosion). A charged shot fires once per
  // charge time (assumed); the direct hit and explosion roll status separately.
  const explosion = (name: string, radiation: number, { radius, reduction }: { radius: number; reduction: number }, fireRate: number): WeaponMode => ({
    name, stats: stats({ radiation }, { ...rest, fireRate }), trigger: 'AoE', aoeRadius: radius, aoeDamage: radiation,
    falloff: { start: 0, end: radius, reduction },
  });
  const chargeTime = chamber.ChargeTime ? lookup(chamber.ChargeTime, gripName) : undefined;
  return [
    explosion('Quick-shot Explosion', quick, TOMBFINGER_RADIUS.quick, own.fireRate),
    explosion('Charged Explosion', charged, TOMBFINGER_RADIUS.charged, 1 / (chargeTime ?? 1)),
  ];
}

/** Gaze's field: the beam's damage again inside it (the arsenal total doubles), none outside. */
function gazeField(chamber: KitgunChamber, own: WeaponStats, gripName: string): { mode: WeaponMode; total: WeaponStats } {
  const field = { ...own };
  const total = { ...own };
  for (const key of DAMAGE_KEYS) total[key] = (own[key] ?? 0) * 2;
  const mode: WeaponMode = { name: 'Radial Field', stats: field, trigger: 'AoE', aoeRadius: GAZE_FIELD_RADIUS, aoeDamage: sum(chamberDamage(chamber, gripName)), falloff: { start: GAZE_FIELD_RADIUS, end: GAZE_FIELD_RADIUS + 0.001, reduction: 1 } };
  return { mode, total };
}

/** The explosion modes a primary chamber adds, and the arsenal's total. */
function explosionModes(chamberName: string, gripName: string, own: WeaponStats, chamber: KitgunChamber): { modes: WeaponMode[]; total: WeaponStats } {
  const tombfinger = chamberName === 'Tombfinger' ? lookup(TOMBFINGER_AOE, gripName) : undefined;
  if (tombfinger) return { modes: tombfingerModes(chamber, own, gripName, tombfinger), total: own };
  if (chamberName !== 'Gaze') return { modes: [], total: own };
  const { mode, total } = gazeField(chamber, own, gripName);
  return { modes: [mode], total };
}

/** The chamber's own shot, with its falloff when it has one. */
function directMode(chamber: KitgunChamber, own: WeaponStats): WeaponMode {
  const falloff = chamber.Falloff ? { start: chamber.Falloff.StartRange, end: chamber.Falloff.EndRange, reduction: chamber.Falloff.Reduction } : undefined;
  return { name: 'Normal Attack', stats: own, trigger: chamber.ShotType ?? null, ...(falloff ? { falloff } : {}), ...(chamber.AmmoCost && chamber.AmmoCost !== 1 ? { ammoCost: chamber.AmmoCost } : {}) };
}

export function assembleKitgun(source: ModularSource, slot: 'primary' | 'secondary', [chamberName, gripName, loaderName]: string[]): WeaponData {
  const table: KitgunParts = slot === 'primary' ? source.KitgunPrimary : source.KitgunSecondary;
  const chamber = table.Chamber[chamberName];
  const own = kitgunStats(chamber, table.Loader[loaderName], gripName, lookup(KITGUN_RECHARGE, chamberName)?.[slot === 'primary' ? 0 : 1]);
  const direct = directMode(chamber, own);
  const explosions = slot === 'primary' ? explosionModes(chamberName, gripName, own, chamber) : { modes: [], total: own };
  const type = slot === 'secondary' ? 'Pistol' : PRIMARY_KITGUN_TYPE[chamberName] ?? 'Rifle';
  const name = `${chamberName} / ${gripName} / ${loaderName}`;
  return weapon(name, `kitgun-${slot}`, [chamberName, gripName, loaderName], {
    category: slot,
    type,
    // Shotgun and pistol kitguns take their own mods; every other grip, rifle mods.
    modClasses: [type === 'Shotgun' || type === 'Pistol' ? type : 'Rifle'],
    exilusPolarity: 'madurai',
    trigger: chamber.Trigger,
    description: `${slot === 'primary' ? 'Primary' : 'Secondary'} kitgun.`,
    stats: explosions.total,
    modes: [direct, ...explosions.modes],
  });
}

/** The attack's damage with its explosions' added. */
function ampDamage(first: WikiAttack, radial: WikiAttack[]): WikiDamage {
  const damage: WikiDamage = { ...first.Damage };
  for (const attack of radial) for (const [type, value] of Object.entries(attack.Damage)) damage[type] = (lookup(damage, type) ?? 0) + value;
  return damage;
}

/** Energy as a magazine: pool / energy per shot, refilled after the recharge delay at the recharge rate. */
function ampEnergy(entry: AmpPart, brace: typeof AMP_BRACES[string], cost: number): Pick<WeaponStats, 'magazineSize' | 'reloadTime'> & Partial<WeaponStats> {
  const pool = (entry.Magazine ?? 100) + (brace.pool ?? 0);
  const rate = (entry.ReloadRate ?? 0) + (brace.rate ?? 0);
  const delay = Math.max(0, (entry.ReloadDelay ?? 0) + (brace.delay ?? 0));
  return {
    magazineSize: pool / cost,
    reloadTime: rate > 0 ? delay + pool / rate : entry.Reload ?? 0,
    ...(rate > 0 ? { reloadDelay: delay, energyPool: pool } : {}),
  };
}

/**
 * One amp attack as a fire mode: the attack and its explosion (the arsenal counts both, as for
 * every other weapon), energy as magazine, the rate with its bursts and charge (firedRate: Cantic
 * Prism 4.88 shots a second). Fragments and other child hits are left out.
 */
function ampMode(name: string, entry: AmpPart, brace: typeof AMP_BRACES[string]): WeaponMode {
  const attacks = entry.Attacks;
  const [first] = attacks;
  const radial = attacks.filter((attack) => attack !== first && attack.ShotType === 'AoE');
  const cost = first.AmmoCost ?? lookup(radial, 0)?.AmmoCost ?? 1;
  const base = stats(ampDamage(first, radial), {
    critChance: first.CritChance + (brace.crit ?? 0),
    critMultiplier: first.CritMultiplier,
    statusChance: first.StatusChance + (brace.status ?? 0),
    fireRate: first.FireRate,
    multishot: first.Multishot ?? 1,
    ...ampEnergy(entry, brace, cost),
  });
  const own = firedRate({ category: 'amp', type: 'Amp', modes: [] }, base, { chargeTime: first.ChargeTime, burstCount: first.BurstCount, burstDelay: first.BurstDelay });
  const aoe = radial.reduce((total, attack) => total + sum(attack.Damage), 0);
  return { name, stats: own, trigger: first.ShotType ?? null, ...(aoe > 0 ? { aoeDamage: aoe } : {}) };
}

export function assembleAmp(source: ModularSource, prismName: string, scaffoldName?: string, braceName?: string): WeaponData {
  const prism = source.Amp[prismName];
  const brace = braceName ? AMP_BRACES[braceName] : {};
  const main = ampMode(prism.Attacks[0].AttackName ?? 'Normal Attack', prism, brace);
  const modes = [main];
  if (scaffoldName) modes.push(ampMode(scaffoldName, source.Amp[scaffoldName], brace));
  const parts = [prismName, scaffoldName, braceName].filter((part): part is string => Boolean(part));
  return weapon(parts.join(' / '), 'amp', parts, {
    category: 'amp',
    type: 'Amp',
    modClasses: [],
    trigger: prism.Trigger,
    description: scaffoldName ? 'Operator amp. Second fire mode: the scaffold.' : 'Operator amp.',
    stats: main.stats,
    modes,
  });
}

/** Part names per modular kind, in the order a weapon name lists them. */
export function modularParts(source: ModularSource): Record<ModularKind, string[][]> {
  const names = (table: Record<string, unknown>): string[] => Object.keys(table).sort(byCodeUnit);
  const amps = names(source.Amp);
  return {
    zaw: [names(source.Zaw.Strike), names(source.Zaw.Grip), names(source.Zaw.Link)],
    'kitgun-primary': [names(source.KitgunPrimary.Chamber), names(source.KitgunPrimary.Grip), names(source.KitgunPrimary.Loader)],
    'kitgun-secondary': [names(source.KitgunSecondary.Chamber), names(source.KitgunSecondary.Grip), names(source.KitgunSecondary.Loader)],
    amp: [amps.filter((name) => name.endsWith(" Prism")), amps.filter((name) => name.endsWith(" Scaffold")), Object.keys(AMP_BRACES)],
  };
}

export function assemble(source: ModularSource, kind: ModularKind, [first, second, third]: string[]): WeaponData {
  if (kind === 'zaw') return assembleZaw(source, first, second, third);
  if (kind === 'amp') return assembleAmp(source, first, second, third);
  return assembleKitgun(source, kind === 'kitgun-primary' ? 'primary' : 'secondary', [first, second, third]);
}

/** Every part combination of a kind (the cartesian product of its part lists). */
export function combinations(lists: string[][]): string[][] {
  return lists.reduce<string[][]>((acc, list) => acc.flatMap((prefix) => list.map((part) => [...prefix, part])), [[]]);
}

/**
 * Adds every modular combination to `snapshot.weapons` (about 3,300), plus the amps that are not
 * modular (Mote Amp, Sirocco). Their guaranteed procs go into `snapshot.forcedProcs`. Each weapon
 * is assembled on first access (building all of them up front cost every process and worker
 * ~100 ms at load) and is not enumerable: weapon lists, tools and fuzzy name lookup skip the
 * combinations, `snapshot.weapons[name]` finds them. `modularParts` lists the parts instead.
 */
export function addModularWeapons(snapshot: Snapshot): void {
  const source = snapshot.modular;
  if (!source) return;
  const parts = modularParts(source);
  for (const kind of Object.keys(parts) as ModularKind[]) {
    for (const combination of combinations(parts[kind])) {
      defineLazily(snapshot, source, kind, combination);
      addForcedProcs(snapshot, kitgunChamber(source, kind, combination[0]), combination.join(' / '));
      if (kind === 'zaw') addSlamProc(snapshot, source, combination);
    }
  }
  for (const name of Object.keys(source.Amp)) {
    if (/ (?:Prism|Scaffold)$/.test(name) || lookup(snapshot.weapons, name)) continue;
    snapshot.weapons[name] = { ...assembleAmp(source, name), modular: undefined };
  }
}

/** The combination as a weapon assembled on first access, then kept. */
function defineLazily(snapshot: Snapshot, source: ModularSource, kind: ModularKind, combination: string[]): void {
  const name = combination.join(' / ');
  Object.defineProperty(snapshot.weapons, name, {
    configurable: true,
    get: () => {
      const value = assemble(source, kind, combination);
      Object.defineProperty(snapshot.weapons, name, { value, configurable: true, writable: true });
      return value;
    },
  });
}

function kitgunChamber(source: ModularSource, kind: ModularKind, chamberName: string): KitgunChamber | null {
  if (kind === 'kitgun-primary') return source.KitgunPrimary.Chamber[chamberName];
  if (kind === 'kitgun-secondary') return source.KitgunSecondary.Chamber[chamberName];
  return null;
}

/** The zaw's Slam Attack forces an Impact proc, as for ordinary melee (wiki ForcedProcs); hammers knock down instead. */
function addSlamProc(snapshot: Snapshot, source: ModularSource, combination: string[]): void {
  const [strikeName, gripName] = combination;
  if (source.Zaw.Strike[strikeName].Type[source.Zaw.Grip[gripName].Type] === 'Hammer') return;
  snapshot.forcedProcs ??= {};
  snapshot.forcedProcs[combination.join(' / ')] = { 'Slam Attack': ['impact'] };
}

/** A kitgun chamber's guaranteed procs, into `snapshot.forcedProcs`. */
function addForcedProcs(snapshot: Snapshot, chamber: KitgunChamber | null, name: string): void {
  if (!chamber?.ForcedProcs?.length) return;
  const procs = chamber.ForcedProcs.map((type) => type.toLowerCase() as DamageType);
  snapshot.forcedProcs ??= {};
  snapshot.forcedProcs[name] = { '': procs, 'Normal Attack': procs };
}
