/**
 * A gun's attacks (#188, #196): which modes are attacks of their own and which explosions go off
 * with them, and the stats an attack fires with (its explosion, charge, bursts and shots per magazine).
 */
import { DAMAGE_TYPES, type WeaponChain, type WeaponData, type WeaponMode, type WeaponStats } from '../types.ts';
import { normalizeName } from '../data.ts';
import { GATED_MODES, PLAIN_HEAD_CHAMBERS, PLAIN_HEADS } from './traits.ts';
import { lookup } from '../lookup.ts';

export const baseSum = (block: WeaponStats): number => DAMAGE_TYPES.reduce((sum, type) => sum + (lookup(block, type) ?? 0), 0);

/**
 * The AoE explosion the arsenal block adds to the direct hit (Kuva Zarr: 50 impact + 673 blast),
 * or null when the block is the direct hit alone (an alt-fire explosion, shotgun falloff).
 */
function summedRadial(weapon: WeaponData): WeaponMode | null {
  const direct = lookup(weapon.modes, 0);
  const radial = weapon.modes.slice(1).find((candidate) => candidate.trigger === 'AoE' && candidate.falloff);
  if (!direct || !radial || direct.trigger === 'AoE') return null;
  const total = DAMAGE_TYPES.reduce((sum, type) => sum + (lookup(weapon.stats, type) ?? 0), 0);
  return DAMAGE_TYPES.every((type) => Math.abs((lookup(weapon.stats, type) ?? 0) - (lookup(direct.stats, type) ?? 0) - (lookup(radial.stats, type) ?? 0)) <= 0.01 * total + 0.01)
    ? radial
    : null;
}


const leadingWordsShared = (a: string, b: string): number => {
  const [x, y] = [a.split(' '), b.split(' ')];
  let shared = 0;
  while (shared < x.length && x[shared] === y[shared]) shared++;
  return shared;
};

/**
 * The attack an AoE mode hangs off, fired by the same trigger pull (Stahlta "Alt-Fire AoE" ->
 * "Alt-Fire", Corinth "Air Burst Explosion" -> "Air Burst Projectile"): the wiki's parent when the
 * data names it, else the earlier non-AoE mode sharing the most leading words, else (for an
 * AFTERMATH name: explosion, cloud, radial...) the mode right before it. Any other AoE mode, and an
 * "Alt..." one with no shared name, is an attack of its own. Melee slams, Incarnon modes
 * (incarnonFormExtra) and headshot-only explosions stand alone. Without the wiki parent a few are
 * misread (Lenz's Bubble Collapse, Battacor): `parent` puts them right.
 */
function attackParent(weapon: WeaponData, index: number): WeaponMode | null {
  const mode = lookup(weapon.modes, index);
  // Only a gun's AoE hit folds into another attack: melee slams and DoT ticks stay apart even where the wiki names a parent.
  if (mode?.trigger !== 'AoE' || weapon.category.includes('melee') || /incarnon|headshot/i.test(mode.name)) return null;
  if (mode.parent !== undefined) return weapon.modes.find((candidate) => candidate.name === mode.parent) ?? null;
  const earlier = weapon.modes.slice(0, index).filter((candidate) => candidate.trigger !== 'AoE' && !/incarnon/i.test(candidate.name));
  let parent: WeaponMode | null = null;
  let most = 0;
  for (const candidate of earlier) {
    const shared = leadingWordsShared(candidate.name, mode.name);
    if (shared > 0 && shared >= most) [parent, most] = [candidate, shared];
  }
  // An aftermath right after a hit is that hit's (Astilla's Glass Explosion, Pox's Poison Cloud);
  // any other lone AoE mode is an attack of its own (Glory, Balefire Charger, Neutralizer's grenade).
  const previous = lookup(weapon.modes, index - 1);
  return parent ?? (previous && earlier.includes(previous) && isAftermath(mode) ? previous : null);
}

