/** Anchored search of the brute-force plan (#229): the Exilus bar, drawback twins as anchors, all-rounder plan. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { anchoredBuilds, betterAnchored, extensionMods, planBruteForce, planContext, planSteps, type PlanContext, type PlanStep } from '../src/engine/bruteforce.ts';
import { fitMods, search } from '../src/engine/search.ts';
import type { EnemyData, Snapshot } from '../src/types.ts';
import { mod, snapshot as makeSnapshot, weapon } from './builders.ts';

const heavy: EnemyData = {
  id: 'Heavy', name: 'Heavy', faction: 'grineer', healthClass: 'Grineer', kind: 'Grineer', baseLevel: 1,
  health: 300, shield: 0, armor: 500,
  pools: [{ type: 'Alloy Armor', category: 'armor', amount: 500 }, { type: 'Cloned Flesh', category: 'health', amount: 300 }],
  toxinBypassesShields: true,
};
const tech: EnemyData = { ...heavy, id: 'Tech', name: 'Tech', faction: 'corpus', healthClass: 'Corpus', kind: 'Corpus' };

/** Seventeen distinct mods of falling worth, and a weak drawback twin (Mini Damage Twin) of a weak clean mod (Mini Damage). */
function bigSnapshot(): Snapshot {
  const filler = ['+150% Critical Chance', '+120% Critical Damage', '+90% Multishot', '+90% Status Chance', '+60% Fire Rate', '+90% Heat', '+90% Cold',
    '+90% Toxin', '+90% Electricity', '+165% Damage', '+80% Damage', '+70% Damage', '+60% Critical Chance', '+50% Critical Damage', '+40% Multishot',
    '+30% Status Chance', '+25% Fire Rate'];
  const mods = filler.map((line, i) => mod(`Mod ${String(i)}`, 5, [line], { polarity: null as never }));
  mods.push(mod('Mini Damage', 5, ['+8% Damage'], { polarity: null as never }));
  mods.push(mod('Mini Damage Twin', 5, ['+8% Damage', '-55% Accuracy'], { polarity: null as never }));
  return makeSnapshot([weapon({}, { modClasses: ['Rifle'], name: 'Test Weapon' })], mods, [heavy, tech]);
}

const best = (value: number) => ({ ranking: value, final: value });
const request = { weapon: 'Test Weapon', level: 100, objective: 'ttk' as const, simulate: false, maxEvaluations: 60, capacity: 60 };

function walk(snapshot: Snapshot, plan: Parameters<typeof planSteps>[1]): { steps: PlanStep[]; plan: ReturnType<typeof planBruteForce> } {
  const steps: PlanStep[] = [];
  const iterator = planSteps(snapshot, plan);
  for (;;) {
    const next = iterator.next();
    if (next.done) return { steps, plan: next.value };
    steps.push(next.value);
  }
}

/** A context holding just what betterAnchored reads; the capacity fits three Big mods exactly, so an Exilus mod's drain squeezes them out. */
function exilusContext(): { context: PlanContext; wide: string[] } {
  const snapshot = makeSnapshot([weapon()], [
    mod('Big A', 5, ['+100% Damage'], { polarity: null as never }), mod('Big B', 5, ['+100% Damage'], { polarity: null as never }),
    mod('Big C', 5, ['+100% Damage'], { polarity: null as never }),
    mod('Exilus Mod', 5, ['+10% Reload Speed'], { polarity: null as never, isExilus: true }),
  ]);
  const weaponData = snapshot.weapons['Test Weapon'];
  const wide = ['Big A', 'Big B', 'Big C'];
  const capacity = fitMods(wide.map((name) => ({ mod: snapshot.mods[name], rank: 5 })), weaponData, 1000).drain;
  const context = { snapshot, weapon: weaponData, fixed: [], exilus: { name: 'Exilus Mod', rank: 5 }, maxForma: null, capacity, rivenMod: null } as unknown as PlanContext;
  return { context, wide };
}
/** More mods score higher. */
const scoreByLength = (mods: { name: string }[]): number => mods.length;

void test('betterAnchored admits an anchored build that misses the fit by the Exilus drain: its mods still combine in the walk (#229)', () => {
  const { context, wide } = exilusContext();
  // The wide build fits without the Exilus mod and misses by its drain with it; it still beats the seed.
  assert.deepEqual(betterAnchored(context, scoreByLength, [[]], [wide]), [wide]);
  assert.deepEqual(betterAnchored({ ...context, exilus: null }, scoreByLength, [[]], [wide]), [wide]);
});

