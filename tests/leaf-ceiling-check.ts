/** What the tests of the leaf ceiling share: one set of mods, every slot order of it against its real run. */
import assert from 'node:assert/strict';
import { loadSnapshot, modsForWeapon } from '../src/data.ts';
import { planBruteForce, scaleTarget, slotOrdersOf, type BruteForcePlan, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build, type BuildMod, type ResolvedBuild } from '../src/engine/build.ts';
import { cappedBuild, fewestRunSeconds, hitEnemy, pullCeiling } from '../src/engine/damage.ts';
import { pullsBy } from '../src/engine/dot.ts';
import { makeLeafCeiling, orderCeilings, uncovered, type OrderCeiling } from '../src/engine/leaf-ceiling.ts';
import type { PullCeiling } from '../src/engine/run-bound.ts';

export const game = loadSnapshot();

/** A plan over exactly these mods, with no Exilus and no shortlist. */
export function planOf(weapon: string, mods: string[], request: Partial<BruteForceRequest> = {}, snapshot = game): BruteForcePlan {
  const fixed = planBruteForce(snapshot, { weapon, enemy: 'Bombard', level: 150, pool: 8, ...request, maxEvaluations: 1 });
  return { ...fixed, exilus: null, candidates: mods };
}
export const scaledFor = (plan: BruteForcePlan, snapshot = game): ReturnType<typeof scaleTarget> => scaleTarget(snapshot, plan, snapshot.enemies[plan.enemy], plan.level);

const LAYERS = ['health', 'shield'] as const;
/** The numbers of a pull ceiling, each of which has to be at least the build's own. */
const numbersOf = (most: PullCeiling): number[] => [
  most.direct.overguard, most.direct.shield, most.direct.health, most.direct.bypass, most.heatSeconds,
  ...LAYERS.flatMap((layer) => [most.dot[layer], most.heatPerSecond[layer]]),
];

/** The slot orders checked, those with an exact minimum (fewestRunSeconds), and those whose ceiling is over three quarters of it. */
export interface Checked { orders: number; proven: number; tight: number; loose?: boolean }

/** Checks slot orders of one set (every one, when none are given) against their real runs, and number by number against their own pull ceilings (#407). */
export function checkSet(plan: BruteForcePlan, names: string[], checked: Checked, { snapshot = game, given, exilus = null }: { snapshot?: typeof game; given?: BuildMod[][]; exilus?: BuildMod | null } = {}): void {
  const scaled = scaledFor(plan, snapshot);
  const orders = given ?? slotOrdersOf(snapshot, plan)([...plan.fixed, ...names.map((name) => ({ name }))]);
  const ceiling = makeLeafCeiling(snapshot, plan, scaled);
  const numbers = orderCeilings(snapshot, plan, scaled);
  assert.ok(ceiling && numbers, String(uncovered(snapshot, plan, scaled)));
  for (const [at, order] of orders.entries()) {
    const input: Build = { ...plan.base, weapon: plan.weapon, mods: exilus ? [...order, exilus] : order };
    const build = resolveBuild(snapshot, input);
    // Priced twice only for arcanes that build up in the fight: the second run is one of the build at some stacks, which the ceiling holds for.
    assert.ok(!build.timedBuff && !build.ammo.buffs.length && !build.reloadBuffSeconds.length, 'the ceiling may not cover a build whose score is a mean of two');
    const options = { attenuation: plan.attenuation, steadyStatus: true, kills: plan.kills, input };
    const hit = hitEnemy(snapshot, build, scaled, options);
    const run = hit.timeToKill === null ? Infinity : hit.timeToKill * plan.kills;
    const label = `${plan.weapon} vs ${plan.enemy} ${JSON.stringify(input.mods)}`;
    // Asked as the walk asks: with no floor yet, and with the seconds a floor allows, above and below the run.
    for (const limit of [16384, 1.5 * run, run, 0.5 * run].filter((seconds) => Number.isFinite(seconds))) {
      const fewest = ceiling(orders, exilus, limit)?.[at];
      assert.ok(fewest !== undefined && fewest < run, `${label}: "at least ${String(fewest)} s" at limit ${String(limit)}, the run takes ${String(run)} s`);
    }
    checked.orders++;
    checkSharpness(ceiling(orders, exilus, 16384)?.[at] ?? 0, fewestRunSeconds(snapshot, build, scaled, { ...options, limit: 16384 }), checked, label);
    const capped = cappedBuild({ snapshot, build, scaled, options });
    // Under 1x the build's own ceiling is read at 1x, above what the build has.
    if (capped && build.critMultiplier >= 1 && Number.isFinite(run)) checkNumbers(numbers(orders, exilus, 1.5 * run)?.[at], pullCeiling({ snapshot, build, scaled, options }, capped, 1.5 * run).most, { build, run, label });
  }
}

