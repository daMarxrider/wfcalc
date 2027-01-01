/**
 * The limit from one fight of a slot order's run in the walk of the brute force (RunBounds.fights): the kept builds stay the
 * same for fewer builds priced, and only the searches it is proven and worth it for ask it (docs/performance_research.md, appendix C, section 22).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { KeptBuilds, makeRunBound, makeScorer, priceBlock, runShard, slotOrdersOf, type BruteForcePlan, type RunBounds, type ScorerTarget } from '../src/engine/bruteforce.ts';
import { game, planOf, scaledFor } from './leaf-ceiling-check.ts';
import { defined } from './builders.ts';

const MELEE = ['Primed Pressure Point', 'Condition Overload', 'Organ Shatter', 'Primed Fury', 'Molten Impact', 'Shocking Touch', 'Primed Fever Strike', 'North Wind', 'Galvanized Steel', 'True Steel'];
const ECLIPSE = { buffs: ['eclipse'] };

const targetOf = (plan: BruteForcePlan): ScorerTarget => ({ scaled: scaledFor(plan), objective: plan.objective, attenuation: plan.attenuation, mode: 'steady', kills: plan.kills });

/** One block of every set of 8 of the 10 candidates, with `bound`, and how many of its orders the scorer was asked for. */
function block(plan: BruteForcePlan, bound: RunBounds): { top: unknown; orders: number; unpriced: number; scored: number } {
  const kept = new KeptBuilds({ limit: 5 });
  const score = makeScorer(game, plan.weapon, plan.base, targetOf(plan));
  let scored = 0;
  const scoreOf: typeof score = (...asked) => { scored++; return score(...asked); };
  const ordersOf = (chosen: number[]) => slotOrdersOf(game, plan)(chosen.map((i) => ({ name: plan.candidates[i] })));
  const all = plan.candidates.map((_, i) => i);
  const sets = all.flatMap((one) => all.slice(one + 1).map((other) => all.filter((i) => i !== one && i !== other)));
  const counts = priceBlock({ ordersOf, scoreOf, exilus: null, bound, kept, keepAbove: -Infinity }, sets, () => undefined);
  return { top: kept.top, ...counts, scored };
}

for (const [weapon, objective, request] of [
  ['Nikana Prime', 'ttk', { level: 150 }], ['Glaive Prime', 'kpm', { level: 100 }], ['Orthos Prime', 'ttk', { enemy: 'Corpus Tech', level: 120 }],
  ['Kronen Prime', 'kpm', { level: 150, base: ECLIPSE }],
] as const) {
  void test(`a walk keeps the builds of one without pruning, and fewer builds are priced than without the limit: ${weapon}, ${objective}`, () => {
    const plan = planOf(weapon, MELEE, { ...request, objective, kills: 10 });
    const pruned = runShard(game, plan, { limit: 5 });
    const full = runShard(game, plan, { limit: 5, prune: false });
    assert.deepEqual(pruned.top, full.top);
    assert.equal(pruned.evaluated, full.evaluated);
    const bound = defined(makeRunBound(game, weapon, plan.base, targetOf(plan)));
    const asked = block(plan, bound);
    const without = block(plan, { ...bound, fights: null });
    assert.deepEqual(asked.top, without.top);
    assert.equal(asked.orders, without.orders);
    assert.ok(asked.scored < 0.95 * without.scored, `${String(asked.scored)} of ${String(without.scored)}`);
    // Every order is priced or counted as given up.
    assert.equal(asked.scored + asked.unpriced, asked.orders);
  });
}

void test('it is asked for melee, time to kill and kills a minute, and for nothing else', () => {
  const asks = (weapon: string, change: Partial<ScorerTarget> = {}): boolean => {
    const plan = planOf(weapon, [], { kills: 10 });
    const bound = makeRunBound(game, weapon, plan.base, { ...targetOf(plan), ...change });
    // The ceiling is there each time: only the fights are not asked about.
    assert.ok(bound?.ceiling);
    return Boolean(bound.fights);
  };
  assert.equal(asks('Nikana Prime', { objective: 'ttk' }), true);
  assert.equal(asks('Nikana Prime', { objective: 'kpm' }), true);
  // Its proof is about the seconds of the kills: a dps can come from a run that never kills, a group takes longer than its kill.
  assert.equal(asks('Nikana Prime', { objective: 'dps' }), false);
  assert.equal(asks('Nikana Prime', { objective: 'group' }), false);
  assert.equal(asks('Nikana Prime', { set: { targets: [{ scaled: scaledFor(planOf('Nikana Prime', [])), weight: 1, best: 1 }], aggregate: 'mean', noKillBelow: 0 } }), false);
  assert.equal(asks('Soma Prime', { objective: 'ttk' }), true);
});

void test('a gun is asked for the same objectives as a melee weapon', () => {
  const plan = planOf('Soma Prime', [], { kills: 10 });
  const asks = (change: Partial<ScorerTarget>): boolean => Boolean(defined(makeRunBound(game, plan.weapon, plan.base, { ...targetOf(plan), ...change })).fights);
  const set: ScorerTarget['set'] = { targets: [{ scaled: scaledFor(plan), weight: 1, best: 1 }], aggregate: 'mean', noKillBelow: 0 };
  assert.deepEqual([{ objective: 'ttk' }, { objective: 'kpm' }, { objective: 'dps' }, { objective: 'group' }, { set }].map((change) => asks(change as Partial<ScorerTarget>)), [true, true, false, false, false]);
});

const SHOTGUN = ['Primed Point Blank', "Hell's Chamber", 'Primed Ravage', 'Blunderbuss', 'Toxic Barrage', 'Contagious Spread', 'Frigid Blast', 'Blaze', 'Galvanized Savvy', 'Seeking Fury'];

void test('a walk of a gun keeps the same builds with the limit, and fewer builds are priced: Hek', () => {
  const plan = planOf('Hek', SHOTGUN, { level: 150, objective: 'ttk', kills: 10 });
  const bound = defined(makeRunBound(game, 'Hek', plan.base, targetOf(plan)));
  const asked = block(plan, bound);
  const without = block(plan, { ...bound, fights: null });
  assert.deepEqual(asked.top, without.top);
  assert.deepEqual(asked.top, runShard(game, plan, { limit: 5, prune: false }).top);
  assert.equal(asked.orders, without.orders);
  assert.ok(asked.scored < 0.8 * without.scored, `${String(asked.scored)} of ${String(without.scored)}`);
  assert.equal(asked.scored + asked.unpriced, asked.orders);
});
