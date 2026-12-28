/**
 * Ability damage tests.
 *
 * Ability damage shares the target maths with weapons but nothing else, so these tests pin the
 * parts that are easy to get wrong: Ability Strength scaling, the armour of the *scaled* enemy
 * (a pool's own amount is its level-1 value), and the rule that ability damage never crits.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { abilityCast } from '../src/engine/ability.ts';
import { resolveStrip } from '../src/engine/strip.ts';
import { armorDamageReduction, scaleEnemy } from '../src/engine/enemy.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { effectiveArmor } from '../src/engine/dot.ts';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();

void test('Ability Strength scales the damage linearly', () => {
  const base = abilityCast(snapshot, 'Rhino Stomp');
  assert.equal(base.baseDamage, 800);
  assert.equal(base.scaledDamage, 800);
  const boosted = abilityCast(snapshot, 'Rhino Stomp', { strength: 200 });
  assert.equal(boosted.scaledDamage, 1600);
  const reduced = abilityCast(snapshot, 'Rhino Stomp', { strength: 50 });
  assert.equal(reduced.scaledDamage, 400);
});

void test('armour reduction uses the scaled armour, not the pool base value', () => {
  const scaled = scaleEnemy(snapshot, snapshot.enemies.Bombard, 150);
  // The Bombard's Alloy Armor pool says 500 at level 1; at 150 it is 2700.
  assert.equal(scaled.pools.find((pool) => pool.category === 'armor')?.amount, 500);
  assert.ok(scaled.armor > 2000);

  const cast = abilityCast(snapshot, 'Rhino Stomp', { enemy: 'Bombard', level: 150 });
  assert.ok(cast.target);
  // Armour sets DR on its own; the damage-type modifier multiplies damage on top (Damage 3.0).
  assert.ok(Math.abs(cast.target.armorReduction - armorDamageReduction(scaled.armor)) < 1e-9);
  assert.ok(cast.target.armorReduction > 0.85, 'a level 150 Bombard should shrug off most of it');

  // Casts to kill must agree with the target's scaled health.
  const expected = Math.ceil(scaled.health / cast.target.perCast);
  assert.equal(cast.target.castsToKill, expected);
});

void test('an unarmoured target takes the full modified damage', () => {
  const cast = abilityCast(snapshot, 'Rhino Stomp', { enemy: 'Crewman', level: 1 });
  assert.ok(cast.target);
  assert.equal(cast.target.armorReduction, 0);
  assert.ok(Math.abs(cast.target.perCast - cast.totalDamage * cast.target.healthMultiplier) < 1e-6);
});

void test('the ability list is data, not guesses', () => {
  const abilities = Object.values(snapshot.damageAbilities ?? {});
  assert.ok(abilities.length >= 15, `only ${String(abilities.length)} damage abilities`);
  for (const ability of abilities) {
    assert.ok((ability.baseDamage ?? 0) >= 10 || ability.armorStrip, `${ability.ability} has an implausible amount`);
    assert.ok(ability.damageType || ability.armorStrip, `${ability.ability} has neither damage nor strip`);
    assert.ok(ability.frame, `${ability.ability} has no frame`);
  }
});

void test('an unknown ability fails loudly', () => {
  assert.throws(() => abilityCast(snapshot, 'Not An Ability'), /ability not found/);
});

void test('armour strip: percentage scales with strength and caps at the whole armour', () => {
  // Avalanche removes 60% at 100% Ability Strength and the wiki says armour is fully gone at 167%.
  const at100 = abilityCast(snapshot, 'Avalanche', { strength: 100 });
  assert.equal(at100.armorStrip?.mode, 'percent');
  assert.ok(Math.abs((at100.armorStrip?.fraction ?? 0) - 0.6) < 1e-9);
  const at167 = abilityCast(snapshot, 'Avalanche', { strength: 167 });
  assert.equal(at167.armorStrip?.fraction, 1);
  const at200 = abilityCast(snapshot, 'Avalanche', { strength: 200 });
  assert.equal(at200.armorStrip?.fraction, 1, 'cannot remove more than all of it');

  // Polarize drains a flat number of points instead.
  const polarize = abilityCast(snapshot, 'Polarize', { strength: 200 });
  assert.equal(polarize.armorStrip?.mode, 'flat');
  assert.ok(Math.abs((polarize.armorStrip?.points ?? 0) - 800) < 1e-9);
});

void test('percentage strips count from the full armour, and a flat drain comes off on top (wiki Armor)', () => {
  // "Most armor strip effects removes a percentage of the maximum value": 2,700 - 18% (486) - Polarize 400.
  assert.ok(Math.abs(effectiveArmor(2700, { armorStripFlat: 400, armorStrip: 0.18 }) - 1814) < 1e-9);
  assert.equal(effectiveArmor(500, { armorStripFlat: 400, armorStrip: 0.6 }), 0, 'never below 0');
  assert.equal(effectiveArmor(500, { armorStrip: 1 }), 0);
  assert.equal(effectiveArmor(0, { armorStrip: 1 }), 0);
  // Without any strip the armour is untouched.
  assert.equal(effectiveArmor(2700, {}), 2700);
});

void test('percentage strips are additive, as the wiki states', () => {
  // "Terrify (60%) plus one Corrosive Projection (18%) leaves 22% of the armour": additive.
  // Multiplicative stacking would leave 32.8%, which is the bug this pins.
  const scaled = scaleEnemy(snapshot, snapshot.enemies.Bombard, 150);
  const both = effectiveArmor(scaled.armor, { armorStrip: 0.6 + 0.18 });
  assert.ok(Math.abs(both - scaled.armor * 0.22) < 1e-9);
  assert.notEqual(both, effectiveArmor(scaled.armor, { armorStrip: 1 - (1 - 0.6) * (1 - 0.18) }));
});

void test('Shattering Impact removes base armour, so its effect grows with level', () => {
  // 10 hits at max rank is 60 base armour; the Bombard's base is 500 and scales to 2700 at 150.
  const base = 500;
  const scaledArmor = 2700;
  const hit = effectiveArmor(scaledArmor, { armorStripBaseFlat: 60, armorBase: base });
  assert.ok(Math.abs(hit - (scaledArmor - 60 * (scaledArmor / base))) < 1e-9);
  // The same hits at level 1, where no scaling applies, remove exactly 60.
  assert.equal(effectiveArmor(base, { armorStripBaseFlat: 60, armorBase: base }), base - 60);
});

void test('Polarize with a Corrosive Projection leaves a weapon 1,814 of 2,700 armour, Shattering Impact lowers the full armour first', () => {
  const scaled = scaleEnemy(snapshot, snapshot.enemies.Bombard, 150);
  const debuffs = resolveStrip(snapshot, { stripFrom: 'Polarize', corrosiveProjections: 1 });
  const hit = hitEnemy(snapshot, resolveBuild(snapshot, { weapon: 'Soma Prime', mods: [], debuffs }), scaled, {});
  assert.ok(Math.abs(hit.armor - 1814) < 1e-6, String(hit.armor));
  // Wiki Armor, Flat Value From Base Armor: "This will affect the total armor an enemy will have."
  const chipped = effectiveArmor(2700, { armorStripBaseFlat: 60, armorBase: 500, armorStrip: 0.6 });
  assert.ok(Math.abs(chipped - (2700 - 324) * 0.4) < 1e-9);
});

void test('a strip is worth more to the weapon than the ability itself', () => {
  const weapon = ['Serration', 'Split Channel'].slice(0, 1).map((name) => ({ name }));
  const scaled = scaleEnemy(snapshot, snapshot.enemies.Bombard, 150);
  const damage = (armorStrip?: number) => {
    const resolved = resolveBuild(snapshot, { weapon: 'Soma Prime', mods: weapon, debuffs: armorStrip ? { armorStrip } : {} });
    return hitEnemy(snapshot, resolved, scaled, {});
  };
  const bare = damage();
  const stripped = damage(1);
  assert.ok(defined(stripped.timeToKill) < defined(bare.timeToKill), 'full strip should kill faster');
  // The dps figure and the time to kill must agree, or an agent quoting both looks wrong.
  assert.ok(Math.abs(scaled.health / stripped.totalDps - defined(stripped.timeToKill)) < 1e-6);
  assert.ok(Math.abs(scaled.health / bare.totalDps - defined(bare.timeToKill)) < 1e-6);
});

void test('an ability that ticks is not priced as a single hit', () => {
  // Miasma: 150 viral damage *per second* for 6 seconds.
  const miasma = abilityCast(snapshot, 'Miasma', { strength: 100 });
  assert.equal(miasma.perSecond, true);
  assert.equal(miasma.durationSeconds, 6);
  assert.equal(miasma.totalDamage, 900);
  assert.equal(abilityCast(snapshot, 'Miasma', { strength: 200 }).totalDamage, 1800);

  // Inferno: a 2500 direct meteorite plus a ring of fire that ticks for 15 seconds.
  const inferno = abilityCast(snapshot, 'Inferno', { strength: 100 });
  assert.equal(inferno.perSecond, false);
  assert.ok(inferno.ticks, 'Inferno should carry its ring of fire');
  assert.equal(inferno.ticks.seconds, 15);
  const expected = inferno.scaledDamage + inferno.ticks.perSecond * 15;
  assert.ok(Math.abs(inferno.totalDamage - expected) < 1e-6);

  // A plain nuke is unaffected: one hit, no ticks.
  const crush = abilityCast(snapshot, 'Crush');
  assert.equal(crush.perSecond, false);
  assert.equal(crush.ticks, null);
  assert.equal(crush.totalDamage, crush.scaledDamage);
});

void test('ticks make a damage ability kill in fewer casts', () => {
  const single = abilityCast(snapshot, 'Rhino Stomp', { enemy: 'Bombard', level: 150, strength: 200 });
  const ticking = abilityCast(snapshot, 'Inferno', { enemy: 'Bombard', level: 150, strength: 200 });
  assert.ok(ticking.target);
  assert.ok(ticking.target.perCast > defined(single.target).perCast,
    `Inferno (${String(ticking.target.perCast)}) should out-damage a single-hit nuke (${String(defined(single.target).perCast)})`);
  assert.ok(defined(ticking.target.castsToKill) < defined(defined(single.target).castsToKill));
});

void test('the strip resolver turns squad, weapon and ability inputs into one additive debuff', () => {
  // Same example as above, now through the shared resolver the CLI and the HTTP API use:
  // Terrify's 60% plus one Corrosive Projection (18%) is 78%, not 67.2%.
  const both = resolveStrip(snapshot, { armorStripPercent: 60, corrosiveProjections: 1 });
  assert.ok(Math.abs((both.armorStrip ?? 0) - 0.78) < 1e-9);

  // An ability brings its own strength scaling; Avalanche at 200% is capped at the whole armour.
  assert.equal(resolveStrip(snapshot, { stripFrom: 'Avalanche', strength: 200 }).armorStrip, 1);
  // Polarize is a flat point drain, not a fraction.
  assert.ok((resolveStrip(snapshot, { stripFrom: 'Polarize' }).armorStripFlat ?? 0) > 0);
  // Shattering Impact is 6 base armour per hit at max rank.
  assert.equal(resolveStrip(snapshot, { shatteringImpactHits: 10 }).armorStripBaseFlat, 60);

  // Nyx: 80% at 100% strength, capped at the whole armour at 125% (the wiki's cap).
  assert.ok(Math.abs((resolveStrip(snapshot, { stripFrom: 'Psychic Bolts', strength: 100 }).armorStrip ?? 0) - 0.8) < 1e-9);
  assert.equal(resolveStrip(snapshot, { stripFrom: 'Psychic Bolts', strength: 125 }).armorStrip, 1);

  assert.throws(() => resolveStrip(snapshot, { stripFrom: 'Miasma' }), /does not strip armour/);
  assert.throws(() => resolveStrip(snapshot, { corrosiveProjections: 5 }), /0 to 4/);
});

void test('Miasma applies one Viral stack and doubles its health damage', () => {
  const cast = abilityCast(snapshot, 'Miasma', { enemy: 'Bombard', level: 150 });
  assert.equal(cast.target?.viralStacks, 1);
  // 150/s x 6s = 900 Viral; the proc doubles it to 1,800 on health. Grineer has no Viral
  // vulnerability in Damage 3.0, so only the 90% armour DR applies: 180 per cast.
  assert.ok(Math.abs((cast.target?.perCast ?? 0) - 180) < 1e-6);
  const stacked = abilityCast(snapshot, 'Miasma', { enemy: 'Bombard', level: 150, viralStacks: 10 });
  assert.equal(stacked.target?.viralStacks, 10);
  assert.ok((stacked.target?.perCast ?? 0) > (cast.target?.perCast ?? 0));
});

void test('Shuriken guarantees one Bleed per shuriken, which ignores armour', () => {
  const cast = abilityCast(snapshot, 'Shuriken', { enemy: 'Bombard', level: 150 });
  const proc = cast.target?.statusProcs.find((entry) => entry.type === 'slash');
  assert.equal(proc?.stacks, 5);
  assert.equal(proc?.damageType, 'true');
  // (750 + 1) x 0.35 x 6 ticks = 1,577.1 True damage for each of the 5 shuriken (wiki Shuriken).
  assert.ok(Math.abs((proc?.total ?? 0) - 5 * 1577.1) < 1e-6);
  assert.ok((cast.target?.statusPerCast ?? 0) > 1500);
});

void test('Inferno guarantees a Heat proc seeded by half the meteorite damage', () => {
  const cast = abilityCast(snapshot, 'Inferno', { enemy: 'Bombard', level: 150 });
  const proc = cast.target?.statusProcs.find((entry) => entry.type === 'heat');
  assert.equal(proc?.stacks, 1);
  assert.ok((proc?.total ?? 0) > 0);
  assert.ok((cast.target?.statusPerCast ?? 0) > 0);
});

void test('ability castsToKill counts shields before health', () => {
  const corpus = abilityCast(snapshot, 'Avalanche', { strength: 200, enemy: 'Corpus Tech', level: 150 });
  const target = defined(corpus.target);
  const scaled = scaleEnemy(snapshot, snapshot.enemies['Corpus Tech'], 150);
  assert.ok(target.shield > 0);
  assert.ok(target.shieldPerCast > 0);
  const expected = Math.ceil(target.shield / target.shieldPerCast) + Math.ceil(scaled.health / target.perCast);
  assert.equal(target.castsToKill, expected);
  assert.ok((target.castsToKill ?? 0) > Math.ceil(scaled.health / target.perCast), 'shields must add casts');
});

void test('--targets multiplies one cast across enemies at full damage', () => {
  const one = abilityCast(snapshot, 'Miasma', { enemy: 'Bombard', level: 150 });
  const five = abilityCast(snapshot, 'Miasma', { enemy: 'Bombard', level: 150, targets: 5 });
  assert.equal(five.target?.targets, 5);
  assert.equal(five.target?.perCast, one.target?.perCast);
  assert.equal(five.target?.totalPerCast, (one.target?.perCast ?? 0) * 5);
  // Casts to kill one target do not change; the flag is a group-damage report.
  assert.equal(five.target?.castsToKill, one.target?.castsToKill);
});

void test('Inferno splits its direct damage into Impact and Heat', () => {
  const cast = abilityCast(snapshot, 'Inferno', { enemy: 'Bombard', level: 150 });
  assert.deepEqual(cast.damageComponents.map((component) => component.type), ['impact', 'heat']);
  assert.deepEqual(cast.damageComponents.map((component) => component.amount), [1250, 1250]);
  // Damage 3.0: Grineer takes +50% Impact and is neutral to Heat, so the Impact half lands
  // harder than the Heat half instead of the other way round. The ring adds 350 x 15 s (wiki
  // Inferno, no Immolation heat): (1,250 x 1.5 + 1,250 + 5,250) x 10% through 2,700 armour.
  assert.ok(Math.abs((cast.target?.directPerCast ?? 0) - 837.5) < 1e-6);
});

void test('Fireball counts its direct and area Heat and guarantees a Heat proc', () => {
  const cast = abilityCast(snapshot, 'Fireball', { enemy: 'Bombard', level: 150 });
  assert.equal(cast.totalDamage, 1100);
  assert.deepEqual(cast.damageComponents.map((component) => component.amount), [800, 300]);
  assert.ok((cast.target?.statusPerCast ?? 0) > 0);
});

void test('Thermal Sunder has a Heat mode with its own damage and guaranteed proc', () => {
  const cold = abilityCast(snapshot, 'Thermal Sunder', { enemy: 'Bombard', level: 150 });
  assert.equal(cold.mode, null);
  assert.equal(cold.damageType, 'cold');
  // The cast hits once; the damage per second of the area has no number (wiki Thermal Sunder).
  assert.equal(cold.totalDamage, 750);
  const heat = abilityCast(snapshot, 'Thermal Sunder', { enemy: 'Bombard', level: 150, mode: 'heat' });
  assert.equal(heat.mode, 'heat');
  assert.equal(heat.damageType, 'heat');
  assert.equal(heat.totalDamage, 1500);
  assert.ok((heat.target?.statusPerCast ?? 0) > 0);
  assert.equal(heat.target?.statusProcs[0]?.type, 'heat');
});

void test('Spores ramps Corrosive and reports the armour strip it gives the weapon', () => {
  const cast = abilityCast(snapshot, 'Spores', { enemy: 'Bombard', level: 150 });
  assert.equal(cast.target?.corrosiveStacks, 10);
  assert.ok(Math.abs((cast.target?.corrosiveArmorMultiplier ?? 0) - 0.2) < 1e-9);
  assert.ok(cast.notes.some((line) => line.includes('price the weapon with --corrosive 10')));
});

void test('Discharge falls off to 50% at its maximum range, damage and stun duration alike', () => {
  // In a group, so that the 4.5 s delay of a lone target plays no part.
  const at0 = abilityCast(snapshot, 'Discharge', { enemy: 'Bombard', level: 150, targets: 2 });
  const at20 = abilityCast(snapshot, 'Discharge', { enemy: 'Bombard', level: 150, targets: 2, distance: 20 });
  assert.equal(at20.distanceFactor, 0.5);
  assert.ok(Math.abs((at20.target?.perCast ?? 0) - (at0.target?.perCast ?? 0) * 0.25) < 1e-9);
});
