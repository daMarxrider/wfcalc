/**
 * The leaf ceiling for dps (leaf-ceiling-kills.ts): it may only speak for orders that kill. A build that never kills reports the
 * rate it hits at, which can be far above what its time limit allows.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { runShard, slotOrdersOf } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { hitEnemy, type EnemyHit } from '../src/engine/damage.ts';
import { makeLeafCeiling } from '../src/engine/leaf-ceiling.ts';
import type { CaseTarget } from '../src/engine/leaf-ceiling-case.ts';
import { bareBaseKills, killsAtLeast, type LeastOfOrder } from '../src/engine/leaf-ceiling-kills.ts';
import { P, POOLS, typeIndex } from '../src/engine/leaf-ceiling-mirror.ts';
import { perfectRiven, type RivenSpec } from '../src/engine/riven.ts';
import { DAMAGE_TYPES } from '../src/types.ts';
import { game, planOf, scaledFor } from './leaf-ceiling-check.ts';

const RIFLE = ['Serration', 'Heavy Caliber', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Hellfire', 'Stormbringer', 'Infected Clip', 'Cryo Rounds'];
const PISTOL = ['Hornet Strike', 'Barrel Diffusion', 'Lethal Torrent', 'Primed Pistol Gambit', 'Primed Target Cracker', 'Heated Charge', 'Convulsion', 'Pathogen Rounds', 'Deep Freeze'];
const SHOTGUN = ['Point Blank', "Hell's Chamber", 'Blunderbuss', 'Ravage', 'Incendiary Coat', 'Charged Shell', 'Contagious Spread', 'Chilling Grasp', 'Accelerated Blast'];
const rivenWith = (malus: string, value: number): RivenSpec => ({ stats: ['zoom', 'recoil'], malus, values: { zoom: 10, recoil: -10, [malus]: value }, rank: 8 });

const CASES: [string, string, string[], Partial<Build>, string][] = [
  ['plain', 'Soma Prime', RIFLE, {}, 'Bombard'],
  ['less base damage than none', 'Soma Prime', RIFLE, { riven: rivenWith('damage', -170) }, 'Bombard'],
  ['less base damage than none, on shields', 'Hek', SHOTGUN, { riven: rivenWith('damage', -150) }, 'Corpus Tech'],
  ['a crit multiplier under 1', 'Soma Prime', RIFLE, { riven: rivenWith('crit-damage', -90) }, 'Bombard'],
  ['less multishot than none, on a held beam', 'Amprex', RIFLE, { riven: rivenWith('multishot', -130) }, 'Bombard'],
  ['an arcane whose stacks move', 'Lex Prime', PISTOL, { arcanes: ['Secondary Merciless'], riven: rivenWith('damage', -150) }, 'Corpus Tech'],
];

for (const [label, weapon, mods, base, enemy] of CASES) {
  void test(`a dps limit only for orders that kill, and none scores above it: ${label}`, () => {
    const plan = planOf(weapon, mods, { objective: 'dps', enemy, level: 60, base });
    const scaled = scaledFor(plan);
    const pools = scaled.overguard + scaled.shield + scaled.health;
    const ceiling = makeLeafCeiling(game, { ...plan, mustKill: true }, scaled);
    const seen = { limited: 0, alive: 0 };
    const checkHit = (hit: EnemyHit, least: number, order: string): void => {
      if (hit.timeToKill === null) seen.alive++;
      if (least <= 0) return;
      seen.limited++;
      assert.ok(hit.timeToKill !== null, `${order} has a limit and never kills`);
      assert.ok(hit.totalDps <= ((pools * plan.kills) / least) * (1 + 1e-9), `${order}: ${String(hit.totalDps)} dps, at least ${String(least)} s`);
    };
    for (let from = 0; from < mods.length; from++) {
      for (const size of [1, 2, 4, 6]) {
        const orders = slotOrdersOf(game, plan)(Array.from({ length: size }, (_, i) => ({ name: mods[(from + i) % mods.length] })));
        const fewest = ceiling?.(orders, null, 16384);
        for (const [at, order] of orders.entries()) {
          const input: Build = { ...plan.base, weapon, mods: order };
          checkHit(hitEnemy(game, resolveBuild(game, input), scaled, { attenuation: plan.attenuation, steadyStatus: true, kills: plan.kills, input }), fewest?.[at] ?? 0, JSON.stringify(order));
        }
      }
    }
    // The bare weapon with less than no damage never kills: the guard refuses the whole search.
    if (label.startsWith('less')) assert.ok(seen.alive > 0, JSON.stringify(seen));
    else assert.ok(seen.limited > 20, JSON.stringify(seen));
  });

  void test(`a dps search keeps what the walk without pruning keeps: ${label}`, () => {
    const plan = planOf(weapon, mods, { objective: 'dps', enemy, base });
    const pruned = runShard(game, plan, { limit: 5 });
    const whole = runShard(game, plan, { limit: 5, prune: false });
    assert.deepEqual(pruned.top, whole.top);
    assert.equal(pruned.evaluated, whole.evaluated);
  });
}

void test('a build that never kills can report more dps than its time limit allows, so it gets none', () => {
  const plan = planOf('Hystrix', [], { objective: 'dps', enemy: 'Demolyst Machinist', level: 5, kills: 2, base: { riven: rivenWith('damage', -160) } });
  const scaled = scaledFor(plan);
  const order = [{ name: 'Primed Target Cracker' }];
  const input: Build = { ...plan.base, weapon: 'Hystrix', mods: order };
  const hit = hitEnemy(game, resolveBuild(game, input), scaled, { steadyStatus: true, kills: 2, input });
  const secondsOf = (mustKill: boolean): number => makeLeafCeiling(game, { ...plan, mustKill }, scaled)?.([order], null, 16384)?.[0] ?? 0;
  assert.equal(hit.timeToKill, null);
  assert.ok(hit.totalDps > (5 * 2 * (scaled.overguard + scaled.shield + scaled.health)) / secondsOf(false), 'the case no longer shows the danger');
  assert.equal(secondsOf(true), 0);
});

void test('a shield nothing left of the weapon hurts: most dps on health, no kill, no limit', () => {
  // -98.9% Impact rounds the only damage type away, and these shields ignore the Toxin of the mod.
  const riven = perfectRiven(game, game.weapons.Sonicor, { stats: ['multishot', 'crit-chance'], malus: 'impact' }, 0.925);
  const plan = planOf('Sonicor', [], { objective: 'dps', enemy: 'Treasurer', level: 30, kills: 2, base: { riven } });
  const scaled = scaledFor(plan);
  const order = [{ name: 'Pathogen Rounds' }];
  const input: Build = { ...plan.base, weapon: 'Sonicor', mods: order };
  const hit = hitEnemy(game, resolveBuild(game, input), scaled, { steadyStatus: true, kills: 2, input });
  const secondsOf = (mustKill: boolean): number => makeLeafCeiling(game, { ...plan, mustKill }, scaled)?.([order], null, 16384)?.[0] ?? 0;
  assert.equal(hit.timeToKill, null);
  assert.ok(hit.totalDps > (10 * 2 * (scaled.overguard + scaled.shield + scaled.health)) / secondsOf(false), 'the case no longer shows the danger');
  assert.equal(secondsOf(true), 0);
});

/** A target with Overguard, shield and health, hurt by Impact on every layer. */
function madeUp(): { target: CaseTarget; least: LeastOfOrder } {
  const on = (names: string[]): Float64Array => Float64Array.from(DAMAGE_TYPES, (type) => (names.includes(type) ? 1 : 0));
  const amounts = new Float64Array(DAMAGE_TYPES.length);
  amounts[typeIndex('impact')] = 50;
  const target = { baseTotal: 100, location: 1, bypass: true, scaled: { overguard: 10, shield: 10, health: 10 }, resolved: { overguardDamageMultiplier: 1 }, onOverguard: on(['impact']), onShield: on(['impact']), onHealth: on(['impact', 'toxin']) } as unknown as CaseTarget;
  return { target, least: { lows: new Float64Array(POOLS.length), amounts, multishot: 1, critMultiplier: 2, mostCritChance: 3 } };
}

