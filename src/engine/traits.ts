/**
 * Weapon traits: what a weapon does beyond its stats (wiki: each weapon's Characteristics).
 *
 * Every weapon page was read (data/raw/weapon-pages, 2026-10-28); what is here is what changes
 * damage, written in the engine's effect language so stack modes, conditions and ranks apply:
 *
 *   - Signature bonuses: only with that Warframe (`build.frame`).
 *   - Triggered buffs: on weak-point hit/kill, on kill, after a heavy attack... gated like any
 *     conditional effect ("max" stacks assume them; weak-point ones need head hits).
 *   - Innate bonuses: headshot damage, weak-point crit chance, physical damage.
 *   - "Next shot" effects (Sagek Prime, Gotva Prime): the expected share of shots they set.
 *   - Spool-up: the shots lost at the start of every magazine (fire rate starts low).
 *   - Combo exceptions (Venka Prime, Dex Nikana).
 *
 * Guaranteed procs come from the wiki's data per attack (snapshot.forcedProcs), Ammo
 * Efficiency traits from ammo.ts.
 *
 * Not modelled, by choice: utility (pinning corpses, stagger, movement speed, projectile speed,
 * ammo maximum), alt-fire charge mechanics (Battacor, Javlok, Tenet Tetra, Cyanex), field and orb
 * mechanics (Mandonel, Simulor, Mutalist Quanta), reload mini-games (Sirocco, Reconifex), random
 * buffs (Amanata), Vadarya Prime's lightning (no damage value), block charges (Cobra Crane,
 * Silva & Aegis, Sigma & Octantis, Ack & Brunt) and the Kohm family's pellet and ammo spool.
 *
 * Update 45 (patch notes 45.0.0; Vondar, Dabormu and Rain & Shine have no wiki page yet), none
 * of it modelled: Rain & Shine's Sunshower (finisher damage and finisher openings), Dabormu's slide
 * orb (Tau status with no number, and slide attacks are not an attack in the data), Vondar's
 * homing alt-fire (no damage numbers and no mode in the data, #193), Rauta Prime's melee combo
 * gain, and Vitrica Prime's glassing (an aim-glide projectile that freezes, then a slam shatters).
 */
import type { Effect, WeaponData } from '../types.ts';
import { lookup } from '../lookup.ts';
import { isPositive } from '../numbers.ts';

export interface TraitContext {
  frame?: string;
}

const add = (target: string, value: number, raw: string, extra: Partial<Effect> = {}): Effect => ({ target, op: 'add', value, raw, ...extra });
const flat = (target: string, value: number, raw: string, extra: Partial<Effect> = {}): Effect => ({ target, op: 'flat', value, raw, ...extra });
const mult = (target: string, value: number, raw: string, extra: Partial<Effect> = {}): Effect => ({ target, op: 'mult', value, raw, ...extra });
const physical = (value: number, raw: string): Effect[] => (['impact', 'puncture', 'slash'] as const).map((element) => add('element', value, raw, { element }));
/** Signature bonus: only in the hands of `frames` (their Prime counts too). */
const signature = (frames: string, effects: Effect[]) => (context: TraitContext): Effect[] =>
  (new RegExp(`^(${frames})( Prime)?$`, 'i').test(context.frame ?? '') ? effects : []);
const always = (effects: Effect[]) => (): Effect[] => effects;
const both = (...parts: ((context: TraitContext) => Effect[])[]) => (context: TraitContext): Effect[] => parts.flatMap((part) => part(context));
/** Athodai's Overdrive: one buff, so fire rate and Infinite Ammo (cost x0) share its uptime. */
const overdrive = (seconds: number) => {
  const extra: Partial<Effect> = { condition: 'onWeakPointKill', timed: { seconds, trigger: 'weakPointKill', refresh: false } };
  return always([
    add('fireRate', 1, `Overdrive (weak point kill): +100% Fire Rate for ${String(seconds)}s`, extra),
    add('ammoEfficiencyMult', 1, `Overdrive (weak point kill): Infinite Ammo for ${String(seconds)}s`, extra),
  ]);
};
/**
 * Necrophagic Vigor (Hema): a reload drains up to half the user's Health, +X% Critical Chance and
 * Critical Damage per 20 Health drained, capped at 360%. Assumes the full half is drained (an
 * empty magazine); the bonus holds until the next reload, so it counts as always on.
 * `atCap` is the "max stacks" mode: the full 360%, whatever the frame's health.
 */
