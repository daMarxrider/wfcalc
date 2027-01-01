/**
 * The short cuts of the GPU's reduced model for fights priced in several passes (gpu-search.js scoreAmmo and scoreOrder), in
 * its JS copy; tests/gpu-browser.test.ts holds the shader against it. Proofs: docs/performance_research.md, appendix J.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { P, RELOAD_RULE, proxyScore } from '../src/web/gpu-search.js';
import type { GpuModel } from '../src/engine/gpu-model.ts';
import { barAt, broken, fourMods, lostAtTheirOwnBar, MODELS, names, scoredBuilds } from './gpu-short-cuts.ts';

const withParams = (model: GpuModel, changes: [number, number][]): GpuModel => {
  const params = [...model.params];
  for (const [at, value] of changes) params[at] = value;
  return { ...model, params };
};
/** The model with its reload buffs never timed: its one pass is the timed one's first. */
const firstPassOnly = (model: GpuModel): GpuModel => withParams(model, [0, 1, 2, 3].map((j) => [P.reload + 4 * j, 0]));

for (const name of ['plated', 'platedRun', 'awakening'] as const) {
  void test(`rule R: no later pass scores above the first one (${name})`, () => {
    const model = MODELS[name]();
    const first = firstPassOnly(model);
    let lower = 0;
    for (const { combo, score: timed } of scoredBuilds(model)) {
      const limit = proxyScore(first, combo);
      assert.ok(timed <= limit, `${names(model, combo)}: ${String(timed)} over ${String(limit)}`);
      if (timed < limit * 0.99) lower++;
    }
    assert.ok(name === 'platedRun' || lower > 10, `the timing changes only ${String(lower)} builds`);
  });
}

for (const name of Object.keys(MODELS) as (keyof typeof MODELS)[]) {
  void test(`a build at the bar keeps its score (${name})`, () => {
    assert.deepEqual(lostAtTheirOwnBar(MODELS[name]()), []);
  });
}

void test('a build that kills in the first moment keeps its score', () => {
  const model = fourMods({ weapon: 'Latron Prime', level: 1, base: { stackMode: 'max', arcanes: ['Primary Plated Round'] } });
  assert.ok(scoredBuilds(model).some(({ score }) => score > 20), 'none kills within the first step of 0.05 s');
  assert.deepEqual(lostAtTheirOwnBar(model), []);
});

interface Priced { combo: number[]; whole: number; score: number; fights: number; orders: number }
/** Every build's score and fights at a bar, next to its score without one and the fights with one pass an order. */
function fights(model: GpuModel, bar: number): Priced[] {
  const first = firstPassOnly(model);
  return scoredBuilds(model).map(({ combo, score: whole }) => {
    const [limit, orders] = [{ bar, fights: 0 }, { bar, fights: 0 }];
    const score = proxyScore(model, combo, limit);
    proxyScore(first, combo, orders);
    return { combo, whole, score, fights: limit.fights, orders: orders.fights };
  });
}

void test('rule R: an order whose first pass is under the bar costs one fight, not four', () => {
  const model = MODELS.awakening();
  const first = firstPassOnly(model);
  const bar = barAt(model, 20);
  const priced = fights(model, bar);
  const under = priced.filter(({ combo }) => proxyScore(first, combo) < bar * 0.99);
  assert.ok(under.length > 500, `only ${String(under.length)} builds under the bar`);
  // A kill in the step at the bar is priced on: its limit is the start of the step.
  const once = under.filter((build) => build.fights === build.orders).length;
  assert.ok(once > under.length * 0.9, `${String(once)} of ${String(under.length)} builds cost one fight an order`);
  for (const { combo, whole, score } of priced) {
    if (whole > bar) assert.equal(score, whole, names(model, combo));
    else assert.ok(score <= bar, `${names(model, combo)}: ${String(score)} over the bar ${String(bar)}`);
  }
});

void test('rule S: with Plated Round over the whole magazine an order costs one fight', () => {
  const run = fights(MODELS.platedRun(), 0);
  assert.ok(run.length > 500);
  const once = run.filter((build) => build.fights === build.orders).length;
  assert.ok(once > run.length * 0.9, `${String(once)} of ${String(run.length)} builds`);
  // One kill is over before the share is that high in some builds: those are still priced four times.
  assert.ok(fights(MODELS.plated(), 0).some((build) => build.fights > build.orders));
});

// A "buff" that slows the weapon: the plain fight reaches bars that the buffed one does not.
const slowing = (): GpuModel => withParams(MODELS.overdrive(), [[P.timedFireRate, -1]]);
void test('rule T: with the plain fight the faster one, a build at the bar keeps its score', () => {
  assert.deepEqual(lostAtTheirOwnBar(slowing()), []);
});

void test('rule T: both fights of a build far under the bar are given up', () => {
  const model = MODELS.overdrive();
  const bar = barAt(model, 20);
  const slow = fights(model, bar).filter(({ whole }) => whole < bar / 2);
  assert.ok(slow.length > 100, `only ${String(slow.length)} builds`);
  assert.ok(slow.every(({ score }) => score === 0));
});

/** Wrong versions of the rules, and a model that shows it. */
const MUTANTS: [string, string, string, () => GpuModel][] = [
  ['R for a buff that moves the fire rate', 'limits: rule >= RELOAD_RULE.limit', 'limits: true', MODELS.springLoaded],
  ['S for a buff that is not Plated Round', 'rule === RELOAD_RULE.plated && shares.every(', 'rule >= RELOAD_RULE.limit || shares.every(', MODELS.awakening],
  ['S before the magazine is covered', 'const COVERED = 1.000001;', 'const COVERED = 0.8;', MODELS.plated],
  ['S on the first pass alone', 'plated * share >= COVERED', 'plated >= COVERED', MODELS.plated],
  ['T with the bar itself for the plain fight', 'plainBar(first.score, bar, seconds)', 'bar', MODELS.overdrive],
  ['T without the third fight', 'first.stopped && plain > 0 ? price(false, 0).score : first.score', 'first.score', slowing],
];
for (const [name, from, to, model] of MUTANTS) {
  void test(`the bar test catches a wrong rule: ${name}`, async () => {
    const wrong = await broken(from, to);
    assert.ok(lostAtTheirOwnBar(model(), wrong.proxyScore, 1).length > 0);
  });
}

void test('a reload buff without rules is priced until the length of the fight settles', () => {
  const model = MODELS.springLoaded();
  assert.equal(model.params[P.reload], RELOAD_RULE.timed);
  const priced = fights(model, 0);
  assert.ok(priced.every((build) => build.fights >= 2 * build.orders && build.fights <= 7 * build.orders));
  assert.ok(priced.some((build) => build.fights < 4 * build.orders) && priced.some((build) => build.fights > 4 * build.orders));
});
