/**
 * Real mods from the shipped snapshot: what a data update must not silently change.
 *
 * 1. Card values: each mod's parsed effects at max rank, written out by hand from the wiki card
 *    (wiki.warframe.com, mod pages). A data refresh that changes one of these is either a game
 *    change (update the line here on purpose) or a parser regression.
 * 2. Real mods on real weapons: the conditional and special mechanics resolve as the wiki says.
 * 3. Snapshot invariants: properties every mod in the data must keep.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { augmentFits, loadSnapshot, modsForWeapon } from '../src/data.ts';
import { isMovementEffect } from '../src/engine/frame-stats.ts';
import { plainHeadshots } from '../src/engine/attacks.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { arcaneEffectsAt } from '../src/engine/arcanes.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { parseModEffects } from '../src/mods/parse.ts';
import type { Effect, ModData, Snapshot, WeaponData } from '../src/types.ts';
import { close, defined } from './builders.ts';

const snap = loadSnapshot();
const modNamed = (name: string): ModData => {
  const found = Object.values(snap.mods).find((mod) => mod.name === name);
  assert.ok(found, `mod ${name} is missing from the snapshot`);
  return found;
};

/** One effect as a short line: "critChance +1.35 onWeakPointHit+aiming", "multishot +0.3 onKill x5". */
const line = (effect: Effect): string => [
  effect.target + (effect.element ? `:${effect.element}` : '') + (effect.faction ? `:${effect.faction}` : ''),
  `${effect.value >= 0 ? '+' : ''}${String(Number(effect.value.toFixed(4)))}`,
  effect.condition,
  effect.maxStacks && effect.maxStacks > 1 ? `x${String(effect.maxStacks)}` : undefined,
  effect.perStatusType ? 'perStatus' : undefined,
  effect.scalesWithCombo ? 'combo' : undefined,
  effect.doublesForBows ? 'x2bows' : undefined,
  effect.flat ? 'flat' : undefined,
].filter(Boolean).join(' ');
const cardOf = (name: string): string[] => modNamed(name).effects.map(line);

// ------------------------------------------------------------------ 1. card values

