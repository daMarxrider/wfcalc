/**
 * Edge cases: stats pushed to or below zero, limits the wiki states, and lookups that find nothing.
 *
 * The test rifle: 100 Impact, 20% crit, 2x crit multiplier, 10% status, 2 shots/s, 10 rounds,
 * 1 s reload, multishot 1. Quantization is off so the formulas show unrounded.
 *
 * The negative values are real: a rifle riven's negative stat reaches -148.5% Critical Chance, -163.4%
 * Damage, -89.1% Multishot and -59.4% Fire Rate, doubled on bows (wiki: Riven Mods, rifle table).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuild as resolveQuantized, type Build } from '../src/engine/build.ts';
import { hitEnemy, statusProcs } from '../src/engine/damage.ts';
import { impactHitRatio } from '../src/engine/dot.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { critTierAverage } from '../src/engine/hit.ts';
import { critTierAverage as gpuCritTierAverage } from '../src/web/gpu-search.js';
import { abilityCast } from '../src/engine/ability.ts';
import { findRivenAttribute, rivenClass, rivenEffects } from '../src/engine/riven.ts';
import { findEnemy, findWeapon, loadSnapshot } from '../src/data.ts';
import type { EnemyData, ModData, WeaponData } from '../src/types.ts';
import { close, mod, snapshot, weapon } from './builders.ts';

const resolve = (weapons: WeaponData[], mods: ModData[], build: Partial<Build> = {}) =>
  resolveQuantized(snapshot(weapons, mods), { weapon: 'Test Weapon', mods: mods.map((entry) => entry.name), quantize: false, ...build });

const rifle = () => weapon({ impact: 100 });
const bow = () => weapon({ impact: 100, fireRate: 1 }, { type: 'Bow', modClasses: ['Rifle', 'Bow'] });
const dummy: EnemyData = {
  id: 'Dummy', name: 'Dummy', faction: 'grineer', healthClass: 'Grineer', kind: 'Grineer', baseLevel: 1,
  health: 1_000_000, shield: 0, armor: 0, pools: [{ type: 'Neutral Flesh', category: 'health', amount: 1_000_000 }], toxinBypassesShields: true,
};
/** The steady status damage entries of these mods on `gun` against the unarmoured dummy. */
function dotOf(gun: WeaponData, mods: ModData[]) {
  const snap = snapshot([gun], mods, [dummy]);
  const resolved = resolveQuantized(snap, { weapon: 'Test Weapon', mods: mods.map((entry) => entry.name), quantize: false });
  return hitEnemy(snap, resolved, scaleEnemy(snap, dummy, 1)).dot;
}

// ------------------------------------------------------------- critical chance at or below zero

void test('critical chance below zero is 0%: the average hit is the non-critical hit (100), not less', () => {
  const resolved = resolve([rifle()], [mod('Riven Malus', 5, ['-150% Critical Chance'])]);
  assert.equal(resolved.critChance, 0);
  close(resolved.averageShotDamage, 100);
});

void test('critical chance at exactly -100% is 0%', () => {
  assert.equal(resolve([rifle()], [mod('Riven Malus', 5, ['-100% Critical Chance'])]).critChance, 0);
});

void test('a small critical chance penalty still scales the base (20% x (1 - 0.5) = 10%)', () => {
  close(resolve([rifle()], [mod('Riven Malus', 5, ['-50% Critical Chance'])]).critChance, 0.1);
});

void test('no crit ever happens at 0% crit chance: 10 pellets have no chance of one', () => {
  const resolved = resolve([weapon({ impact: 100, multishot: 10 })], [mod('Riven Malus', 5, ['-150% Critical Chance'])]);
  assert.equal(resolved.critVariance.atLeastOneCrit, 0);
  assert.equal(resolved.critVariance.expectedCrits, 0);
});

