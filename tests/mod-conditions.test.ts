/** Mods that had lost their condition or stacked in the wrong place (#481), each against its wiki page. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuild, type Build, type ResolvedBuild } from '../src/engine/build.ts';
import { searchableMods } from '../src/engine/search.ts';
import { makeLeafCeiling } from '../src/engine/leaf-ceiling.ts';
import { checkShape, game, planOf, scaledFor, type Shape } from './leaf-ceiling-check.ts';

const resolve = (weapon: string, mods: Build['mods'], rest: Partial<Build> = {}): ResolvedBuild => resolveBuild(game, { weapon, mods, quantize: false, ...rest });
const close = (actual: number, expected: number, what?: string): void => { assert.ok(Math.abs(actual - expected) <= 1e-6 * Math.max(1, Math.abs(expected)), `${what ?? ''} ${String(actual)}, expected ${String(expected)}`); };
const MAX = { stackMode: 'max' } as const;

void test('Primed Chamber and Charged Chamber add to each other and multiply everything else, status ticks too', () => {
  const vectis = (...mods: string[]): ResolvedBuild => resolve('Vectis', mods.map((name) => ({ name })), MAX);
  close(vectis('Serration', 'Primed Chamber').damage.projectileTotal, 225 * 2.65 * 2);
  close(vectis('Serration', 'Primed Chamber', 'Charged Chamber').damage.projectileTotal, 225 * 2.65 * 2.4);
  close(vectis('Serration', 'Primed Chamber').dotSeed, 225 * 2.65 * 2);
  // Condition Overload's kind of bonus, which Eclipse leaves out, is multiplied as well.
  const overload = (...mods: string[]): number => resolve('Vectis', ['Serration', 'Galvanized Aptitude', ...mods].map((name) => ({ name })), { ...MAX, conditions: { statusTypes: 3 } }).damage.projectileTotal;
  close(overload('Primed Chamber'), 2 * overload());
});

void test('the Vectis Incarnon form gets nothing from Primed Chamber', () => {
  const form = (...mods: string[]): ResolvedBuild => resolve('Vectis', ['Serration', ...mods].map((name) => ({ name })), { ...MAX, incarnon: ['form'] });
  assert.ok(form().incarnonFormActive);
  assert.equal(form('Primed Chamber').damage.projectileTotal, form().damage.projectileTotal);
  assert.match(form('Primed Chamber').inactiveConditions.join('\n'), /Primed Chamber: .*not in the Incarnon form/);
});

void test('Enduring Affliction counts on lifted enemies only, and no stack mode assumes one', () => {
  const chance = (rest: Partial<Build>): number => resolve('Skana', [{ name: 'Enduring Affliction' }], rest).statusChance;
  const own = resolve('Skana', []).statusChance;
  close(chance({}), own);
  close(chance(MAX), own);
  close(chance({ conditions: { enemyLifted: 1 } }), 2 * own);
});

void test('Split Flights stacks four times', () => {
  close(resolve('Paris', [{ name: 'Split Flights' }], MAX).multishot, 5);
  close(resolve('Paris', [{ name: 'Split Flights' }], { conditions: { onHit: 2 } }).multishot, 3);
});

void test('Stinging Truth adds 40 rounds after the magazine mods, which count from the weapon\'s own magazine', () => {
  const magazine = (weapon: string, ...mods: string[]): number => resolve(weapon, mods.map((name) => ({ name }))).magazineSize;
  assert.equal(magazine('Viper', 'Stinging Truth'), 54);
  assert.equal(magazine('Viper Wraith', 'Stinging Truth'), 60);
  const more = magazine('Viper', 'Slip Magazine');
  assert.ok(more > 14);
  assert.equal(magazine('Viper', 'Stinging Truth', 'Slip Magazine'), more + 40);
});

void test('Seismic Wave and Nira\'s Set raise slams, add to each other and multiply the other damage', () => {
  const slam = (weapon: string, mods: string[], rest: Partial<Build> = {}): number => resolve(weapon, mods.map((name) => ({ name })), { mode: 'Slam Attack', ...rest }).damage.projectileTotal;
  const worn = { frameMods: ["Nira's Anguish", "Nira's Hatred"] };
  close(slam('Nikana Prime', ['Seismic Wave']), 396 * 3);
  close(slam('Nikana Prime', ['Seismic Wave', 'Pressure Point']), 3 * slam('Nikana Prime', ['Pressure Point']));
  close(slam('Nikana Prime', ['Seismic Wave'], worn), 396 * (1 + 2 + 3));
  close(slam('Nikana Prime', [], { frameMods: ["Nira's Hatred"] }), 396 * 2.5);
  const swing = resolve('Nikana Prime', [{ name: 'Seismic Wave' }], worn);
  close(swing.damage.projectileTotal, resolve('Nikana Prime', []).damage.projectileTotal);
  assert.match(swing.inactiveConditions.join('\n'), /Seismic Wave: .*slam attacks only/);
});

void test('Aero Agility reloads faster while aim gliding only', () => {
  const reload = (rest: Partial<Build>): number => resolve('Rubico', [{ name: 'Aero Agility' }], rest).reloadTime;
  const own = resolve('Rubico', []).reloadTime;
  close(reload(MAX), own);
  close(reload({ conditions: { sliding: 1 } }), own / 2);
});

void test('Proton Snap waits for a Wall Latch; then its Toxin combines in its slot and its status chance comes after the mods', () => {
  const build = (mods: string[], rest: Partial<Build>): ResolvedBuild => resolve('Skana', mods.map((name) => ({ name })), rest);
  const latched = { conditions: { wallLatched: 1 } };
  const added = (from: ResolvedBuild): string[] => from.elements.map(({ type }) => type).filter((type) => !['impact', 'puncture', 'slash'].includes(type));
  const own = build([], {});
  const idle = build(['Proton Snap'], MAX);
  close(idle.statusChance, own.statusChance);
  close(idle.damage.projectileTotal, own.damage.projectileTotal);
  close(build(['Proton Snap'], latched).damage.projectileTotal, 2 * own.damage.projectileTotal);
  close(build(['Proton Snap', 'Melee Prowess'], latched).statusChance, build(['Melee Prowess'], {}).statusChance + 0.5);
  assert.deepEqual(added(build(['Proton Snap', 'North Wind', 'Molten Impact'], latched)), ['heat', 'viral']);
  assert.deepEqual(added(build(['Proton Snap', 'North Wind', 'Molten Impact'], {})), ['blast']);
});

void test('Amalgam Furax Body Count leaves the attack speed of the Furax alone and says so', () => {
  close(resolve('Furax', [{ name: 'Amalgam Furax Body Count' }]).fireRate, resolve('Furax', []).fireRate);
  assert.ok(game.mods['Amalgam Furax Body Count'].outOfScopeLines.some((line) => line.includes('Fire Rate for Secondary Weapons')));
});

void test('Archgun Ace raises the fire rate after a headshot kill too', () => {
  const rate = (conditions: Build['conditions']): number => resolve('Imperator', [{ name: 'Archgun Ace' }], { conditions }).fireRate;
  const own = resolve('Imperator', []).fireRate;
  close(rate({}), own);
  close(rate({ onWeakPointKill: 1 }), 1.5 * own);
});

void test('Volatile Variant raises the status chance of the explosion only', () => {
  const chance = (mode: string | undefined, ...mods: string[]): number => resolve('Sporothrix', mods.map((name) => ({ name })), { mode }).statusChance;
  close(chance(undefined, 'Volatile Variant'), chance(undefined));
  close(chance('AoE', 'Volatile Variant'), 1.5 * chance('AoE'));
  // Both in one hit: the explosion's share of the damage.
  const share = 41 / (371 + 41);
  close(chance('Normal Attack', 'Volatile Variant') / chance('Normal Attack'), 1 + 0.5 * share);
});

void test('a search leaves out mods that wait for a switch that is off, and slam mods on another attack', () => {
  const offered = (weapon: string, base: Partial<Build> = {}): string[] => searchableMods(game, game.weapons[weapon], new Set(), { base }).map((mod) => mod.name);
  const has = (weapon: string, name: string, base?: Partial<Build>): boolean => offered(weapon, base).includes(name);
  assert.ok(!has('Skana', 'Enduring Affliction') && has('Skana', 'Enduring Affliction', { conditions: { enemyLifted: 1 } }));
  assert.ok(!has('Skana', 'Proton Snap') && has('Skana', 'Proton Snap', { conditions: { wallLatched: 1 } }));
  assert.ok(!has('Rubico', 'Aero Agility') && has('Rubico', 'Aero Agility', { conditions: { sliding: 1 } }));
  assert.ok(!has('Skana', 'Seismic Wave') && has('Skana', 'Seismic Wave', { mode: 'Slam Attack' }));
  assert.ok(has('Vectis', 'Primed Chamber'));
  // A kill is no switch: the fight brings it.
  assert.ok(has('Braton', 'Galvanized Chamber'));
});

const GRINEER = { enemy: 'Bombard', level: 100 };
const SHAPES: Record<string, Shape> = {
  "a magazine's first shot": { weapon: 'Vectis', request: { ...GRINEER, base: MAX }, always: ['Primed Chamber', 'Charged Chamber'] },
  "a magazine's first shot, over more rounds": { weapon: 'Rubico Prime', request: { ...GRINEER, base: MAX }, always: ['Primed Chamber'] },
  'flat rounds': { weapon: 'Viper', request: GRINEER, always: ['Stinging Truth'] },
  "a slam with Seismic Wave and Nira's Set": { weapon: 'Nikana Prime', request: { ...GRINEER, base: { mode: 'Slam Attack', frameMods: ["Nira's Hatred"] } }, always: ['Seismic Wave'] },
  'a bonus of the explosion only': { weapon: 'Sporothrix', request: { ...GRINEER, base: { mode: 'Normal Attack' } }, always: ['Volatile Variant'] },
  'four stacks of multishot': { weapon: 'Paris Prime', request: { ...GRINEER, base: MAX }, always: ['Split Flights'] },
};
for (const [index, [label, shape]] of Object.entries(SHAPES).entries()) {
  void test(`no number of the ceiling is below the build's own: ${label}`, () => {
    checkShape(shape, 481 + index);
  });
}

void test("no limit for a slam with the whip mod of Nira's Set, whose set bonus the ceiling does not follow", () => {
  const limited = (mode: string): boolean => {
    const plan = planOf('Lecta', [], { ...GRINEER, base: { mode } });
    return makeLeafCeiling(game, plan, scaledFor(plan))?.([[{ name: "Nira's Contempt" }]], null, 1000) !== null;
  };
  assert.ok(limited('Normal Attack'));
  assert.ok(!limited('Slam Attack'));
});