/** Max-rank card values from the wiki, one line per stat. */
const CARDS: [string, string[]][] = [
  // Plain damage, crit, multishot and status mods.
  ['Serration', ['baseDamage +1.65']],
  ['Amalgam Serration', ['baseDamage +1.55', 'sprintSpeed +0.25']],
  ['Heavy Caliber', ['baseDamage +1.65', 'accuracy -0.55']],
  ['Split Chamber', ['multishot +0.9']],
  ['Vigilante Armaments', ['multishot +0.6']],
  ['Point Strike', ['critChance +1.5']],
  ['Vital Sense', ['critDamage +1.2']],
  ['Rifle Aptitude', ['statusChance +0.9']],
  ['Hunter Track', ['statusDuration +0.9']],
  ['Point Blank', ['baseDamage +0.9']],
  ['Primed Point Blank', ['baseDamage +1.65']],
  ['Shotgun Savvy', ['statusChance +0.9']],
  ['Pistol Gambit', ['critChance +1.2']],
  ['Primed Pistol Gambit', ['critChance +1.87']],
  ['Target Cracker', ['critDamage +0.6']],
  ['Primed Target Cracker', ['critDamage +1.1']],
  ['Lethal Torrent', ['fireRate +0.6', 'multishot +0.6']],
  ['Pressure Point', ['baseDamage +1.2']],
  ['Primed Pressure Point', ['baseDamage +1.65']],
  ['Organ Shatter', ['critDamage +0.9']],
  ['Gladiator Might', ['critDamage +0.6']],
  // Drawback mods: the malus is part of the card.
  ['Vile Acceleration', ['fireRate +0.9 x2bows', 'baseDamage -0.15']],
  ['Critical Delay', ['critChance +2', 'fireRate -0.2 x2bows']],
  ['Creeping Bullseye', ['critChance +2', 'fireRate -0.2']],
  ['Hollow Point', ['critDamage +0.6', 'baseDamage -0.15']],
  ['Magnum Force', ['baseDamage +1.65', 'accuracy -0.55']],
  ['Spoiled Strike', ['baseDamage +1', 'fireRate -0.2']],
  ['Tainted Mag', ['magazine +0.66', 'reloadSpeed -0.33']],
  ['Depleted Reload', ['magazine -0.6', 'reloadSpeed +0.48']],
  // Elements, physical types and factions.
  ['Hellfire', ['element:heat +0.9']],
  ['Fever Strike', ['element:toxin +0.9']],
  ['Primed Fever Strike', ['element:toxin +1.65']],
  ['Thermite Rounds', ['element:heat +0.6', 'statusChance +0.6']],
  ['Toxic Barrage', ['element:toxin +0.6', 'statusChance +0.6']],
  ['Blaze', ['baseDamage +0.6', 'element:heat +0.6']],
  // Update 45 reworked the Impact/Puncture/Slash mods (DE's Public Export): 90% -> 150%, 120% -> 180% plus a second stat.
  ['Rupture', ['element:impact +1.5']],
  ['Crash Course', ['element:impact +1.8', 'baseDamage +0.6']],
  ['Fanged Fusillade', ['element:slash +1.8', 'statusDuration +0.45']],
  ['Primed Bane of Grineer', ['factionDamage:grineer +0.55']],
  ['Sacrificial Steel', ['critChance +2.2', 'factionDamage:sentient +0.33']],
  // Fire rate and flat stats.
  ['Vigilante Fervor', ['fireRate +0.45 x2bows']],
  ['Shred', ['fireRate +0.3 x2bows', 'punchThrough +1.2 flat']],
  ['Primed Shred', ['fireRate +0.55 x2bows', 'punchThrough +2.2 flat']],
  // Forced procs.
  ['Hunter Munitions', ['forcedProc:slash +0.3']],
  // Combo and status-type scaling.
  ['Blood Rush', ['critChance +0.4 combo']],
  ['Weeping Wounds', ['statusChance +0.4 combo']],
  ['Condition Overload', ['baseDamage +0.8 perStatus']],
  // On-kill stacks (Galvanized).
  ['Galvanized Chamber', ['multishot +0.8', 'multishot +0.3 onKill x5']],
  ['Galvanized Diffusion', ['multishot +1.1', 'multishot +0.3 onKill x4']],
  ['Galvanized Hell', ['multishot +1.1', 'multishot +0.3 onKill x4']],
  ['Galvanized Aptitude', ['statusChance +0.8', 'directDamage +0.4 onKill x2 perStatus']],
  ['Galvanized Savvy', ['statusChance +0.8', 'directDamage +0.4 onKill x2 perStatus']],
  ['Galvanized Shot', ['statusChance +0.8', 'directDamage +0.4 onKill x3 perStatus']],
  ['Galvanized Steel', ['critChance +1.1', 'critDamage +0.3 onKill x4']],
  ['Galvanized Elementalist', ['statusDamage +0.8', 'statusChance +0.3 onKill x4']],
  ['Berserker Fury', ['fireRate +0.35 onKill x2']],
  // Aiming, weak points and their combinations.
  ['Argon Scope', ['critChance +1.35 onWeakPointHit+aiming']],
  ['Hydraulic Crosshairs', ['critChance +1.35 onWeakPointHit+aiming']],
  ['Laser Sight', ['critChance +1.2 onWeakPointHit+aiming']],
  ['Galvanized Scope', ['critChance +1.2 onWeakPointHit+aiming', 'critChance +0.4 onWeakPointKill+aiming x5']],
  ['Galvanized Crosshairs', ['critChance +1.2 onWeakPointHit+aiming', 'critChance +0.4 onWeakPointKill+aiming x5']],
  ['Bladed Rounds', ['critDamage +1.2 onKill+aiming']],
  ['Sharpened Bullets', ['critDamage +0.75 onKill+aiming']],
  ['Shrapnel Shot', ['critDamage +0.99 onKill+aiming']],
  ['Critical Focus', ['critChance +0.6 aiming', 'critDamage +0.6 aiming']],
  ['Lasting Purity', ['baseDamage +0.6 aiming']],
  ['Catalyzer Link', ['statusChance +0.6 onAbilityCast+aiming']],
  ['Spring-Loaded Chamber', ['fireRate +0.75 onReload+aiming']],
  ['Repeater Clip', ['fireRate +1.05 onReload+aiming']],
  ['Pressurized Magazine', ['fireRate +0.9 onReload+aiming']],
  // Reloads and the first shot of a magazine.
  ['Deadly Efficiency', ['baseDamage +1.2 onReloadEmpty']],
  ['Primed Deadly Efficiency', ['baseDamage +2.2 onReloadEmpty']],
  ['Primed Chamber', ['firstShotDamage +1 firstShot']],
  ['Charged Chamber', ['firstShotDamage +0.4 firstShot']],
  ['Primed Charged Chamber', ['firstShotDamage +1.1 firstShot']],
  ['Kill Switch', ['reloadSpeed +0.5 onKill']],
  ['Power Throw', ['punchThrough +2 flat', 'throwDamage +1 consecutiveThrow x3']],
  // A proc per Impact proc (x2 below 2.5 fire rate, applied by the engine).
  ['Internal Bleeding', ['impactProc:slash +0.35']],
  ['Hemorrhage', ['impactProc:slash +0.35']],
  ['Magnetic Welt', ['impactProc:magnetic +0.35']],
];

for (const [name, expected] of CARDS) {
  void test(`card: ${name} reads ${expected.join(', ')}`, () => {
    assert.deepEqual(cardOf(name), expected);
  });
}