/** AoE names that are the result of a hit, not a way to fire: never an attack of their own. */
const AFTERMATH = /explosion|detonation|cloud|radial|blast|field|aoe|collapse|appendage|embed/i;
/** An alt-fire's own blast ("Alt-Fire Explosion") is a way to fire even when named like an aftermath. */
const isAftermath = (mode: WeaponMode): boolean => mode.trigger === 'AoE' && AFTERMATH.test(mode.name) && !/^alt/i.test(mode.name);

/** The attacks a player picks from: every mode but the AoE parts that go off with another attack. */
export const attackModes = (weapon: WeaponData): WeaponMode[] => weapon.modes.filter((_, index) => !attackParent(weapon, index));

/**
 * Modes that are not a way to fire the gun: an explosion or cloud on its own (AFTERMATH), a DoT tick, a headshot-only or
 * reload-triggered hit, a turret, beacon, embedded charge or expiry, the cube the player shoots
 * (Quanta), a step of a fixed attack sequence (Arbucep's 1st..6th, Deconstructor's Third Attack),
 * an attack that cannot be fired steadily (GATED_MODES: a kill gauge, charges, a meter) and
 * Incarnon modes (the form switch decides those).
 */
const NOT_A_FIRE_MODE = /incarnon|headshot|reload|expir|shot by player|turret|beacon|embedded|damage over time/i;
const SEQUENCE_STEP = /\b(?:\d+(?:st|nd|rd|th)|second|third|fourth|fifth|sixth) attack\b/i;
export const isFireMode = (weapon: WeaponData, mode: WeaponMode): boolean => mode.trigger !== 'DoT' && !isAftermath(mode)
  && !NOT_A_FIRE_MODE.test(mode.name) && !SEQUENCE_STEP.test(mode.name) && !lookup(lookup(GATED_MODES, weapon.name) ?? {}, mode.name);
/** The AoE modes fired with `direct`. */
export const radialChildren = (weapon: WeaponData, direct: WeaponMode): WeaponMode[] => weapon.modes.filter((_, index) => attackParent(weapon, index) === direct);

/**
 * The radial hit of an attack: the arsenal block's summed explosion (no mode), the AoE mode itself,
 * or the explosions a direct mode sets off, as one radial hit.
 * shortcut: several explosions (Lenz) share the biggest one's falloff; split them if distance matters there.
 */
export function radialOf(weapon: WeaponData, mode: WeaponMode | null): WeaponMode | null {
  if (!mode) return summedRadial(weapon);
  if (mode.trigger === 'AoE') return mode;
  const children = radialChildren(weapon, mode);
  const first = lookup(children, 0);
  if (!first || children.length === 1) return first ?? null;
  const biggest = children.reduce((best, child) => (baseSum(child.stats) > baseSum(best.stats) ? child : best), first);
  const stats = { ...biggest.stats };
  for (const type of DAMAGE_TYPES) stats[type] = children.reduce((sum, child) => sum + (lookup(child.stats, type) ?? 0), 0);
  return { ...biggest, name: children.map((child) => child.name).join(' + '), stats };
}

/**
 * A gun's default attack's radial hit when the arsenal lists it apart, right after the direct hit and not summed into the
 * weapon's stats (Acceltra's rocket, Opticor's charged shot, Trumna, Zhuge Prime, Staticor): null otherwise. A melee weapon's
 * second mode is its slam (a glaive's its throw), not the swing's. Ported from PR #174 (#119) for the mission room (#264).
 */
export function pairedRadial(weapon: WeaponData, mode: WeaponMode | null): WeaponMode | null {
  const { category, modes } = weapon;
  const [direct, radial] = [modes.at(0), modes.at(1)];
  if (category.includes('melee')) return null;
  if (!direct || (mode && mode !== direct) || direct.trigger === 'AoE') return null;
  return radial?.trigger === 'AoE' && radial.falloff ? radial : null;
}

/**
 * The cluster bombs an attack scatters after its explosion (wiki: Kuva Bramma's three, 49 + 57 each) are modes of their own, and
 * no result adds them to the shot, so it says so (#463). They belong to the direct attack listed before them, not to Zarr's Barrage.
 */
