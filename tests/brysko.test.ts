/**
 * Brysko (Update 45, #189): Corecracker's strength rule, its arcane slot, Fan the Hammer, the
 * oversphere bonus in a group, Blood Gambit's multishot and Laika's Stena-Zix. Numbers from
 * data/curated-weapons.json (DE Public Export + wiki Corecracker page); assumed ones are listed in #202.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arcaneSlotsOf, fireModeChoices, resolveBuild, type Build } from '../src/engine/build.ts';
import { GROUP_SIZE, hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { exaltedInfo } from '../src/engine/exalted.ts';
import { loadSnapshot, modsForWeapon } from '../src/data.ts';
import { search } from '../src/engine/search.ts';
import { bruteForce, gpuPlan, scoreCombinations } from '../src/engine/bruteforce.ts';
import { gpuModel } from '../src/engine/gpu-model.ts';
import { proxyScore } from '../src/web/gpu-search.js';
import type { EnemyData, WarframeData } from '../src/types.ts';
import { addWikiOnlyWarframes } from '../tools/lib/wiki-warframes.ts';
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
  // 11,250 of the 50,000 health: each kill carries 22.5% off every neighbour, so the 5 enemies
  // take 1 + 0.775 + 0.55 + 0.325 + 0.1 = 2.75 kills' work.
  close(defined(orbs.groupTimeToKill), defined(orbs.timeToKill) * 2.75);
  const without = group(200, 'Not Corecracker');
  close(defined(without.groupTimeToKill), defined(without.timeToKill) * 5);
  // One target: no neighbour, no bonus, the same kill time (100%: the unknown family keeps the stored stats).
  const single = (family: string) => {
    const withFamily = { ...snap, weapons: { ...real.weapons, Corecracker: { ...corecracker, exalted: { frames: ['Brysko'], family } } } };
    return hitEnemy(withFamily, resolveBuild(withFamily, { weapon: 'Corecracker', mods: [], abilityStrength: 100 }), enemy);
  };
  assert.ok(!single('Corecracker').warnings.some((warning) => warning.startsWith('Overspheres')));
  close(defined(single('Corecracker').timeToKill), defined(single('Not Corecracker').timeToKill));
});

void test('Blood Gambit: +150% x Ability Strength multishot on Brysko\'s Corecracker up to +400%, nothing on other weapons', () => {
  close(shot({ buffs: ['blood-gambit'], abilityStrength: 100 }).multishot, 2.5);
  close(shot({ buffs: ['blood-gambit'], abilityStrength: 300, frame: 'Brysko' }).multishot, 5);
  const ignored = "Blood Gambit: buffs Brysko's ability weapons only, buff ignored";
  // A normal weapon, another frame's exalted weapon, and Corecracker on a build naming another frame.
  for (const build of [
    { weapon: 'Lex', mods: [], buffs: ['blood-gambit'] },
    { weapon: 'Regulators', mods: [], buffs: ['blood-gambit'], abilityStrength: 200 },
    { weapon: 'Corecracker', mods: [], buffs: ['blood-gambit'], abilityStrength: 200, frame: 'Mesa' },
  ]) {
    const resolved = resolveBuild(real, build);
    close(resolved.multishot, 1);
    assert.ok(resolved.warnings.includes(ignored), `${build.weapon}: ${resolved.warnings.join('; ')}`);
  }
});

void test('Laika\'s Stena-Zix claws take Melee mods (wiki: like other Hound weapons)', () => {
  const claws = defined(real.weapons['Stena-Zix']);
  assert.equal(claws.category, 'sentinel');
  assert.equal(claws.type, 'Companion Weapon');
  assert.ok(modsForWeapon(real, claws).some((mod) => mod.name === 'Pressure Point'));
  const plain = resolveBuild(real, { weapon: 'Stena-Zix', mods: [], quantize: false });
  const pressure = resolveBuild(real, { weapon: 'Stena-Zix', mods: [{ name: 'Pressure Point' }], quantize: false });
  close(plain.shotDamage, 375);
  assert.ok(!pressure.modsThatDoNotFit.length, pressure.modsThatDoNotFit.join());
  assert.ok(pressure.shotDamage > plain.shotDamage, `${String(pressure.shotDamage)} vs ${String(plain.shotDamage)}`);
});

void test('Hound weapons take Melee mods but no combo or companion mods, and attack speed does nothing (#203)', () => {
  for (const name of ['Akaten', 'Batoten', 'Lacerten', 'Stena-Zix']) {
    const hound = defined(real.weapons[name]);
    const mods = new Set(modsForWeapon(real, hound).map((mod) => mod.name));
    assert.ok(mods.has('Pressure Point') && mods.has('Organ Shatter'), name);
    for (const blocked of ['Blood Rush', 'Killing Blow', 'Gladiator Might', 'Pack Leader', 'Synth Deconstruct', "Discipline's Merit"]) assert.ok(!mods.has(blocked), `${name}: ${blocked}`);
    const plain = resolveBuild(real, { weapon: name, mods: [], quantize: false });
    const fury = resolveBuild(real, { weapon: name, mods: [{ name: 'Fury' }], quantize: false });
    close(fury.fireRate, plain.fireRate);
  }
});

void test('the Find tab optimises Corecracker: quick search and brute force with best fire mode and arcanes', async () => {
  const request = { weapon: 'Corecracker', enemy: 'Heavy Gunner', level: 100, objective: 'dps' as const };
  const quick = search(real, { ...request, base: { abilityStrength: 200 }, bestMode: true });
  assert.ok(quick.builds[0].totalDps > 0);
  const brute = await bruteForce(real, { ...request, pool: 12, limit: 1, workers: 1, simulate: false, chooseArcane: true, base: { abilityStrength: 200 } });
  assert.ok(brute.builds[0].arcanes.length === 1, JSON.stringify(brute.builds[0].arcanes));
  const picked = defined(real.arcanes[brute.builds[0].arcanes[0].name]);
  assert.equal(picked.slot, 'secondary', picked.name);
});

void test('an aura without Ability Strength keeps a typed 200% Strength on Corecracker', () => {
  const resolved = shot({ abilityStrength: 200, frameMods: ['Elemental Focus'] });
  assert.equal(resolved.abilityStrength, 200);
  close(resolved.shotDamage, 1375);
});

void test('Arcane Rapport buffs Stena-Zix after a Blast ability', () => {
  const claws = (warframeArcanes: string[]) => resolveBuild(real, { weapon: 'Stena-Zix', mods: [], quantize: false, warframeArcanes, stackMode: 'max' });
  close(claws(['Arcane Rapport']).shotDamage, claws([]).shotDamage * 4);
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

void test('every Corecracker build says its Strength rule is unverified', () => {
  const lines = shot({}).traitLines;
  assert.ok(lines.some((line) => line.startsWith('Strength rule unverified: the wiki says multiplicative')), lines.join('; '));
  assert.ok(!resolveBuild(real, { weapon: 'Regulators', mods: [] }).traitLines.some((line) => line.startsWith('Strength rule unverified')));
});

void test('Blood Gambit: a frame name with stray spaces still counts as Brysko', () => {
  close(shot({ buffs: ['blood-gambit'], abilityStrength: 100, frame: ' Brysko ' }).multishot, 2.5);
});

void test('Warframes the wiki module has and WFCD lacks are added; Shadows, hidden, unreleased and WFCD rows are not', () => {
  const abilities = ["Deadman's Hand", 'Takedown', 'Blood Gambit', 'Corecracker'];
  const row = (name: string, internal: string, extra: Record<string, unknown> = {}) => ({
    Name: name, Type: 'Warframe', InternalName: internal, Introduced: '45.0', Health: 675, Shield: 200, Armor: 600, Energy: 175, Sprint: 1.1, Abilities: abilities, ...extra,
  });
  const module = { Warframes: {
    Brysko: row('Brysko', '/Lotus/Powersuits/Brysko/Brysko'),
    Ash: row('Ash', '/Lotus/Powersuits/Ninja/Ninja'),
    Renamed: row('Ash (wiki name)', '/Lotus/Powersuits/Ninja/Ninja'),
    Shadow: row("Sevagoth's Shadow", '/Lotus/Powersuits/Wraith/Reaper', { _IgnoreEntry: true }),
    Hidden: row('Excalibur Umbra Prime', '/Lotus/Powersuits/Excalibur/DarkExcalibur', { CodexSecret: true }),
    Empty: row('Kullervo Prime', '/Lotus/Powersuits/PaxDuviricus/KullervoPrime', { Health: undefined }),
    Unreleased: row('Stalker', '/Lotus/Powersuits/Stalker/Stalker', { Introduced: undefined }),
    Mech: row('Voidrig', '/Lotus/Powersuits/EntratiMech/ThanoTech', { Type: 'Necramech' }),
  } };
  const ash: WarframeData = { id: 'Ash', name: 'Ash', health: 455, shield: 270, armor: 105, energy: 100, sprintSpeed: 1.15, abilities: [] };
  const out: Record<string, WarframeData> = { Ash: ash };
  assert.deepEqual(addWikiOnlyWarframes(out, module, new Set(['/Lotus/Powersuits/Ninja/Ninja'])), ['Brysko']);
  assert.deepEqual(Object.keys(out), ['Ash', 'Brysko']);
  assert.deepEqual(out.Brysko, { id: 'Brysko', name: 'Brysko', health: 675, shield: 200, armor: 600, energy: 175, sprintSpeed: 1.1, abilities });
  assert.equal(out.Ash, ash);
});

void test('the snapshot has Brysko and no Sevagoth Shadow rows', () => {
  assert.deepEqual(Object.keys(real.warframes).filter((n) => n.includes('Shadow')), []);
  assert.deepEqual(defined(real.warframes.Brysko).abilities, ["Deadman's Hand", 'Takedown', 'Blood Gambit', 'Corecracker']);
});