/** Max-rank arcane values from the wiki, one line per stat ("flat" for crit added to the final chance). */
const ARCANE_CARDS: [string, string[]][] = [
  ['Primary Merciless', ['baseDamage +0.3 onKill x12', 'reloadSpeed +0.3']],
  ['Secondary Merciless', ['baseDamage +0.3 onKill x12', 'reloadSpeed +0.3']],
  ['Primary Deadhead', ['baseDamage +1.2 onWeakPointKill x3', 'headshotMultiplier +0.3', 'recoil -0.5']],
  ['Secondary Deadhead', ['baseDamage +1.2 onWeakPointKill x3', 'headshotMultiplier +0.3', 'recoil -0.5']],
  ['Primary Blight', ['critDamage +0.036 on_toxin_status_effect x40', 'multishot +0.018 on_toxin_status_effect x40']],
  ['Arcane Avenger', ['critChance +0.45 on_damaged']],
  ['Arcane Fury', ['baseDamage +1.8 on_critical_hit']],
  ['Arcane Strike', ['fireRate +0.6 onHit']],
  ['Arcane Rage', ['baseDamage +1.8 onWeakPointHit']],
  ['Arcane Acceleration', ['fireRate +0.9 on_critical_hit']],
  ['Arcane Velocity', ['fireRate +1.2 on_critical_hit']],
  ['Arcane Precision', ['baseDamage +3 onWeakPointHit']],
  ['Arcane Tempo', ['fireRate +0.9 on_critical_hit']],
  ['Arcane Momentum', ['reloadSpeed +1.5 on_critical_hit']],
  ['Molt Augmented', ['abilityStrength +0.0024 onKill x250']],
];

for (const [name, expected] of ARCANE_CARDS) {
  void test(`arcane card: ${name} reads ${expected.join(', ')}`, () => {
    const arcane = snap.arcanes[name];
    assert.ok(arcane, `arcane ${name} is missing from the snapshot`);
    assert.deepEqual(arcaneEffectsAt(arcane, undefined).map(line), expected);
  });
}

// ------------------------------------------------------------------ 2. real mods on real weapons

/** Resolves a real build from the snapshot. */
const resolve = (build: Build) => resolveBuild(snap, build);

void test('Galvanized Chamber on Soma Prime at max stacks: multishot 1 x (1 + 0.8 + 5 x 0.3) = 3.3', () => {
  close(resolve({ weapon: 'Soma Prime', mods: ['Galvanized Chamber'], stackMode: 'max' }).multishot, 3.3);
});

void test('Galvanized Chamber on Soma Prime with no kills: only the +80% passive', () => {
  close(resolve({ weapon: 'Soma Prime', mods: ['Galvanized Chamber'] }).multishot, 1.8);
});

void test('Hell\'s Chamber on Hek: 7 pellets x 2.2 = 15.4', () => {
  close(resolve({ weapon: 'Hek', mods: ['Hell\'s Chamber'] }).multishot, 15.4);
});

void test('Primed Chamber on Rubico Prime at max: the first of 5 shots doubles, +20% a shot on average', () => {
  const plain = resolve({ weapon: 'Rubico Prime', mods: [] }).damage.projectileTotal;
  close(resolve({ weapon: 'Rubico Prime', mods: ['Primed Chamber'], stackMode: 'max' }).damage.projectileTotal / plain, 1.2);
});

void test('Primed Chamber on Vectis Prime at max: the first of 2 shots doubles, +50% a shot on average', () => {
  const plain = resolve({ weapon: 'Vectis Prime', mods: [] }).damage.projectileTotal;
  close(resolve({ weapon: 'Vectis Prime', mods: ['Primed Chamber'], stackMode: 'max' }).damage.projectileTotal / plain, 1.5);
});

void test('Bladed Rounds on Soma Prime at max without aiming: no crit damage bonus', () => {
  const plain = resolve({ weapon: 'Soma Prime', mods: [] }).critMultiplier;
  close(resolve({ weapon: 'Soma Prime', mods: ['Bladed Rounds'], stackMode: 'max' }).critMultiplier, plain);
});

void test('Bladed Rounds on Soma Prime at max while aiming: crit multiplier x 2.2', () => {
  const plain = resolve({ weapon: 'Soma Prime', mods: [] }).critMultiplier;
  close(resolve({ weapon: 'Soma Prime', mods: ['Bladed Rounds'], stackMode: 'max', conditions: { aiming: true } }).critMultiplier / plain, 2.2);
});

void test('Argon Scope on Soma Prime at max while aiming: off on body shots', () => {
  const plain = resolve({ weapon: 'Soma Prime', mods: [] }).critChance;
  close(resolve({ weapon: 'Soma Prime', mods: ['Argon Scope'], stackMode: 'max', hit: 'body', conditions: { aiming: true } }).critChance, plain);
});

void test('Argon Scope on Soma Prime at max while aiming: crit chance x 2.35 on head shots', () => {
  const plain = resolve({ weapon: 'Soma Prime', mods: [] }).critChance;
  close(resolve({ weapon: 'Soma Prime', mods: ['Argon Scope'], stackMode: 'max', hit: 'head', conditions: { aiming: true } }).critChance / plain, 2.35);
});