void test('Hunter Munitions with critical chance below zero: no Slash procs at all', () => {
  const hunterMunitions = mod('Hunter Munitions', 5, ['+30% chance to apply on Critical'], { classes: ['Primary'] });
  const dot = dotOf(weapon({ impact: 100, statusChance: 0 }), [mod('Riven Malus', 5, ['-150% Critical Chance']), hunterMunitions]);
  assert.equal(dot.find((entry) => entry.type === 'slash')?.procsPerSecond ?? 0, 0);
});

void test('a critical multiplier below zero: every hit crits and deals nothing, not negative damage', () => {
  const resolved = resolve([weapon({ impact: 100, critChance: 1 })], [mod('Riven Malus', 5, ['-150% Critical Damage'])]);
  assert.equal(resolved.averageShotDamage, 0);
});

// ------------------------------------------------------------- crit tiers (wiki: Damage/Calculation)

void test('crit chance above 100%: average = 1 + CC x (CM - 1), so 250% at 2x is 3.5x (wiki)', () => {
  close(resolve([weapon({ impact: 100, critChance: 2.5 })], []).averageShotDamage, 350);
});

void test('crit chance of exactly 100%: every hit is a yellow crit (2x)', () => {
  close(resolve([weapon({ impact: 100, critChance: 1 })], []).averageShotDamage, 200);
});

void test('the wiki\'s crit chance example: 12% x (1 + 150% + 135%) = 46.2%', () => {
  const pointStrike = mod('Point Strike', 5, ['+150% Critical Chance']);
  const argon = mod('Scope Test', 5, ['+135% Critical Chance']);
  close(resolve([weapon({ impact: 100, critChance: 0.12 })], [pointStrike, argon]).critChance, 0.462);
});

void test('the wiki\'s crit damage example: 1.6 x (1 + 1.2 + 1.2) = 5.44', () => {
  const vitalSense = mod('Vital Sense', 5, ['+120% Critical Damage']);
  const bladed = mod('Bladed Test', 5, ['+120% Critical Damage']);
  close(resolve([weapon({ impact: 100, critMultiplier: 1.6 })], [vitalSense, bladed]).critMultiplier, 5.44);
});

void test('the base crit multiplier is stored in 32/4095 steps: 2.0 x 2.2 shows as 4.4011 (wiki)', () => {
  const snap = snapshot([weapon({ impact: 100, critMultiplier: 2 })], [mod('Vital Sense', 5, ['+120% Critical Damage'])]);
  const resolved = resolveQuantized(snap, { weapon: 'Test Weapon', mods: ['Vital Sense'] });
  close(resolved.critMultiplier, (256 * 32 / 4095) * 2.2);
  assert.equal(resolved.critMultiplier.toFixed(4), '4.4011');
});

// ------------------------------------------------------------- damage, multishot, status chance below zero

void test('damage below -100% is no damage, never negative', () => {
  const resolved = resolve([rifle()], [mod('Riven Malus', 5, ['-163% Damage'])]);
  assert.equal(resolved.shotDamage, 0);
  assert.equal(resolved.burstDps, 0);
  assert.equal(resolved.sustainedDps, 0);
});

void test('a damage penalty is additive with Serration before the floor (1 + 1.65 - 1.63 = 1.02)', () => {
  const resolved = resolve([rifle()], [mod('Serration', 10, ['+165% Damage']), mod('Riven Malus', 5, ['-163% Damage'])]);
  close(resolved.shotDamage, 102);
});

void test('a multishot curse stops at 1: -89.1% (the worst riven roll) on a single-shot rifle changes nothing', () => {
  assert.equal(resolve([rifle()], [mod('Riven Malus', 5, ['-89.1% Multishot'])]).multishot, 1);
  assert.equal(resolve([rifle()], [mod('Riven Malus', 5, ['-150% Multishot'])]).multishot, 1);
});

void test('a multishot curse still bites while the total stays above 1: 1 + 0.9 - 0.5 = 1.4', () => {
  const mods = [mod('Split Chamber', 5, ['+90% Multishot']), mod('Riven Malus', 5, ['-50% Multishot'])];
  close(resolve([rifle()], mods).multishot, 1.4);
});

