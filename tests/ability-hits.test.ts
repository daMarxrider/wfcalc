/**
 * What one cast deals, from each ability's wiki page at max rank and 100% Strength, Duration and Range (#484).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { abilityCast, type AbilityCast, type AbilityCastOptions } from '../src/engine/ability.ts';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();
const close = (actual: number, expected: number): void => { assert.ok(Math.abs(actual - expected) < 1e-6, `${String(actual)} != ${String(expected)}`); };
const cast = (ability: string, options: AbilityCastOptions = {}): AbilityCast => abilityCast(snapshot, ability, options);
/** Against 2,700 armour: 90% less damage, but for True damage. */
const onBombard = (ability: string, options: AbilityCastOptions = {}) => defined(cast(ability, { enemy: 'Bombard', level: 150, ...options }).target);
const procs = (ability: string, options: AbilityCastOptions = {}): string[] => onBombard(ability, options).statusProcs.map((proc) => `${String(proc.stacks)} ${proc.type}`);

void test('Grasp of Lohk: 50 x Strength x enemy level a shot, 6 weapons firing once a second for 12 s', () => {
  // The page's example: 50 x (1 + 0.3) x 100 = 6,500 per attack.
  close(cast('Grasp of Lohk', { level: 100, strength: 130 }).scaledDamage, 6500);
  close(cast('Grasp of Lohk', { level: 100 }).totalDamage, 50 * 100 * 6 * 12);
  close(cast('Grasp of Lohk').scaledDamage, 50 * 30); // the default level
  // The weapons share their shots over the targets.
  const [one, six] = [1, 6].map((targets) => onBombard('Grasp of Lohk', { targets }).totalPerCast);
  assert.equal(six, one);
});

void test('Blaze Artillery: 9 shots, each hit adding 100%, all with a Heat status', () => {
  // The page's example: 500, then 1000, then 1500, then 2000; nine of them are 500 x 45.
  close(cast('Blaze Artillery').totalDamage, 22500);
  close(cast('Blaze Artillery', { strength: 200 }).totalDamage, 45000);
  assert.deepEqual(procs('Blaze Artillery'), ['9 heat']);
  // Each Heat status ticks 6 times for half of its own shot, + 1 a proc before the half.
  close(onBombard('Blaze Artillery').statusPerCast, (22500 + 9) * 0.5 * 6 * 0.1);
});

void test('Spores: 3 spores, 10 damage a second each, growing by 2 every second', () => {
  // 10 + 12 + ... + 28 = 190 a spore in 10 s.
  close(cast('Spores').totalDamage, 570);
  close(cast('Spores', { strength: 200 }).totalDamage, 1140);
});

void test('Discharge: 1,200 a second, for a lone target only after 4.5 of the 6 s', () => {
  assert.equal(cast('Discharge').radius, 20);
  close(cast('Discharge').totalDamage, 1800);
  close(cast('Discharge', { targets: 2 }).totalDamage, 7200);
  // Damage and stun fall alike: at 5 m x0.875, so 5.25 s of stun.
  close(cast('Discharge', { distance: 5 }).totalDamage, 1200 * 0.875 * 0.75);
  // "If total stun duration is shorter than 4.5 seconds, affected target will take no damage."
  const edge = onBombard('Discharge', { distance: 20 });
  assert.deepEqual([edge.perCast, edge.castsToKill], [0, null]);
});

void test('Virulence: 200 Puncture and 100 Viral a second for 5 s, both times 1 + Mutation stacks', () => {
  const plain = cast('Virulence');
  assert.deepEqual(plain.ticks, { perSecond: 100, damageType: 'viral', seconds: 5 });
  close(plain.totalDamage, 700);
  // The page's example: 200 x (1 + 0.15 + 0.3) x (1 + 100).
  const stacked = cast('Virulence', { mutation: 100, strength: 145 });
  close(stacked.scaledDamage, 29290);
  close(stacked.totalDamage, 700 * 1.45 * 101);
  close(cast('Rhino Stomp', { mutation: 100 }).totalDamage, 1600);
});

void test('Shuriken and Null Star: every projectile on one target, shared by more', () => {
  close(cast('Shuriken').totalDamage, 5 * 750);
  close(cast('Null Star').totalDamage, 12 * 300);
  assert.deepEqual(procs('Null Star'), ['12 blast']);
  // A Blast status deals 30% of its hit when it goes off.
  close(onBombard('Null Star').statusPerCast, 12 * 300 * 0.3 * 0.1);
  for (const ability of ['Shuriken', 'Null Star']) assert.equal(onBombard(ability, { targets: 5 }).totalPerCast, onBombard(ability).perCast);
});

void test('Rhino Stomp: a second hit of 800 within 5 m', () => {
  close(cast('Rhino Stomp', { distance: 5 }).totalDamage, 1600);
  close(cast('Rhino Stomp', { distance: 5.1 }).totalDamage, 800);
});

