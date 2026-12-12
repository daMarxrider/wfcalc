/**
 * Update 45 Tau expansion (#181, #183, #184): Sensate mods add Tau, and a mod's Tau plus a mod's
 * Impact / Puncture / Slash combine into Bind / Marrow / Rend. Synthetic weapons and mods, so the
 * rules are tested without the Sensate mods in the snapshot.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuild as resolveQuantized, type Build } from '../src/engine/build.ts';
import { elementalOrders, type TauRole } from '../src/engine/element-orders.ts';
import { hitEnemy, statusProcs } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { marrowNote } from '../src/engine/marrow.ts';
import { procRates, sustainedPulls } from '../src/engine/dot.ts';
import type { EnemyData } from '../src/types.ts';
import { close, mod, snapshot, weapon } from './builders.ts';

const resolveBuild = (snap: Parameters<typeof resolveQuantized>[0], build: Build) => resolveQuantized(snap, { quantize: false, ...build });

const sensate = mod('Sensate Rounds', 5, ['+90% Tau']);
const rupture = mod('Rupture', 5, ['+30% Impact']);
const piercingHit = mod('Piercing Hit', 5, ['+30% Puncture']);
const sawtooth = mod('Sawtooth Clip', 5, ['+120% Slash']);
const hellfire = mod('Hellfire', 5, ['+90% Heat']);
const mods = [sensate, rupture, piercingHit, sawtooth, hellfire];

void test('Tau from a Sensate mod and an Impact mod become Bind; the base Impact stays Impact', () => {
  const snap = snapshot([weapon({ impact: 10, puncture: 20, slash: 70 })], mods);
  const alone = resolveBuild(snap, { weapon: 'Test Weapon', mods: ['Sensate Rounds'] }).damage.perProjectile;
  close(alone.tau ?? 0, 90);               // 100 x 90%, no physical mod: stays Tau
  const paired = resolveBuild(snap, { weapon: 'Test Weapon', mods: ['Sensate Rounds', 'Rupture'] });
  const damage = paired.damage.perProjectile;
  close(damage.bind ?? 0, 90 + 3);         // Tau 90 + Rupture's 10 x 30%
  close(damage.impact ?? 0, 10);           // the weapon's own Impact does not combine
  assert.equal(damage.tau ?? 0, 0);
  close(damage.puncture ?? 0, 20);
  assert.ok(paired.traitLines.some((line) => line.includes('Bind')), paired.traitLines.join('; '));
});

void test('Puncture mod + Tau = Marrow, Slash mod + Tau = Rend', () => {
  const snap = snapshot([weapon({ impact: 10, puncture: 20, slash: 70 })], mods);
  const marrow = resolveBuild(snap, { weapon: 'Test Weapon', mods: ['Piercing Hit', 'Sensate Rounds'] }).damage.perProjectile;
  close(marrow.marrow ?? 0, 90 + 6);
  close(marrow.puncture ?? 0, 20);
  const rend = resolveBuild(snap, { weapon: 'Test Weapon', mods: ['Sensate Rounds', 'Sawtooth Clip'] }).damage.perProjectile;
  close(rend.rend ?? 0, 90 + 84);
  close(rend.slash ?? 0, 70);
});

// Assumption (#181 open question 2): Tau pairs with the first physical mod in slot order only.
void test('Tau pairs with the first physical mod in slot order; the other stays physical', () => {
  const snap = snapshot([weapon({ impact: 10, puncture: 20, slash: 70 })], mods);
  const first = resolveBuild(snap, { weapon: 'Test Weapon', mods: ['Piercing Hit', 'Sensate Rounds', 'Rupture'] }).damage.perProjectile;
  close(first.marrow ?? 0, 96);
  close(first.impact ?? 0, 13);
  assert.equal(first.bind ?? 0, 0);
  const swapped = resolveBuild(snap, { weapon: 'Test Weapon', mods: ['Rupture', 'Sensate Rounds', 'Piercing Hit'] }).damage.perProjectile;
  close(swapped.bind ?? 0, 93);
  close(swapped.puncture ?? 0, 26);
});

void test('Tau does not combine with elements, and a weapon without base physical damage keeps its Tau', () => {
  const snap = snapshot([weapon({ impact: 10, puncture: 20, slash: 70 }), weapon({ tau: 100 }, { id: 'Haalvu', name: 'Haalvu' })], mods);
  const heat = resolveBuild(snap, { weapon: 'Test Weapon', mods: ['Hellfire', 'Sensate Rounds'] }).damage.perProjectile;
  close(heat.heat ?? 0, 90);
  close(heat.tau ?? 0, 90);
  // Haalvu: Rupture adds nothing (no base Impact), so the Sensate Tau has nothing to pair with.
  const haalvu = resolveBuild(snap, { weapon: 'Haalvu', mods: ['Rupture', 'Sensate Rounds'] }).damage.perProjectile;
  close(haalvu.tau ?? 0, 190);
  assert.equal(haalvu.bind ?? 0, 0);
});

// Assumption (#181 open question 4): a riven's physical stat counts as a physical mod.
void test('a riven Impact stat pairs with Tau like an Impact mod', () => {
  const snap = snapshot([weapon({ impact: 10, puncture: 20, slash: 70 })], mods);
  const riven = { stats: ['impact', 'multishot'], values: { impact: 100, multishot: 50 } };
  const damage = resolveBuild(snap, { weapon: 'Test Weapon', mods: ['Sensate Rounds'], riven }).damage.perProjectile;
  close(damage.bind ?? 0, 90 + 10);
  close(damage.impact ?? 0, 10);
});

// Only positive physical mods are summed, so a riven's negative Impact can leave less Impact than
// they add: no more than is there moves, and Impact never goes below zero.
void test('a negative riven Impact caps what moves into Bind', () => {
  const heavyRupture = mod('Heavy Rupture', 5, ['+150% Impact']);
  const snap = snapshot([weapon({ impact: 10, puncture: 20, slash: 70 })], [sensate, heavyRupture]);
  const riven = { stats: ['damage', 'multishot'], malus: 'impact', values: { damage: 100, multishot: 10, impact: -120 } };
  const damage = resolveBuild(snap, { weapon: 'Test Weapon', mods: ['Sensate Rounds', 'Heavy Rupture'], riven }).damage.perProjectile;
  // Impact 10 x (1 + 150% - 120%) x 2 = 26 is all there is; Tau 100 x 90% x 2 = 180.
  close(damage.impact ?? 0, 0);
  close(damage.bind ?? 0, 26 + 180);
});

void test('Coda Motovore\'s x6 physical mods move x6 into Bind', () => {
  const snap = snapshot([weapon({ impact: 10, puncture: 20, slash: 70 }, { id: 'Coda Motovore', name: 'Coda Motovore' })], mods);
  const damage = resolveBuild(snap, { weapon: 'Coda Motovore', mods: ['Sensate Rounds', 'Rupture'] }).damage.perProjectile;
  // A Coda weapon also gets its 60% Heat bonus element: the base is 160, so Tau is 144.
  close(damage.bind ?? 0, 10 * 0.3 * 6 + 160 * 0.9);
  close(damage.impact ?? 0, 10);
});

void test('quantization rounds the combined type like any other, and no zero Tau is left', () => {
  const snap = snapshot([weapon({ impact: 10, puncture: 20, slash: 70 })], mods);
  const damage = resolveQuantized(snap, { weapon: 'Test Weapon', mods: ['Sensate Rounds', 'Rupture'] }).damage.perProjectile;
  // Each type to the nearest 1/32 of 100: Bind 93 -> 93.75, Impact 10 -> 9.375.
  close(damage.bind ?? 0, 93.75);
  close(damage.impact ?? 0, 9.375);
  assert.equal('tau' in damage, false);
});

void test('a weapon\'s own Tau stays Tau next to a Sensate + Slash mod pair', () => {
  const bleed = mod('Bleed', 5, ['+150% Slash']);
  const snap = snapshot([weapon({ slash: 50, tau: 50 })], [sensate, bleed]);
  const damage = resolveBuild(snap, { weapon: 'Test Weapon', mods: ['Sensate Rounds', 'Bleed'] }).damage.perProjectile;
  close(damage.tau ?? 0, 50);
  close(damage.rend ?? 0, 50 * 1.5 + 100 * 0.9);
  close(damage.slash ?? 0, 50);
});

const slashTarget: EnemyData = {
  id: 'Armoured', name: 'Armoured', faction: 'Grineer', healthClass: 'Grineer', kind: null, baseLevel: 1,
  health: 3000, shield: 0, armor: 500, pools: [{ type: 'Cloned Flesh', category: 'health', amount: 3000 }, { type: 'Alloy Armor', category: 'armor', amount: 500 }],
  toxinBypassesShields: false,
};

// #184: Rend is not Slash. Pairing a Slash mod with Sensate trades the Slash bleed of that share for a dead status.
void test('a Slash weapon with Sensate + a Slash mod kills slower than with the Slash mod alone', () => {
  const snap = snapshot([weapon({ slash: 100, statusChance: 0.6, fireRate: 5, magazineSize: 100 })], mods, [slashTarget]);
  const scaled = scaleEnemy(snap, slashTarget, 50);
  const kill = (modList: string[]) => hitEnemy(snap, resolveBuild(snap, { weapon: 'Test Weapon', mods: modList }), scaled).timeToKill ?? Infinity;
  const slashOnly = kill(['Sawtooth Clip', 'Hellfire']);
  const withSensate = kill(['Sawtooth Clip', 'Hellfire', 'Sensate Rounds']);
  assert.ok(withSensate > slashOnly, `Rend build ${String(withSensate)} s vs Slash build ${String(slashOnly)} s`);
});

// Update 45 gap check (#181): Sump Dazannah is weak to Tau, so the modifier table must read a Tau row.
void test('a Tau row in the faction modifier table applies; Bind stays neutral without one', () => {
  const snap = snapshot([weapon({ impact: 10, puncture: 20, slash: 70 })], mods, [slashTarget]);
  snap.modifiers.tau = { Grineer: 50 };
  const scaled = scaleEnemy(snap, slashTarget, 1);
  const multiplier = (modList: string[], type: string) => hitEnemy(snap, resolveBuild(snap, { weapon: 'Test Weapon', mods: modList }), scaled)
    .breakdown.find((entry) => entry.type === type)?.healthMultiplier ?? 0;
  const tau = multiplier(['Sensate Rounds'], 'tau');
  const bind = multiplier(['Sensate Rounds', 'Rupture'], 'bind');
  close(tau / bind, 1.5);
});

// #183 / #184: the combined statuses take a share of the status rolls.
void test('Bind takes its share of the status procs', () => {
  const snap = snapshot([weapon({ impact: 10, puncture: 20, slash: 70, statusChance: 1 })], mods);
  const procs = statusProcs(resolveBuild(snap, { weapon: 'Test Weapon', mods: ['Sensate Rounds', 'Rupture'] }));
  close(procs.find((entry) => entry.type === 'bind')?.procs ?? 0, 93 / 193);
  assert.equal(procs.some((entry) => entry.type === 'tau'), false);
});

void test('brute force tries each physical mod as the one a Tau mod pairs with', () => {
  const roles: Record<string, TauRole> = { 'Sensate Rounds': 'tau', Rupture: 'impact', 'Piercing Hit': 'puncture', 'Sawtooth Clip': 'slash' };
  const roleOf = (name: string): TauRole => roles[name] ?? null;
  const none = () => null;
  const leaders = (names: string[]) => elementalOrders(names.map((name) => ({ name })), none, [], roleOf)
    .map((order) => order.map((entry) => roleOf(entry.name)).find((role) => role !== null && role !== 'tau'));
  // The build's own leader first, then each other physical type once.
  assert.deepEqual(leaders(['Piercing Hit', 'Sensate Rounds', 'Rupture', 'Serration']), ['puncture', 'impact']);
  assert.deepEqual(leaders(['Sensate Rounds', 'Rupture', 'Piercing Hit', 'Sawtooth Clip']), ['impact', 'puncture', 'slash']);
  // No Tau mod, or one physical type: nothing to choose.
  assert.equal(leaders(['Piercing Hit', 'Rupture']).length, 1);
  assert.equal(leaders(['Sensate Rounds', 'Rupture']).length, 1);
});

// #183: Marrow redirects damage taken, nothing in the kill: the hit only reports what the slot buys.
void test('a Marrow build reports its redirection at the stacks one enemy collects before the kill', () => {
  const snap = snapshot([weapon({ impact: 10, puncture: 20, slash: 70, statusChance: 0.6, fireRate: 5, magazineSize: 100 })], mods, [slashTarget]);
  const marrowLine = (level: number, modList: string[]) => hitEnemy(snap, resolveBuild(snap, { weapon: 'Test Weapon', mods: modList }), scaleEnemy(snap, slashTarget, level))
    .warnings.find((line) => line.startsWith('Marrow:'));
  assert.equal(marrowLine(200, ['Sensate Rounds']), undefined);   // Tau alone stays Tau: no Marrow
  assert.match(marrowLine(200, ['Piercing Hit', 'Sensate Rounds']) ?? '', /^Marrow: 50% damage redirection at 8 stacks/);
  assert.match(marrowLine(1, ['Piercing Hit', 'Sensate Rounds']) ?? '', /^Marrow: 30% damage redirection at 4 stacks/);   // 15% + 3 x 5%
  // Steady estimate: the stacks belong to the kill time the hit reports, not an earlier pass.
  const build = resolveBuild(snap, { weapon: 'Test Weapon', mods: ['Piercing Hit', 'Sensate Rounds'] });
  const rates = procRates(build, sustainedPulls(build), 0)('marrow');
  for (const level of [1, 3, 10]) {
    const steady = hitEnemy(snap, build, scaleEnemy(snap, slashTarget, level), { steadyStatus: true });
    const stacks = Math.min(8, Math.floor((rates.natural + rates.forced) * (steady.timeToKill ?? Infinity)));
    assert.ok(steady.warnings.includes(marrowNote(rates.natural + rates.forced, steady.timeToKill)), `level ${String(level)}: ${steady.warnings.join('; ')}`);
    assert.ok(steady.warnings.some((line) => line.includes(`at ${String(stacks)} stack`)));
  }
  assert.match(marrowNote(0, 10), /no proc expected/);
  assert.match(marrowNote(0.5, null), /50% damage redirection at 8 stacks/);   // never kills: the cap
});