void test('a multishot curse on a shotgun: 8 pellets x (1 - 0.891) = 0.87 stops at 1 pellet', () => {
  const shotgun = weapon({ impact: 100, multishot: 8 });
  assert.equal(resolve([shotgun], [mod('Riven Malus', 5, ['-89.1% Multishot'])]).multishot, 1);
  close(resolve([shotgun], [mod('Riven Malus', 5, ['-50% Multishot'])]).multishot, 4);
});

void test('a held beam has no floor of 1: -89.1% multishot leaves 10.9% of the beam, and below -100% leaves none', () => {
  const beam = weapon({ impact: 100 }, { trigger: 'Held' });
  close(resolve([beam], [mod('Riven Malus', 5, ['-89.1% Multishot'])]).multishot, 0.109);
  assert.equal(resolve([beam], [mod('Riven Malus', 5, ['-150% Multishot'])]).multishot, 0);
});

void test('status chance below zero is 0%: no negative procs', () => {
  const resolved = resolve([rifle()], [mod('Riven Malus', 5, ['-150% Status Chance'])]);
  assert.equal(resolved.statusChance, 0);
  assert.deepEqual(statusProcs(resolved), [{ type: 'impact', procs: 0 }]);
});

void test('a weapon with no damage at all resolves to zero everywhere, without NaN', () => {
  const resolved = resolve([weapon({})], []);
  assert.equal(resolved.shotDamage, 0);
  assert.equal(resolved.burstDps, 0);
  assert.deepEqual(statusProcs(resolved), []);
});

// ------------------------------------------------------------- fire rate floor (wiki: Fire Rate)

void test('fire rate cannot drop below 0.05 shots a second (wiki), so DPS stays positive', () => {
  const resolved = resolve([rifle()], [mod('Riven Malus', 5, ['-150% Fire Rate'])]);
  assert.equal(resolved.fireRate, 0.05);
  // 100 x (1 + 0.2 x (2 - 1)) x 0.05.
  close(resolved.burstDps, 6);
});

void test('a bow doubles a fire rate penalty: -59.4% (worst riven roll) becomes -118.8%, held at the floor', () => {
  const malus = mod('Riven Malus', 5, ['-59.4% Fire Rate (x2 for Bows)']);
  assert.equal(resolve([bow()], [malus]).fireRate, 0.05);
  close(resolve([weapon({ impact: 100, fireRate: 1 })], [malus]).fireRate, 0.406);
});

void test('a fire rate penalty above the floor is not touched (2 x (1 - 0.5) = 1)', () => {
  close(resolve([rifle()], [mod('Riven Malus', 5, ['-50% Fire Rate'])]).fireRate, 1);
});

// ------------------------------------------------------------- magazine

void test('a magazine never drops below one round', () => {
  assert.equal(resolve([rifle()], [mod('Riven Malus', 5, ['-150% Magazine Capacity'])]).magazineSize, 1);
});

void test('the magazine is a whole number of rounds: 10 x (1 - 0.495) = 5.05 -> 5', () => {
  assert.equal(resolve([rifle()], [mod('Riven Malus', 5, ['-49.5% Magazine Capacity'])]).magazineSize, 5);
});

// ------------------------------------------------------------- status procs (wiki: Status Effect)

void test('the wiki\'s proc weights: 20 Impact, 5 Puncture, 10 Slash, 25 Heat, 50 Corrosive -> 18.18 / 4.55 / 9.09 / 22.73 / 45.45%', () => {
  const resolved = resolve([weapon({ impact: 20, puncture: 5, slash: 10, heat: 25, corrosive: 50, statusChance: 1 })], []);
  const share = Object.fromEntries(statusProcs(resolved).map((entry) => [entry.type, entry.procs]));
  close(share.impact, 20 / 110);
  close(share.puncture, 5 / 110);
  close(share.slash, 10 / 110);
  close(share.heat, 25 / 110);
  close(share.corrosive, 50 / 110);
});

