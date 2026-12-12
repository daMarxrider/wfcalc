/** Anchored search of the brute-force plan (#229): Exilus fit, anchor order, drawback twins. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { betterAnchored, planBruteForce, planSteps, type PlanContext, type PlanStep } from '../src/engine/bruteforce.ts';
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

/** Twenty distinct mods of falling worth, and a weak drawback twin (Mini Damage - accuracy) of a weak clean mod. */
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

void test('betterAnchored never scores or admits an anchored build that does not fit with the Exilus mod (#229)', () => {
  const snapshot = makeSnapshot([weapon()], [
    mod('Big A', 5, ['+100% Damage'], { polarity: null as never }), mod('Big B', 5, ['+100% Damage'], { polarity: null as never }),
    mod('Big C', 5, ['+100% Damage'], { polarity: null as never }),
    mod('Exilus Mod', 5, ['+10% Reload Speed'], { polarity: null as never, isExilus: true }),
  ]);
  const weaponData = snapshot.weapons['Test Weapon'];
  const wide = ['Big A', 'Big B', 'Big C'];
  const drainOf = (names: string[]): number => fitMods(names.map((name) => ({ mod: snapshot.mods[name], rank: 5 })), weaponData, 1000).drain;
  // The capacity the wide build fills exactly: with an Exilus mod next to it, it no longer fits.
  const context = {
    snapshot, weapon: weaponData, fixed: [], exilus: { name: 'Exilus Mod', rank: 5 }, maxForma: null, capacity: drainOf(wide), rivenMod: null,
  } as unknown as PlanContext;
  const scored: string[][] = [];
  // More mods score higher, so the wide build would win without the fit check.
  const scoreOf = (mods: { name: string }[]): number => { scored.push(mods.map((entry) => entry.name)); return mods.length; };
  const chosen = betterAnchored(context, scoreOf, [[]], [wide, ['Big A']]);
  assert.deepEqual(chosen, [['Big A']]);
  assert.ok(!scored.some((names) => names.length === wide.length), `the wide build was scored: ${JSON.stringify(scored)}`);
  // Without the Exilus mod the wide build fits and wins, so the filter is the Exilus drain and nothing else.
  assert.deepEqual(betterAnchored({ ...context, exilus: null }, scoreOf, [[]], [wide, ['Big A']]), [wide, ['Big A']]);
});

void test('anchored searches go best anchor first, each on every enemy of the all-rounder set before the next anchor (#229)', () => {
  const snapshot = bigSnapshot();
  const enemies = [{ enemy: 'Heavy', best: best(2) }, { enemy: 'Tech', best: best(3) }];
  const { steps, plan } = walk(snapshot, { ...request, enemies });
  const anchored = steps.filter((step) => step.anchor !== undefined);
  assert.ok(anchored.length >= 4, `only ${String(anchored.length)} anchored searches`);
  const anchors = [...new Set(anchored.map((step) => step.anchor))];
  // Each anchor's searches are consecutive and cover the set's enemies in order.
  assert.deepEqual(anchored.map((step) => step.anchor), anchors.flatMap((name) => [name, name]));
  assert.deepEqual(anchored.map((step) => step.enemy), anchors.flatMap(() => ['Heavy', 'Tech']));
  // The anchors follow the ranking, which candidates and leftOut both keep: relative order is the same.
  const inRankOrder = (names: (string | undefined)[], listed: string[]): boolean => {
    const places = names.filter((name): name is string => name !== undefined && listed.includes(name)).map((name) => listed.indexOf(name));
    return places.every((place, i) => i === 0 || place > places[i - 1]);
  };
  assert.ok(inRankOrder(anchors, plan.leftOut), `left out: ${plan.leftOut.join(', ')} vs anchors ${anchors.join(', ')}`);
  assert.ok(inRankOrder(anchors, plan.candidates), `candidates: ${plan.candidates.join(', ')} vs anchors ${anchors.join(', ')}`);
});

void test('all-rounder plan with supplied per-enemy bests: the set, the shortlist and the step count stay consistent (#229)', () => {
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
  // One progress step per anchor and enemy, ending at the total.
  const anchored = steps.filter((step) => step.anchor !== undefined);
  const total = anchored.length;
  assert.ok(total > 0, 'no anchored searches ran');
  assert.equal(total, new Set(anchored.map((step) => step.anchor)).size * enemies.length);
  assert.deepEqual(anchored.map((step) => step.done), anchored.map((_, i) => i + 1));
  assert.ok(anchored.every((step) => step.total === total));
});

void test('a drawback twin left out of the first shortlist is an anchor, forced in together with its clean mod (#229)', () => {
  const snapshot = bigSnapshot();
  const { steps, plan } = walk(snapshot, { ...request, enemy: 'Heavy' });
  const anchors = steps.filter((step) => step.anchor !== undefined).map((step) => step.anchor);
  assert.ok(anchors.includes('Mini Damage Twin'), `anchors: ${anchors.join(', ')}`);
  // A twin that ends up in the shortlist brings its clean mod.
  if (plan.candidates.includes('Mini Damage Twin')) assert.ok(plan.candidates.includes('Mini Damage'));
});

void test('a Heavy Caliber mustInclude together with Serration is kept and fits: the pair a twin anchor forces in (#229)', () => {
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
