/**
 * The cheap key of an all-rounder set (set-key.ts): what a slot order is said to spend at least of its set's budget, against
 * what its own runs spend. A key that is too high would drop a build that belongs in the results.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRunBound, makeScorer, runShard, slotOrdersOf, type BruteForcePlan, type ScorerTarget } from '../src/engine/bruteforce.ts';
import type { BuildMod } from '../src/engine/build.ts';
import { allowedBudget, planSet, RatioBudget, type Aggregate, type SetTarget } from '../src/engine/enemy-set.ts';
import { uncovered } from '../src/engine/leaf-ceiling.ts';
import { makeSetKey, type SetKey } from '../src/engine/set-key.ts';
import { game, planOf, scaledFor } from './leaf-ceiling-check.ts';

const RIFLE = ['Galvanized Chamber', 'Galvanized Aptitude', 'Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Primed Cryo Rounds', 'Infected Clip', 'Malignant Force', 'Vile Acceleration', 'Hunter Munitions'];
const SHOTGUN = ['Galvanized Hell', 'Galvanized Savvy', 'Primed Point Blank', "Hell's Chamber", 'Primed Ravage', 'Toxic Barrage', 'Frigid Blast', 'Shotgun Barrage', 'Primed Charged Shell', 'Scattering Inferno', 'Blaze'];
const MELEE = ['Primed Pressure Point', 'Organ Shatter', 'True Steel', 'Berserker Fury', 'Primed Fever Strike', 'North Wind', 'Shocking Touch', 'Molten Impact', 'Virulent Scourge', 'Condition Overload', 'Primed Fury'];

/** Unlike enemies, levels, weights and bests: a key that mixes any of them up is wrong somewhere. */
const ENEMIES = [
  { enemy: 'Corrupted Bombard', level: 150, weight: 3, best: 0.5 },
  { enemy: 'Corpus Tech', level: 60, weight: 0.4, best: 4 },
  { enemy: 'Ancient Healer', level: 100, weight: 1, best: 1 },
];
const targetsOf = (plan: BruteForcePlan): SetTarget[] => ENEMIES.map(({ enemy, level, weight, best }) => ({ scaled: scaledFor({ ...plan, enemy, level }), weight, best }));

interface Case { weapon: string; mods: string[]; objective: 'ttk' | 'kpm'; aggregate: Aggregate }
const CASES: Case[] = [
  { weapon: 'Hek', mods: SHOTGUN, objective: 'ttk', aggregate: 'mean' },
  { weapon: 'Soma Prime', mods: RIFLE, objective: 'ttk', aggregate: 'max' },
  { weapon: 'Nikana Prime', mods: MELEE, objective: 'kpm', aggregate: 'mean' },
];

/** The slot orders of sets of eight of the mods, a few of each kind of set. */
const ordersOf = (plan: BruteForcePlan, mods: string[]): BuildMod[][][] => mods.slice(0, 11).map((_, skip) => slotOrdersOf(game, plan)(mods.filter((__, i) => i !== skip && i !== (skip + 3) % 11 && i !== (skip + 7) % 11).map((name) => ({ name }))));

/** Checks one slot order's parts at several floors, and that the scorer gives it up only above its own score. */
function checkOrder(order: BuildMod[], { key, scoreOf, ratios }: { key: SetKey; scoreOf: ReturnType<typeof makeScorer>; ratios: number[] }): void {
  const score = scoreOf(order, null);
  assert.ok(score > 0 && ratios.every((ratio) => Number.isFinite(ratio)));
  for (const floor of [score / 1000, score / 2, score]) {
    const parts = key.parts(order, null, floor);
    assert.ok(parts);
    for (const [i, part] of parts.entries()) assert.ok(part > 0 && part <= ratios[i], `enemy ${String(i)}: at least ${String(part)}, it costs ${String(ratios[i])}`);
  }
  assert.equal(scoreOf(order, null, { score, givenUp: 0 }), score);
  const floor = { score: score * 1000, givenUp: 0 };
  assert.equal(scoreOf(order, null, floor), -Infinity);
  assert.equal(floor.givenUp, 1);
}

for (const { weapon, mods, objective, aggregate } of CASES) {
  void test(`no slot order spends less than its key says: ${weapon}, ${objective}, ${aggregate}`, () => {
    const plan = planOf(weapon, mods, { objective });
    const targets = targetsOf(plan);
    const common = { objective, attenuation: undefined, mode: 'steady', kills: plan.kills } as const;
    const target: ScorerTarget = { ...common, scaled: targets[0].scaled, set: { targets, aggregate, noKillBelow: 0 } };
    const key = makeSetKey(game, weapon, plan.base, target);
    assert.ok(key);
    const alone = targets.map(({ scaled }) => makeScorer(game, weapon, plan.base, { ...common, scaled }));
    const scoreOf = makeScorer(game, weapon, plan.base, target);
    let sharp = 0;
    let orders = 0;
    for (const set of ordersOf(plan, mods)) {
      const keys = key.keys(set, null, 16384);
      for (const [at, order] of set.entries()) {
        const ratios = alone.map((score, i) => ((aggregate === 'max' ? 1 : targets[i].weight) * targets[i].best) / score(order, null));
        checkOrder(order, { key, scoreOf, ratios });
        orders++;
        const first = keys?.[at] ?? Infinity;
        assert.ok(first > 0 && first <= ratios[0], `key ${String(first)}, the first enemy costs ${String(ratios[0])}`);
        if (first > 0.25 * ratios[0]) sharp++;
      }
    }
    assert.ok(orders > 10 && sharp > orders / 2, `${String(sharp)} of ${String(orders)} keys are over a quarter of what the first enemy costs`);
  });

  void test(`a set walk keeps what the walk without pruning keeps: ${weapon}, ${objective}, ${aggregate}`, () => {
    const plan = planOf(weapon, mods, { objective });
    const set = planSet(game, { aggregate, enemies: ENEMIES.map((entry) => ({ ...entry, best: { ranking: entry.best, final: entry.best } })) });
    const walk = { ...plan, set };
    const whole = runShard(game, walk, { limit: 4, prune: false });
    // One block, and blocks that start with a floor.
    for (const block of [undefined, 20]) {
      const pruned = runShard(game, walk, { limit: 4, block });
      assert.deepEqual(pruned.top, whole.top);
      assert.equal(pruned.evaluated, whole.evaluated);
      assert.ok(pruned.givenUp > whole.evaluated / 2, `${String(pruned.givenUp)} of ${String(whole.evaluated)} given up`);
    }
  });
}