void test('Hunter Munitions on Soma Prime: a 30% Slash proc on critical hits only', () => {
  const { forcedProcs } = resolve({ weapon: 'Soma Prime', mods: ['Hunter Munitions'] });
  assert.deepEqual(forcedProcs, [{ type: 'slash', chance: 0.3, requiresCrit: true }]);
});

void test('Critical Delay on Paris Prime (a bow): fire rate x (1 - 2 x 0.2) = x 0.6', () => {
  const plain = resolve({ weapon: 'Paris Prime', mods: [] }).fireRate;
  close(resolve({ weapon: 'Paris Prime', mods: ['Critical Delay'] }).fireRate / plain, 0.6);
});

void test('Critical Delay on Soma Prime (not a bow): fire rate x 0.8', () => {
  const plain = resolve({ weapon: 'Soma Prime', mods: [] }).fireRate;
  close(resolve({ weapon: 'Soma Prime', mods: ['Critical Delay'] }).fireRate / plain, 0.8);
});

void test('Primed Bane of Grineer on Soma Prime: +55% against Grineer only', () => {
  assert.deepEqual(resolve({ weapon: 'Soma Prime', mods: ['Primed Bane of Grineer'] }).factionBonus, { grineer: 0.55 });
});

void test('Condition Overload on Nikana Prime with 3 status types: melee damage x (1 + 3 x 0.8) = x 3.4', () => {
  const plain = resolve({ weapon: 'Nikana Prime', mods: [], conditions: { statusTypes: 3 } }).damage.projectileTotal;
  close(resolve({ weapon: 'Nikana Prime', mods: ['Condition Overload'], conditions: { statusTypes: 3 } }).damage.projectileTotal / plain, 3.4);
});

void test('Blood Rush on Nikana Prime at 12x combo: crit chance x (1 + 0.4 x 11) = x 5.4', () => {
  const plain = resolve({ weapon: 'Nikana Prime', mods: [] }).critChance;
  close(resolve({ weapon: 'Nikana Prime', mods: ['Blood Rush'], comboHits: 220 }).critChance / plain, 5.4);
});

void test('Deadly Efficiency on Kuva Ayanga at max: +120% for the 9 s of the magazine cycle the buff covers', () => {
  // 33 rounds at 4.58/s = 7.2 s of fire + 3 s reload on the ground (#470) = 10.2 s cycle, 9 s of it with the buff.
  const plain = resolve({ weapon: 'Kuva Ayanga', mods: [], stackMode: 'max' }).damage.projectileTotal;
  close(resolve({ weapon: 'Kuva Ayanga', mods: ['Deadly Efficiency'], stackMode: 'max' }).damage.projectileTotal / plain, 1 + 1.2 * 9 / 10.2);
});

void test('Serration at rank 0 on Soma Prime: +15% (1/11 of +165%)', () => {
  const plain = resolve({ weapon: 'Soma Prime', mods: [], quantize: false }).damage.projectileTotal;
  close(resolve({ weapon: 'Soma Prime', mods: [{ name: 'Serration', rank: 0 }], quantize: false }).damage.projectileTotal / plain, 1.15);
});

void test('Assault Rifle mods fit a plain rifle: Tainted Mag is offered for Soma Prime', () => {
  assert.ok(modsForWeapon(snap, snap.weapons['Soma Prime']).some((mod) => mod.name === 'Tainted Mag'));
});

void test('Assault Rifle mods do not fit a sniper: no Tainted Mag for Rubico Prime', () => {
  assert.ok(!modsForWeapon(snap, snap.weapons['Rubico Prime']).some((mod) => mod.name === 'Tainted Mag'));
});

void test('Assault Rifle mods do not fit a bow: no Tainted Mag for Paris Prime', () => {
  assert.ok(!modsForWeapon(snap, snap.weapons['Paris Prime']).some((mod) => mod.name === 'Tainted Mag'));
});

void test('Tainted Mag on Braton Prime: 75 rounds x 1.66 = 124.5 -> 125, no fit warning (wiki: Tainted Mag)', () => {
  const resolved = resolve({ weapon: 'Braton Prime', mods: ['Tainted Mag'] });
  assert.deepEqual([resolved.magazineSize, resolved.warnings], [125, []]);
});

void test('Spring-Loaded Chamber on Soma Prime at max while aiming: +75% fire rate, the 9 s buff outlasting the cycle', () => {
  // Soma Prime: 200 rounds at 15/s = 13.3 s of fire + 3 s reload; the buff covers 9 / 16.3 of it.
  const plain = resolve({ weapon: 'Soma Prime', mods: [], stackMode: 'max', conditions: { aiming: true } }).fireRate;
  const modded = resolve({ weapon: 'Soma Prime', mods: ['Spring-Loaded Chamber'], stackMode: 'max', conditions: { aiming: true } }).fireRate;
  // 9 / 16.333 = 0.55102 uptime x 0.75 = +41.33%.
  close(modded / plain, 1.413265, 1e-4);
});