void test('status chance above 100% is not capped: 150% is 1.5 procs a pellet (wiki)', () => {
  const resolved = resolve([weapon({ impact: 100, statusChance: 1.5 })], []);
  assert.deepEqual(statusProcs(resolved), [{ type: 'impact', procs: 1.5 }]);
});

void test('multishot multiplies the procs: 1.9 pellets at 150% is 2.85 procs a shot (the wiki\'s Split Chamber example)', () => {
  const splitChamber = mod('Split Chamber', 5, ['+90% Multishot']);
  const resolved = resolve([weapon({ impact: 100, statusChance: 1.5 })], [splitChamber]);
  close(statusProcs(resolved)[0].procs, 2.85);
});

// ------------------------------------------------------------- status duration (wiki: Damage over Time)

const bleeder = () => weapon({ slash: 100, statusChance: 1, critChance: 0 });

void test('Slash ticks once a second for 6 s unmodded', () => {
  assert.equal(dotOf(bleeder(), []).find((entry) => entry.type === 'slash')?.ticks, 6);
});

void test('+90% Status Duration (Hunter Track): 11.4 s is 11 Slash ticks (wiki: Hunter Munitions)', () => {
  const track = mod('Hunter Track', 5, ['+90% Status Duration']);
  assert.equal(dotOf(bleeder(), [track]).find((entry) => entry.type === 'slash')?.ticks, 11);
});

void test('a Slash tick is (seed + 1) x 0.35: 100 base is 35.35 a tick', () => {
  close(dotOf(bleeder(), []).find((entry) => entry.type === 'slash')?.tickDamage ?? 0, 35.35);
});

void test('negative Status Duration removes ticks, and a proc never has a negative number of them', () => {
  const short = mod('Riven Malus', 5, ['-50% Status Duration']);
  assert.equal(dotOf(bleeder(), [short]).find((entry) => entry.type === 'slash')?.ticks, 3);
  for (const text of ['-99% Status Duration', '-100% Status Duration', '-150% Status Duration']) {
    const ticks = dotOf(bleeder(), [mod('Riven Malus', 5, [text])]).find((entry) => entry.type === 'slash')?.ticks ?? 0;
    assert.ok(ticks >= 0 && ticks <= 1, `${text}: ${String(ticks)} ticks`);
  }
});

// ------------------------------------------------------------- critical multiplier below 1x

// The test rifle crits 20% of the time at 2x. A rifle riven's negative Critical Damage reaches
// -118.8% (wiki: Riven Mods); under 1x a crit deals less than a plain hit, from 0 down nothing
// (wiki: Riven Mods/Patch History, Update 25.0.4).
const critOf = (line: string) => {
  const mods = [mod('Riven Malus', 5, [line])];
  const snap = snapshot([rifle()], mods, [dummy]);
  const resolved = resolveQuantized(snap, { weapon: 'Test Weapon', mods: ['Riven Malus'], quantize: false });
  return { resolved, hit: hitEnemy(snap, resolved, scaleEnemy(snap, dummy, 1)) };
};

void test('-75% Critical Damage: a crit deals half a plain hit (2 x 0.25 = 0.5x), so the average is 0.9x', () => {
  const { resolved } = critOf('-75% Critical Damage');
  close(resolved.critMultiplier, 0.5);
  close(resolved.averageShotDamage, 100 * (0.8 + 0.2 * 0.5));
});

void test('-118.8% Critical Damage (the worst rifle riven): crits deal nothing, plain hits are untouched', () => {
  const { resolved } = critOf('-118.8% Critical Damage');
  assert.equal(resolved.critMultiplier, 0);
  close(resolved.averageShotDamage, 100 * 0.8);
});

void test('a critical multiplier under 1x lowers the damage on the enemy too, not only the arsenal figure', () => {
  const plain = critOf('-50% Critical Damage').hit;
  const halved = critOf('-75% Critical Damage').hit;
  const none = critOf('-118.8% Critical Damage').hit;
  close(halved.totalDps / plain.totalDps, 0.9, 1e-9);
  close(none.totalDps / plain.totalDps, 0.8, 1e-9);
});

