/**
 * The leaf ceiling (leaf-ceiling.ts): the fewest seconds it proves for a slot order are never more than the order's run
 * takes, for real builds and for the shapes that broke earlier versions of its proof.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { makeRunBound, planBruteForce, runShard, scaleTarget, slotOrdersOf, type BruteForcePlan, type BruteForceRequest, type ScorerTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build, type BuildMod, type ResolvedBuild } from '../src/engine/build.ts';
import { cappedBuild, fewestRunSeconds, hitEnemy, pullCeiling } from '../src/engine/damage.ts';
import { pullsBy } from '../src/engine/dot.ts';
import { makeLeafCeiling, orderCeilings, uncovered, type OrderCeiling } from '../src/engine/leaf-ceiling.ts';
import { pricedOnce } from '../src/engine/pruning.ts';
import { perfectRiven, rivenLayout, type RivenSpec } from '../src/engine/riven.ts';
import type { PullCeiling } from '../src/engine/run-bound.ts';

const game = loadSnapshot();

/** A plan over exactly these mods, with no Exilus and no shortlist. */
function planOf(weapon: string, mods: string[], request: Partial<BruteForceRequest> = {}, snapshot = game): BruteForcePlan {
  const fixed = planBruteForce(snapshot, { weapon, enemy: 'Bombard', level: 150, pool: 8, ...request, maxEvaluations: 1 });
  return { ...fixed, exilus: null, candidates: mods };
}
const scaledFor = (plan: BruteForcePlan, snapshot = game): ReturnType<typeof scaleTarget> => scaleTarget(snapshot, plan, snapshot.enemies[plan.enemy], plan.level);

const RIFLE = ['Galvanized Chamber', 'Galvanized Aptitude', 'Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Primed Cryo Rounds', 'Infected Clip', 'Malignant Force', 'Vile Acceleration', 'Hunter Munitions'];
const SHOTGUN = ['Galvanized Hell', 'Galvanized Savvy', 'Primed Point Blank', "Hell's Chamber", 'Primed Ravage', 'Toxic Barrage', 'Frigid Blast', 'Shotgun Barrage', 'Primed Charged Shell', 'Scattering Inferno'];
const MELEE = ['Primed Pressure Point', 'Condition Overload', 'Blood Rush', 'Weeping Wounds', 'Organ Shatter', 'Primed Fury', 'Virulent Scourge', 'Vicious Frost', 'Volcanic Edge', 'Galvanized Steel'];
const WEAPONS: [string, string[]][] = [['Soma Prime', RIFLE], ['Hek', SHOTGUN], ['Tigris Prime', SHOTGUN], ['Nikana Prime', MELEE], ['Dread', RIFLE], ['Ignis Wraith', RIFLE]];
/** An armoured target, shields that bypassing Toxin walks past, and Overguard. */
const TARGETS: Partial<BruteForceRequest>[] = [{ enemy: 'Bombard', level: 150 }, { enemy: 'Elite Crewman', level: 100 }, { enemy: 'Corpus Tech', level: 80, eximus: true }];


/** Every set of `size` of the mods, in list order. */
function setsOf(mods: string[], size: number): string[][] {
  if (size === 0) return [[]];
  return mods.flatMap((name, i) => setsOf(mods.slice(i + 1), size - 1).map((rest) => [name, ...rest]));
}

const LAYERS = ['health', 'shield'] as const;
/** The numbers of a pull ceiling, each of which has to be at least the build's own. */
const numbersOf = (most: PullCeiling): number[] => [
  most.direct.overguard, most.direct.shield, most.direct.health, most.direct.bypass, most.heatSeconds,
  ...LAYERS.flatMap((layer) => [most.dot[layer], most.heatPerSecond[layer]]),
];

/** The slot orders checked, those with an exact minimum (fewestRunSeconds), and those whose ceiling is over three quarters of it. */
interface Checked { orders: number; proven: number; tight: number }

