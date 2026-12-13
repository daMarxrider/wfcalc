import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import type { Build } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import type { HitOptions } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import type { ScaledEnemy } from '../src/engine/enemy.ts';
import { gasRadius, SPREADS } from '../src/engine/room-fight.ts';
import { missionOptions } from '../src/engine/room.ts';
import type { FightCurve, MissionResult, RoomSetup } from '../src/engine/room.ts';
import { simulateKill } from '../src/engine/simulate.ts';
import { close, defined } from './builders.ts';

// #262 review: the mission's curves at every falloff, and the pieces of the room no other test reached. Each test names its mutation.

const snapshot = loadSnapshot();
const exilus = { name: 'Vigilante Supplies', rank: 5 };
const enemyAt = (name: string, level: number, options: { steelPath?: boolean; eximus?: boolean } = {}): ScaledEnemy => scaleEnemy(snapshot, defined(findEnemy(snapshot, name).item), level, options);

const hekPlain: Build = { weapon: 'Hek', mods: ['Contagious Spread', 'Primed Chilling Grasp', 'Chilling Reload', 'Blaze', 'Primed Point Blank', 'Scattered Justice', 'Semi-Shotgun Cannonade', "Hell's Chamber", exilus] };
const hekChain: Build = { weapon: 'Hek', mods: ['Toxic Barrage', 'Chilling Reload', 'Primed Charged Shell', 'Shell Shock', 'Hunter Track', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', exilus] };
const hekGas: Build = { weapon: 'Hek', mods: ['Toxic Barrage', 'Blaze', 'Primed Chilling Grasp', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', "Hell's Chamber", 'Primed Point Blank', exilus] };
const hekBlast: Build = { weapon: 'Hek', mods: ['Toxic Barrage', 'Shell Shock', 'Primed Chilling Grasp', 'Blaze', 'Scattered Justice', 'Semi-Shotgun Cannonade', 'Shotgun Elementalist', "Hell's Chamber", exilus] };
const felarx: Build = { weapon: 'Felarx', mods: ['Primed Point Blank', 'Blaze'] };
const bratonBlast: Build = { weapon: 'Braton Prime', mods: ['Hellfire', 'Cryo Rounds', 'Rifle Aptitude', 'Split Chamber', 'Continuous Misery'] };
const bratonGas: Build = { weapon: 'Braton Prime', mods: ['Infected Clip', 'Hellfire', 'Serration', 'Split Chamber', 'Rifle Aptitude'] };

const steady = (build: Build, kills = 1): HitOptions => ({ steadyStatus: true, kills, input: build });
const simulated = (build: Build, kills = 1): HitOptions => ({ simulate: true, kills, input: build });

/** The curves and the setup the mission of a hit was priced from, and the hit. */
function priced(build: Build, enemy: ScaledEnemy, options: HitOptions, count = 100): { curves: FightCurve[]; setup: RoomSetup; mission: MissionResult } {
  let curves: FightCurve[] = [];
  let setup = null as RoomSetup | null;
  const hit = hitEnemy(snapshot, resolveBuild(snapshot, build), enemy, { ...options, mission: missionOptions({ count, layouts: 1 }), missionHook: { curves: (made) => { curves = made; }, setup: (made) => { setup = made; } } });
  return { curves, setup: defined(setup), mission: defined(hit.mission) };
}

/** The build at `factor` of its damage, statuses included: what range falloff does to everything the weapon deals. */
function weakened(build: Build, factor: number) {
  const resolved = resolveBuild(snapshot, build);
  const scale = (damage: Record<string, number | undefined>): Record<string, number> => Object.fromEntries(Object.entries(damage).map(([type, value]) => [type, (value ?? 0) * factor]));
  return { ...resolved, dotSeed: resolved.dotSeed * factor, damage: { perProjectile: scale(resolved.damage.perProjectile), projectileTotal: resolved.damage.projectileTotal * factor } };
}

// Before (the one run against pools scaled by xMax, #262 first version), curve.timeFor(1) over the real fight, steady:
// Hek plain vs Corpus Tech 100 1.36, vs Crewman 80 1.30, vs Corpus Tech 150 Steel Path 2.74, vs Heavy Gunner 150 Eximus 1.49;
// Hek chain vs Corpus Tech 150 SP 2.05; Hek gas vs Heavy Gunner 150 Eximus 0.54; Felarx vs Bombard 100 0.68.
const falloffCases: [string, Build, string, number, { steelPath?: boolean; eximus?: boolean }][] = [
  ['Hek plain', hekPlain, 'Corpus Tech', 100, {}],
  ['Hek plain', hekPlain, 'Crewman', 80, {}],
  ['Hek plain', hekPlain, 'Corpus Tech', 150, { steelPath: true }],
  ['Hek plain', hekPlain, 'Heavy Gunner', 150, { eximus: true }],
  ['Hek chain', hekChain, 'Corpus Tech', 150, { steelPath: true }],
  ['Hek gas', hekGas, 'Heavy Gunner', 150, { eximus: true }],
  ['Felarx', felarx, 'Bombard', 100, {}],
  ['Felarx', felarx, 'Corpus Tech', 100, {}],
];

void test('a target at falloff f is priced by a fight against pools scaled by 1 / f: shielded and Overguard enemies, steady (#262 review)', () => {
  // After: x = 1 is the unscaled fight itself (1.000 in every case); x = 2 within 3.7% (Felarx vs Crewman 80 0.963 is the worst), x = 5 within 1% for Hek.
  // Mutation: one run against the biggest pools for every target (the first version: x = 1 was 0.54-2.74 of the real fight), or knots that skip the unscaled run.
  for (const [name, build, enemyName, level, flags] of falloffCases) {
    const enemy = enemyAt(enemyName, level, flags);
    const { curves } = priced(build, enemy, steady(build));
    const label = `${name} vs ${enemyName} ${String(level)}`;
    for (const [x, tolerance] of [[1, 1e-3], [2, 0.05]] as const) {
      const real = defined(hitEnemy(snapshot, weakened(build, 1 / x), enemy, steady(build)).timeToKill);
      close(defined(curves[0].timeFor(x)) / real, 1, tolerance);
      assert.ok(real > 0, label);
    }
  }
  // Hek's biggest scale is a knot of its own: 5 enemies' worth is the real fight at 0.2 damage.
  const corpus = enemyAt('Corpus Tech', 100);
  close(defined(priced(hekPlain, corpus, steady(hekPlain)).curves[0].timeFor(5)) / defined(hitEnemy(snapshot, weakened(hekPlain, 0.2), corpus, steady(hekPlain)).timeToKill), 1, 0.01);
});

void test('a target at falloff f is priced by a fight against pools scaled by 1 / f, simulated (#262 review)', () => {
  // Mutation: as above, for the simulated curves (the simulation's knots run to 60 s).
  for (const [name, build, enemyName, level, flags] of falloffCases.filter((entry) => entry[0] !== 'Hek gas' && entry[0] !== 'Felarx')) {
    const enemy = enemyAt(enemyName, level, flags);
    const { curves } = priced(build, enemy, simulated(build));
    for (const [x, tolerance] of [[1, 1e-3], [2, 0.1]] as const) {
      const estimate = defined(hitEnemy(snapshot, weakened(build, 1 / x), enemy, steady(build)).timeToKill);
      const real = defined(simulateKill(snapshot, weakened(build, 1 / x), enemy, { factionMultiplier: 1, debuffs: {}, estimate }).timeToKill, name);
      close(defined(curves[0].timeFor(x)) / real, 1, tolerance);
    }
  }
});

void test('the mission is priced from extras: Exodia Force, a residual zone and overspheres spread, in time, and the wiring reaches the room (#262 review)', () => {
  // Mutations: extrasOf returning undefined; the knot interpolation replaced by the end value; `shared` not set for the overspheres.
  const corpus = enemyAt('Corpus Tech', 100);
  const exodia: Build = { weapon: 'Balla / Kroostra / Vargeet Jai II', mods: ['Pressure Point', 'Shocking Touch'], arcanes: [{ name: 'Exodia Force', rank: 3 }] };
  const zone: Build = { weapon: 'Catchmoon / Gibber / Bashrack', mods: [], arcanes: ['Residual Malodor'] };
  const orbs: Build = { weapon: 'Corecracker', mods: [] };
  const cases: [string, Build, number][] = [['Exodia Force', exodia, 3], ['residual zone', zone, 4], ['overspheres', orbs, 5]];
  for (const [name, build, index] of cases) {
    const { curves } = priced(build, corpus, steady(build, 3));
    const end = defined(hitEnemy(snapshot, resolveBuild(snapshot, build), corpus, steady(build, 3)).timeToKill);
    const [half, full] = [curves[0].spreadAt(end / 2)[index], curves[0].spreadAt(end)[index]];
    assert.ok(full > 0, `${name}: spreads something`);
    // The zone is 20% x its dps x min(12 s, the kill), the beams a flat amount per kill: only Exodia Force grows with every second.
    if (index === 4) assert.ok(curves[0].spreadAt(1)[4] < 0.5 * full, `${name}: a kill after 1 s leaves less of a zone`);
    if (index === 3) assert.ok(half > 0 && half < full, `${name}: half way through the fight it has spread less (${String(half)} of ${String(full)})`);
  }
  // Exodia Force deals its share per second: a straight line, so half the time is half the damage.
  const { curves } = priced(exodia, corpus, steady(exodia, 3));
  const end = defined(hitEnemy(snapshot, resolveBuild(snapshot, exodia), corpus, steady(exodia, 3)).timeToKill);
  close(curves[0].spreadAt(end / 2)[3] / curves[0].spreadAt(end)[3], 0.5, 0.02);
  // The overspheres' beams are shared by the neighbours in reach; every other source is dealt to each.
  assert.deepEqual(priced(orbs, corpus, steady(orbs, 3)).setup.shared, SPREADS.map((spread) => spread.source === 'overspheres'));
});

void test('the setup carries the build: gas radius from its procs, reload time, shot interval, range reach (#262 review)', () => {
  // Mutations: gasRadius(0); reloadTime 0; minSeconds from another rate; the mode's range ignored (reach stays unlimited).
  const corpus = enemyAt('Corpus Tech', 100);
  const hek = resolveBuild(snapshot, hekGas);
  const hit = hitEnemy(snapshot, hek, corpus, steady(hekGas, 10));
  const gasProcs = defined(hit.dot.find((entry) => entry.type === 'gas')).procsPerSecond;
  const { setup } = priced(hekGas, corpus, steady(hekGas, 10));
  assert.ok(gasProcs > 0.3, `${String(gasProcs)} gas procs a second`);
  close(setup.radii[1], gasRadius(gasProcs));
  assert.ok(setup.radii[1] > 3.5);
  assert.equal(setup.reloadTime, hek.reloadTime);
  close(setup.minSeconds, 1 / hek.fireRate);
  assert.equal(setup.reach, Infinity);
  // A mode with a range (the weapon data has none until a later part): the room does not shoot past it.
  const mode = { ...defined(hek.mode ?? hek.weapon.modes[0]), range: 27 };
  const ranged = { ...hek, mode };
  let seen: RoomSetup | null = null;
  const result = defined(hitEnemy(snapshot, ranged, corpus, { ...steady(hekGas, 10), mission: missionOptions({ count: 100, respawn: null, layouts: 1 }), missionHook: { setup: (made) => { seen = made; } } }).mission);
  assert.equal(defined(seen as RoomSetup | null).reach, 27);
  assert.ok(result.outOfReach > 50, `${String(result.outOfReach)} enemies out of a 27 m reach`);
  assert.equal(result.cleared, false);
});

void test('the Blast burst of a kill is priced at the stretch the kill falls in, not the last one (#262 review)', () => {
  // Hek Blast vs Bombard 150: the armour is stripped over the fight and the pending stacks are few, so the burst of a kill at 30% of the fight is 0.21 of the one at its end (the last stretch's burst for both: 0.50).
  // Mutation: blastBy always using the last stretch's burst.
  const bombard = enemyAt('Bombard', 150);
  const steadyCurve = priced(hekBlast, bombard, steady(hekBlast)).curves[0];
  const end = defined(hitEnemy(snapshot, resolveBuild(snapshot, hekBlast), bombard, steady(hekBlast)).timeToKill);
  const early = steadyCurve.spreadAt(0.3 * end)[2];
  const late = steadyCurve.spreadAt(end)[2];
  // Measured 0.214 (the strip of the armour and Viral over the fight); the mutant gives 0.502.
  close(early / late, 0.214, 0.05);
});

void test('the simulated trace carries Gas as well as Electricity (#262 review)', () => {
  // Mutation: the trace's gas field left at 0.
  const corpus = enemyAt('Corpus Tech', 100);
  const fast = priced(bratonGas, corpus, steady(bratonGas)).curves[0];
  const slow = priced(bratonGas, corpus, simulated(bratonGas)).curves[0];
  const end = defined(hitEnemy(snapshot, resolveBuild(snapshot, bratonGas), corpus, steady(bratonGas)).timeToKill);
  assert.ok(fast.spreadAt(end)[1] > 0);
  close(slow.spreadAt(end)[1] / fast.spreadAt(end)[1], 1, 0.2);
});

void test('a plain hit spreads: its mission has spread kills, and fewer without the spread (#262 review)', () => {
  // Mutation: the plain curve's spread returning zeros.
  const crewman = enemyAt('Crewman', 40);
  const resolved = resolveBuild(snapshot, hekBlast);
  const run = (radii?: number[]): MissionResult => defined(hitEnemy(snapshot, resolved, crewman, { mission: missionOptions({}), missionHook: { radii } }).mission);
  const spreading = run();
  assert.ok(spreading.spreadKills > 1, `${String(spreading.spreadKills)} spread kills`);
  assert.ok(spreading.score > run(SPREADS.map(() => 0)).score);
});

void test('builds with build-up arcanes, reload buffs and timed buffs still get their mission, and nothing else changes (#262 review)', () => {
  // Mutations: builtUpHit returning the probe hit without the mission (in each of its three exits); blendedHit dropping it.
  const bombard = enemyAt('Bombard', 100);
  const strip = (hit: object): object => Object.fromEntries(Object.entries(hit).filter(([key]) => key !== 'mission'));
  const builds: Build[] = [
    { weapon: 'Soma Prime', mods: ['Serration'], arcanes: ['Primary Plated Round'], stackMode: 'max' },
    { weapon: 'Soma Prime', mods: ['Serration'], arcanes: ['Primary Merciless'], stackMode: 'max' },
    { weapon: 'Soma Prime', mods: ['Serration', 'Point Strike'], arcanes: ['Primary Dexterity'] },
    { weapon: 'Athodai', mods: [], stackMode: 'max', hit: 'head' },
  ];
  for (const build of builds) {
    const resolved = resolveBuild(snapshot, build);
    const options = steady(build, 5);
    const without = hitEnemy(snapshot, resolved, bombard, options);
    const withMission = hitEnemy(snapshot, resolved, bombard, { ...options, mission: missionOptions({ layouts: 2 }) });
    assert.ok(defined(withMission.mission).layouts === 2, `${build.weapon} ${JSON.stringify(build.arcanes)}`);
    assert.deepEqual(strip(withMission), without);
  }
  // A timed buff blends the buffed and the plain mission by its uptime.
  const athodai = resolveBuild(snapshot, builds[3]);
  const on = defined(hitEnemy(snapshot, { ...athodai, timedBuff: undefined }, bombard, { ...steady(builds[3], 5), mission: missionOptions({ layouts: 1 }) }).mission);
  const off = defined(hitEnemy(snapshot, defined(defined(athodai.timedBuff).off), bombard, { ...steady(builds[3], 5), mission: missionOptions({ layouts: 1 }) }).mission);
  const blended = defined(hitEnemy(snapshot, athodai, bombard, { ...steady(builds[3], 5), mission: missionOptions({ layouts: 1 }) }).mission);
  // Measured 0.464 plain, 0.545 blended, 1.597 buffed: the blend is the buffed mission's score only by its uptime (mutation: the buffed mission alone).
  assert.ok(blended.score > off.score * 1.05 && blended.score < on.score * 0.7, `${String(off.score)} < ${String(blended.score)} < ${String(on.score)}`);
  assert.ok(blended.killsPerMinute > off.killsPerMinute && blended.killsPerMinute < on.killsPerMinute * 0.7);
});

void test('a simulated mission under boss attenuation is priced from the plain hit and says so (#262 review)', () => {
  // Mutation: the warning dropped.
  const hit = hitEnemy(snapshot, resolveBuild(snapshot, hekBlast), enemyAt('Bombard', 100), { simulate: true, attenuation: 'archon', mission: missionOptions({ layouts: 1 }) });
  assert.ok(hit.mission);
  assert.ok(hit.warnings.some((warning) => warning.includes('attenuation')), hit.warnings.join(' | '));
});
