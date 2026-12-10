/**
 * Brysko (Update 45, #189): Corecracker's strength rule, its arcane slot, Fan the Hammer, the
 * oversphere bonus in a group, Blood Gambit's multishot and Laika's Stena-Zix. Numbers from
 * data/curated-weapons.json (DE Public Export + wiki Corecracker page); assumed ones are listed in #189.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arcaneSlotsOf, fireModeChoices, resolveBuild, type Build } from '../src/engine/build.ts';
import { GROUP_SIZE, hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { exaltedInfo } from '../src/engine/exalted.ts';
import { loadSnapshot } from '../src/data.ts';
import { search } from '../src/engine/search.ts';
import { bruteForce, gpuPlan, scoreCombinations } from '../src/engine/bruteforce.ts';
import { gpuModel } from '../src/engine/gpu-model.ts';
import { proxyScore } from '../src/web/gpu-search.js';
import type { EnemyData } from '../src/types.ts';
import { close, defined } from './builders.ts';

const real = loadSnapshot();
const shot = (build: Partial<Build>) => resolveBuild(real, { weapon: 'Corecracker', mods: [], quantize: false, ...build });

void test('Corecracker is Brysko\'s exalted pistol, curated until the wiki module has it', () => {
  const corecracker = defined(real.weapons.Corecracker);
  assert.deepEqual(corecracker.exalted?.frames, ['Brysko']);
  assert.equal(exaltedInfo(corecracker)?.frame, 'Brysko');
  assert.match(corecracker.curated ?? '', /Public Export/);
  assert.deepEqual(corecracker.modClasses, ['Pistol']);
});

void test('strength rule: 550 x 1.25 x Ability Strength in the base, multiplicative with Hornet Strike (wiki)', () => {
  close(shot({ abilityStrength: 100 }).shotDamage, 687.5);
  close(shot({ abilityStrength: 200 }).shotDamage, 1375);
  // Hornet Strike +220% multiplies the scaled base: 687.5 x 3.2.
  close(shot({ abilityStrength: 100, mods: [{ name: 'Hornet Strike' }] }).shotDamage, 2200);
});

void test('Corecracker takes secondary arcanes, unlike most exalted weapons', () => {
  assert.deepEqual(arcaneSlotsOf(defined(real.weapons.Corecracker)), ['secondary']);
  // Secondary Deadhead at 3 stacks: +360% damage, additive with the other damage mods.
  const deadhead = shot({ arcanes: ['Secondary Deadhead'], conditions: { onWeakPointKill: 3 } });
  close(deadhead.shotDamage, 687.5 * 4.6);
  assert.ok(!deadhead.warnings.some((warning) => /arcane/i.test(warning)), deadhead.warnings.join('; '));
});

void test('Fan the Hammer is selectable: 75 direct + 100 explosion, x1.25 x Ability Strength, at 4.17 rounds a second', () => {
  assert.deepEqual(fireModeChoices(defined(real.weapons.Corecracker)), [undefined, 'Fan the Hammer']);
  const fan = shot({ mode: 'Fan the Hammer' });
  close(fan.damage.projectileTotal, 175 * 1.25);
  close(fan.fireRate, 4.17);
  close(fan.magazineSize, 8);
  close(shot({ mode: 'Fan the Hammer', abilityStrength: 200 }).damage.projectileTotal, 175 * 2.5);
});

const dummy: EnemyData = {
  id: 'Dummy', name: 'Dummy', faction: 'grineer', healthClass: 'Grineer', kind: 'Grineer', baseLevel: 1,
  health: 50_000, shield: 0, armor: 0,
  pools: [{ type: 'Neutral Flesh', category: 'health', amount: 50_000 }],
  toxinBypassesShields: true,
};

void test('overspheres: every kill sends 3 beams of 7,500 Tau x Ability Strength to the rest of the group', () => {
  const snap = { ...real, enemies: { ...real.enemies, Dummy: dummy } };
  const enemy = scaleEnemy(snap, dummy, 1);
  const corecracker = defined(real.weapons.Corecracker);
  const group = (strength: number, family = 'Corecracker') => {
    const weapons = { ...real.weapons, Corecracker: { ...corecracker, exalted: { frames: ['Brysko'], family } } };
    const withFamily = { ...snap, weapons };
    return hitEnemy(withFamily, resolveBuild(withFamily, { weapon: 'Corecracker', mods: [], abilityStrength: strength }), enemy, { targets: GROUP_SIZE });
  };
  const orbs = group(200);
  // 3 beams x 7,500 x 2 shared by the 4 others; Tau is neutral to Grineer flesh, no armour.
  assert.ok(orbs.warnings.includes('Overspheres: 11250 Tau damage per kill on each neighbour (3 beams of 15000 shared by 4)'), orbs.warnings.join('; '));
  const without = group(200, 'Not Corecracker');
  assert.ok(defined(orbs.groupTimeToKill) < defined(without.groupTimeToKill), `${String(orbs.groupTimeToKill)} vs ${String(without.groupTimeToKill)}`);
  // One target: no neighbour, no bonus.
  const single = hitEnemy(snap, resolveBuild(snap, { weapon: 'Corecracker', mods: [] }), enemy);
  assert.ok(!single.warnings.some((warning) => warning.startsWith('Overspheres')));
});

void test('Blood Gambit: +150% x Ability Strength multishot on Corecracker up to +400%, nothing on a normal weapon', () => {
  close(shot({ buffs: ['blood-gambit'], abilityStrength: 100 }).multishot, 2.5);
  close(shot({ buffs: ['blood-gambit'], abilityStrength: 300 }).multishot, 5);
  const lex = resolveBuild(real, { weapon: 'Lex', mods: [], buffs: ['blood-gambit'] });
  close(lex.multishot, 1);
  assert.ok(lex.warnings.includes('Blood Gambit: buffs ability weapons only, buff ignored'));
});

void test('Laika\'s Stena-Zix claws take companion weapon mods', () => {
  const claws = defined(real.weapons['Stena-Zix']);
  assert.equal(claws.category, 'sentinel');
  assert.equal(claws.type, 'Companion Weapon');
  close(resolveBuild(real, { weapon: 'Stena-Zix', mods: [], quantize: false }).shotDamage, 375);
});

void test('the Find tab optimises Corecracker: quick search and brute force with best fire mode and arcanes', async () => {
  const request = { weapon: 'Corecracker', enemy: 'Heavy Gunner', level: 100, objective: 'dps' as const };
  const quick = search(real, { ...request, base: { abilityStrength: 200 }, bestMode: true });
  assert.ok(quick.builds[0].totalDps > 0);
  const brute = await bruteForce(real, { ...request, pool: 12, limit: 1, workers: 1, simulate: false, chooseArcane: true, base: { abilityStrength: 200 } });
  assert.ok(brute.builds[0].arcanes.length === 1, JSON.stringify(brute.builds[0].arcanes));
});

void test('GPU pre-filter scores a Corecracker build like the exact ranking, Ability Strength and Blood Gambit included', () => {
  const mods = ['Hornet Strike', 'Barrel Diffusion', 'Lethal Torrent'];
  for (const mode of [undefined, 'Fan the Hammer']) {
    const request = { weapon: 'Corecracker', enemy: 'Heavy Gunner', level: 150, pool: 40, limit: 1, workers: 1, simulate: false,
      base: { abilityStrength: 250, buffs: ['blood-gambit'], mode } };
    const model = gpuModel(real, request, 5);
    const combo = mods.map((name) => model.candidates.indexOf(name)).sort((a, b) => a - b);
    assert.ok(!combo.includes(-1), 'all mods are candidates');
    const exact = scoreCombinations(real, gpuPlan(real, request), [mods], 1).top[0];
    const ratio = proxyScore(model, combo) / exact.score;
    assert.ok(Math.abs(ratio - 1) < 1e-3, `${String(mode)}: proxy/exact ${String(ratio)}`);
  }
});
