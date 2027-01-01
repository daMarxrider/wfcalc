/**
 * The limit from one fight of a slot order's run (leaf-ceiling.ts makeFightLimit), against the real runs of random builds: no order
 * is given up whose run fits. Proof: docs/performance_research.md, appendix C, section 22. Whole walks: leaf-fight-limit-walk.test.ts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuild, type Build, type BuildMod } from '../src/engine/build.ts';
import type { BruteForcePlan } from '../src/engine/bruteforce.ts';
import { makeRunBound } from '../src/engine/bruteforce.ts';
import { fightTooLong } from '../src/engine/leaf-ceiling-fights.ts';
import { cappedBuild, hitEnemy, pullCeiling } from '../src/engine/damage.ts';
import { makeFightLimit, orderFights } from '../src/engine/leaf-ceiling.ts';
import { drawn, game, planOf, scaledFor, seeded, type Shape } from './leaf-ceiling-check.ts';
import { defined, weapon as gun } from './builders.ts';

const GRINEER = { enemy: 'Bombard', level: 100, kills: 5 };
const INFESTED = { enemy: 'Charger', level: 90, kills: 3 };
const SHIELDS = { enemy: 'Corpus Tech', level: 60, kills: 4 };
const riven = { stats: ['heat', 'crit-damage'], malus: 'slash', values: { heat: 90, 'crit-damage': 90, slash: 40 }, rank: 8 };

/** Mods with on-kill stacks are the melee weapons' own way to earn them: no melee arcane does. A gun stands in for the arcanes. */
const SHAPES: Record<string, Shape> = {
  'armour, stacks from kills': { weapon: 'Nikana Prime', request: GRINEER, always: ['Galvanized Steel', 'Berserker Fury'] },
  'a run that starts with its stacks': { weapon: 'Orthos Prime', request: { ...GRINEER, base: { stackMode: 'max' } }, always: ['Galvanized Reflex', 'Galvanized Elementalist'] },
  'an on-kill arcane, on a gun that reloads': { weapon: 'Soma Prime', request: { ...GRINEER, base: { arcanes: ['Primary Merciless'] } }, always: ['Vital Sense'] },
  'Heat': { weapon: 'Glaive Prime', request: INFESTED, always: ['Molten Impact', 'Melee Prowess'] },
  'Blast': { weapon: 'Kronen Prime', request: { ...INFESTED, kills: 10 }, always: ['Molten Impact', 'North Wind'] },
  'Electricity on shields': { weapon: 'Gram Prime', request: SHIELDS, always: ['Shocking Touch'] },
  'Toxin past the shields': { weapon: 'Nikana Prime', request: SHIELDS, always: ['Primed Fever Strike'] },
  'Overguard and armour': { weapon: 'Orthos Prime', request: { ...GRINEER, eximus: true }, always: ['Primed Pressure Point'] },
  'Condition Overload': { weapon: 'Dual Ichor', request: GRINEER, always: ['Condition Overload', 'Vicious Frost'] },
  'Eclipse': { weapon: 'Kronen Prime', request: { ...GRINEER, base: { buffs: ['eclipse'] } }, always: ['Condition Overload'] },
  'a Sensate mod': { weapon: 'Glaive Prime', request: GRINEER, always: ['Sensate Strike'] },
  'a Sensate mod that pairs': { weapon: 'Nikana Prime', request: SHIELDS, always: ['Sensate Strike', 'Jagged Edge'] },
  'a riven': { weapon: 'Dual Ichor', request: { ...INFESTED, base: { riven, rivenSlot: 1 } }, always: ['Shocking Touch'] },
};

/** The seconds of a build's real run of kills. */
function runSeconds(plan: BruteForcePlan, mods: BuildMod[]): number {
  const input: Build = { ...plan.base, weapon: plan.weapon, mods };
  const { timeToKill } = hitEnemy(game, resolveBuild(game, input), scaledFor(plan), { attenuation: plan.attenuation, steadyStatus: true, kills: plan.kills, input });
  return timeToKill === null ? Infinity : timeToKill * plan.kills;
}

for (const [at, [label, shape]] of Object.entries(SHAPES).entries()) {
  void test(`no order is given up whose run fits: ${label} (${shape.weapon})`, () => {
    const plan = planOf(shape.weapon, [], shape.request);
    const limit = defined(makeFightLimit(game, plan, scaledFor(plan)));
    let refused = 0;
    for (const { mods } of drawn(shape, plan, seeded(at + 301))) {
      for (const order of [mods, mods.toReversed()]) {
        const run = runSeconds(plan, order);
        assert.ok(Number.isFinite(run));
        for (const share of [1 + 1e-9, 1.0001, 1.02, 1.3, 2]) assert.equal(limit(order, null, share * run), false, `${JSON.stringify(order)} takes ${String(run)} s, given up at ${String(share)} times that`);
        if (limit(order, null, 0.25 * run)) refused++;
      }
    }
    // It does say something, asked at a quarter of the run.
    assert.ok(refused >= 30, `${String(refused)} of 80 orders given up`);
  });
}

