/** A final multiplier of the base (Eclipse) in the leaf ceiling: what it is worth, and when there is no answer (docs/performance_research.md, appendix C, section 20). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runShard, type BruteForcePlan } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build, type BuildMod } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { makeLeafCeiling, uncovered } from '../src/engine/leaf-ceiling.ts';
import { game, planOf, scaledFor } from './leaf-ceiling-check.ts';

const MELEE = { enemy: 'Charger', level: 100, kills: 3 };
const eclipse = (rest: Partial<Build> = {}): Partial<Build> => ({ buffs: ['eclipse'], ...rest });

/** The game with a mod that takes twice its own factor away: no real one goes below -100%. */
const made = { ...game, mods: { ...game.mods, ...Object.fromEntries(['directDamage', 'statusDamage'].map((target) => [target, { ...game.mods['Pressure Point'], id: target, name: target, set: undefined, effects: [{ op: 'add', target, value: -2, raw: '' }] }])) } } as typeof game;
/** The riven leaves the base damage at -200%; Condition Overload lifts the sum above 0 again, the multiplier does not count for it. */
const sunk: Partial<Build> = { riven: { stats: ['crit-chance', 'crit-damage'], malus: 'damage', values: { 'crit-chance': 10, 'crit-damage': 10, damage: -300 }, rank: 8 }, conditions: { statusTypes: 5 } };

const secondsOf = (plan: BruteForcePlan, mods: BuildMod[]): number | undefined => makeLeafCeiling(made, plan, scaledFor(plan))?.([mods], null, 16384)?.[0];
const named = (...names: string[]): BuildMod[] => names.map((name) => ({ name }));

void test('a hit that two negative factors make positive has no ceiling', () => {
  const plan = planOf('Nikana Prime', [], { ...MELEE, base: eclipse(sunk) });
  const mods = named('Condition Overload', 'directDamage');
  const input: Build = { ...plan.base, weapon: plan.weapon, mods };
  const build = resolveBuild(made, input);
  // The danger: this build kills, while its factors at their most are a direct damage below 0.
  assert.notEqual(hitEnemy(made, build, scaledFor(plan), { steadyStatus: true, kills: plan.kills, input }).timeToKill, null);
  assert.equal(secondsOf(plan, mods), undefined);
});

for (const factor of ['directDamage', 'statusDamage']) {
  void test(`${factor} below -100% is refused with a final multiplier only`, () => {
    const seconds = (base: Partial<Build>, ...mods: string[]) => secondsOf(planOf('Nikana Prime', [], { ...MELEE, base }), named('Pressure Point', ...mods));
    assert.equal(seconds(eclipse(), factor), undefined);
    assert.notEqual(seconds({}, factor), undefined);
    assert.notEqual(seconds(eclipse()), undefined);
  });
}

void test('a multiplier below 1 is not covered', () => {
  const plan = planOf('Hek', [], MELEE);
  const why = (abilityStrength: number): string | null => uncovered(game, { ...plan, base: eclipse({ abilityStrength }) }, scaledFor(plan));
  assert.equal(why(100), null);
  assert.equal(why(-10), 'a final multiplier below 1');
});

for (const [weapon, pool, objective] of [
  ['Hek', ['Point Blank', "Hell's Chamber", 'Incendiary Coat', 'Chilling Grasp', 'Charged Shell', 'Contagious Spread', 'Ravage', 'Blunderbuss', 'Shotgun Savvy'], 'ttk'],
  ['Nikana Prime', ['Pressure Point', 'Condition Overload', 'Organ Shatter', 'Fury', 'Molten Impact', 'Shocking Touch', 'Fever Strike', 'North Wind', 'True Steel'], 'dps'],
] as const) {
  void test(`a search with Eclipse keeps the builds of one without pruning, and the ceiling gives orders up: ${weapon}, ${objective}`, () => {
    const plan = planOf(weapon, [...pool], { objective, kills: 4, level: 100, base: eclipse() });
    const pruned = runShard(game, plan, { limit: 5 });
    const full = runShard(game, plan, { limit: 5, prune: false });
    assert.deepEqual(pruned.top, full.top);
    assert.equal(pruned.evaluated, full.evaluated);
    assert.ok(makeLeafCeiling(game, plan, scaledFor(plan)) && pruned.givenUp > 0);
  });
}