/** Checks slot orders of one set (every one, when none are given) against their real runs, and number by number against their own pull ceilings (#407). */
function checkSet(plan: BruteForcePlan, names: string[], checked: Checked, { snapshot = game, given }: { snapshot?: typeof game; given?: BuildMod[][] } = {}): void {
  const scaled = scaledFor(plan, snapshot);
  const orders = given ?? slotOrdersOf(snapshot, plan)([...plan.fixed, ...names.map((name) => ({ name }))]);
  const ceiling = makeLeafCeiling(snapshot, plan, scaled);
  const numbers = orderCeilings(snapshot, plan, scaled);
  assert.ok(ceiling && numbers, String(uncovered(snapshot, plan, scaled)));
  for (const [at, order] of orders.entries()) {
    const input: Build = { ...plan.base, weapon: plan.weapon, mods: order };
    const build = resolveBuild(snapshot, input);
    assert.ok(pricedOnce(snapshot, input, build), 'the ceiling may only cover builds whose first run is their score');
    const options = { attenuation: plan.attenuation, steadyStatus: true, kills: plan.kills, input };
    const hit = hitEnemy(snapshot, build, scaled, options);
    const run = hit.timeToKill === null ? Infinity : hit.timeToKill * plan.kills;
    const label = `${plan.weapon} vs ${plan.enemy} [${order.map((mod) => mod.name).join(' > ')}]`;
    // Asked as the walk asks: with no floor yet, and with the seconds a floor allows, above and below the run.
    for (const limit of [16384, 1.5 * run, run, 0.5 * run].filter((seconds) => Number.isFinite(seconds))) {
      const fewest = ceiling(orders, null, limit)?.[at];
      assert.ok(fewest !== undefined && fewest < run, `${label}: "at least ${String(fewest)} s" at limit ${String(limit)}, the run takes ${String(run)} s`);
    }
    checked.orders++;
    checkSharpness(ceiling(orders, null, 16384)?.[at] ?? 0, fewestRunSeconds(snapshot, build, scaled, { ...options, limit: 16384 }), checked, label);
    const capped = cappedBuild({ snapshot, build, scaled, options });
    if (capped && Number.isFinite(run)) checkNumbers(numbers(orders, null, 1.5 * run)?.[at], pullCeiling({ snapshot, build, scaled, options }, capped, 1.5 * run).most, { build, run, label });
  }
}

