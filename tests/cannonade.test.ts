/** Which weapons take a Cannonade mod (#481; wiki: Semi-Rifle, Semi-Pistol and Semi-Shotgun Cannonade). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { modsForWeapon } from '../src/data.ts';
import { planBruteForce } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build, type ResolvedBuild } from '../src/engine/build.ts';
import { searchableMods } from '../src/engine/search.ts';
import { makeLeafCeiling } from '../src/engine/leaf-ceiling.ts';
import { game, planOf, scaledFor } from './leaf-ceiling-check.ts';

const CANNONADES = ['Semi-Rifle Cannonade', 'Semi-Pistol Cannonade', 'Semi-Shotgun Cannonade'];
/** Whether the picker offers the weapon one. */
const takes = (weapon: string, incarnon?: string[]): boolean => modsForWeapon(game, game.weapons[weapon], incarnon).some((mod) => CANNONADES.includes(mod.name));
const total = (build: ResolvedBuild): number => build.damage.projectileTotal;

void test('a weapon with another way to fire takes none', () => {
  for (const weapon of ['Argonak', 'Nagantaka', 'Nagantaka Prime', 'Fulmin', 'Fulmin Prime', 'Efv-8 Mars', 'Pandero', 'Tenet Detron', 'Tenet Plinx', 'Phenmor', 'Laetum', 'Soma Prime', 'Lenz']) assert.ok(!takes(weapon), weapon);
});

void test('a weapon that is semi-auto in every mode takes one, its Incarnon form included', () => {
  for (const weapon of ['Latron Prime', 'Vectis', 'Bronco Prime', 'Lato', 'Lex Prime', 'Strun', 'Steflos', 'Rauta Prime', 'Magnus']) assert.ok(takes(weapon, ['form']) && takes(weapon), weapon);
});

void test('an Incarnon Genesis whose form is not semi-auto rules it out once the build has an evolution', () => {
  for (const weapon of ['Torid', 'Vasto Prime', 'Dual Toxocyst']) assert.deepEqual([takes(weapon), takes(weapon, ['form'])], [true, false], weapon);
});

void test('the calculator ignores one that does not fit, and says why', () => {
  const phenmor = (mods: string[], rest: Partial<Build> = {}): ResolvedBuild => resolveBuild(game, { weapon: 'Phenmor', mods: mods.map((name) => ({ name })), ...rest });
  const refused = phenmor(['Semi-Rifle Cannonade', 'Speed Trigger']);
  assert.equal(total(refused), total(phenmor([])));
  // Its fire rate lock goes with it.
  assert.equal(refused.fireRate, phenmor(['Speed Trigger']).fireRate);
  assert.deepEqual(refused.modsThatDoNotFit, ['Semi-Rifle Cannonade']);
  assert.match(refused.warnings.join('\n'), /Semi-Rifle Cannonade needs a weapon whose every fire mode is semi-auto, which Phenmor is not; ignored/);
  const torid = (incarnon?: string[]): string[] => resolveBuild(game, { weapon: 'Torid', mods: [{ name: 'Semi-Rifle Cannonade' }], incarnon }).modsThatDoNotFit;
  assert.deepEqual([torid(), torid(['form'])], [[], ['Semi-Rifle Cannonade']]);
});

void test('searches offer it, and accept it as a fixed mod, where it fits only', () => {
  const offered = (weapon: string, incarnon?: string[]): boolean => searchableMods(game, game.weapons[weapon], new Set(), { base: { incarnon } }).some((mod) => CANNONADES.includes(mod.name));
  assert.deepEqual([offered('Latron Prime', ['form']), offered('Phenmor'), offered('Torid'), offered('Torid', ['form'])], [true, false, true, false]);
  const plan = (weapon: string, incarnon?: string[]): string[] => planBruteForce(game, { weapon, enemy: 'Bombard', level: 100, pool: 8, maxEvaluations: 1, base: { incarnon }, fixed: ['Semi-Rifle Cannonade'] }).fixed.map(({ name }) => name);
  assert.deepEqual(plan('Torid'), ['Semi-Rifle Cannonade']);
  assert.throws(() => plan('Torid', ['form']), /does not fit/);
  assert.throws(() => plan('Argonak'), /does not fit/);
});

void test('the limits of a search do not count one that the build ignores', () => {
  const followed = (incarnon?: string[]): boolean => {
    const plan = planOf('Torid', [], { base: { incarnon } });
    const ceiling = makeLeafCeiling(game, plan, scaledFor(plan));
    assert.ok(ceiling);
    assert.ok(ceiling([[{ name: 'Serration' }]], null, 100));
    return Boolean(ceiling([[{ name: 'Semi-Rifle Cannonade' }]], null, 100));
  };
  assert.deepEqual([followed(), followed(["Survivor's Edge"])], [true, false]);
});
