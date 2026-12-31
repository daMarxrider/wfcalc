import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import type { Build } from '../src/engine/build.ts';
import { GROUP_SIZE, hitEnemy } from '../src/engine/damage.ts';
import type { HitOptions } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import type { ScaledEnemy } from '../src/engine/enemy.ts';
import { gasRadius, rangeOf, SPREADS } from '../src/engine/room-fight.ts';
import { missionOptions } from '../src/engine/room.ts';
import type { FightCurve, MissionResult } from '../src/engine/room.ts';
import { simulateKill } from '../src/engine/simulate.ts';
import { close, defined, wholeRounds } from './builders.ts';

// #262 (part A of #261): the room's fights from real builds. Mutations that must turn each test red are named in its comment.

/** Amprex with whole rounds per tick: at half rounds (#464) it kills so fast that respawns limit many of these rooms, which then prove nothing. */
const snapshot = wholeRounds(loadSnapshot(), 'Amprex');
const exilus = { name: 'Vigilante Supplies', rank: 5 };
const enemyAt = (name: string, level: number): ScaledEnemy => scaleEnemy(snapshot, defined(findEnemy(snapshot, name).item), level, {});
/** The enemy with every pool `x` times as big: a target that needs `x` enemies' worth of damage. */
const biggerBy = (enemy: ScaledEnemy, x: number): ScaledEnemy => ({ ...enemy, health: enemy.health * x, shield: enemy.shield * x, overguard: enemy.overguard * x });