void test('Aquablades: "a trio of hits", 2,250 Slash with 3 Slash procs', () => {
  close(cast('Aquablades').totalDamage, 2250);
  assert.deepEqual(procs('Aquablades'), ['3 slash']);
  // The page's 4,725 True damage, and the + 1 a proc of the Bleed formula.
  close(onBombard('Aquablades').statusPerCast, 4725 + 3 * 0.35 * 6);
});

void test('Avalanche: 15 m, 6 Cold statuses on cast and 10 with the pulse', () => {
  const avalanche = cast('Avalanche', { enemy: 'Bombard', level: 150 });
  assert.equal(avalanche.radius, 15);
  assert.deepEqual(procs('Avalanche'), ['6 cold', '10 cold']);
  assert.ok(!avalanche.notes.some((note) => note.includes('health damage x')), 'only Viral raises the damage to health');
});

void test('Shock guarantees an Electricity status', () => {
  assert.deepEqual(procs('Shock'), ['1 electricity']);
  close(onBombard('Shock').statusPerCast, 201 * 0.5 * 6 * 0.1);
});

void test('Miasma deals 400% to enemies with Spores', () => {
  close(cast('Miasma').totalDamage, 900);
  close(cast('Miasma', { mode: 'spores' }).totalDamage, 3600);
});

void test("Inferno's ring: 350 a second without Immolation heat, 700 at full heat", () => {
  assert.equal(cast('Inferno').ticks?.perSecond, 350);
  close(cast('Inferno').totalDamage, 2500 + 350 * 15);
  close(cast('Inferno', { mode: 'full-heat' }).totalDamage, 2500 + 700 * 15);
});

void test('Psychic Bolts: 11 s, and shields lose the same 80%', () => {
  const bolts = cast('Psychic Bolts');
  assert.equal(bolts.durationSeconds, 11);
  close(defined(bolts.shieldStrip), 0.8);
  assert.equal(cast('Psychic Bolts', { strength: 125, enemy: 'Crewman' }).shieldStrip, 1);
  assert.equal(cast('Avalanche').shieldStrip, null);
});

void test('Thermal Sunder: one hit; on another Warframe as with half a battery', () => {
  assert.equal(cast('Thermal Sunder').perSecond, false);
  assert.deepEqual(procs('Thermal Sunder'), ['1 cold']);
  close(cast('Thermal Sunder', { mode: 'helminth' }).totalDamage, 450);
  close(cast('Thermal Sunder', { mode: 'helminth-heat' }).totalDamage, 900);
  assert.deepEqual(procs('Thermal Sunder', { mode: 'helminth-heat' }), ['1 heat']);
});

void test('Polarize deals what it drains as True damage, past the armour', () => {
  assert.equal(onBombard('Polarize').perCast, 400);
  assert.equal(onBombard('Polarize').armorReduction, 0);
  // 2,700 armour are 2,700 damage at most, less than the health: it never kills alone.
  assert.equal(onBombard('Polarize').castsToKill, null);
  // 500 armour at level 1: no more to drain at 200% Strength (800), and enough for the 300 health.
  const low = onBombard('Polarize', { level: 1, strength: 200 });
  assert.deepEqual([low.perCast, low.castsToKill], [500, 1]);
  // Shields without armour are drained, but the health is not touched; without either nothing happens.
  const crewman = defined(cast('Polarize', { enemy: 'Crewman', level: 50 }).target);
  assert.deepEqual([crewman.shieldPerCast, crewman.perCast, crewman.castsToKill], [400, 0, null]);
  assert.equal(defined(cast('Polarize', { enemy: 'Charger', level: 50 }).target).perCast, 0);
});

void test('Ability Damage shards: +10% (Tauforged +15%) on enemies that have the status, added up over the colours', () => {
  const shards = [
    { color: 'violet', bonus: 'abilityDamage' }, { color: 'violet', bonus: 'abilityDamage' }, { color: 'topaz', bonus: 'abilityDamage' },
    { color: 'emerald', bonus: 'abilityDamage', tauforged: true }, { color: 'crimson', bonus: 'abilityStrength' },
  ] as const;
  const total = (statuses: string[]): number => cast('Crush', { strength: 200, shards: [...shards], statuses }).totalDamage;
  close(total([]), 3000);
  // The page's example: 2 Violet and 1 Topaz on an enemy with both statuses are 30%.
  close(total(['electricity', 'radiation']), 3000 * 1.3);
  close(total(['corrosive']), 3000 * 1.15);
  assert.throws(() => total(['viral']), /unknown target status: viral/);
  // The bonus is on damage, not on a strip.
  close(defined(cast('Avalanche', { shards: [...shards], statuses: ['electricity'] }).armorStrip?.fraction), 0.6);
});