/** Builds whose run is close to its limit, for the terms the random ones above do not reach, and `close`: the share of the run it is still given up at. */
for (const [what, weapon, names, close, request] of [
  ['Heat', 'Ignis Wraith', ['Serration'], 0.5, { enemy: 'Corpus Tech', level: 30, kills: 2 }],
  ['Blast', 'Nikana Prime', ['Molten Impact', 'North Wind', 'Primed Fury'], 0.98, { enemy: 'Charger', level: 60, kills: 2 }],
] as const) {
  void test(`a run close to its limit is not given up: ${what} (${weapon})`, () => {
    const plan = planOf(weapon, [], request);
    const mods = names.map((name) => ({ name }));
    const run = runSeconds(plan, mods);
    const limit = defined(makeFightLimit(game, plan, scaledFor(plan)));
    assert.equal(limit(mods, null, 1.0001 * run), false);
    assert.equal(limit(mods, null, close * run), true);
  });
}

// Weak hits: the +1 of a merged tick is then a large part of it.
const WEAK: Record<string, Shape & { close: string[] }> = {
  'Gas and Heat': { weapon: 'Dual Ichor', request: { ...INFESTED, base: { quantize: false } }, always: ['Fever Strike', 'Shocking Touch', 'Molten Impact'], close: ['gas', 'heat', 'electricity', 'toxin'] },
  'Heat': { weapon: 'Glaive Prime', request: GRINEER, always: ['Molten Impact'], close: ['heat', 'slash'] },
  'Blast, Slash on shields': { weapon: 'Nikana Prime', request: SHIELDS, always: ['North Wind', 'Molten Impact', 'Jagged Edge'], close: ['blast', 'slash'] },
  'a gun, Toxin and Electricity': { weapon: 'Furis', request: SHIELDS, always: ['Pathogen Rounds'], close: ['toxin'] },
  'a gun, Gas': { weapon: 'Furis', request: INFESTED, always: ['Pathogen Rounds', 'Heated Charge'], close: ['gas', 'heat'] },
};
for (const [at, [label, { close, ...shape }]] of Object.entries(WEAK).entries()) {
  void test(`one tick of each status is at least the build's own: ${label} (${shape.weapon})`, () => {
    const plan = planOf(shape.weapon, [], shape.request);
    const scaled = scaledFor(plan);
    const fightsOf = defined(orderFights(game, plan, scaled));
    const seen = new Map<string, number>();
    for (const { mods } of drawn(shape, plan, seeded(at + 401))) {
      const input: Build = { ...plan.base, weapon: plan.weapon, mods };
      const build = resolveBuild(game, input);
      const options = { attenuation: plan.attenuation, steadyStatus: true, kills: plan.kills, input };
      const asked = { snapshot: game, build, scaled, options };
      const capped = cappedBuild(asked);
      // Some on-kill mods leave the build without a ceiling of its own.
      if (!capped) continue;
      for (const [seconds, pulls] of [[2, 3], [20, 30]]) {
        const { ticking } = defined(fightsOf(mods, null, 20)).ceilingAt(seconds, pulls);
        for (const own of pullCeiling(asked, capped, seconds, pulls).ticking) {
          const mine = defined(ticking.find(({ type }) => type === own.type), own.type);
          assert.equal(mine.ticks, own.ticks);
          for (const layer of ['health', 'shield'] as const) assert.ok(mine[layer] >= own[layer] * (1 - 1e-9), `${JSON.stringify(mods)}, ${own.type} on ${layer}: ${String(mine[layer])}, the build has ${String(own[layer])}`);
          seen.set(own.type, Math.max(seen.get(own.type) ?? 0, own.health / mine.health));
        }
      }
    }
    // Close to the build's own at best, so that a term left out shows.
    for (const type of close) assert.ok((seen.get(type) ?? 0) > 0.9, `${type}: ${String(seen.get(type))}`);
  });
}