const hekPlain: Build = { weapon: 'Hek', mods: ['Contagious Spread', 'Primed Chilling Grasp', 'Chilling Reload', 'Blaze', 'Primed Point Blank', 'Scattered Justice', 'Semi-Shotgun Cannonade', "Hell's Chamber", exilus] };
const hekBlast: Build = { weapon: 'Hek', mods: ['Toxic Barrage', 'Shell Shock', 'Primed Chilling Grasp', 'Blaze', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', "Hell's Chamber", exilus] };
const hekChain: Build = { weapon: 'Hek', mods: ['Toxic Barrage', 'Chilling Reload', 'Primed Charged Shell', 'Shell Shock', 'Hunter Track', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', exilus] };
const hekGas: Build = { weapon: 'Hek', mods: ['Toxic Barrage', 'Blaze', 'Primed Chilling Grasp', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', "Hell's Chamber", 'Primed Point Blank', exilus] };
const bratonBlast: Build = { weapon: 'Braton Prime', mods: ['Hellfire', 'Cryo Rounds', 'Rifle Aptitude', 'Split Chamber', 'Continuous Misery'] };
const amprex: Build = { weapon: 'Amprex', mods: ['Stormbringer', 'High Voltage', 'Speed Trigger', 'Vile Acceleration', exilus] };
const soma: Build = { weapon: 'Soma Prime', mods: ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Hellfire'] };

const steady = (build: Build, kills = 1): HitOptions => ({ steadyStatus: true, kills, input: build });
const simulated = (build: Build, kills = 1): HitOptions => ({ simulate: true, kills, input: build });
const roomOf = (build: Build, enemy: ScaledEnemy, options: HitOptions, room = missionOptions({ move: 'off' })): MissionResult => defined(hitEnemy(snapshot, resolveBuild(snapshot, build), enemy, { ...options, mission: room }).mission, 'room');

/** The curves the room of a hit was priced from. */
function curvesOf(build: Build, enemy: ScaledEnemy, options: HitOptions): FightCurve[] {
  let curves: FightCurve[] = [];
  hitEnemy(snapshot, resolveBuild(snapshot, build), enemy, { ...options, mission: missionOptions({ layouts: 1, move: 'off' }), missionHook: { curves: (made) => { curves = made; } } });
  return curves;
}

const bombard = enemyAt('Bombard', 100);

void test('the steady curve reads a pre-damaged target off a real fight on less health; the linear rule is far off (#262)', () => {
  // Hek plain vs Bombard 100: 25% and 50% of the pools take 0.66 s and 1.05 s, the full fight 1.5 s. The linear rule says 0.38 s and 0.75 s (43% and 28% off).
  // Measured curve/real: 0.971, 0.994 (Hek), 0.989, 0.996 (Soma Prime). Mutations: timeFor(x) = x x full time, or a trace that skips the steps.
  for (const build of [hekPlain, soma]) {
    const curve = curvesOf(build, bombard, steady(build))[0];
    const full = defined(hitEnemy(snapshot, resolveBuild(snapshot, build), bombard, steady(build)).timeToKill);
    for (const share of [0.25, 0.5]) {
      const real = defined(hitEnemy(snapshot, resolveBuild(snapshot, build), biggerBy(bombard, share), steady(build)).timeToKill);
      const ratio = defined(curve.timeFor(share)) / real;
      assert.ok(Math.abs(ratio - 1) < 0.04, `${build.weapon} at ${String(share)}: curve ${ratio.toFixed(3)} of the real fight`);
      if (build === hekPlain) assert.ok(Math.abs((share * full) / real - 1) > 0.2, `the linear rule must be more than 20% off here, was ${((share * full) / real).toFixed(3)} of the real fight`);
    }
  }
});

void test('the simulated curve reads a pre-damaged target off a real simulation on less health (#262)', () => {
  // Measured curve/real: 0.995, 0.989 (Hek), 1.000, 1.000 (Soma Prime). Mutation: a trace that records every 100th step, or the pools left of the wrong layer.
  for (const build of [hekPlain, soma]) {
    const curve = curvesOf(build, bombard, simulated(build))[0];
    const full = defined(hitEnemy(snapshot, resolveBuild(snapshot, build), bombard, steady(build)).timeToKill);
    for (const share of [0.25, 0.5]) {
      const real = defined(simulateKill(snapshot, resolveBuild(snapshot, build), biggerBy(bombard, share), { factionMultiplier: 1, debuffs: {}, estimate: full * share }).timeToKill);
      const ratio = defined(curve.timeFor(share)) / real;
      assert.ok(Math.abs(ratio - 1) < 0.02, `${build.weapon} at ${String(share)}: curve ${ratio.toFixed(3)} of the real simulation`);
    }
  }
});

void test('bigger pools stand for falloff: Hek at 0.2 damage kills in the time the curve needs for 5 enemies\' worth (#262)', () => {
  // Hek's range falloff leaves 20% damage from 20 m, so the room runs the fights against 5x pools (xMax). Hek plain vs Bombard 100 and Corpus Tech 100:
  // curve/real 1.014 and 1.005 steady, 1.014 and 1.005 simulated. (The knots in between are tested in room-gaps.test.ts.)
  // Mutation: xMax = 1 (no second run: timeFor(5) is null), or pools scaled by the wrong factor.
  const damaged = (build: Build, factor: number) => {
    const resolved = resolveBuild(snapshot, build);
    return { ...resolved, damage: { perProjectile: Object.fromEntries(Object.entries(resolved.damage.perProjectile).map(([type, value]) => [type, value * factor])), projectileTotal: resolved.damage.projectileTotal * factor } };
  };
  for (const target of [bombard, enemyAt('Corpus Tech', 100)]) {
    const steadyCurve = curvesOf(hekPlain, target, steady(hekPlain))[0];
    const real = defined(hitEnemy(snapshot, damaged(hekPlain, 0.2), target, steady(hekPlain)).timeToKill);
    assert.ok(Math.abs(defined(steadyCurve.timeFor(5)) / real - 1) < 0.03, `steady ${target.enemy.name}`);
    const simCurve = curvesOf(hekPlain, target, simulated(hekPlain))[0];
    const realSim = defined(simulateKill(snapshot, damaged(hekPlain, 0.2), target, { factionMultiplier: 1, debuffs: {}, estimate: real }).timeToKill);
    assert.ok(Math.abs(defined(simCurve.timeFor(5)) / realSim - 1) < 0.03, `simulated ${target.enemy.name}`);
  }
  // A weapon without range falloff needs no bigger pools: its curve stops at one enemy.
  assert.equal(curvesOf(soma, bombard, steady(soma))[0].timeFor(2), null);
});

void test('range falloff is the fired non-AoE mode\'s: Hek 10-20 m, Zarr none, an AoE mode\'s falloff is the explosion\'s (#262)', () => {
  // Mutation: reading the first mode with a falloff whatever its trigger (Zarr's explosion would cut the damage at the player's range), or no falloff at all.
  const hek = rangeOf(resolveBuild(snapshot, hekPlain));
  [10, 15, 20, 50].forEach((distance, i) => { close(hek.falloff(distance), [1, 0.6, 0.2, 0.2][i], 1e-12); });
  close(hek.xMax, 5);
  assert.equal(hek.reach, Infinity);
  const zarr = rangeOf(resolveBuild(snapshot, { weapon: 'Kuva Zarr', mods: [] }));
  assert.equal(zarr.falloff(60), 1);
  assert.equal(zarr.xMax, 1);
  const explosion = rangeOf(resolveBuild(snapshot, { weapon: 'Kuva Zarr', mods: [], mode: 'Cannon Mode Explosion' }));
  assert.equal(explosion.falloff(60), 1);
  const barrage = rangeOf(resolveBuild(snapshot, { weapon: 'Kuva Zarr', mods: [], mode: 'Barrage Mode' }));
  close(barrage.falloff(40), 0.02);
  // The enemy's farthest spot is 70.7 m from the player: no bigger target than that is asked for.
  close(barrage.xMax, 1 / barrage.falloff(Math.hypot(50, 50)), 1e-9);
});

/** The Electricity, Gas and Blast a curve says a kill at `seconds` spread. */
const spreadSum = (curve: FightCurve, seconds: number): number => curve.spreadAt(seconds).slice(0, 3).reduce((sum, value) => sum + value, 0);

void test('spreadAt at the end of a fight is the spread the fight itself reports, steady and simulated (#262)', () => {
  // Steady: the group clear of a one-kill fight is T x the sum over 5 enemies of (1 - e c) for a spread of c healths, from the fight's own spread.
  // Simulated: the fight's own spreadDamage. Mutation: spreadAt returning the end value at every time (the half-time assertion), or a Blast burst left out.
  const crewman = enemyAt('Corpus Tech', 100);
  const cases: [string, Build][] = [['Braton Prime Blast', bratonBlast], ['Amprex chain', amprex], ['Hek Blast', hekBlast], ['Hek chain', hekChain], ['Hek gas', hekGas]];
  for (const [name, build] of cases) {
    const resolved = resolveBuild(snapshot, build);
    const hit = hitEnemy(snapshot, resolved, crewman, { ...steady(build), targets: GROUP_SIZE });
    const [seconds, group] = [defined(hit.timeToKill), defined(hit.groupTimeToKill)];
    const curve = curvesOf(build, crewman, steady(build))[0];
    const share = spreadSum(curve, seconds) / crewman.health;
    assert.ok(share > 0.001, `${name}: ${share.toFixed(4)} healths spread`);
    // The group clear prices 5 enemies, each kill leaving the next `share` less health: work = sum of (1 - e x share), at least 0.
    const work = Array.from({ length: GROUP_SIZE }, (_, e) => Math.max(0, 1 - e * share)).reduce((a, b) => a + b, 0);
    close(group, seconds * work, 1e-6);
    const sim = hitEnemy(snapshot, resolved, crewman, simulated(build));
    const simCurve = curvesOf(build, crewman, simulated(build))[0];
    close(spreadSum(simCurve, defined(sim.timeToKill)), defined(sim.simulation).spreadDamage, 1e-6);
  }
  const chain = curvesOf(amprex, crewman, steady(amprex))[0];
  const end = defined(hitEnemy(snapshot, resolveBuild(snapshot, amprex), crewman, steady(amprex)).timeToKill);
  assert.ok(spreadSum(chain, end / 2) < 0.9 * spreadSum(chain, end), 'a chain that has run half the fight has spread less');
  assert.ok(spreadSum(chain, end / 2) > 0.1 * spreadSum(chain, end), 'and more than nothing');
});

void test('gas clouds grow 0.3 m per stack from 3 m, up to 10 stacks (#262)', () => {
  // Mutation: a fixed 3 m, or no cap (5.7 m is the cap, the wiki says "up to 6 meters").
  close(gasRadius(0), 3);
  close(gasRadius(1 / 6), 3);
  close(gasRadius(0.5), 3 + 0.3 * 2);
  close(gasRadius(5), 5.7);
  close(gasRadius(100), 5.7);
  assert.deepEqual(SPREADS.map((spread) => spread.source), ['electricity', 'gas', 'blast', 'exodia', 'zone', 'overspheres', 'irradiate']);
  assert.deepEqual(SPREADS.map((spread) => spread.radius), [3, 3, 5, 6, 9, 30, 7]);
});

void test('asking for the room changes no other number of the hit, and the simulation trace changes none of the simulation (#262)', () => {
  // Mutation: any hook that touches the fight (the trace gate on the group's spread, the room's own fights sharing the hit's options).
  const crewman = enemyAt('Crewman', 80);
  const strip = (hit: object): object => Object.fromEntries(Object.entries(hit).filter(([key]) => key !== 'mission'));
  for (const build of [hekPlain, hekBlast, amprex, bratonBlast]) {
    const resolved = resolveBuild(snapshot, build);
    const optionSets: HitOptions[] = [{}, { targets: GROUP_SIZE }, steady(build, 10), { ...steady(build, 10), targets: GROUP_SIZE }, simulated(build, 3), { ...simulated(build, 3), targets: GROUP_SIZE }];
    for (const options of optionSets) {
      const without = hitEnemy(snapshot, resolved, crewman, options);
      const withRoom = hitEnemy(snapshot, resolved, crewman, { ...options, mission: missionOptions({ move: 'off' }) });
      assert.ok(withRoom.mission, `${build.weapon}: a room`);
      assert.deepEqual(strip(withRoom), without, `${build.weapon} ${JSON.stringify(Object.keys(options))}`);
      assert.equal('mission' in without, false);
    }
  }
  const resolved = resolveBuild(snapshot, hekBlast);
  const run = { factionMultiplier: 1, debuffs: {}, estimate: 4 };
  const plain = simulateKill(snapshot, resolved, bombard, run);
  const traced = simulateKill(snapshot, resolved, bombard, { ...run, trace: true });
  const { trace, ...rest } = traced;
  assert.deepEqual(rest, plain);
  assert.equal('trace' in plain, false);
  const points = defined(trace);
  assert.ok(points.length > 20 && points.length < 300, `${String(points.length)} points`);
  assert.equal(points[0].t, 0);
  assert.equal(points[points.length - 1].left, 0);
  assert.ok(points.every((point, i) => i === 0 || (point.t >= points[i - 1].t && point.left <= points[i - 1].left + 1e-9)));
});

// Simulated/steady room score, measured over builds x enemies x (count 100, 300) x (respawn 0, none / 2 s): the min-max per build is in docs/formulas.md's
// Room section. Each build's band is its measured minimum and maximum, 0.02 wider. Cases where respawns limit the kills (idle > 0) tie by
// construction and prove nothing: the test asserts there are none.
const bands: [string, Build, [number, number]][] = [
  ['Hek plain', hekPlain, [0.96, 1.03]],
  ['Hek Blast', hekBlast, [0.91, 1.07]],
  ['Hek chain', hekChain, [0.88, 1.07]],
  ['Hek gas', hekGas, [0.97, 1.05]],
  ['Braton Prime Blast', bratonBlast, [0.88, 1.03]],
  ['Amprex', amprex, [0.89, 1.06]],
];
const targets: [string, number][] = [['Bombard', 150], ['Corpus Tech', 100], ['Crewman', 150], ['Crewman', 80]];
const settings: [number, number | null][] = [[100, 0], [100, null], [300, 0], [300, 2]];

void test('the simulated room score is within a measured band of the steady one, and the bands contain 1.0 (#262)', { timeout: 300000 }, () => {
  // Mutation: a steady curve with the Blast burst left out, the plain-hit curve in place of the steady one, or respawns/layouts differing between the paths.
  const misses: string[] = [];
  for (const [name, build, [low, high]] of bands) {
    assert.ok(low < 1 && high > 1, `${name}'s band must contain 1.0`);
    for (const [enemyName, level] of targets) {
      const enemy = enemyAt(enemyName, level);
      for (const [count, respawn] of settings) {
        // The even spread these bands were measured in; packs have their own test below.
        const room = missionOptions({ count, respawn, move: 'off', pack: 1 });
        const fast = roomOf(build, enemy, steady(build, 10), room);
        const slow = roomOf(build, enemy, simulated(build, 10), room);
        assert.equal(fast.idle, 0, `${name} vs ${enemyName} ${String(level)}: respawns limit the kills, the ratio proves nothing`);
        const ratio = slow.score / fast.score;
        if (!(ratio >= low && ratio <= high)) misses.push(`${name} vs ${enemyName} ${String(level)} (${String(count)}, ${String(respawn)}): ${ratio.toFixed(3)} outside ${String(low)}-${String(high)}`);
      }
    }
  }
  assert.deepEqual(misses, []);
});

// The same builds, enemies and rooms in packs of 6 within 6 m (#378), measured 2026-12-21; each band is the measured minimum and maximum, 0.02 wider.
// The packs kill faster, so a few cases are limited by respawns (idle > 0): those prove nothing and are left out, but most must remain.
const packBands: Record<string, [number, number]> = {
  'Hek plain': [0.97, 1.03], 'Hek Blast': [0.93, 1.02], 'Hek chain': [0.94, 1.1], 'Hek gas': [0.96, 1.05], 'Braton Prime Blast': [0.88, 1.02], Amprex: [0.97, 1.07],
};

void test('in packs the simulated room score stays within a measured band of the steady one (#378)', { timeout: 300000 }, () => {
  // Mutation: packs in one path only (the steady room spread evenly, the simulated one in packs).
  const misses: string[] = [];
  let compared = 0;
  for (const [name, build] of bands) {
    const [low, high] = packBands[name];
    for (const [enemyName, level] of targets) {
      const enemy = enemyAt(enemyName, level);
      for (const [count, respawn] of settings) {
        const room = missionOptions({ count, respawn, move: 'off' });
        const fast = roomOf(build, enemy, steady(build, 10), room);
        if (fast.idle > 0) continue;
        compared++;
        const ratio = roomOf(build, enemy, simulated(build, 10), room).score / fast.score;
        if (!(ratio >= low && ratio <= high)) misses.push(`${name} vs ${enemyName} ${String(level)} (${String(count)}, ${String(respawn)}): ${ratio.toFixed(3)} outside ${String(low)}-${String(high)}`);
      }
    }
  }
  assert.deepEqual(misses, []);
  assert.ok(compared >= 90, `${String(compared)} of 96 cases compared`);
});

void test('the steady estimate orders Hek plain and Hek Blast as the simulation does, and neither always wins (#262)', () => {
  // Against Crewman 40 a kill takes under one shot, so the Blast build's spread kills decide (142.9 against 130 at count 100); against Bombard 150
  // and Crewman 150 the plain build kills faster. Mutation: a room without spread (Blast never wins), or one that always favours spread.
  const winners = new Set<string>();
  for (const [enemyName, level] of [['Crewman', 40], ['Crewman', 150], ['Bombard', 150]] as const) {
    const enemy = enemyAt(enemyName, level);
    for (const count of [100, 300]) {
      const room = missionOptions({ count, move: 'off' });
      const sign = (path: (build: Build) => HitOptions): number => Math.sign(roomOf(hekBlast, enemy, path(hekBlast), room).score - roomOf(hekPlain, enemy, path(hekPlain), room).score);
      const [fast, slow] = [sign((build) => steady(build, 10)), sign((build) => simulated(build, 10))];
      assert.equal(fast, slow, `${enemyName} ${String(level)}, ${String(count)} enemies`);
      winners.add(fast > 0 ? 'blast' : 'plain');
    }
  }
  assert.deepEqual([...winners].sort((a, b) => a.localeCompare(b)), ['blast', 'plain']);
});

void test('spread is worth something only where enemies stand within its radius (#262)', () => {
  // Hek Blast vs Crewman 40 (one shell kills a Crewman, a Blast burst kills its neighbours): the room scores higher with the spread and has spread kills;
  // with every radius 0 it has none. Mutation: spread applied to every live enemy whatever the distance (the radii-0 room would then still gain).
  const crewman = enemyAt('Crewman', 40);
  const resolved = resolveBuild(snapshot, hekBlast);
  const price = (radii?: number[]): MissionResult => defined(hitEnemy(snapshot, resolved, crewman, { ...steady(hekBlast, 10), mission: missionOptions({ count: 100, respawn: 0, move: 'off' }), missionHook: { radii } }).mission);
  const spreading = price();
  const standing = price(SPREADS.map(() => 0));
  assert.ok(spreading.spreadKills > 1, `${String(spreading.spreadKills)} spread kills`);
  assert.equal(standing.spreadKills, 0);
  assert.ok(spreading.score > standing.score * 1.05, `${spreading.score.toFixed(1)} against ${standing.score.toFixed(1)}`);
});

void test('a plain hit prices a room too, and a melee mode without a reach says it is not modelled (#262, #265: the swing has one now, the slam none)', () => {
  // Mutation: no room from the plain hit, or the warning dropped (reach data comes in a later part).
  const crewman = enemyAt('Crewman', 80);
  const plain = hitEnemy(snapshot, resolveBuild(snapshot, hekPlain), crewman, { mission: missionOptions({ layouts: 2, move: 'off' }) });
  assert.ok(defined(plain.mission).score > 0);
  assert.equal(plain.mission?.layouts, 2);
  const skana = hitEnemy(snapshot, resolveBuild(snapshot, { weapon: 'Skana', mods: [], mode: 'Slam Attack' }), crewman, { mission: missionOptions({ layouts: 1, move: 'off' }) });
  assert.ok(skana.warnings.some((warning) => warning.startsWith('reach is not modelled for Skana')), skana.warnings.join(' | '));
  assert.equal(plain.warnings.some((warning) => warning.startsWith('reach is not modelled')), false);
});
