/**
 * Exalted weapons: one per category against the wiki's numbers (wiki.warframe.com, ability pages).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuild, arcaneSlotsOf } from '../src/engine/build.ts';
import { exaltedInfo, peacemakerDamageShare, peacemakerRateShare } from '../src/engine/exalted.ts';
import { loadSnapshot } from '../src/data.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { arcaneProcRates } from '../src/engine/dot.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();
const close = (actual: number, expected: number) => { assert.ok(Math.abs(actual - expected) < 1e-6 * Math.max(1, expected), `${String(actual)} != ${String(expected)}`); };
const shot = (build: Parameters<typeof resolveBuild>[1]) => resolveBuild(snapshot, { quantize: false, ...build });

void test('all 34 exalted weapons are in the snapshot, without riven slot; only Regulators and Corecracker take arcanes', () => {
  const exalted = Object.values(snapshot.weapons).filter((weapon) => weapon.exalted);
  assert.equal(exalted.length, 34);
  for (const weapon of exalted) {
    assert.equal(weapon.hasRivenSlot, false, weapon.name);
    if (weapon.exalted?.family === 'Regulators' || weapon.exalted?.family === 'Corecracker') assert.deepEqual(arcaneSlotsOf(weapon), ['secondary'], weapon.name);
    else assert.deepEqual(arcaneSlotsOf(weapon), [], weapon.name);
  }
});

void test('melee: Exalted Blade is 250 damage at 100% Ability Strength and scales linearly with it', () => {
  close(shot({ weapon: 'Exalted Blade', mods: [], abilityStrength: 100 }).shotDamage, 250);
  close(shot({ weapon: 'Exalted Blade', mods: [], abilityStrength: 200 }).shotDamage, 500);
});

void test('Chromatic Blade: physical damage becomes the chosen element, status chance x Ability Strength', () => {
  const plain = shot({ weapon: 'Exalted Blade', mods: [], abilityStrength: 150 });
  const chromatic = shot({ weapon: 'Exalted Blade', mods: [], abilityStrength: 150, augments: [{ name: 'Chromatic Blade', rank: 3 }], chromaticElement: 'cold' });
  close(chromatic.shotDamage, 375);
  close(chromatic.damage.perProjectile.cold ?? 0, 375);
  close(chromatic.damage.perProjectile.slash ?? 0, 0);
  // Rank 3: +300% status chance x 1.5 strength, additive with status mods.
  close(chromatic.statusChance, plain.statusChance * (1 + 3 * 1.5));
});

void test('secondary: Peacemaker adds +150% x Ability Strength to the 50 base damage, x2.5 when ramped (wiki)', () => {
  close(shot({ weapon: 'Regulators', mods: [], abilityStrength: 100 }).shotDamage, 125 * 2.5);
  // Additive with Hornet Strike (+220%): 50 x (1 + 1.5 + 2.2).
  close(shot({ weapon: 'Regulators', mods: [{ name: 'Hornet Strike' }], abilityStrength: 100 }).shotDamage, 50 * 4.7 * 2.5);
  // The wiki's example: 8th burst, Intensify, Hornet Strike, Convulsion.
  const eighth = 50 * (1 + 1.5 * 8 / 20) * (1 + 1.5 * 1.3 + 2.2) * 1.9;
  const ramped = shot({ weapon: 'Regulators', mods: [{ name: 'Hornet Strike' }, { name: 'Convulsion' }], frameMods: [{ name: 'Intensify' }] }).shotDamage;
  close(ramped * peacemakerDamageShare(7 * 2), eighth);
});

void test('Peacemaker ramps from the cast: the first burst +7.5%, full at the 20th; fire rate 25% -> 100% in 3.5 s', () => {
  close(peacemakerDamageShare(0), 1.075 / 2.5);
  close(peacemakerDamageShare(38), 1);
  close(peacemakerDamageShare(500), 1);
  close(peacemakerRateShare(0), 0.25);
  close(peacemakerRateShare(3.5), 1);
  // A short fight is fought mostly unramped: the simulation is far slower than the ramped estimate.
  const regulators = shot({ weapon: 'Regulators', mods: [] });
  const target = scaleEnemy(snapshot, snapshot.enemies['Heavy Gunner'], 30);
  const steady = defined(hitEnemy(snapshot, regulators, target).timeToKill);
  const fight = defined(hitEnemy(snapshot, regulators, target, { simulate: true }).timeToKill);
  assert.ok(fight > steady * 1.5, `${String(fight)} vs ${String(steady)}`);
});

void test('primary: Artemis Bow fires 7 arrows of 240 at 100% Ability Strength, Concentrated Arrow picks its mode', () => {
  const bow = shot({ weapon: 'Artemis Bow', mods: [], abilityStrength: 100 });
  close(bow.shotDamage, 240 * 7);
  const concentrated = shot({ weapon: 'Artemis Bow', mods: [], augments: [{ name: 'Concentrated Arrow' }] });
  assert.equal(concentrated.mode?.name, 'Concentrated Arrow Charged Shot');
});

void test('Rubble Heap adds to Ability Strength for Landslide only', () => {
  const base = shot({ weapon: 'Landslide Fists', mods: [], abilityStrength: 100 }).shotDamage;
  close(shot({ weapon: 'Landslide Fists', mods: [], abilityStrength: 100, augments: [{ name: 'Rubble Heap' }] }).shotDamage, base * 2);
  close(shot({ weapon: 'Exalted Blade', mods: [], abilityStrength: 100, augments: [{ name: 'Rubble Heap' }] }).shotDamage, 250);
});

void test('ability combo (#207): Landslide Fists and Shadow Clones take x1 per combo tier on every hit, Exalted Blade does not', () => {
  // Wiki (Landslide, Blade Storm): 1.0x per combo tier up to 12x; 350 Impact and 1500 Finisher at 100% strength.
  close(shot({ weapon: 'Landslide Fists', mods: [], comboHits: 0 }).shotDamage, 350);
  close(shot({ weapon: 'Landslide Fists', mods: [], comboHits: 60 }).shotDamage, 350 * 4);
  close(shot({ weapon: 'Shadow Clones', mods: [], comboHits: 220 }).shotDamage, 1500 * 12);
  close(shot({ weapon: 'Shadow Clones', mods: [], comboHits: 500 }).shotDamage, 1500 * 12);
  close(shot({ weapon: 'Exalted Blade', mods: [], comboHits: 220 }).shotDamage, 250);
});

void test('ability combo: 19 hits is still 1x, 20 hits is 2x; mods and elements are multiplied too', () => {
  close(shot({ weapon: 'Landslide Fists', mods: [], comboHits: 19 }).shotDamage, 350);
  close(shot({ weapon: 'Landslide Fists', mods: [], comboHits: 20 }).shotDamage, 700);
  const mods = [{ name: 'Pressure Point' }, { name: 'North Wind' }];
  const plain = shot({ weapon: 'Landslide Fists', mods, comboHits: 0 });
  const combo = shot({ weapon: 'Landslide Fists', mods, comboHits: 220 });
  assert.ok((plain.damage.perProjectile.cold ?? 0) > 0);
  close(combo.damage.perProjectile.cold ?? 0, (plain.damage.perProjectile.cold ?? 0) * 12);
  close(combo.shotDamage, plain.shotDamage * 12);
});

void test('Landslide Fists and Shadow Clones cannot heavy attack: the flag is ignored with a warning', () => {
  const plain = shot({ weapon: 'Shadow Clones', mods: [], comboHits: 220 });
  const heavy = shot({ weapon: 'Shadow Clones', mods: [{ name: 'True Steel' }], comboHits: 220, heavyAttack: true });
  close(heavy.shotDamage, 1500 * 12);
  close(heavy.fireRate, plain.fireRate);
  close(heavy.critChance, shot({ weapon: 'Shadow Clones', mods: [{ name: 'True Steel' }], comboHits: 220 }).critChance);
  assert.ok(heavy.warnings.some((warning) => /cannot heavy attack/.test(warning)));
  assert.ok(shot({ weapon: 'Shadow Clones', mods: [] }).warnings.some((warning) => /combo not set/.test(warning)));
  assert.ok(!plain.warnings.some((warning) => /combo not set/.test(warning)));
});

void test('Shadow Clones: attack speed mods do nothing (2 clone attacks a second, wiki Blade Storm)', () => {
  close(shot({ weapon: 'Shadow Clones', mods: [{ name: 'Fury' }] }).fireRate, shot({ weapon: 'Shadow Clones', mods: [] }).fireRate);
});

void test('the UI gets each exalted weapon\'s frame and its augments', () => {
  const info = exaltedInfo(snapshot.weapons['Exalted Umbra Blade']);
  assert.equal(info?.frame, 'Excalibur');
  assert.deepEqual(info?.augments.map((augment) => augment.name), ['Chromatic Blade']);
  for (const weapon of Object.values(snapshot.weapons).filter((weapon) => weapon.exalted)) assert.ok(exaltedInfo(weapon), weapon.name);
});

void test('Archon Continuity and Vitality on the frame reach every exalted weapon (wiki: "All Exalted Weapons")', () => {
  const frameMods = [{ name: 'Archon Continuity', rank: 0 }, { name: 'Archon Vitality', rank: 0 }];
  for (const weapon of Object.values(snapshot.weapons).filter((weapon) => weapon.exalted)) {
    const resolved = shot({ weapon: weapon.name, mods: [], frameMods });
    assert.equal(resolved.archonContinuity, true, weapon.name);
    assert.equal(resolved.archonVitality, true, weapon.name);
    // A Corrosive proc per Toxin proc, a second Heat proc per Heat proc.
    const extra = arcaneProcRates(resolved, 1, (type) => (type === 'toxin' ? 2 : type === 'heat' ? 3 : 0));
    close(extra.corrosive ?? 0, 2);
    close(extra.heat ?? 0, 3);
  }
  // Not on other weapons: the mods only touch abilities.
  const lex = shot({ weapon: 'Lex Prime', mods: [], frameMods });
  assert.equal(lex.archonContinuity, false);
  assert.equal(lex.archonVitality, false);
});

void test('Dex Pixia: Archon Continuity strips armour with its Toxin procs, Archon Vitality doubles Heat procs', () => {
  const target = scaleEnemy(snapshot, snapshot.enemies['Heavy Gunner'], 100);
  const toxin = (frameMods: string[]) => hitEnemy(snapshot, shot({ weapon: 'Dex Pixia', mods: [{ name: 'Pathogen Rounds' }], frameMods }), target, { simulate: true });
  const plain = toxin([]);
  const continuity = toxin(['Archon Continuity']);
  assert.equal(defined(plain.simulation).atEnd.corrosive, 0);
  assert.ok(defined(continuity.simulation).atEnd.corrosive > 0);
  assert.ok(defined(continuity.timeToKill) < defined(plain.timeToKill), `${String(continuity.timeToKill)} vs ${String(plain.timeToKill)}`);
  const heatProcs = (frameMods: string[]) => defined(hitEnemy(snapshot, shot({ weapon: 'Dex Pixia', mods: [{ name: 'Heated Charge' }], frameMods }), target)
    .dot.find((entry) => entry.type === 'heat')).procsPerSecond;
  close(heatProcs(['Archon Vitality']), 2 * heatProcs([]));
});

void test('Arquebex: archgun with infinite ammo that takes no arcanes', () => {
  const arquebex = snapshot.weapons.Arquebex;
  assert.deepEqual(arcaneSlotsOf(arquebex), []);
  const plain = shot({ weapon: 'Arquebex', mods: [] });
  const withArcane = shot({ weapon: 'Arquebex', mods: [], arcanes: ['Arcane Avenger'] });
  close(withArcane.shotDamage, plain.shotDamage);
  assert.ok(withArcane.warnings.some((w) => w.includes('takes no arcanes')));
  assert.ok(plain.magazineSize >= 1e6);
});

void test('reload-triggered buffs: never on a weapon that cannot reload, a share of the cycle otherwise', () => {
  const buff = { name: 'Primed Deadly Efficiency', rank: 10 };
  const ratio = (weapon: string, stackMode: 'max' | 'none') =>
    shot({ weapon, mods: [buff], stackMode }).shotDamage / shot({ weapon, mods: [], stackMode }).shotDamage;
  // Arquebex never empties its magazine: off even with every condition on.
  close(ratio('Arquebex', 'max'), 1);
  assert.ok(shot({ weapon: 'Arquebex', mods: [buff], stackMode: 'max' }).inactiveConditions.some((line) => line.includes('never reloads')));
  // Corvas: 25 charged shots of 0.5 s charge + 0.5 s shot delay (wiki Fire Rate, #196) = 25 s of
  // fire + 8 s reload = 33 s cycle, the +220% lasts 16.5 s of it.
  close(ratio('Corvas', 'max'), 1 + 2.2 * (16.5 / 33));
  // A short cycle keeps the buff up the whole time.
  close(ratio('Cortege', 'max'), 3.2);
});

// ------------------------------------------------------------- augments and their edges

void test('Accumulating Whipclaw: 10 stacks of +35% add to Ability Strength (150 x (1 + 3.5) = 675)', () => {
  close(shot({ weapon: 'Whipclaw', mods: [], abilityStrength: 100 }).shotDamage, 150);
  close(shot({ weapon: 'Whipclaw', mods: [], abilityStrength: 100, augments: [{ name: 'Accumulating Whipclaw' }] }).shotDamage, 675);
  // Additive with strength, not multiplied by it: 150 x (2 + 3.5).
  close(shot({ weapon: 'Whipclaw', mods: [], abilityStrength: 200, augments: [{ name: 'Accumulating Whipclaw' }] }).shotDamage, 825);
});

void test('Accumulating Whipclaw: rank 0 is +10% a stack (150 x (1 + 1) = 300)', () => {
  close(shot({ weapon: 'Whipclaw', mods: [], abilityStrength: 100, augments: [{ name: 'Accumulating Whipclaw', rank: 0 }] }).shotDamage, 300);
});

void test('Accumulating Whipclaw: with stacks off it adds nothing', () => {
  const resolved = shot({ weapon: 'Whipclaw', mods: [], abilityStrength: 100, augments: [{ name: 'Accumulating Whipclaw' }], stackMode: 'none' });
  close(resolved.shotDamage, 150);
  assert.ok(resolved.traitLines.includes('Accumulating Whipclaw: 0 stacks, +0% added to Ability Strength'));
});

void test('an augment rank outside 0..3 is held to the nearest end', () => {
  const status = (rank: number) => shot({ weapon: 'Exalted Blade', mods: [], abilityStrength: 100, augments: [{ name: 'Chromatic Blade', rank }] }).statusChance;
  // Base 15%: rank 3 is +300%, rank 0 is +100%.
  close(status(9), 0.6);
  close(status(3), 0.6);
  close(status(-1), 0.3);
  close(status(0), 0.3);
});

void test('Chromatic Blade without a chosen element defaults to Heat and says so', () => {
  const resolved = shot({ weapon: 'Exalted Blade', mods: [], abilityStrength: 100, augments: [{ name: 'Chromatic Blade' }] });
  assert.deepEqual(resolved.damage.perProjectile, { heat: 250 });
  assert.ok(resolved.traitLines.some((line) => line.startsWith('Chromatic Blade: physical damage becomes heat (default')));
});

void test('Chromatic Blade: a slam keeps its physical damage but still gets the status chance', () => {
  const slam = shot({ weapon: 'Exalted Blade', mods: [], abilityStrength: 100, mode: 'Slam Attack', augments: [{ name: 'Chromatic Blade' }], chromaticElement: 'toxin' });
  assert.equal(slam.damage.perProjectile.toxin, undefined);
  const plain = shot({ weapon: 'Exalted Blade', mods: [], abilityStrength: 100, mode: 'Slam Attack' });
  close(slam.statusChance, plain.statusChance * 4);
});

void test('an augment of another exalted weapon does nothing (Primal Rage on Exalted Blade)', () => {
  const plain = shot({ weapon: 'Exalted Blade', mods: [], abilityStrength: 100 });
  const wrong = shot({ weapon: 'Exalted Blade', mods: [], abilityStrength: 100, augments: [{ name: 'Primal Rage' }], conditions: { onKill: 5 } });
  close(wrong.critChance, plain.critChance);
  assert.deepEqual(wrong.damage.perProjectile, plain.damage.perProjectile);
});

void test('Primal Rage: +15% x Ability Strength crit chance a kill, off until kills are given', () => {
  const idle = shot({ weapon: 'Iron Staff', mods: [], abilityStrength: 200, augments: [{ name: 'Primal Rage' }] });
  close(idle.critChance, 0.25);
  assert.ok(idle.inactiveConditions.some((line) => line.startsWith('Primal Rage: +30.0% Critical Chance per kill')));
  // 3 kills at 200%: 25% x (1 + 3 x 0.3).
  close(shot({ weapon: 'Iron Staff', mods: [], abilityStrength: 200, augments: [{ name: 'Primal Rage' }], conditions: { onKill: 3 } }).critChance, 0.475);
});

void test('Primal Rage stops at +150% however many kills, at any Ability Strength', () => {
  const capped = (abilityStrength: number) => shot({ weapon: 'Iron Staff', mods: [], abilityStrength, augments: [{ name: 'Primal Rage' }], conditions: { onKill: 99 } }).critChance;
  close(capped(100), 0.25 * 2.5);
  close(capped(200), 0.25 * 2.5);
  close(capped(300), 0.25 * 2.5);
});

void test('an exalted weapon on another frame warns; its own frame, Prime included, does not', () => {
  assert.deepEqual(shot({ weapon: 'Whipclaw', mods: [], frame: 'Excalibur' }).warnings, ['Whipclaw belongs to Khora\'s Whipclaw, not Excalibur']);
  assert.deepEqual(shot({ weapon: 'Whipclaw', mods: [], frame: 'Khora' }).warnings, []);
  assert.deepEqual(shot({ weapon: 'Whipclaw', mods: [], frame: 'Khora Prime' }).warnings, []);
});

void test('Concentrated Arrow with a base fire mode picked warns that it does nothing there', () => {
  const resolved = shot({ weapon: 'Artemis Bow', mods: [], augments: [{ name: 'Concentrated Arrow' }], mode: 'Base Uncharged Shot' });
  assert.deepEqual(resolved.warnings, ['Concentrated Arrow is equipped but the fire mode is not a Concentrated Arrow mode']);
  assert.deepEqual(shot({ weapon: 'Artemis Bow', mods: [], augments: [{ name: 'Concentrated Arrow' }] }).warnings, []);
});

void test('0% Ability Strength: a linear exalted weapon deals nothing, without NaN', () => {
  const resolved = shot({ weapon: 'Exalted Blade', mods: [], abilityStrength: 0 });
  assert.equal(resolved.shotDamage, 0);
  assert.equal(resolved.burstDps, 0);
});

void test('Whipclaw is an ability cast: attack speed mods do nothing, and the build says so', () => {
  const plain = shot({ weapon: 'Whipclaw', mods: [] });
  assert.ok(plain.traitLines.includes('Ability cast: attack speed mods do nothing (wiki)'));
  close(shot({ weapon: 'Whipclaw', mods: [{ name: 'Fury' }] }).fireRate, plain.fireRate);
});