/** The ceiling's numbers are the build's or larger, so it cannot prove more than the exact minimum does (0.002 s: 2 x 16384 / 2^24, both roots' rounding). */
function checkSharpness(fewest: number, exact: number, checked: Checked, label: string): void {
  if (exact <= 0) return;
  assert.ok(fewest <= exact * (1 + 1e-6) + 0.002, `${label}: "at least ${String(fewest)} s", the exact minimum is ${String(exact)} s`);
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

for (const [weapon, mods] of WEAPONS) {
  for (const target of TARGETS) {
    void test(`no slot order runs faster than its ceiling says, and no number of it is below the build's own: ${weapon} vs ${String(target.enemy)}`, () => {
      const plan = planOf(weapon, mods, target);
      const checked: Checked = { orders: 0, proven: 0, tight: 0 };
      const sets = [[], ...setsOf(mods, 2).filter((_, i) => i % 4 === 0), ...setsOf(mods, 5).filter((_, i) => i % 12 === 0), ...setsOf(mods, 8).filter((_, i) => i % 5 === 0)];
      for (const names of sets) checkSet(plan, names, checked);
      // Ceilings of zero seconds would pass too.
      assert.ok(checked.tight > 0.7 * checked.proven && checked.tight > 30, JSON.stringify(checked));
    });
  }
}

/** A riven with its positives at the largest roll and its negative at `roll`, as the riven search fixes it in a run. */
const rivenOf = (weapon: string, stats: string[], malus?: string, roll = 1.1): RivenSpec => perfectRiven(game, game.weapons[weapon], { stats, malus }, roll);

/** Rivens with what no mod has: a negative that slows the kill, crit damage below 1x, two base elements, a faction malus, a slower trigger. */
const RIVEN_TREES: { weapon: string; mods: string[]; riven: RivenSpec; rivenSlot?: number; target: Partial<BruteForceRequest> }[] = [
  { weapon: 'Soma Prime', mods: RIFLE.slice(0, 8), riven: rivenOf('Soma Prime', ['damage', 'multishot', 'heat'], 'status-duration'), target: TARGETS[0] },
  { weapon: 'Hek', mods: SHOTGUN.slice(0, 8), riven: rivenOf('Hek', ['heat', 'cold'], 'crit-damage'), rivenSlot: 0, target: TARGETS[1] },
  { weapon: 'Tigris Prime', mods: SHOTGUN.slice(2, 10), riven: rivenOf('Tigris Prime', ['toxin', 'status-chance', 'slash'], 'faction-grineer', 0.9), rivenSlot: 2, target: TARGETS[0] },
  { weapon: 'Dread', mods: RIFLE.slice(2, 10), riven: { stats: ['crit-chance', 'electricity', 'puncture'], malus: 'fire-rate', roll: 0.97, rank: 5 }, target: TARGETS[2] },
  { weapon: 'Nikana Prime', mods: MELEE.slice(0, 8), riven: rivenOf('Nikana Prime', ['damage', 'crit-damage'], 'fire-rate'), target: TARGETS[1] },
];


for (const { weapon, mods, riven, rivenSlot, target } of RIVEN_TREES) {
  void test(`a riven in the base is a mod of every build, in its own slot: ${weapon}, ${rivenLayout(riven)} ${riven.stats.join(' ')}, ${String(riven.malus)}`, () => {
    const plan = planOf(weapon, mods, { ...target, base: { riven, rivenSlot } });
    const checked: Checked = { orders: 0, proven: 0, tight: 0 };
    for (const names of [...setsOf(mods, 3).filter((_, i) => i % 2 === 0), ...setsOf(mods, 6)]) checkSet(plan, names, checked);
    assert.ok(checked.tight > 0.7 * checked.proven && checked.tight > 30, JSON.stringify(checked));
  });
}

for (const [weapon, mods] of [['Soma Prime', RIFLE], ['Dread', RIFLE], ['Hek', SHOTGUN]] as const) {
  void test(`shots on the head: their crits count double, ${weapon}`, () => {
    const plan = planOf(weapon, [...mods], { base: { headshot: true } });
    const checked: Checked = { orders: 0, proven: 0, tight: 0 };
    for (const names of [...setsOf([...mods], 3).filter((_, i) => i % 4 === 0), ...setsOf([...mods], 7).filter((_, i) => i % 6 === 0)]) checkSet(plan, names, checked);
    assert.ok(checked.tight > 0.7 * checked.proven && checked.tight > 30, JSON.stringify(checked));
  });
}

void test('the ceiling names what it does not cover', () => {
  const plan = planOf('Soma Prime', RIFLE);
  const why = (weapon: string, over: Partial<BruteForcePlan> = {}): string | null => uncovered(game, { ...plan, weapon, ...over }, scaledFor(plan));
  assert.equal(why('Soma Prime'), null);
  assert.equal(why('Soma Prime', { base: { headshot: true } }), null);
  assert.equal(why('Soma Prime', { base: { arcanes: ['Primary Merciless'] } }), 'the base sets arcanes');
  assert.equal(why('Soma Prime', { base: { buffs: ['roar'] } }), 'the base sets buffs');
  assert.equal(why('Soma Prime', { kills: 1 }), 'a single kill');
  assert.equal(why('Artemis Bow'), 'an exalted weapon');
});

void test('only a time score without a required status asks the ceiling', () => {
  const plan = planOf('Soma Prime', RIFLE);
  const asked = (over: Partial<ScorerTarget>): boolean => Boolean(makeRunBound(game, plan.weapon, plan.base, { scaled: scaledFor(plan), objective: 'ttk', attenuation: plan.attenuation, mode: 'steady', kills: plan.kills, ...over })?.ceiling);
  assert.ok(asked({}));
  assert.ok(asked({ objective: 'kpm' }));
  // A dps score needs a build that kills at any stack count, a required status one that has it: the ceiling knows neither.
  assert.ok(!asked({ objective: 'dps' }));
  assert.ok(!asked({ requireStatus: ['viral'] }));
});

/** What the ceiling says of one set in its first slot order; null when it says nothing. */
function secondsOf(plan: BruteForcePlan, mods: BuildMod[], snapshot = game, exilus: BuildMod | null = null): number | null {
  return makeLeafCeiling(snapshot, plan, scaledFor(plan, snapshot))?.([mods], exilus, 16384)?.[0] ?? null;
}

void test('a set with a mod the ceiling does not follow gets no answer, wherever the mod is', () => {
  const plan = planOf('Nikana Prime', MELEE);
  const known = [{ name: 'Primed Pressure Point' }, { name: 'Organ Shatter' }];
  assert.ok((secondsOf(plan, known) ?? 0) > 0);
  // Berserker Fury raises the attack speed on a kill: the trigger's pulls are no longer the build's own.
  assert.equal(secondsOf(plan, [...known, { name: 'Berserker Fury' }]), null);
  assert.equal(secondsOf(plan, known, game, { name: 'Berserker Fury' }), null);
  assert.equal(secondsOf(plan, [...known, { name: 'No Such Mod' }]), null);
});

void test('a riven stat the ceiling does not follow leaves every set without an answer', () => {
  const bare = planOf('Soma Prime', RIFLE);
  const plan = (stats: string[]): BruteForcePlan => ({ ...bare, base: { riven: rivenOf('Soma Prime', stats) } });
  assert.ok((secondsOf(plan(['damage', 'multishot', 'zoom']), [{ name: 'Serration' }]) ?? 0) > 0);
  for (const stat of ['ammo-efficiency', 'weakpoint-damage', 'weakpoint-crit']) assert.equal(secondsOf(plan(['damage', 'multishot', stat]), [{ name: 'Serration' }]), null, stat);
});

void test('an Exilus mod and a lower rank count as they are in the build', () => {
  const plan = planOf('Soma Prime', RIFLE);
  const alone = secondsOf(plan, [{ name: 'Serration' }]) ?? 0;
  assert.ok((secondsOf(plan, [{ name: 'Serration', rank: 0 }]) ?? 0) > 1.5 * alone);
  assert.ok(alone > 1.2 * (secondsOf(plan, [{ name: 'Serration' }], game, { name: 'Split Chamber' }) ?? Infinity));
});

void test('with the rounding off, the ceiling takes the crit multiplier as the build has it (Boltor: 1.8, rounded 1.7973)', () => {
  const mods = ['Serration', 'Point Strike', 'Vital Sense', 'Split Chamber', 'Hunter Munitions'];
  const healthOf = (base: Partial<Build>): number => {
    const plan = planOf('Boltor', mods, { base });
    checkSet(plan, mods, { orders: 0, proven: 0, tight: 0 });
    return orderCeilings(game, plan, scaledFor(plan))?.([mods.map((name) => ({ name }))], null, 100)?.[0].most.direct.health ?? 0;
  };
  // The ceiling rounds no damage type either way (it adds half a step), so the crit multiplier is all that differs.
  assert.ok(healthOf({ quantize: false }) > healthOf({}) * 1.0005, 'the unrounded 1.8 has to count, not the rounded 1.7973');
});

void test('a run that needs another shot after a reload stays above its ceiling (Tonkor, #420)', () => {
  // 32.28 s. Before #420 the kill was timed 2 pulls in when it needed 2.23, and a ceiling that counts the reloads said more.
  const mods = ['Thermite Rounds', 'Magnetic Capacity', 'High Voltage', 'Stormbringer', 'Radiated Reload'];
  checkSet(planOf('Tonkor', mods, { enemy: 'Flossy Sawgaw', level: 187 }), mods, { orders: 0, proven: 0, tight: 0 });
});

/** The snapshot with mods no game data has, for what only a riven could do. */
function withMods(mods: { name: string; like: string; effects: { target: string; value: number; element?: string; raw: string }[] }[]): typeof game {
  const added = Object.fromEntries(mods.map(({ name, like, effects }) => [name, { ...game.mods[like], id: name, name, set: undefined, effects: effects.map((effect) => ({ op: 'add', ...effect })) }]));
  return { ...game, mods: { ...game.mods, ...added } } as typeof game;
}

void test('a mod with two base elements pairs them in its own order', () => {
  const two = withMods([{ name: 'Test Two Elements', like: 'Hellfire', effects: [{ target: 'element', element: 'heat', value: 0.6, raw: '+60% Heat' }, { target: 'element', element: 'cold', value: 0.6, raw: '+60% Cold' }] }]);
  const mods = ['Serration', 'Infected Clip', 'Test Two Elements'];
  const checked: Checked = { orders: 0, proven: 0, tight: 0 };
  const plan = planOf('Soma Prime', mods, { kills: 3 }, two);
  // Toxin + Heat, then Cold; or Heat + Cold, then Toxin.
  const orders = [['Serration', 'Infected Clip', 'Test Two Elements'], ['Serration', 'Test Two Elements', 'Infected Clip']].map((names) => names.map((name) => ({ name })));
  checkSet(plan, mods, checked, { snapshot: two, given: orders });
  assert.equal(checked.proven, 2);
  const [gas, blast] = orderCeilings(two, plan, scaledFor(plan, two))?.(orders, null, 100) ?? [];
  assert.notEqual(gas.most.direct.health, blast.most.direct.health);
});

void test('a set at -100% reload speed gets no answer', () => {
  // dot.ts pullsBy takes a reload time below 0 as 0: such a build reloads faster than any reload time says.
  const slow = withMods([{ name: 'Test Slow Reload', like: 'Tainted Mag', effects: [{ target: 'reloadSpeed', value: -1.2, raw: '-120% Reload Speed' }] }]);
  const plan = planOf('Soma Prime', ['Serration', 'Test Slow Reload'], {}, slow);
  assert.ok((secondsOf(plan, [{ name: 'Serration' }], slow) ?? 0) > 0);
  assert.equal(secondsOf(plan, [{ name: 'Serration' }, { name: 'Test Slow Reload' }], slow), null);
});

void test('statuses that tick at other times each get their best layer: Electricity on the shields, Slash on the health', () => {
  // Shields and armour, two kills, one round a magazine and ticks that do all the work. With one maximum for all ticks this
  // set was "proven" to take 10.27 s; its Electricity breaks the shields before its Slash starts on the health, in 7.03 s.
  const effect = (target: string, value: number, element?: string): { target: string; value: number; element?: string; raw: string } => ({ target, value, element, raw: target });
  const made = withMods([{ name: 'Test Ticks', like: 'Hellfire', effects: [
    effect('element', 0.3, 'electricity'), effect('element', -1, 'impact'), effect('element', -1, 'puncture'), effect('statusChance', 15.7), effect('statusDuration', -0.7),
    effect('statusDamage', 200 * 1.35 ** 13), effect('magazine', -0.99), effect('reloadSpeed', -0.6), effect('critChance', -1),
  ] }]);
  const plan = planOf('Braton', ['Test Ticks'], { enemy: 'Loki Specter', level: 100, kills: 2 }, made);
  const checked: Checked = { orders: 0, proven: 0, tight: 0 };
  checkSet(plan, ['Test Ticks'], checked, { snapshot: made });
  assert.equal(checked.orders, 1);
});

for (const [weapon, mods] of WEAPONS) {
  void test(`best first keeps the same builds with the ceiling as in tree order without it: ${weapon}`, () => {
    for (const objective of ['ttk', 'kpm'] as const) {
      const plan = planOf(weapon, mods, { objective });
      const inTreeOrder = runShard(game, plan, { limit: 10, block: 0 });
      for (const block of [undefined, 16]) {
        const bestFirst = runShard(game, plan, { limit: 10, block });
        assert.deepEqual(bestFirst.top, inTreeOrder.top);
        assert.equal(bestFirst.evaluated, inTreeOrder.evaluated);
      }
    }
  });
}