export function necrophagicVigor(rank: number, health: number, atCap = false): Effect[] {
  const bonus = atCap ? 3.6 : Math.min(3.6, Math.floor(health / 2 / 20) * (0.1 + 0.02 * rank));
  const raw = atCap
    ? 'Necrophagic Vigor (max stacks): +360% Critical Chance and Critical Damage'
    : `Necrophagic Vigor (reload drains ${String(Math.round(health / 2))} Health): +${String(Math.round(bonus * 100))}% Critical Chance and Critical Damage`;
  return [add('critChance', bonus, raw), add('critDamage', bonus, raw)];
}
/** The same traits on several variants. */
const variants = (names: string[], trait: (context: TraitContext) => Effect[]) => Object.fromEntries(names.map((name) => [name, trait]));

const knell = always([
  // Death Knell: +0.5x final critical multiplier and +20% final status chance per stack, 3 stacks.
  flat('critDamage', 0.5, 'Death Knell (weak point hit): +0.5x final Critical Multiplier, up to 3x', { condition: 'onWeakPointHit', maxStacks: 3 }),
  flat('statusChance', 0.2, 'Death Knell (weak point hit): +20% final Status Chance, up to 3x', { condition: 'onWeakPointHit', maxStacks: 3 }),
]);
const sprintReload = (value: number) => (context: TraitContext): Effect[] => {
  const gauss = /^Gauss( Prime)?$/i.test(context.frame ?? '');
  const amount = gauss ? 2 * value : value;
  return [add('reloadSpeed', amount, `Reloading while sprinting: +${String(amount * 100)}% Reload Speed${gauss ? ' (Gauss)' : ''}`, { condition: 'sprinting' })];
};