// Above 100% crit chance a hit is one of two adjacent tiers, each floored at 0 on its own (#136).
// 150% at 0.4x: tier 1 deals 0.4x, tier 2 deals 1 + 2 x -0.6 = -0.2, so 0x; half each is 0.2x.
// Averaging the tiers first would give 1 + 1.5 x -0.6 = 0.1x.
void test('150% crit chance at 0.4x: each tier floors at 0 on its own, so the average is 0.2x, not 0.1x', () => {
  close(critTierAverage(1.5, 0, -0.6), 0.2);
});

void test('the arsenal figure and the damage on the enemy floor each crit tier at 0 (150% crit chance, 0.4x)', () => {
  const steady = weapon({ impact: 100, critChance: 1.5, critMultiplier: 2 });
  const of = (line: string) => {
    const snap = snapshot([steady], [mod('Riven Malus', 5, [line])], [dummy]);
    const resolved = resolveQuantized(snap, { weapon: 'Test Weapon', mods: ['Riven Malus'], quantize: false });
    return { resolved, hit: hitEnemy(snap, resolved, scaleEnemy(snap, dummy, 1)) };
  };
  const low = of('-80% Critical Damage');
  close(low.resolved.critMultiplier, 0.4);
  close(low.resolved.averageShotDamage, 100 * 0.2);
  // At 1.4x no tier goes negative, so the average is the linear 1 + 1.5 x 0.4 = 1.6x.
  const high = of('-30% Critical Damage');
  close(low.hit.totalDps / high.hit.totalDps, 0.2 / 1.6, 1e-9);
});

void test('with no tier below 0 the average stays linear in crit chance, Vigilante tiers included', () => {
  close(critTierAverage(0.3, 0.1, 1.5), 1 + (0.3 + 0.3 * 0.1) * 1.5);
  close(critTierAverage(2.4, 0.15, 2), 1 + (2.4 + 0.15) * 2);
  close(critTierAverage(0, 0.1, -0.5), 1);
});

void test('Vigilante under 1x: a tier-2 crit floors at 0 even below 100% crit chance', () => {
  // 50% crit chance at 0.4x, 20% of the crits one tier higher (-0.2x, so 0x): 0.5 + 0.5 x 0.8 x 0.4.
  close(critTierAverage(0.5, 0.2, -0.6), 0.5 + 0.5 * 0.8 * 0.4);
});

void test('the GPU pre-filter averages the crit tiers like the engine', () => {
  for (const chance of [0, 0.35, 1, 1.5, 2.75, 3.2]) {
    for (const bonus of [0, 0.15]) {
      for (const perTier of [-1, -0.6, -0.2, 0.5, 3]) close(gpuCritTierAverage(chance, bonus, perTier), critTierAverage(chance, bonus, perTier), 1e-12);
    }
  }
});

// ------------------------------------------------------------- Internal Bleeding and several Impact procs

const internalBleeding = () => mod('Internal Bleeding', 5, ['Impact Status Effects have 35% chance to apply a Slash Status Effect (x2 when Fire Rate is below 2.5)']);

void test('Internal Bleeding with multishot: each pellet rolls on its own (3 pellets x 0.7)', () => {
  const steady = weapon({ impact: 100, statusChance: 1, critChance: 0, multishot: 3, magazineSize: 1_000_000 });
  // 2 shots/s x 3 pellets x 100% Impact x 70%.
  close(dotOf(steady, [internalBleeding()]).find((entry) => entry.type === 'slash')?.procsPerSecond ?? 0, 4.2, 1e-4);
});

void test('Internal Bleeding on a weapon with no Impact damage does nothing', () => {
  const slashless = weapon({ puncture: 100, statusChance: 1, critChance: 0 });
  assert.equal(dotOf(slashless, [internalBleeding()]).find((entry) => entry.type === 'slash'), undefined);
});