void test('betterAnchored: a seed that does not fit with the Exilus mod does not set the bar (#229)', () => {
  const { context, wide } = exilusContext();
  const narrow = ['Big A', 'Big B'];
  // The wide seed outscores the narrow anchored build but is no build the walk can use; the fitting seed [Big A] is the bar.
  assert.deepEqual(betterAnchored(context, scoreByLength, [wide, ['Big A']], [narrow]), [narrow]);
  // Without the Exilus mod the wide seed fits and does set the bar.
  assert.deepEqual(betterAnchored({ ...context, exilus: null }, scoreByLength, [wide, ['Big A']], [narrow]), []);
});

void test('Soma Prime with no Forma: a twin anchor brings Heavy Caliber and its clean mod Serration into the shortlist (#229)', () => {
  const plan = planBruteForce(loadSnapshot(), { weapon: 'Soma Prime', enemy: 'Corrupted Heavy Gunner', level: 150, objective: 'ttk', simulate: false, maxForma: 0, maxEvaluations: 20000 });
  for (const name of ['Heavy Caliber', 'Serration']) assert.ok(plan.candidates.includes(name), `${name} not in ${plan.candidates.join(', ')}`);
});

void test('Soma Prime with one Forma: the anchored builds still bring Vile Acceleration and Critical Delay into the shortlist (#229)', () => {
  const snapshot = loadSnapshot();
  const plan = planBruteForce(snapshot, { weapon: 'Soma Prime', enemy: 'Corrupted Heavy Gunner', level: 150, objective: 'ttk', simulate: false, maxForma: 1, maxEvaluations: 20000 });
  assert.ok(plan.added > 0, `added ${String(plan.added)}`);
  for (const name of ['Vile Acceleration', 'Critical Delay']) assert.ok(plan.candidates.includes(name), `${name} not in ${plan.candidates.join(', ')}`);
});

/** A plan request on the big snapshot with the first `fixedCount` mods fixed. */
function planFrom(fixedCount: number): { snapshot: Snapshot; plan: Parameters<typeof planBruteForce>[1] } {
  return { snapshot: bigSnapshot(), plan: { ...request, enemy: 'Heavy', maxEvaluations: 8, capacity: 400, fixed: Array.from({ length: fixedCount }, (_, i) => `Mod ${String(i)}`) } };
}

void test('a drawback twin anchor is searched with its clean mod: every greedy build holds both (#229)', () => {
  const { snapshot, plan } = planFrom(0);
  const iterator = anchoredBuilds(planContext(snapshot, plan), new Set(), new Set(), ['Mini Damage Twin'], [], new Map([['Mini Damage Twin', 'Mini Damage']]));
  let next = iterator.next();
  while (!next.done) next = iterator.next();
  assert.deepEqual(next.value.plain, []);
  assert.ok(next.value.twin.length > 0, 'no anchored build');
  // The clean mod is the weakest there is: with the twin forced in alone, the build leaves it out for stronger mods.
  for (const set of next.value.twin) assert.ok(set.includes('Mini Damage Twin') && set.includes('Mini Damage'), set.join(', '));
});

void test('a drawback twin is an anchor: its search is one more step, and nothing else about the shortlist changes (#229)', () => {
  const snapshot = bigSnapshot();
  const withoutTwin = { exclude: ['Mini Damage Twin'] };
  const sets = [{ target: { enemy: 'Heavy' }, enemies: 1 }, { target: { enemies: [{ enemy: 'Heavy', best: best(2) }, { enemy: 'Tech', best: best(3) }] }, enemies: 2 }];
  for (const { target, enemies } of sets) {
    const normal = walk(snapshot, { ...request, ...target });
    const excluded = walk(snapshot, { ...request, ...target, ...withoutTwin });
    // Not vacuous: the twin is left out of both, so the shortlists agree.
    assert.ok(!normal.plan.candidates.includes('Mini Damage Twin') && !excluded.plan.candidates.includes('Mini Damage Twin'));
    assert.deepEqual(normal.plan.candidates, excluded.plan.candidates);
    assert.equal(normal.steps.at(-1)?.total, (excluded.steps.at(-1)?.total ?? NaN) + enemies);
  }
});

void test('twin-anchored builds are admitted on top of the plain ones: one that outscores them cannot take a place (#229)', () => {
  const { context } = exilusContext();
  const plain = [['P1', 'P2'], ['P3', 'P4'], ['P5', 'P6']];
  // Three plain builds fill ANCHORED_SEEDS; the twin build scores above all of them.
  const twin = [['T1', 'T2', 'T3']];
  const mods = extensionMods(context, scoreByLength, [[]], { plain, twin });
  assert.deepEqual(mods.toSorted(), ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'T1', 'T2', 'T3']);
  // Ranked together the twin build would push the last plain one out.
  assert.deepEqual(betterAnchored(context, scoreByLength, [[]], [...plain, ...twin]).flat().toSorted(), ['P1', 'P2', 'P3', 'P4', 'T1', 'T2', 'T3']);
});