const TRAITS: Record<string, (context: TraitContext) => Effect[]> = {
  // ---- signature bonuses
  ...variants(['Alternox', 'Alternox Prime'], signature('Gyre', [add('multishot', 0.2, 'Signature (Gyre): +20% Multishot')])),
  ...variants(['Epitaph', 'Epitaph Prime'], signature('Sevagoth', [add('headshotMultiplier', 0.2, 'Signature (Sevagoth): +20% headshot damage')])),
  ...variants(['Tekko', 'Tekko Prime'], signature('Atlas', [add('statusChance', 0.06, 'Signature (Atlas): +6% base Status Chance', { base: true })])),
  ...variants(['Phantasma', 'Phantasma Prime'], signature('Revenant', [add('magazine', 4, 'Signature (Revenant): +4 Magazine', { base: true })])),
  ...variants(['Acceltra', 'Acceltra Prime'], sprintReload(0.25)),
  ...variants(['Akarius', 'Akarius Prime'], sprintReload(0.5)),
  ...variants(['Knell', 'Knell Prime'], both(knell, signature('Harrow', [add('magazine', 1, 'Signature (Harrow): +1 Magazine', { base: true })]))),
  // ---- triggered buffs
  'Arca Scisco': always([
    flat('critChance', 0.04, 'Target Analysis (on hit): +4% Critical Chance after mods, up to 5x', { condition: 'onHit', maxStacks: 5 }),
    flat('statusChance', 0.04, 'Target Analysis (on hit): +4% Status Chance after mods, up to 5x', { condition: 'onHit', maxStacks: 5 }),
  ]),
  Buzlok: always([flat('critChance', 0.5, 'Tracer on the target: +50% Critical Chance after mods', { condition: 'tracerTagged' })]),
  'Dual Toxocyst': always([
    // Frenzy: multiplicative fire rate, Toxin added like an elemental mod (wiki).
    mult('fireRateMult', 1.5, 'Frenzy (headshot): x2.5 Fire Rate', { condition: 'onWeakPointHit' }),
    add('element', 1, 'Frenzy (headshot): +100% Toxin', { condition: 'onWeakPointHit', element: 'toxin' }),
  ]),
  Athodai: overdrive(8),
  'Athodai Prime': overdrive(12),
  'Tenet Spirex': always([add('reloadSpeed', 0.25, 'Bullseye Reload (headshot): +25% Reload Speed, up to 2x', { condition: 'onWeakPointHit', maxStacks: 2 })]),
  ...variants(['Nagantaka', 'Nagantaka Prime'], always([add('reloadSpeed', 0.5, 'Headshot kill: +50% Reload Speed', { condition: 'onWeakPointKill' })])),
  Evensong: always([add('multishot', 0.35, 'Evensong Devotion (on kill): +35% Multishot', { condition: 'onKill' })]),
  'Pyrana Prime': always([
    mult('fireRateMult', 0.4, 'Second Pyrana (3 quick kills): x1.4 Fire Rate', { condition: 'pyranaTwin' }),
    add('magazine', 1, 'Second Pyrana (3 quick kills): x2 Magazine', { condition: 'pyranaTwin' }),
  ]),
  'Coda Bassocyst': always([
    add('baseDamage', 1, 'Mercy kill: +100% Damage', { condition: 'onMercyKill' }),
    add('multishot', 1, 'Mercy kill: +100% Multishot', { condition: 'onMercyKill' }),
  ]),
  'Vesper 77': always([add('critDamage', 0.4, 'Aiming: +40% Critical Damage', { condition: 'aiming' })]),
  'Ax-52': always([add('weakPointCritChance', 4, 'Aiming: +400% Critical Chance on headshots', { condition: 'aiming' })]),
  // ---- innate bonuses
  'Cernos Prime': always([mult('headshotMultiplierMult', 0.5, '+50% headshot damage, multiplicative with other headshot bonuses')]),
  'Kuva Chakkhurr': always([add('headshotMultiplier', 0.5, '+50% headshot damage on direct hits')]),
  ...variants(['Synapse', 'Coda Synapse'], always([add('headshotMultiplier', 0.2, '+20% headshot damage')])),
  'Daikyu Prime': always([add('weakPointCritChance', 2.5, '+250% Critical Chance on weak point hits')]),
  ...variants(['Sarpa', 'Vastilok'], always(physical(0.25, '+25% to each physical damage type'))),
  // ---- per status type on the target (the Condition Overload family; overload.ts decides Adding)
  ...variants(['Cedo', 'Cedo Prime'], always([add('baseDamage', 0.6, '+60% damage per status type on the target', { perStatusType: true })])),
  'Galariak Prime': always([flat('critChance', 0.1, '+10% Critical Chance per status type on the target', { perStatusType: true })]),
  // ---- melee
  'Ekhein': always([
    add('baseDamage', 0.8, 'Heavy Insight (after a heavy attack): +80% Damage', { condition: 'afterHeavyAttack' }),
    add('fireRate', 0.2, 'Heavy Insight (after a heavy attack): +20% Attack Speed', { condition: 'afterHeavyAttack' }),
  ]),
  Sibear: always([flat('statusChance', 0.5, 'After a heavy attack: +50% Status Chance after mods', { condition: 'afterHeavyAttack' })]),
  Pride: always([add('statusChance', 0.15, 'Coronal Ejection (slam): +15% Status Chance per enemy hit, up to 10x', { condition: 'afterSlam', maxStacks: 10 })]),
  Wrath: always([add('critChance', 0.15, 'Gravitic Slash (slam): +15% Critical Chance per enemy hit, up to 10x', { condition: 'afterSlam', maxStacks: 10 })]),
  Lesion: always([flat('statusChance', 0.25, 'Frenzy (on status): +25% Status Chance after mods', { condition: 'on_status_effect' })]),
  'Dual Viciss': always([add('fireRate', 0.07, 'On Gas status: +7% Attack Speed, up to 5x', { condition: 'on_gas_status_effect', maxStacks: 5 })]),
  Tonkkatt: always([add('element', 0.04, 'Combo increase: +4% Heat, up to 30x', { condition: 'onComboIncrease', maxStacks: 30, element: 'heat' })]),
  Pennant: always([add('fireRate', 0.5, 'Heavy attack kill: +50% Attack Speed', { condition: 'afterHeavyAttack' })]),
  Dorrclave: always([flat('statusChance', 1, 'Rising Vendetta (10 kills): +100% Status Chance after mods', { condition: 'risingVendetta' })]),
};