void test('Internal Bleeding at 0% status chance never triggers: no Impact proc, no Slash', () => {
  const inert = weapon({ impact: 100, statusChance: 0, critChance: 0 });
  assert.equal(dotOf(inert, [internalBleeding()]).find((entry) => entry.type === 'slash')?.procsPerSecond ?? 0, 0);
});

// Wiki (Internal Bleeding, notes): "Proccing impact more than once in a single instance of damage will
// not allow this mod to proc more than once, nor will it increase the chance of the mod proccing".
void test('Internal Bleeding at 150% status chance, all Impact: one roll per hit, not one per Impact proc', () => {
  const sure = weapon({ impact: 100, statusChance: 1.5, critChance: 0, magazineSize: 1_000_000 });
  // 2 shots/s, every hit lands an Impact proc (1.5 on average): 2 x 70%, not 2 x 1.5 x 70%.
  close(dotOf(sure, [internalBleeding()]).find((entry) => entry.type === 'slash')?.procsPerSecond ?? 0, 1.4, 1e-4);
});

void test('Internal Bleeding at 150% status chance, half Impact: the hits with at least one Impact proc', () => {
  const mixed = weapon({ impact: 50, puncture: 50, statusChance: 1.5, critChance: 0, magazineSize: 1_000_000 });
  // The sure proc misses Impact half the time, the 50% one three times in four: 1 - 0.5 x 0.75 = 62.5% of hits.
  close(dotOf(mixed, [internalBleeding()]).find((entry) => entry.type === 'slash')?.procsPerSecond ?? 0, 2 * 0.625 * 0.7, 1e-4);
});

void test('Internal Bleeding at 100% status chance or less is unchanged: one Impact proc at most a hit', () => {
  const plain = weapon({ impact: 50, puncture: 50, statusChance: 0.8, critChance: 0, magazineSize: 1_000_000 });
  close(dotOf(plain, [internalBleeding()]).find((entry) => entry.type === 'slash')?.procsPerSecond ?? 0, 2 * 0.4 * 0.7, 1e-4);
});

void test('Internal Bleeding in the simulated fight: 150% status chance bleeds no more than 100% on a pure Impact rifle', () => {
  const small: EnemyData = { ...dummy, health: 3000, pools: [{ type: 'Neutral Flesh', category: 'health', amount: 3000 }] };
  const kill = (statusChance: number, mods: ModData[]): number => {
    const snap = snapshot([weapon({ impact: 100, statusChance, critChance: 0, magazineSize: 1_000_000 })], [internalBleeding()], [small]);
    const resolved = resolveQuantized(snap, { weapon: 'Test Weapon', mods: mods.map((entry) => entry.name), quantize: false });
    return hitEnemy(snap, resolved, scaleEnemy(snap, small, 1), { simulate: true }).timeToKill ?? Infinity;
  };
  // Every hit lands an Impact proc either way, so the same hits roll for Slash.
  close(kill(1.5, [internalBleeding()]), kill(1, [internalBleeding()]), 1e-6);
  assert.ok(kill(1.5, [internalBleeding()]) < kill(1.5, []), 'the Slash procs still shorten the fight');
});

void test('impactHitRatio: hits with an Impact proc per Impact proc', () => {
  assert.equal(impactHitRatio(0.8, 0.5), 1);
  assert.equal(impactHitRatio(0, 1), 1);
  close(impactHitRatio(1.5, 1), 1 / 1.5, 1e-12);
  close(impactHitRatio(2, 0.5), 0.75 / 1, 1e-12);
  // A guaranteed forced Impact proc: every hit has one, whatever the status roll adds.
  close(impactHitRatio(0.5, 1, [1]), 1 / 1.5, 1e-12);
  // A second guaranteed proc is the explosion's own hit (Kuva Chakkhurr): two rolls for 2.5 procs.
  close(impactHitRatio(0.5, 1, [1, 1]), 2 / 2.5, 1e-12);
});

// ------------------------------------------------------------- lookups that find nothing