export function clusterNote(weapon: WeaponData, mode: WeaponMode | null): string | null {
  const first = weapon.modes.findIndex((candidate) => candidate.name.includes('Cluster Bomb'));
  if (first < 0 || (mode ?? weapon.modes[0]) !== weapon.modes.slice(0, first).findLast((candidate) => candidate.trigger !== 'AoE')) return null;
  const bombs = weapon.modes.filter((candidate) => candidate.name.includes('Cluster Bomb'));
  const total = bombs.reduce((sum, { stats }) => sum + stats.multishot * baseSum(stats), 0);
  const parts = bombs.map(({ stats }) => [stats.multishot, baseSum(stats)].join(' x ')).join(' + ');
  return `${weapon.name}'s cluster bombs are not counted in this attack: ${parts} = ${String(total)} base damage`;
}

/** One explosion of an attack: its own damage, crit and status, and how it fades with the distance. */
export type ExplosionAttack = Pick<WeaponMode, 'name' | 'stats'> & { falloff: NonNullable<WeaponMode['falloff']> };

/**
 * Every explosion the attack fired sets off, each on its own (#411): the Incarnon form's, the explosions of a direct mode
 * (Proboscis Cernos has two), or the radial hit of the arsenal's default attack. One without a falloff of its own takes the biggest one's.
 */
export function explosionsOf({ weapon, mode, incarnonFormActive }: { weapon: WeaponData; mode: WeaponMode | null; incarnonFormActive: boolean }): ExplosionAttack[] {
  if (incarnonFormActive) return incarnonExplosions(weapon);
  const radial = radialOf(weapon, mode) ?? pairedRadial(weapon, mode);
  const falloff = radial?.falloff;
  if (!radial || !falloff) return [];
  const children = mode && mode !== radial ? radialChildren(weapon, mode) : [];
  return (children.length ? children : [radial]).map(({ name, stats, falloff: own }) => ({ name, stats, falloff: own ?? falloff }));
}

/** The form's extra hits, with the crit and status of the mode of the same name (Onos: 38% crit, its form 14%), else the form's. */
function incarnonExplosions(weapon: WeaponData): ExplosionAttack[] {
  const form = weapon.incarnonForm;
  if (!form) return [];
  return (weapon.incarnonFormExtra ?? []).flatMap(({ name, damage, falloff }) => {
    if (!falloff) return [];
    const typed = Object.fromEntries(Object.entries(damage).map(([type, value]) => [type.toLowerCase(), value]));
    return [{ name, falloff, stats: explosionProfile(form, { ...(weapon.modes.find((mode) => mode.name === name)?.stats ?? form), ...Object.fromEntries(DAMAGE_TYPES.map((type) => [type, typed[type] ?? 0])) }) }];
  });
}

/** An attack's stats (its rate of fire, magazine and multishot) with an explosion's damage, crit and status. */
export function explosionProfile(attack: WeaponStats, explosion: WeaponStats): WeaponStats {
  const { critChance, critMultiplier, statusChance } = explosion;
  return { ...attack, ...Object.fromEntries(DAMAGE_TYPES.map((type) => [type, lookup(explosion, type) ?? 0])), critChance, critMultiplier, statusChance };
}

/**
 * A direct mode with its explosion: both damages in one profile.
 * shortcut: crit and status are the damage-weighted average of the two parts, so a shot counts one
 * status roll per pellet, as for the arsenal's summed explosion (summedRadial); the game rolls each part.
 * The error is real: Stahlta's alt-fire vs a Heavy Gunner is 3-16% high, as the averaged 44% status
 * lands on the projectile's 300 Slash (the game: 32%) and a shot gets one proc roll instead of two.
 * #193's two-profile work fixes it.
 */
function withRadial(direct: WeaponMode, radial: WeaponMode | null): WeaponStats {
  if (!radial || radial === direct) return direct.stats;
  const [own, blast] = [baseSum(direct.stats), baseSum(radial.stats)];
  const stats = { ...direct.stats };
  for (const key of ['critChance', 'critMultiplier', 'statusChance'] as const) {
    if (own + blast > 0) stats[key] = (direct.stats[key] * own + radial.stats[key] * blast) / (own + blast);
  }
  for (const type of DAMAGE_TYPES) {
    const added = lookup(radial.stats, type) ?? 0;
    if (added) stats[type] = (lookup(stats, type) ?? 0) + added;
  }
  return stats;
}