for (const [label, expected, change] of [
  ['nothing', true, () => undefined],
  ['no base damage', false, ({ least }) => { least.lows[P.baseDamage] = -1; }],
  ['no direct damage', false, ({ least }) => { least.lows[P.directDamage] = -1; }],
  ['a negative faction factor', false, ({ least }) => { least.lows[P.faction] = -1.2; }],
  ['ticks that heal', false, ({ least }) => { least.lows[P.statusDamage] = -1.1; }],
  ['ticks of one element that heal', false, ({ least }) => { least.lows[P.toxin] = -1.1; }],
  ['damage at exactly half a step of the rounding', false, ({ least }) => { least.amounts[typeIndex('impact')] = 100 / 64; }],
  ['ticks that do nothing', true, ({ least }) => { least.lows[P.statusDamage] = -1; }],
  ['no multishot', false, ({ least }) => { least.multishot = 0; }],
  ['a rate that is not a number', false, ({ least }) => { least.multishot = NaN; }],
  ['a hit zone without damage', false, ({ target }) => { target.location = 0; }],
  ['a crit multiplier under 1 on certain crits', false, ({ least }) => { least.critMultiplier = 0.5; }],
  ['a crit multiplier under 1 on rare crits', true, ({ least }) => { least.critMultiplier = 0.5; least.mostCritChance = 0.9; }],
  ['damage that rounds away', false, ({ least }) => { least.amounts[typeIndex('impact')] = 1.5; }],
  ['Overguard its type does not hurt', false, ({ target }) => { target.onOverguard.fill(0); }],
  ['no damage to Overguard', false, ({ target }) => { target.resolved.overguardDamageMultiplier = 0; }],
  ['no Overguard to hurt', true, ({ target }) => { target.onOverguard.fill(0); target.scaled.overguard = 0; }],
  ['a shield its type does not hurt', false, ({ target }) => { target.onShield.fill(0); }],
  ['a shield that Toxin passes', true, ({ target, least }) => { target.onShield.fill(0); least.amounts[typeIndex('toxin')] = 5; }],
  ['a shield that stops Toxin', false, ({ target, least }) => { target.onShield.fill(0); least.amounts[typeIndex('toxin')] = 5; target.bypass = false; }],
  ['health its type does not hurt', false, ({ target }) => { target.onHealth.fill(0); }],
] as [string, boolean, (made: ReturnType<typeof madeUp>) => void][]) {
  void test(`the kill test says ${expected ? 'yes' : 'no'} with ${label}`, () => {
    const made = madeUp();
    change(made);
    assert.equal(killsAtLeast(made.target, made.least), expected);
  });
}

void test('the guard: the weapon without mods has to kill by the engine itself', () => {
  const plan = planOf('Soma Prime', []);
  const bare = resolveBuild(game, { weapon: 'Soma Prime', mods: [] });
  assert.ok(bareBaseKills(game, bare, scaledFor(plan), undefined));
  assert.ok(!bareBaseKills(game, { ...bare, fireRate: NaN }, scaledFor(plan), undefined));
});