const real = loadSnapshot();

void test('findWeapon: an empty or blank query matches nothing', () => {
  assert.deepEqual(findWeapon(real, ''), { item: null, suggestions: [] });
  assert.deepEqual(findWeapon(real, '   '), { item: null, suggestions: [] });
});

void test('findWeapon: a word from the middle of a name is not a match, only a suggestion', () => {
  const { item, suggestions } = findWeapon(real, 'bramma');
  assert.equal(item, null);
  assert.ok(suggestions.includes('Kuva Bramma'), suggestions.join(', '));
});

void test('findWeapon: a prefix picks the shortest name ("lex" is Lex, not Lex Prime)', () => {
  assert.equal(findWeapon(real, 'lex').item?.name, 'Lex');
});

void test('findWeapon: case, spaces and punctuation do not matter for an exact name', () => {
  assert.equal(findWeapon(real, '  kuva   BRAMMA ').item?.name, 'Kuva Bramma');
});

void test('findWeapon: a name that exists nowhere has no suggestions', () => {
  assert.deepEqual(findWeapon(real, 'zzzzqqqq'), { item: null, suggestions: [] });
});

void test('findWeapon: at most five suggestions, shortest names first', () => {
  const { item, suggestions } = findWeapon(real, 'prime');
  assert.equal(item, null);
  assert.equal(suggestions.length, 5);
  assert.deepEqual(suggestions, [...suggestions].sort((x, y) => x.length - y.length));
});

void test('findEnemy: an unknown enemy is null', () => {
  assert.equal(findEnemy(real, 'zzzzqqqq').item, null);
});

// ------------------------------------------------------------- abilities

