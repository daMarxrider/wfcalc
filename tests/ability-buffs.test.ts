/**
 * Ability buffs on the shipped ability data (#448, #450, #469). Every expected value is quoted from the
 * wiki page named in the test: max rank, 100% Ability Strength unless the test says otherwise.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuild, resolveExplosion, type Build } from '../src/engine/build.ts';
import { availableBuffs, buffById } from '../src/engine/buffs.ts';
import { loadSnapshot } from '../src/data.ts';
import { parseSegments, templateParam } from '../tools/fetch-abilities.ts';
import { close, defined, snapshot, stats, weapon } from './builders.ts';

const { abilities } = loadSnapshot();

/** The test weapon (100 Impact, 2 shots a second, 20% crit) of a category, with buffs. */
const shot = (extra: Partial<Build>, category = 'primary') =>
  resolveBuild({ ...snapshot([weapon({ impact: 100 }, { category })], []), abilities }, { weapon: 'Test Weapon', mods: [], quantize: false, ...extra });

const noFrameWarnings = (warnings: string[]) => warnings.filter((warning) => warning.includes('no Warframe chosen'));

void test('Nourish adds 75% Viral, not the 250 of its explosion (wiki: Nourish)', () => {
  close(shot({ buffs: ['nourish'], frame: 'Grendel' }).damage.projectileTotal, 175);
  close(shot({ buffs: ['nourish'], frame: 'Grendel' }).damage.perProjectile.viral ?? 0, 75);
  close(shot({ buffs: ['nourish'], frame: 'Grendel', abilityStrength: 200 }).damage.projectileTotal, 250);
});

void test('Nourish through the Helminth adds 45% Viral (wiki: Nourish)', () => {
  close(shot({ buffs: ['nourish'], frame: 'Volt' }).damage.perProjectile.viral ?? 0, 45);
});

void test('Eclipse is x5 on Mirage and x1.6 through the Helminth at 200% Ability Strength (wiki: Eclipse)', () => {
  close(shot({ buffs: ['eclipse'], frame: 'Mirage', abilityStrength: 200 }).damage.projectileTotal, 500);
  close(shot({ buffs: ['eclipse'], frame: 'Volt', abilityStrength: 200 }).damage.projectileTotal, 160);
});

void test('Roar is 50% on Rhino and 30% through the Helminth (wiki: Roar)', () => {
  close(shot({ buffs: ['roar'], frame: 'Rhino' }).factionBonus.all, 0.5);
  close(shot({ buffs: ['roar'], frame: 'Volt' }).factionBonus.all, 0.3);
});

void test('a Prime frame owns its ability, however the name is typed', () => {
  for (const frame of ['Rhino Prime', ' rhino prime ']) close(shot({ buffs: ['roar'], frame }).factionBonus.all, 0.5);
  assert.deepEqual(shot({ buffs: ['sonar'], frame: 'Banshee Prime' }).warnings.filter((warning) => warning.includes('not subsumable')), []);
});

void test("Xata's Whisper, Shock Trooper and Smite Infusion keep their value through the Helminth (wiki: Helminth)", () => {
  const total = (id: string, frame: string) => shot({ buffs: [id], frame }).damage.projectileTotal;
  close(shot({ buffs: ['xatas-whisper'], frame: 'Volt' }).extraHits[0].share, 0.26);
  close(total('shock-trooper', 'Rhino'), 200);
  close(total('smite-infusion', 'Rhino'), 200);
});