/**
 * An attack that spends several rounds a shot (wiki AmmoCost: Stahlta's alt-fire 20, Tenet Tetra's
 * grenade the whole 80) holds fewer shots: its magazine counts shots, so every reload and ammo
 * model downstream (GPU proxy included) sees the shots it really gets. A mode's magazine is the
 * wiki module's rounds (build-data withWikiMagazine: Ballistica Prime 32 / 4 = 8 shots, Staticor
 * 48 uncharged or 9 charged); the export's own figure is in shots for some weapons and is never
 * divided (the arsenal block, below). Whole shots only: the wiki's sustained DPS for Staticor's
 * charged shot (35.38) counts 9 of 48 / 5.
 * shortcut: magazine mods then scale those whole shots (firingOf), where the game rounds the
 * modded rounds and then divides: up to a shot apart.
 */
function shotsPerMagazine(stats: WeaponStats, mode: WeaponMode): WeaponStats {
  return mode.ammoCost && mode.ammoCost > 1 ? { ...stats, magazineSize: Math.max(1, Math.floor(stats.magazineSize / mode.ammoCost)) } : stats;
}

/**
 * Shots per second with the attack's charge and bursts. A charged shot fires after its charge time
 * plus the shot delay (1 / fire rate; wiki Fire Rate). Bows reload instead of that delay, charged
 * or not; an uncharged arrow is held to the semi-auto cap of 10 a second (wiki). The Epitaph is no
 * bow: it waits out its 1.5 fire rate and never reloads (wiki Epitaph; reload 0 in the data).
 * A burst of N takes N / (1 / fire rate + N x burst delay): DE's own arsenal rate, which this
 * reproduces for some 25 weapons (Burston 7.83, Hema 6.00, Paracyst 11.11), so a mode picked by
 * name fires as fast as the arsenal shows. Fire rate bonuses shorten every part alike, so the rate
 * stays linear in them downstream (firingOf, GPU proxy). A melee rate is attack speed and a throw's
 * charge its heavy wind-up, so melee is left as it is.
 * shortcut: a net fire rate malus also slows the burst delay and does not stop at 10x the charge
 * time (the game: neither); only malus builds differ, model it if one is ever searched for.
 */
export function firedRate(weapon: Pick<WeaponData, 'category' | 'type' | 'modes'>, stats: WeaponStats, { chargeTime = 0, burstCount = 1, burstDelay = 0 }: Pick<WeaponMode, 'chargeTime' | 'burstCount' | 'burstDelay'>): WeaponStats {
  if (weapon.category.includes('melee')) return stats;
  // Only where the data has charge times: a wiki-built bow (Artemis Bow) already fires once per charge.
  const reloadsInstead = weapon.type === 'Bow' && weapon.modes.some((mode) => mode.chargeTime);
  if (!reloadsInstead && chargeTime <= 0 && burstCount <= 1) return stats;
  const shotDelay = reloadsInstead || stats.fireRate <= 0 ? 0 : 1 / stats.fireRate;
  const cycle = Math.max(reloadsInstead ? 0.1 : 0, chargeTime + shotDelay + burstCount * burstDelay);
  return cycle > 0 ? { ...stats, fireRate: burstCount / cycle } : stats;
}

const arsenalAttacks = new WeakMap<WeaponData, WeaponMode | null>();
/**
 * The charged attack the arsenal block shows: same rate, and damage from the direct hit alone up
 * to it with all its explosions (Opticor's Charged Shot, Lenz's arrow and one of its two blasts).
 * The rate check keeps Phantasma's beam (15 damage at 12/s) off the 15-damage plasma bomb. WFCD's
 * arsenal rate leaves the charge out; its bursts are already in (Burston 7.83, not 5).
 */