void test('Primary Merciless on Soma Prime, stack mode none: no damage bonus', () => {
  const plain = resolve({ weapon: 'Soma Prime', mods: [] }).damage.projectileTotal;
  close(resolve({ weapon: 'Soma Prime', mods: [], arcanes: ['Primary Merciless'], stackMode: 'none' }).damage.projectileTotal, plain);
});

void test('Primary Merciless on Soma Prime, stack mode max: 12 stacks, damage x (1 + 12 x 0.3) = x 4.6', () => {
  const plain = resolve({ weapon: 'Soma Prime', mods: [], quantize: false }).damage.projectileTotal;
  close(resolve({ weapon: 'Soma Prime', mods: [], arcanes: ['Primary Merciless'], stackMode: 'max', quantize: false }).damage.projectileTotal / plain, 4.6);
});

void test('Primary Deadhead on Soma Prime, stack mode max: no damage stacks on body shots', () => {
  const plain = resolve({ weapon: 'Soma Prime', mods: [], quantize: false }).damage.projectileTotal;
  close(resolve({ weapon: 'Soma Prime', mods: [], arcanes: ['Primary Deadhead'], stackMode: 'max', hit: 'body', quantize: false }).damage.projectileTotal, plain);
});

void test('Primary Deadhead on Soma Prime, stack mode max: 3 stacks on head shots, damage x (1 + 3 x 1.2) = x 4.6', () => {
  const plain = resolve({ weapon: 'Soma Prime', mods: [], quantize: false }).damage.projectileTotal;
  close(resolve({ weapon: 'Soma Prime', mods: [], arcanes: ['Primary Deadhead'], stackMode: 'max', hit: 'head', quantize: false }).damage.projectileTotal / plain, 4.6);
});

void test('a secondary arcane on a primary weapon warns that it does not fit and is ignored', () => {
  const resolved = resolve({ weapon: 'Soma Prime', mods: [], arcanes: ['Secondary Merciless'], stackMode: 'max' });
  assert.deepEqual(resolved.warnings, ['Secondary Merciless is a secondary arcane and does not fit a primary weapon; ignored']);
});

void test('a secondary arcane on a primary weapon adds no damage', () => {
  const plain = resolve({ weapon: 'Soma Prime', mods: [], stackMode: 'max' }).damage.projectileTotal;
  close(resolve({ weapon: 'Soma Prime', mods: [], arcanes: ['Secondary Merciless'], stackMode: 'max' }).damage.projectileTotal, plain);
});

void test('Internal Bleeding on Soma Prime (15 shots/s): a Slash proc on 35% of Impact procs', () => {
  assert.deepEqual(resolve({ weapon: 'Soma Prime', mods: ['Internal Bleeding'] }).impactProcs, { slash: 0.35 });
});

void test('Internal Bleeding on Fulmin semi-auto (2.17 shots/s, below 2.5): the chance doubles to 70%', () => {
  assert.deepEqual(resolve({ weapon: 'Fulmin', mods: ['Internal Bleeding'] }).impactProcs, { slash: 0.7 });
});

void test('Hemorrhage on Lex Prime (2.08 shots/s): 70% Slash per Impact proc', () => {
  assert.deepEqual(resolve({ weapon: 'Lex Prime', mods: ['Hemorrhage'] }).impactProcs, { slash: 0.7 });
});

void test('Magnetic Welt on Hek (2.17 shots/s): 70% Magnetic per Impact proc', () => {
  assert.deepEqual(resolve({ weapon: 'Hek', mods: ['Magnetic Welt'] }).impactProcs, { magnetic: 0.7 });
});

void test('Glaive Prime throwing: the Throw attack, 27 + 27 + 126 = 180 per hit', () => {
  close(resolve({ weapon: 'Glaive Prime', mods: [], quantize: false, conditions: { throwing: true } }).damage.projectileTotal, 180);
});

void test('Glaive Prime throwing with a heavy attack: the Charged Throw, 54 + 54 + 252 = 360 per hit', () => {
  close(resolve({ weapon: 'Glaive Prime', mods: [], quantize: false, heavyAttack: true, conditions: { throwing: true } }).damage.projectileTotal, 360);
});

void test('Ack & Brunt heavy attack: wiki HeavyAttack 745 (5x the 149 normal), x combo, after its 0.7 s wind-up', () => {
  const at = (comboHits: number) => resolve({ weapon: 'Ack & Brunt', mods: [], quantize: false, heavyAttack: true, comboHits });
  const single = at(0);
  close(single.damage.projectileTotal, 745);
  // The normal split: 119.2 of 149 is Slash, so 596 of 745.
  close(defined(single.damage.perProjectile.slash), 745 * 119.2 / 149, 1e-3);
  // 0.7 s wind-up, then a swing at 0.8333/s (1.2 s): 0.526 heavy attacks a second.
  close(single.fireRate, 1 / (0.7 + 1 / 0.83333337));
  // 100 hits: 2 + floor(80 / 20) = 6x combo, so 745 x 6 = 4,470.
  close(at(100).damage.projectileTotal, 4470);
});