void test('the best build of the starts from other elements is admitted on top: nothing the others bring is lost (#401)', () => {
  const { context } = exilusContext();
  const plain = [['Big A', 'Big B']];
  const twin = [['Big A', 'Exilus Mod']];
  const before = extensionMods(context, scoreByLength, [['Big A']], { plain, twin });
  assert.deepEqual(before, ['Big A', 'Big B', 'Big A', 'Exilus Mod']);
  // It outscores every other build; only the best of its kind is taken.
  assert.deepEqual(extensionMods(context, scoreByLength, [['Big A']], { plain, twin, starts: [['N1', 'N2', 'N3'], ['N4', 'N5']] }), [...before, 'N1', 'N2', 'N3']);
  // Better than the seeds but not than a build admitted before it: the walk has a better one already.
  assert.deepEqual(extensionMods(context, scoreByLength, [['Big A']], { plain, twin, starts: [['N1', 'N2']] }), before);
});

void test('with one free slot a twin is no anchor (it needs two slots): the plan is made, and a twin in it brings its clean mod (#229)', () => {
  const { snapshot, plan } = planFrom(7);
  const result = planBruteForce(snapshot, plan);
  assert.ok(!result.exhaustive, 'the shortlist was not cut: the guard is not exercised');
  assert.ok(result.leftOut.includes('Mini Damage Twin') || result.candidates.includes('Mini Damage Twin'));
  if (result.candidates.includes('Mini Damage Twin')) assert.ok(result.candidates.includes('Mini Damage'));
});

void test('all-rounder plan with supplied per-enemy bests: the set, the shortlist and the progress stay consistent (#229)', () => {
  const snapshot = bigSnapshot();
  const enemies = [{ enemy: 'Heavy', best: best(2) }, { enemy: 'Tech', best: best(3) }];
  const { steps, plan } = walk(snapshot, { ...request, enemies });
  assert.deepEqual(plan.set?.enemies.map((entry) => [entry.enemy, entry.weight, entry.best?.ranking]), [['Heavy', 1, 2], ['Tech', 1, 3]]);
  // The plan equals the unsplit planBruteForce, candidates and left-out mods partition the ranked mods.
  assert.deepEqual(plan.candidates, planBruteForce(snapshot, { ...request, enemies }).candidates);
  assert.equal(new Set([...plan.candidates, ...plan.leftOut]).size, plan.candidates.length + plan.leftOut.length);
  assert.ok(plan.leftOut.length > 0 && plan.added >= 0 && !plan.exhaustive);
  // The extension only adds to the first shortlist: a plan with `pool` of that size is a subset.
  const first = planBruteForce(snapshot, { ...request, enemies, pool: plan.candidates.length - plan.added });
  for (const name of first.candidates) assert.ok(plan.candidates.includes(name), name);
  // One progress step per anchor and enemy, counting up to the total.
  assert.ok(steps.length > 0 && steps.length % enemies.length === 0, `${String(steps.length)} steps`);
  assert.deepEqual(steps.map((step) => step.done), steps.map((_, i) => i + 1));
  assert.ok(steps.every((step) => step.total === steps.length));
});

void test('a Heavy Caliber mustInclude together with Serration is kept and fits; pinned alone it is not swapped out (#229)', () => {
  const snapshot = loadSnapshot();
  const { builds } = search(snapshot, { weapon: 'Braton Prime', enemy: 'Bombard', level: 150, capacity: 60, maxForma: 0, mustInclude: ['Heavy Caliber', 'Serration'], limit: 1 });
  const names = builds[0].mods.map((entry) => entry.name);
  assert.ok(names.includes('Heavy Caliber') && names.includes('Serration'), names.join(', '));
  assert.equal(new Set(names).size, names.length);
  // A twin pinned alone stays too: the "equal alternative without accuracy penalty" swap must not take a pinned mod out.
  const alone = search(snapshot, { weapon: 'Braton Prime', enemy: 'Bombard', level: 150, capacity: 60, maxForma: 0, mustInclude: ['Heavy Caliber'], limit: 1 });
  assert.ok(alone.builds[0].mods.some((entry) => entry.name === 'Heavy Caliber'), alone.builds[0].mods.map((entry) => entry.name).join(', '));
  assert.ok(builds[0].formaNeeded === 0 && builds[0].capacityUsed <= 60 && builds[0].fits);
});