/**
 * The exact minimum is nearly always the larger one, being read from the build itself (0.002 s: 2 x 16384 / 2^24, both roots'
 * rounding). `Checked.loose` turns that off: where Toxin rounds away, the ceiling can prove more, and rightly.
 */
function checkSharpness(fewest: number, exact: number, checked: Checked, label: string): void {
  if (exact <= 0) return;
  if (!checked.loose) assert.ok(fewest <= exact * (1 + 1e-6) + 0.002, `${label}: "at least ${String(fewest)} s", the exact minimum is ${String(exact)} s`);
  checked.proven++;
  if (fewest > 0.75 * exact) checked.tight++;
}

/** Every number of the ceiling is at least the build's own, and its trigger fires at least the build's pulls. */
function checkNumbers(mine: OrderCeiling | undefined, own: PullCeiling, { build, run, label }: { build: ResolvedBuild; run: number; label: string }): void {
  assert.ok(mine);
  assert.ok(pullsBy(mine.firing, run) >= pullsBy({ ...build, startPhase: 0 }, run) * (1 - 1e-9), `${label}: fewer pulls than the build fires`);
  const real = numbersOf(own);
  numbersOf(mine.most).forEach((number, i) => { assert.ok(number >= real[i] * (1 - 1e-9), `${label}: number ${String(i)} is ${String(number)}, the build has ${String(real[i])}`); });
}

/** A seeded generator of numbers in [0, 1) (mulberry32): the same builds on every run. */
export function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** What a search fixes, to be checked with random sets of its weapon's mods. */
export interface Shape { weapon: string; request?: Partial<BruteForceRequest>; /** Mods of every set. */ always: string[]; /** The Exilus mods to draw from. */ exilus?: string[]; /** The least share of ceilings over three quarters of the exact minimum. */ tight?: number }

/** Sets of 2 to 8 mods the ceiling follows: `always`, and others of the weapon, now and then below the top rank. */
export function* drawn({ weapon, always, exilus = [] }: Shape, plan: BruteForcePlan, random: () => number): Generator<{ mods: BuildMod[]; exilus: BuildMod | null }> {
  const ceiling = makeLeafCeiling(game, plan, scaledFor(plan));
  assert.ok(ceiling);
  const pool = modsForWeapon(game, game.weapons[weapon]).filter((mod) => mod.effects.length && !always.includes(mod.name) && !exilus.includes(mod.name) && ceiling([[{ name: mod.name }]], null, 100));
  for (let i = 0; i < 40; i++) {
    const names = new Set(always);
    const size = Math.min(8, always.length + Math.floor(random() * 7));
    while (names.size < size) names.add(pool[Math.floor(random() * pool.length)].name);
    const mods = [...names].map((name) => (random() < 0.2 ? { name, rank: Math.floor(random() * (game.mods[name].maxRank + 1)) } : { name }));
    // Any place in the build: an elemental mod's decides what it pairs with.
    // Not a sort by random numbers: what that draws depends on the Node version.
    for (let i = mods.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [mods[i], mods[j]] = [mods[j], mods[i]];
    }
    yield { mods, exilus: exilus.length ? { name: exilus[Math.floor(random() * exilus.length)] } : null };
  }
}

/** Checks 40 random sets of a shape's mods, each in two slot orders. */
export function checkShape(shape: Shape, seed: number): void {
  const plan = planOf(shape.weapon, [], shape.request);
  const checked: Checked = { orders: 0, proven: 0, tight: 0, loose: true };
  for (const { mods, exilus } of drawn(shape, plan, seeded(seed))) checkSet(plan, [], checked, { given: [mods, mods.toReversed()], exilus });
  assert.ok(checked.orders === 80 && checked.tight >= (shape.tight ?? 0.2) * 80, JSON.stringify(checked));
}