void test('a set has a key only where every enemy is scored by its run of kills', () => {
  const plan = planOf('Hek', SHOTGUN);
  const targets = targetsOf(plan);
  const keyOf = (over: Partial<ScorerTarget> = {}, base = plan.base): SetKey | null => makeSetKey(game, 'Hek', base, { scaled: targets[0].scaled, objective: 'ttk', attenuation: undefined, mode: 'steady', kills: 10, set: { targets, aggregate: 'mean', noKillBelow: 0 }, ...over });
  assert.ok(keyOf());
  for (const over of [{ objective: 'dps' }, { objective: 'group' }, { objective: 'mission' }, { kills: 1 }, { mode: 'plain' }, { mode: 'simulate' }, { set: undefined }, { set: { targets, aggregate: 'mean', noKillBelow: 1 } }] as Partial<ScorerTarget>[]) {
    assert.equal(keyOf(over), null, JSON.stringify(Object.keys(over)));
  }
  assert.equal(keyOf({}, { ...plan.base, zoom: 2 }), null);
  assert.equal(keyOf()?.parts([{ name: 'Blaze' }], null, 0), null);
  assert.equal(makeRunBound(game, 'Hek', plan.base, { scaled: targets[0].scaled, objective: 'dps', attenuation: undefined, mode: 'steady', kills: 10, set: { targets, aggregate: 'mean', noKillBelow: 0 } }), null);
});

void test('an enemy without a ceiling counts for nothing, and the key goes by the next one', () => {
  const plan = planOf('Hek', SHOTGUN);
  const [covered] = targetsOf(plan);
  const enemy = Object.keys(game.enemies).find((name) => uncovered(game, { ...plan, base: plan.base }, scaledFor({ ...plan, enemy: name })) === 'damage attenuation');
  assert.ok(enemy);
  const targets = [{ scaled: scaledFor({ ...plan, enemy }), weight: 1, best: 1 }, covered];
  const key = makeSetKey(game, 'Hek', plan.base, { scaled: covered.scaled, objective: 'ttk', attenuation: undefined, mode: 'steady', kills: 10, set: { targets, aggregate: 'mean', noKillBelow: 0 } });
  const order = [{ name: 'Primed Point Blank' }];
  const parts = key?.parts(order, null, 1e-6);
  assert.ok(key && parts);
  assert.equal(parts[0], 0);
  assert.ok(parts[1] > 0);
  assert.equal(key.keys([order], null, 1e6)?.[0], parts[1]);
});

void test('a budget that knows what the enemies left cost at least still refuses only builds below the floor', () => {
  let state = 11;
  const random = (): number => { state = (state * 48_271) % 2_147_483_647; return state / 2_147_483_647; };
  let atOnce = 0;
  for (let round = 0; round < 4000; round++) {
    const aggregate: Aggregate = round % 2 ? 'mean' : 'max';
    const targets = Array.from({ length: 1 + Math.floor(random() * 5) }, () => ({ best: 10 ** (4 * random() - 2), weight: 0.1 + 3 * random() }));
    const values = targets.map(({ best }) => best * (0.05 + 1.1 * random()));
    const ratios = targets.map(({ best, weight }, i) => ((aggregate === 'max' ? 1 : weight) * best) / values[i]);
    const leasts = ratios.map((ratio) => (random() < 0.2 ? 0 : ratio * random() ** 0.2 * (1 - 1e-12)));
    const spent = aggregate === 'max' ? Math.max(...ratios) : ratios.reduce((sum, ratio) => sum + ratio, 0);
    const score = allowedBudget(targets, aggregate, 1) / spent;
    for (const share of [0.5, 0.999, 1, 1.001, 2]) {
      const floor = (score * share) / (1 + 1e-9);
      const budget = new RatioBudget(targets, aggregate, floor, leasts);
      if (budget.lost) atOnce++;
      const enough = targets.map((_, i) => i).sort(() => random() - 0.5).every((i) => {
        const least = budget.least(i);
        if (least === null || least > values[i]) return false;
        budget.spend(i, values[i]);
        return true;
      });
      assert.equal(enough, share <= 1, `${aggregate} of ${String(targets.length)}, floor at ${String(share)} of the score`);
    }
  }
  assert.ok(atOnce > 1000, String(atOnce));
});