void test('a heavy attack changes the kill time, not just the shown damage (#175)', () => {
  const gunner = scaleEnemy(snap, defined(snap.enemies['Heavy Gunner']), 100);
  const ttk = (heavyAttack: boolean) => defined(hitEnemy(snap, resolve({ weapon: 'Ack & Brunt', mods: [], comboHits: 220, heavyAttack }), gunner).timeToKill);
  // 12 x 745 per hit at 0.53/s against 149 at 0.83/s: far faster.
  assert.ok(ttk(true) < ttk(false) / 10, `heavy ${String(ttk(true))} s vs normal ${String(ttk(false))} s`);
});

void test('True Steel and a melee riven\'s crit chance count twice on a heavy attack (wiki: Melee)', () => {
  const crit = (heavyAttack: boolean, extra: Partial<Build> = {}) => resolve({ weapon: 'Ack & Brunt', mods: ['True Steel'], heavyAttack, ...extra }).critChance;
  close(crit(false), 0.2 * (1 + 1.2));
  close(crit(true), 0.2 * (1 + 2 * 1.2)); // 0.68
  const riven = (heavyAttack: boolean) => resolve({ weapon: 'Ack & Brunt', mods: [], heavyAttack, riven: { stats: ['crit-chance', 'damage'] } }).critChance;
  assert.ok(riven(false) > 0.3);
  close(riven(true) - 0.2, 2 * (riven(false) - 0.2));
});

void test('Incarnon flat base damage takes the combo but not the heavy multiplier: (745 + 150) x 12', () => {
  const heavy = resolve({ weapon: 'Ack & Brunt', mods: [], quantize: false, heavyAttack: true, comboHits: 220, incarnon: ["EVO2:Templar's Wrath"] });
  close(heavy.damage.projectileTotal, (745 + 150) * 12);
});

void test('Killing Blow skips a glaive\'s thrown hit (wiki: Killing Blow)', () => {
  const thrown = resolve({ weapon: 'Glaive Prime', mods: ['Killing Blow'], quantize: false, heavyAttack: true, conditions: { throwing: true } });
  close(thrown.damage.projectileTotal, 360);
  assert.ok(thrown.inactiveConditions.some((line) => line.includes('Killing Blow')), JSON.stringify(thrown.inactiveConditions));
});

void test('heavy attack data: Hespar\'s bugged 18x is corrected to 6x, odd multiples and gunblades warn', () => {
  close(resolve({ weapon: 'Hespar', mods: [], quantize: false, heavyAttack: true }).damage.projectileTotal, 1680);
  assert.ok(resolve({ weapon: 'Thalys', mods: [], heavyAttack: true }).warnings.some((line) => line.includes('usually has 6x')));
  // A gunblade's heavy attack fires its gun: not modelled, so the normal attack x combo, with the reason.
  const redeemer = resolve({ weapon: 'Redeemer Prime', mods: [], quantize: false, heavyAttack: true, comboHits: 220 });
  close(redeemer.damage.projectileTotal, 212 * 12, 1e-3);
  assert.ok(redeemer.warnings.some((line) => line.includes('fires a projectile')), JSON.stringify(redeemer.warnings));
});

void test('Glaive Prime throwing with 3 Power Throw stacks: 180 x (1 + 3 x 1.0) = 720', () => {
  close(resolve({ weapon: 'Glaive Prime', mods: ['Power Throw'], quantize: false, conditions: { throwing: true, consecutiveThrow: 3 } }).damage.projectileTotal, 720);
});

void test('glaive mods are offered for Glaive Prime (Power Throw), not for a sword (Nikana Prime)', () => {
  const offered = (weapon: string) => modsForWeapon(snap, snap.weapons[weapon]).some((mod) => mod.name === 'Power Throw');
  assert.deepEqual([offered('Glaive Prime'), offered('Nikana Prime')], [true, false]);
});

// ------------------------------------------------------------------ 3. snapshot invariants

/** The first weapon whose mod classes take the class, that fires from a magazine it reloads and deals extra damage on the head (#475). */
function weaponFor(snapshot: Snapshot, modClass: string): WeaponData | undefined {
  const wanted = modClass.toLowerCase();
  const takes = (weapon: WeaponData) => weapon.modClasses.some((own) => own.toLowerCase() === wanted) || augmentFits(weapon, modClass);
  return Object.values(snapshot.weapons).find((weapon) => takes(weapon)
    && (weapon.stats.magazineSize ?? 0) > 1 && (weapon.stats.reloadTime ?? 0) > 0 && !weapon.exalted && !plainHeadshots({ weapon, mode: null, incarnonFormActive: false }, false))
    ?? Object.values(snapshot.weapons).find(takes);
}