export function weaponTraitEffects(weapon: WeaponData, context: TraitContext): Effect[] {
  return lookup(TRAITS, weapon.name)?.(context) ?? [];
}

/**
 * "Next shot" traits: a share of shots gets a set crit or status chance. Sagek Prime: a crit has
 * 6% to set the next shot's status chance to 500%; Gotva Prime: a status effect has 15% to set the
 * next hit's crit chance to 300% (wiki). Damage is linear in both, so the average works.
 */
export const NEXT_SHOT: Record<string, { trigger: 'crit' | 'status'; chance: number; sets: 'statusChance' | 'critChance'; value: number }> = {
  'Sagek Prime': { trigger: 'crit', chance: 0.06, sets: 'statusChance', value: 5 },
  'Gotva Prime': { trigger: 'status', chance: 0.15, sets: 'critChance', value: 3 },
};

/**
 * Spool-up (wiki): fire rate starts at `start` of the listed value and rises by `step` per shot.
 * The extra seconds a magazine takes for it, against firing it all at full rate.
 */
const SPOOL: Record<string, { start: number; step: number }> = {
  Soma: { start: 0.25, step: 0.15 }, 'Soma Prime': { start: 0.25, step: 0.3 }, Aksomati: { start: 0.25, step: 0.15 }, 'Aksomati Prime': { start: 0.25, step: 0.15 },
  Gorgon: { start: 0.2, step: 0.10667 }, 'Gorgon Wraith': { start: 0.2, step: 0.16 }, 'Prisma Gorgon': { start: 0.2, step: 0.1333 },
  Grattler: { start: 0.4, step: 0.2 }, 'Kuva Grattler': { start: 0.4, step: 0.2 }, 'Imperator Vandal': { start: 0.5333, step: 0.0311 },
  'Kuva Kohm': { start: 0.2, step: 0.2 }, Kohmak: { start: 0.2, step: 0.32 }, 'Twin Kohmak': { start: 0.2, step: 0.08 },
  Phaedra: { start: 0.5, step: 0.05 }, Supra: { start: 0.1, step: 0.225 }, 'Supra Vandal': { start: 0.4, step: 0.2 },
  Tenora: { start: 0.4, step: 0.075 }, 'Tenora Prime': { start: 0.4, step: 0.075 },
  Cestra: { start: 0.6, step: 0.08 }, 'Secura Dual Cestra': { start: 0.6, step: 0.08 }, 'Dual Cestra': { start: 0.6, step: 0.08 },
  'Coda Bubonico': { start: 0.3, step: 0.1167 },
};
export function spoolSeconds(weaponName: string, magazine: number, fireRate: number): number {
  const spool = lookup(SPOOL, weaponName);
  if (!spool || !isPositive(fireRate)) return 0;
  let extra = 0;
  for (let shot = 0; shot < magazine; shot++) {
    const rate = Math.min(1, spool.start + spool.step * shot);
    if (rate >= 1) break;
    extra += (1 / rate - 1) / fireRate;
  }
  return extra;
}