void test('with no Warframe chosen a reduced ability counts in full and says so', () => {
  for (const frame of [undefined, '', '  ']) {
    const roar = shot({ buffs: ['roar'], frame });
    close(roar.factionBonus.all, 0.5);
    assert.equal(noFrameWarnings(roar.warnings).length, 1);
    assert.match(noFrameWarnings(roar.warnings)[0], /Roar.*Rhino's full value.*30%/);
  }
  // Nothing to say with a frame, or about an ability the Helminth does not reduce.
  assert.deepEqual(noFrameWarnings(shot({ buffs: ['roar'], frame: 'Volt' }).warnings), []);
  assert.deepEqual(noFrameWarnings(shot({ buffs: ['xatas-whisper'] }).warnings), []);
});

void test('Warcry speeds up melee only: 50% on Valkyr, 30% through the Helminth (wiki: Warcry)', () => {
  close(shot({ buffs: ['warcry'], frame: 'Valkyr' }, 'melee').fireRate, 3);
  close(shot({ buffs: ['warcry'], frame: 'Volt' }, 'melee').fireRate, 2.6);
  for (const category of ['primary', 'secondary', 'archgun']) {
    const gun = shot({ buffs: ['warcry'], frame: 'Valkyr' }, category);
    close(gun.fireRate, 2);
    assert.deepEqual(gun.activeBuffs, []);
    assert.ok(gun.warnings.includes('Warcry: melee only, buff ignored'));
  }
});

void test('Haste Mote gives 30% fire rate and 20% melee attack speed (wiki: Reservoirs)', () => {
  close(shot({ buffs: ['haste-mote'] }).fireRate, 2.6);
  close(shot({ buffs: ['haste-mote'] }, 'melee').fireRate, 2.4);
  close(shot({ buffs: ['haste-mote'], abilityStrength: 200 }, 'melee').fireRate, 2.8);
});

/** Flat crit chance Covenant adds. */
const covenant = (covenantDamage: number, extra: Partial<Build>) => shot({ buffs: ['covenant'], conditions: { covenantDamage }, ...extra }).critChance - 0.2;

void test('Covenant is multiplied by 4 on weak point hits, capped at 50% and 200% (wiki: Covenant)', () => {
  close(covenant(0, { hit: 'body' }), 0.05);
  close(covenant(0, { hit: 'head' }), 0.2);
  close(covenant(1000, { hit: 'body' }), 0.2);
  close(covenant(1000, { hit: 'head' }), 0.8);
  // Both caps are reached at the same damage: 5% + 1.5% x 30 = 50%.
  close(covenant(2900, { hit: 'head' }), 1.94);
  close(covenant(3000, { hit: 'head' }), 2);
  close(covenant(20_000, { hit: 'body' }), 0.5);
  close(covenant(20_000, { hit: 'head' }), 2);
});

void test('Covenant reads a weak point hit from either spelling of the option, `hit` first', () => {
  close(covenant(1000, { headshot: true }), 0.8);
  close(covenant(1000, { headshot: true, hit: 'body' }), 0.2);
});

void test('an explosion gets the body value of Covenant from a shot at the head (Update 32)', () => {
  const snap = { ...snapshot([weapon({ impact: 100 })], []), abilities };
  const direct = resolveBuild(snap, { weapon: 'Test Weapon', mods: [], buffs: ['covenant'], conditions: { covenantDamage: 1000 }, hit: 'head' });
  close(direct.critChance, 1);
  close(resolveExplosion(snap, direct, { name: 'Blast', stats: stats({ blast: 100 }) } as Parameters<typeof resolveExplosion>[2]).critChance, 0.4);
});

void test('Void Strike does not work on archguns (wiki: Focus/Madurai)', () => {
  const archgun = shot({ buffs: ['void-strike'] }, 'archgun');
  close(archgun.damage.projectileTotal, 100);
  assert.deepEqual(archgun.activeBuffs, []);
  assert.ok(archgun.warnings.includes('Void Strike: does not work on archguns, buff ignored'));
  for (const category of ['primary', 'secondary', 'melee']) close(shot({ buffs: ['void-strike'] }, category).damage.projectileTotal, 1100);
});

void test('Accelerant is not offered, and a saved build that names it still resolves', () => {
  assert.equal(buffById('accelerant'), undefined);
  assert.ok(availableBuffs({ ...snapshot([], []), abilities }).every((buff) => buff.id !== 'accelerant'));
  const saved = shot({ buffs: ['accelerant', 'xatas-whisper'] });
  assert.deepEqual(saved.activeBuffs, ["Xata's Whisper"]);
  assert.ok(saved.warnings.includes('unknown buff: accelerant'));
});

void test('the ability parser reads past a template with a pipe in it (Nourish lists its buff after one)', () => {
  const page = '| strength = 100 / 250 ({{D|Viral}} damage on hit)<br/>+40% / +75%  ({{D|Viral}} damage buff)\n| range = 10 m';
  const segments = parseSegments(defined(templateParam(page, 'strength')));
  assert.deepEqual(segments.map(({ label, max }) => [label, max]), [['/ damage on hit', 250], ['/ damage buff', 75]]);
  assert.equal(templateParam('| strength = 5 | range = 10', 'strength'), '5');
});