void test('abilityCast: an unknown mode names the known ones', () => {
  assert.throws(() => abilityCast(real, 'Thermal Sunder', { mode: 'plasma' }), /unknown mode for Thermal Sunder: plasma \(known: .*heat/);
});

void test('abilityCast: the ability name is trimmed and case-insensitive', () => {
  assert.equal(abilityCast(real, '  mIaSmA ').ability, 'Miasma');
});

void test('abilityCast: an ability that only strips armour has no damage target, but reports the strip', () => {
  const cast = abilityCast(real, 'Terrify', { enemy: 'Bombard', level: 100 });
  assert.equal(cast.target, null);
  assert.equal(cast.baseDamage, 0);
  assert.equal(cast.totalDamage, 0);
  assert.equal(cast.armorStrip?.fraction, 0.6);
});

void test('abilityCast: Terrify strips 60% x Ability Strength, all of it from 167%', () => {
  close(abilityCast(real, 'Terrify', { enemy: 'Bombard', level: 100, strength: 150 }).armorStrip?.fraction ?? 0, 0.9);
  assert.equal(abilityCast(real, 'Terrify', { enemy: 'Bombard', level: 100, strength: 200 }).armorStrip?.fraction, 1);
});

// ------------------------------------------------------------- rivens

const typed = (category: WeaponData['category'], type: string) => weapon({}, { category, type });

void test('rivenClass: each weapon reads its own column of the wiki table', () => {
  assert.equal(rivenClass(typed('primary', 'Rifle')), 'rifle');
  assert.equal(rivenClass(typed('primary', 'Bow')), 'rifle');
  assert.equal(rivenClass(typed('primary', 'Sniper')), 'rifle');
  assert.equal(rivenClass(typed('primary', 'Shotgun')), 'shotgun');
  assert.equal(rivenClass(typed('secondary', 'Pistol')), 'pistol');
  assert.equal(rivenClass(typed('melee', 'Melee')), 'melee');
  assert.equal(rivenClass(typed('archgun', 'Arch-Gun')), 'archgun');
});

void test('rivenClass: the real Hek is a shotgun, the real Braton a rifle', () => {
  assert.equal(rivenClass(real.weapons.Hek), 'shotgun');
  assert.equal(rivenClass(real.weapons.Braton), 'rifle');
  assert.equal(rivenClass(real.weapons['Lex Prime']), 'pistol');
  assert.equal(rivenClass(real.weapons.Skana), 'melee');
});

void test('a shotgun riven rolls the shotgun values: Multishot 119.7%, not the rifle\'s 90%', () => {
  // +2 stats, no negative: base x disposition 1.2 x 0.99, at an average roll and rank 8.
  const hek = rivenEffects(real, real.weapons.Hek, { stats: ['multishot', 'damage'], roll: 1, rank: 8 });
  const braton = rivenEffects(real, real.weapons.Braton, { stats: ['multishot', 'damage'], roll: 1, rank: 8 });
  close(hek.effects[0].value, 1.19701 * 1.2 * 0.99, 1e-4);
  close(braton.effects[0].value, 0.90004 * 1.2 * 0.99, 1e-4);
});

void test('a shotgun riven\'s Critical Chance is 90% base, a rifle\'s 150%', () => {
  const value = (name: string) => rivenEffects(real, real.weapons[name], { stats: ['crit-chance', 'damage'], roll: 1, rank: 8 }).effects[0].value;
  close(value('Hek'), 0.90004 * 1.2 * 0.99, 1e-4);
  close(value('Braton'), 1.499879 * 1.2 * 0.99, 1e-4);
});

void test('findRivenAttribute: by id in any case, by card label, or not at all', () => {
  assert.equal(findRivenAttribute('DAMAGE')?.id, 'damage');
  assert.equal(findRivenAttribute('Critical Chance')?.label, 'Critical Chance');
  assert.equal(findRivenAttribute('critical-chance')?.label, 'Critical Chance');
  assert.equal(findRivenAttribute('not a stat'), undefined);
});

void test('rivenEffects: the roll is held inside 0.9..1.1 and the rank inside 0..8', () => {
  const value = (roll: number, rank: number) => rivenEffects(real, real.weapons.Braton, { stats: ['damage', 'multishot'], roll, rank }).effects[0].value;
  close(value(5, 99), value(1.1, 8));
  close(value(0, -3), value(0.9, 0));
  // Rank 0 is one ninth of rank 8.
  close(value(1, 0) * 9, value(1, 8));
});

void test('rivenEffects: no positive stat and an unknown stat warn, a fourth stat is dropped', () => {
  assert.ok(rivenEffects(real, real.weapons.Braton, { stats: [] }).warnings.includes('riven has no positive stats'));
  assert.ok(rivenEffects(real, real.weapons.Braton, { stats: ['nonsense'] }).warnings.includes('unknown riven attribute: nonsense'));
  const four = rivenEffects(real, real.weapons.Braton, { stats: ['damage', 'multishot', 'crit-chance', 'crit-damage'] });
  assert.equal(four.effects.length, 3);
});

void test('rivenEffects: a card value is taken as printed, and the negative stat is always negative', () => {
  const result = rivenEffects(real, real.weapons.Braton, { stats: ['damage'], malus: 'crit-chance', values: { damage: 180, 'crit-chance': 120 } });
  close(result.effects[0].value, 1.8);
  close(result.effects[1].value, -1.2);
});

void test('the worst Critical Chance negative on a rifle is below -100%, and the build still has 0% crit, not less', () => {
  // +3 -1 layout at the top roll: 149.99% x 1.2 x 0.75 x 1.1 = -148.5% (the wiki's table).
  const malus = rivenEffects(real, real.weapons.Braton, { stats: ['damage', 'multishot', 'heat'], malus: 'crit-chance', roll: 1.1, rank: 8 });
  const crit = malus.effects.find((effect) => effect.target === 'critChance');
  close(crit?.value ?? 0, -1.485, 1e-3);
  const resolved = resolveQuantized(real, { weapon: 'Braton', mods: [], riven: { stats: ['damage', 'multishot', 'heat'], malus: 'crit-chance', roll: 1.1, rank: 8 } });
  assert.equal(resolved.critChance, 0);
  assert.ok(resolved.averageShotDamage >= resolved.shotDamage);
});