/**
 * Weapons that reload one shell at a time (wiki Reload, ReloadStyle "ByRound"): seconds of start
 * and end delay, from each weapon page. The listed reload is a full one from empty, so each shell
 * takes (reload - delay) / magazine, and a bigger magazine reloads longer.
 */
const SHELL_RELOAD: Record<string, number> = {
  Corinth: 1.2, Felarx: 1.3, Zarr: 0.75, 'Kuva Zarr': 1.05,
  Strun: 0.75, 'Mk1-Strun': 0.75, 'Strun Prime': 0.6, 'Strun Wraith': 0.5,
};
export function shellReload(weaponName: string, reload: number, magazine: number): { delay: number; perShell: number } | null {
  const delay = lookup(SHELL_RELOAD, weaponName);
  if (delay === undefined || !isPositive(magazine)) return null;
  return { delay, perShell: Math.max(0, reload - delay) / magazine };
}

/**
 * Battery weapons (wiki weapon data, ReloadStyle "Regenerate"): the magazine refills on its own.
 * Primary Plated Round cannot go on them since Update 45. Kitguns become one with Pax Charge
 * (build.ts). Arch-guns are left out: in atmosphere, where the calculator uses them, they reload
 * normally.
 */
export const BATTERY = new Set([
  'Basmu', 'Bubonico', 'Coda Bubonico', 'Flux Rifle', 'Fulmin', 'Fulmin Prime', 'Haalvu', 'Shedu',
  'Cycron', 'Tenet Cycron', 'Plinx', 'Tenet Plinx', 'Dex Pixia', 'Dex Pixia Prime',
]);
export const isBatteryWeapon = (weaponName: string): boolean => BATTERY.has(weaponName);

/**
 * Attacks that cannot be fired steadily, by weapon and mode, each with its wiki line (#196): a gauge,
 * charges or energy gates them, or the model cannot time them. Best fire mode skips them; they
 * stay selectable by name.
 */
const KILL_GAUGE = 'wiki: "Requires 5 primary fire kills to charge a gauge and cannot fire without a full gauge."';
const SPEAR_THROW = 'wiki Afentis: "Throwing the spear consumes 1 ammo, then reloads the weapon." "Only one spear can be deployed at a time."';
export const GATED_MODES: Record<string, Record<string, string>> = {
  Morgha: { 'Charged Shot': KILL_GAUGE },
  Mausolon: { 'Charged Shot Laser': 'wiki: "Getting 5 kills with the Mausolon\'s primary fire will unlock an Alternate Fire"' },
  Trumna: { 'Grenade Impact': KILL_GAUGE },
  'Trumna Prime': { 'Grenade Impact': KILL_GAUGE },
  Sepulcrum: { 'Lock-On Mode': 'wiki: "Requires 5 primary fire kills to charge a gauge and cannot toggle without a full gauge."' },
  Nunchasa: { 'Alt-Fire': 'wiki: "5 charges are needed to fully charge the alt-fire, with direct hits generating half a charge and weak point hits one charge."' },
  Battacor: { 'Secondary Fire': 'wiki: "Primary fire accumulates up to 3 charges when killing enemies, allowing the Alternate Fire to unleash an Opticor-like beam"' },
  Zymos: { 'Homing Spore Contact': 'wiki: "On headshots, the spores burrow into the target ... before exploding to release 6 additional spores"' },
  Glory: { 'Alternate Fire': 'wiki: "Alternate Fire detonates Judgments." "Alternate Fire uses additional energy to activate."' },
  Afentis: { 'Spear Throw': SPEAR_THROW },
  'Afentis Prime': { 'Spear Throw': SPEAR_THROW },
  // Not a gate: the alt-fire charges, but the wiki module gives no ChargeTime, so its rate is unknown.
  'Efv-8 Mars': { 'Alt-Fire': 'wiki: "Alternate Fire charges to release a grenade" (no ChargeTime in Module:Weapons/data)' },
  Grimoire: { 'Active Attack': 'wiki: "Alt-Fire requires a fully filled meter beneath the reticle in order to fire. The meter takes 45 seconds to completely recharge."' },
  Noctua: { 'Active Attack': 'wiki: "Requires a fully filled meter beneath the reticle in order to fire. The meter takes 60 seconds to completely recharge."' },
};