export function arsenalAttack(weapon: WeaponData): WeaponMode | null {
  let shown = arsenalAttacks.get(weapon);
  if (shown === undefined) {
    const [total, rate] = [baseSum(weapon.stats), weapon.stats.fireRate];
    const shows = (mode: WeaponMode): boolean => Math.abs(mode.stats.fireRate - rate) <= 0.01 * rate
      && baseSum(mode.stats) <= total * 1.01 && total <= baseSum(withRadial(mode, radialOf(weapon, mode))) * 1.01;
    shown = attackModes(weapon).find((mode) => mode.chargeTime && shows(mode)) ?? null;
    arsenalAttacks.set(weapon, shown);
  }
  return shown;
}

/** Whether the attack fired deals no extra damage on headshots (traits.ts PLAIN_HEADS). */
export function plainHeadshots({ weapon, mode, incarnonFormActive }: { weapon: WeaponData; mode: WeaponMode | null; incarnonFormActive: boolean }, heavyAttack: boolean): boolean {
  if (weapon.modular) return weapon.modular.kind.startsWith('kitgun') && PLAIN_HEAD_CHAMBERS.has(weapon.modular.parts[0]);
  const rule = lookup(PLAIN_HEADS, weapon.name);
  if (!rule) return false;
  if (incarnonFormActive) return rule.form ?? false;
  if (!mode) return (rule.unnamed ?? false) || (heavyAttack && (rule.heavy ?? false));
  return rule.modes?.includes(mode.name) ?? true;
}

/** The trigger of the attack fired: the Incarnon form's own when it is active and has one (Torid's beam), else the weapon's. */
export function attackTrigger(build: { weapon: Pick<WeaponData, 'trigger' | 'incarnonFormTrigger'>; incarnonFormActive?: boolean }): string | undefined {
  return (build.incarnonFormActive ? build.weapon.incarnonFormTrigger : undefined) ?? build.weapon.trigger;
}

/** The chain of the attack fired (#380): the Incarnon form's when it is active, else the weapon's in the mode it belongs to. */
export function activeChain(build: { weapon: Pick<WeaponData, 'chain' | 'incarnonFormChain' | 'modes'>; incarnonFormActive?: boolean; mode?: { name: string } | null }): WeaponChain | null {
  if (build.incarnonFormActive) return build.weapon.incarnonFormChain ?? null;
  const { chain } = build.weapon;
  if (!chain) return null;
  return !chain.mode || (build.mode ?? build.weapon.modes.at(0))?.name === chain.mode ? chain : null;
}

/** The Incarnon form's rate with the Incarnon mode's charge or bursts (Ballistica, Paris, Sybaris, Vasto). */

export function incarnonFormRate(weapon: WeaponData, form: WeaponStats): WeaponStats {
  return firedRate(weapon, form, weapon.modes.find((mode) => /^incarnon form/i.test(mode.name) && mode.trigger !== 'AoE') ?? {});
}

/** A named attack's stats (its explosion included) and the mode; the arsenal block when none is named or found. */
export function statsForMode(weapon: WeaponData, modeName?: string): { stats: WeaponData['stats']; mode: WeaponMode | null } {
  if (modeName) {
    const wanted = normalizeName(modeName);
    const mode = weapon.modes.find((m) => normalizeName(m.name) === wanted) ?? weapon.modes.find((m) => normalizeName(m.name).includes(wanted));
    if (mode) return { stats: shotsPerMagazine(firedRate(weapon, withRadial(mode, radialOf(weapon, mode)), mode), mode), mode };
  }
  // The arsenal's charged attack also brings its crit and status, where the block has the uncharged shot's (Nataruk 20%,
  // charged 50%; #455), and its shots per magazine (Staticor's 48 rounds at 5 a shot).
  const shown = arsenalAttack(weapon);
  const stats = firedRate(weapon, weapon.stats, { chargeTime: shown?.chargeTime });
  if (!shown) return { stats, mode: null };
  const { critChance, critMultiplier, statusChance, magazineSize } = shown.stats;
  return { stats: shotsPerMagazine({ ...stats, critChance, critMultiplier, statusChance, magazineSize }, shown), mode: null };
}