/** Weapon mods (not Warframe, companion or vehicle mods) that carry at least one conditional effect. */
function conditionalWeaponMods(snapshot: Snapshot): { mod: ModData; weapon: WeaponData }[] {
  return Object.values(snapshot.mods)
    .filter((mod) => mod.effects.some((effect) => effect.condition && !isMovementEffect(effect)) && !mod.classes.includes('Warframe'))
    .map((mod) => ({ mod, weapon: defined(mod.classes.map((modClass) => weaponFor(snapshot, modClass)).find(Boolean)) }))
    .filter((entry) => entry.weapon);
}

/** Conditional card lines that the given stack mode leaves off (on), per mod, on a weapon that takes it. */
function conditionalLines(snapshot: Snapshot, state: 'off' | 'on', build: Partial<Build>): string[] {
  return conditionalWeaponMods(snapshot).flatMap(({ mod, weapon }) => {
    const resolved = resolveBuild(snapshot, { weapon: weapon.name, mods: [mod.name], ...build });
    return mod.effects
      .filter((effect) => effect.condition && !isMovementEffect(effect))
      .filter((effect) => resolved.inactiveConditions.some((entry) => entry.startsWith(`${mod.name}: ${effect.raw}`)) === (state === 'off'))
      .map((effect) => `${mod.name} on ${weapon.name}: ${effect.raw}`);
  });
}

void test('snapshot: every conditional weapon mod finds a weapon that takes it', () => {
  const orphans = Object.values(snap.mods)
    .filter((mod) => mod.effects.some((effect) => effect.condition && !isMovementEffect(effect)) && !mod.classes.includes('Warframe'))
    .filter((mod) => !mod.classes.some((modClass) => weaponFor(snap, modClass)))
    .map((mod) => mod.name);
  assert.deepEqual(orphans, []);
});

void test('snapshot: stack mode none turns every conditional effect of every weapon mod off', () => {
  assert.deepEqual(conditionalLines(snap, 'on', { stackMode: 'none' }), []);
});

void test('snapshot: stack mode max with every switch on and head hits turns every conditional effect on', () => {
  const allSwitches = { aiming: true, sliding: true, airborne: true, firstShot: true, throwing: true, mercyOpen: true, enemyLifted: true, wallLatched: true };
  assert.deepEqual(conditionalLines(snap, 'off', { stackMode: 'max', hit: 'head', conditions: allSwitches }), []);
});

void test('snapshot: every effect value is a finite, non-zero number', () => {
  const bad = Object.values(snap.mods).flatMap((mod) => mod.effects
    .filter((effect) => !Number.isFinite(effect.value) || effect.value === 0)
    .map((effect) => `${mod.name}: ${effect.raw} = ${String(effect.value)}`));
  assert.deepEqual(bad, []);
});

void test('snapshot: every stack cap is a whole number of at least 1', () => {
  const bad = Object.values(snap.mods).flatMap((mod) => mod.effects
    .filter((effect) => effect.maxStacks !== undefined && !(Number.isInteger(effect.maxStacks) && effect.maxStacks >= 1))
    .map((effect) => `${mod.name}: ${effect.raw} caps at ${String(effect.maxStacks)}`));
  assert.deepEqual(bad, []);
});

void test('snapshot: every mod has a whole, non-negative max rank', () => {
  const bad = Object.values(snap.mods).filter((mod) => !(Number.isInteger(mod.maxRank) && mod.maxRank >= 0)).map((mod) => `${mod.name}: ${String(mod.maxRank)}`);
  assert.deepEqual(bad, []);
});

void test('snapshot: every mod name is unique ignoring letter case', () => {
  const names = Object.values(snap.mods).map((mod) => mod.name.toLowerCase());
  assert.deepEqual(names.filter((name, index) => names.indexOf(name) !== index), []);
});

/**
 * Mods whose stored effects differ from a re-parse of their card text, on purpose:
 * build-data adds rules no stat line states, or the engine computes the effect.
 */
const NOT_FROM_CARD_TEXT: Record<string, string> = {
  'Primary Acuity': 'the multishot lock is a rule, not a stat line',
  'Pistol Acuity': 'the multishot lock is a rule, not a stat line',
  'Semi-Pistol Cannonade': 'build-data adds the fire-rate lock and the semi-auto requirement',
  'Semi-Rifle Cannonade': 'build-data adds the fire-rate lock and the semi-auto requirement',
  'Semi-Shotgun Cannonade': 'build-data adds the fire-rate lock and the semi-auto requirement',
  'Necrophagic Vigor': 'the engine computes it from the frame\'s Health (traits.ts necrophagicVigor)',
};

/** Mods whose stored effects are not what the parser reads from their card text today. */
function parserDrift(snapshot: Snapshot): string[] {
  const strip = (effects: Effect[]) => JSON.stringify(effects.map(({ raw: _raw, ...rest }) => rest));
  return Object.values(snapshot.mods)
    .filter((mod) => !(mod.name in NOT_FROM_CARD_TEXT))
    .filter((mod) => strip(parseModEffects([[mod.description]]).effects) !== strip(mod.effects))
    .map((mod) => mod.name);
}