for (const type of ['gas', 'heat'] as const) {
  void test(`the +1 of a merged tick counts: ${type}`, () => {
    // No crits and a tick of a few points: the +1 is too large a part of it to hide behind anything else the ceiling rounds up.
    const weak = gun({ [type]: 10, critChance: 0, critMultiplier: 1, fireRate: 1 }, { name: 'Weak Gun' });
    const world = { ...game, weapons: { ...game.weapons, [weak.name]: weak } };
    const plan = { weapon: weak.name, base: {}, kills: 2, attenuation: null };
    const scaled = scaledFor(planOf('Furis', [], INFESTED));
    const build = resolveBuild(world, { weapon: weak.name, mods: [] });
    const asked = { snapshot: world, build, scaled, options: { attenuation: null, steadyStatus: true, kills: 2, input: { weapon: weak.name, mods: [] } } };
    const tickOf = (ticking: { type: string; health: number }[]): number => defined(ticking.find((status) => status.type === type)).health;
    const own = tickOf(pullCeiling(asked, defined(cappedBuild(asked)), 20, 30).ticking);
    const mine = tickOf(defined(defined(orderFights(world, plan, scaled))([], null, 40)).ceilingAt(20, 30).ticking);
    assert.ok(mine >= own * (1 - 1e-9) && mine < 1.5 * own, `${String(mine)}, the build has ${String(own)}`);
  });
}

void test('there is no answer where the ceiling has none, or without a limit', () => {
  const plan = planOf('Nikana Prime', [], GRINEER);
  const limit = defined(makeFightLimit(game, plan, scaledFor(plan)));
  const mods = [{ name: 'Primed Pressure Point' }];
  assert.equal(limit(mods, null, 0.01), true);
  assert.equal(limit([...mods, { name: 'Necrophagic Vigor' }], null, 0.01), false);
  for (const seconds of [Infinity, 0, -1, NaN]) assert.equal(limit(mods, null, seconds), false);
  assert.equal(makeFightLimit(game, { ...plan, kills: 1 }, scaledFor(plan)), null);
});

void test('Hek: an order the cheap limit lets through is given up before its build is resolved', () => {
  const plan = planOf('Hek', [], { enemy: 'Bombard', level: 150, kills: 10 });
  const order = ['Toxic Barrage', 'Contagious Spread', 'Frigid Blast', 'Blaze', 'Galvanized Savvy', 'Caustic Ruinate', 'Primed Ammo Stock', 'Amalgam Shotgun Barrage'].map((name) => ({ name }));
  const exilus = { name: 'Vigilante Supplies' };
  const { ceiling, fights } = defined(makeRunBound(game, plan.weapon, plan.base, { scaled: scaledFor(plan), objective: 'ttk', attenuation: plan.attenuation, mode: 'steady', kills: plan.kills }));
  const run = runSeconds(plan, [...order, exilus]);
  assert.ok(run > 36 && run < 37, String(run));
  // The best 800 builds of a real search take up to 16.2 s.
  assert.ok(defined(defined(ceiling)([order], exilus, 16.3))[0] < 10);
  assert.equal(defined(fights)(order, exilus, 16.3), true);
  assert.equal(defined(fights)(order, exilus, 1.0001 * run), false);
  // Four shells and a reload: only the fight with the fewest pulls tells.
  assert.equal(fightTooLong(defined(defined(orderFights(game, plan, scaledFor(plan)))(order, exilus, 16.3)), 10, 16.3), false);
});

/** Guns, whose triggers stop: a small magazine, a large one, a beam that spends half a round a tick, and the charges of an Incarnon form. */
for (const [at, [weapon, base]] of ([['Hek', {}], ['Soma Prime', {}], ['Amprex', {}], ['Torid', { incarnon: ['form'] }]] as [string, Partial<Build>][]).entries()) {
  void test(`no order of a gun is given up whose run fits: ${weapon}`, () => {
    // At this level the runs are short enough for the fight with the fewest pulls to be asked about: under 173 s.
    const plan = planOf(weapon, [], { enemy: 'Bombard', level: 20, kills: 10, base });
    const limit = defined(makeFightLimit(game, plan, scaledFor(plan)));
    let orders = 0;
    let refused = 0;
    for (const seed of [501, 601, 701]) {
      for (const { mods } of drawn({ weapon, always: [] }, plan, seeded(seed + at))) {
        for (const order of [mods, mods.toReversed()]) {
          const run = runSeconds(plan, order);
          assert.ok(Number.isFinite(run));
          for (const share of [1.000001, 1.5]) assert.equal(limit(order, null, share * run), false, `${JSON.stringify(order)} takes ${String(run)} s, given up at ${String(share)} times that`);
          orders++;
          if (limit(order, null, 0.5 * run)) refused++;
        }
      }
    }
    assert.ok(orders === 240 && refused >= orders / 3, `${String(refused)} of ${String(orders)} orders given up at half their run`);
  });
}