/**
 * Attacks that deal no extra damage on headshots (#475; wiki, each weapon's page: "Has a headshot multiplier of 1x", or
 * "no bonus damage on headshots"): the modes by name (none listed: all of them), whether the attack fired with no mode named
 * is one, and the Incarnon form. A heavy attack fires a gunblade's shot (wiki: Gunblade).
 */
interface PlainHeads { modes?: string[]; unnamed?: boolean; form?: boolean; heavy?: boolean }
const EVERY_SHOT: PlainHeads = { unnamed: true };
const FORM_ONLY: PlainHeads = { modes: [], form: true };
export const PLAIN_HEADS: Record<string, PlainHeads> = {
  'Arca Plasmor': EVERY_SHOT, 'Tenet Arca Plasmor': EVERY_SHOT, Alternox: EVERY_SHOT, 'Alternox Prime': EVERY_SHOT,
  // The arsenal shows the semi-auto shot.
  Fulmin: { modes: ['Semi-Auto Mode'], unnamed: true }, 'Fulmin Prime': { modes: ['Semi-Auto Mode'], unnamed: true },
  // And the charged one.
  Nataruk: { modes: ['Charged Shot', 'Perfect Shot'], unnamed: true },
  Nunchasa: { modes: ['Alt-Fire'] },
  Stropha: { modes: ['Ranged Attack'], heavy: true },
  Lex: FORM_ONLY, 'Lex Prime': FORM_ONLY, Paris: FORM_ONLY, 'Paris Prime': FORM_ONLY, 'Mk1-Paris': FORM_ONLY, Dread: FORM_ONLY,
};
/** Kitgun chambers of the same kind (wiki: Catchmoon, Sporelacer). */
export const PLAIN_HEAD_CHAMBERS = new Set(['Catchmoon', 'Sporelacer']);

/**
 * Weapons that put a hidden status of their own on the target, Microwave, which counts as a status type for Condition Overload
 * and its like (wiki: Nukor, Kuva Nukor; Status Effect: "Enlarges an enemy's body part when shot at. Has infinite duration").
 * Taken as always there. shortcut: the wiki gives no chance for it.
 */
export const HIDDEN_STATUS: ReadonlySet<string> = new Set(['Nukor', 'Kuva Nukor']);

/** Melee combo rules that differ (wiki): hits per step and the highest multiplier. */
export const COMBO: Record<string, { hitsPerStep: number; max: number }> = {
  'Venka Prime': { hitsPerStep: 20, max: 13 },
  'Dex Nikana': { hitsPerStep: 11, max: 11 },
};

/**
 * Explosions that go off once a shot however many pellets multishot adds, by the name of the explosion (#477). Each weapon's
 * own wiki page says so: Opticor and Opticor Vandal "Explosion isn't affected by multishot", Trumna and Trumna Prime "Explosion
 * is unaffected by multishot", Mausolon "Multishot mods do not apply to the explosion damage of the primary attack".
 * Ambassador, Ferrox and Tenet Ferrox are listed on the Condition Overload page only and wait for a check, like the
 * Incarnon forms of Burston, Braton and Zylok (#486).
 */
const SINGLE_EXPLOSIONS: Record<string, string[]> = {
  Opticor: ['Charged Shot AoE', 'Quick Shot AoE'],
  'Opticor Vandal': ['Charged Shot AoE', 'Quick Shot AoE'],
  Trumna: ['Auto AoE'],
  'Trumna Prime': ['Auto AoE'],
  Mausolon: ['Auto Radial Attack'],
};
export const ignoresMultishot = (weaponName: string, explosion: string | undefined): boolean => explosion !== undefined && Boolean(lookup(SINGLE_EXPLOSIONS, weaponName)?.includes(explosion));