void test('snapshot: the parser reads every other mod\'s card text into exactly the stored effects', () => {
  // A parser change that alters any mod shows up here by name; rebuild the snapshot on purpose if the change is right.
  assert.deepEqual(parserDrift(snap), []);
});

void test('Acuity mods keep multishot at the weapon\'s own, whatever adds to it or takes from it (#326)', () => {
  // Wiki, Primary Acuity: "will set weapon's Multishot to its default ignoring other bonuses, even negative effects (e.g. Rifle Riven Mod)".
  const multishot = (build: Parameters<typeof resolve>[0]): number => resolve({ stackMode: 'max', ...build }).multishot;
  assert.equal(multishot({ weapon: 'Braton', mods: ['Primary Acuity', 'Split Chamber', 'Vigilante Armaments'] }), 1);
  assert.equal(multishot({ weapon: 'Lex', mods: ['Pistol Acuity', 'Barrel Diffusion'] }), 1);
  assert.equal(multishot({ weapon: 'Braton', mods: ['Primary Acuity', 'Galvanized Chamber'], riven: { stats: ['multishot', 'damage'] } }), 1);
  // A weapon that fires several projectiles on its own keeps them.
  const own = Object.values(snap.weapons).filter((weapon) => weapon.type === 'Pistol' && weapon.stats.multishot > 1).map((weapon) => weapon.name);
  assert.ok(own.length > 0);
  const penalty = { stats: ['damage', 'crit-chance'], malus: 'multishot' };
  for (const weapon of own) {
    const { multishot: base } = snap.weapons[weapon].stats;
    assert.equal(multishot({ weapon, mods: ['Pistol Acuity', 'Barrel Diffusion'] }), base, weapon);
    assert.equal(multishot({ weapon, mods: ['Pistol Acuity'], riven: penalty }), base, `${weapon}, riven with a multishot penalty`);
  }
  close(multishot({ weapon: 'Braton', mods: ['Split Chamber'] }), 1.9);
});

void test('a multishot bonus that an Acuity mod ignores is named in the warnings (#326)', () => {
  const warned = (mods: string[]): boolean => resolve({ weapon: 'Braton', mods }).warnings.some((warning) => warning.includes('multishot cannot be modified'));
  assert.deepEqual([warned(['Primary Acuity', 'Split Chamber']), warned(['Primary Acuity']), warned(['Split Chamber'])], [true, false, false]);
});

void test('snapshot: Cannonade mods lock the fire rate and need a semi-auto trigger', () => {
  assert.deepEqual(cardOf('Semi-Rifle Cannonade'), ['baseDamage +2.4', 'punchThrough +1.5 flat', 'fireRateLock +1', 'requiresSemiTrigger +1']);
});


// #112: an "On Critical Hit" arcane never triggers on a build that cannot crit, even in max stack mode.
// No melee weapon has 0% since Dark Split-Sword lost its placeholder stats (#463), hence the made-up one.
void test('Arcane Fury on a blade with 0% crit: no damage in max mode, listed as never crits', () => {
  const { Skana: skana } = snap.weapons;
  const blunt = { ...snap, weapons: { ...snap.weapons, Blunt: { ...skana, name: 'Blunt', stats: { ...skana.stats, critChance: 0 } } } };
  const fury = resolveBuild(blunt, { weapon: 'Blunt', mods: [], warframeArcanes: ['Arcane Fury'], stackMode: 'max' });
  assert.equal(fury.bonusTotals.baseDamage ?? 0, 0);
  assert.deepEqual(fury.inactiveConditions, ['Arcane Fury: +180% Melee Damage to Melee Weapons for 18s (this build never crits)']);
});

void test('Arcane Fury on Skana (crits): +180% damage in max mode', () => {
  assert.equal(resolve({ weapon: 'Skana', mods: [], warframeArcanes: ['Arcane Fury'], stackMode: 'max' }).bonusTotals.baseDamage, 1.8);
});

void test('Sensate Rounds + Rupture on Soma Prime: the Tau and Rupture\'s Impact share become Bind (#181)', () => {
  const tauOnly = resolveBuild(snap, { weapon: 'Soma Prime', mods: ['Sensate Rounds'], quantize: false }).damage.perProjectile;
  const paired = resolveBuild(snap, { weapon: 'Soma Prime', mods: ['Sensate Rounds', 'Rupture'], quantize: false });
  const damage = paired.damage.perProjectile;
  const impact = snap.weapons['Soma Prime'].stats.impact;
  close(damage.bind ?? 0, defined(tauOnly.tau) + impact * 1.5);
  close(damage.impact ?? 0, impact);
  assert.equal(damage.tau ?? 0, 0);
  assert.ok(paired.traitLines.some((line) => line.includes('Bind')), paired.traitLines.join('; '));
});
