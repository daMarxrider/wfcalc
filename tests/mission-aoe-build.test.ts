import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import type { Build } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import type { HitOptions } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { aoeOf } from '../src/engine/room-aoe.ts';
import type { Aoe } from '../src/engine/room-aoe.ts';
import { missionOptions } from '../src/engine/room.ts';
import type { MissionResult, RoomSetup } from '../src/engine/room.ts';
import { close, defined } from './builders.ts';

// #264 (part C of #261): which explosion a build throws into the room, and what the room makes of it. Sources of the numbers: the wiki
// pages of Firestorm (+24% blast radius, "this mod lessens the damage falloff from the epicenter"), Primed Firestorm (+44%), Volatile Quick
// Return (+3 Blast Radius at the top rank) and Primary Compression (x0.2 radius while aiming; its table: Torid's Incarnon form 0%,
// Braton's "Incarnon Form + AoE" 100%). Each test names the change that must turn it red.

const snapshot = loadSnapshot();
const bombard = scaleEnemy(snapshot, defined(findEnemy(snapshot, 'Bombard').item), 30, {});
const compression = { arcanes: [{ name: 'Primary Compression', rank: 5 }], conditions: { aiming: 1 } };

const resolved = (build: Build) => resolveBuild(snapshot, build);
const aoe = (build: Build): Aoe => defined(aoeOf(resolved(build)), `${build.weapon}'s explosion`);
const zarr = (...mods: string[]): Build => ({ weapon: 'Kuva Zarr', mods });
const glaiveThrow = (...mods: string[]): Build => ({ weapon: 'Glaive Prime', mode: 'Throw Bounce Explosion', mods });

void test('Firestorm +24% and Primed Firestorm +44% widen the radius and stretch the falloff with it; Kuva Zarr is 7 m, falloff to 7 m (#264)', () => {
  // Mutations: the multiplier not applied to the falloff (start/end stay 7), Primed Firestorm read as +66% (its value before Update 32), no multiplier at all.
  for (const [mods, scale] of [[['Serration'], 1], [['Serration', 'Firestorm'], 1.24], [['Serration', 'Primed Firestorm'], 1.44]] as const) {
    const build = zarr(...mods);
    close(resolved(build).blastRadiusMultiplier, scale);
    const found = aoe(build);
    close(found.radius, 7 * scale);
    close(found.falloff.end, 7 * scale);
    assert.equal(found.falloff.start, 0);
    assert.equal(found.falloff.reduction, 0.7);
  }
});

void test('Primary Compression shrinks the radius to 20% while aiming, and only while aiming (#264)', () => {
  // Zarr 7 m x 0.2 = 1.4 m; with Primed Firestorm 7 x 1.44 x 0.2 = 2.016 m (the wiki's "Max Damage Bonus w/ Primed Firestorm" column is
  // the base column x 1.44, so the two multiply). Not aiming: the radius is the weapon's.
  // Mutations: the 0.2 left out, added instead of multiplied, applied without the aiming condition.
  close(aoe({ ...zarr('Serration'), ...compression }).radius, 1.4);
  close(aoe({ ...zarr('Serration', 'Primed Firestorm'), ...compression }).radius, 2.016);
  close(aoe({ ...zarr('Serration'), arcanes: compression.arcanes, conditions: { aiming: 0 } }).radius, 7);
});

void test('Volatile Quick Return adds 3 m to the throw explosion\'s 4.8 m: 7.8 m, and the falloff stretches with it (#264, #176)', () => {
  // Wiki (hotfix 29.5.3): "+100% Blast Radius" became "+3 Blast Radius", metres. 3 / 4.8 = 0.625 more of the radius.
  // Mutations: the flat value read as +300% (19.2 m), as a percentage of nothing (4.8 m), or the falloff left at 4.8 m.
  close(aoe(glaiveThrow()).radius, 4.8);
  const widened = aoe(glaiveThrow('Volatile Quick Return'));
  close(widened.radius, 7.8);
  close(widened.falloff.end, 7.8);
  assert.equal(widened.falloff.start, 0);
  assert.equal(widened.falloff.reduction, 0.4);
});

void test('the explosion is the attack fired: a swing has no slam, the throw explosion is all radial, a gun that lists its explosion apart gets explosion / (impact + explosion) (#264)', () => {
  // Skana's and Glaive Prime's swings: no explosion. The throw explosion mode: the whole hit. Acceltra: rocket impact 35, explosion 44 (4 m, -50%);
  // Opticor: charged shot 1000, its AoE 400 (6 m, -60%); Trumna 82 + 50; Zhuge Prime 50 + 40; Staticor's uncharged 44 + 88.
  // Mutations: the slam taken for the swing's (Skana would have an explosion), the centre taken as explosion / direct, a paired radial ignored.
  assert.equal(aoeOf(resolved({ weapon: 'Skana', mods: [] })), null);
  assert.equal(aoeOf(resolved({ weapon: 'Glaive Prime', mods: [] })), null);
  assert.equal(aoe(glaiveThrow()).centre, 1);
  close(aoe({ weapon: 'Acceltra', mods: [] }).centre, 44 / 79);
  assert.equal(aoe({ weapon: 'Acceltra', mods: [] }).radius, 4);
  close(aoe({ weapon: 'Opticor', mods: [] }).centre, 400 / 1400);
  assert.equal(aoe({ weapon: 'Opticor', mods: [] }).radius, 6);
  close(aoe({ weapon: 'Trumna', mods: [] }).centre, 50 / 132);
  close(aoe({ weapon: 'Zhuge Prime', mods: [] }).centre, 40 / 90);
  close(aoe({ weapon: 'Staticor', mods: [] }).centre, 88 / 132);
  // The arsenal block of Kuva Zarr sums its explosion: 673 of 723.
  close(aoe(zarr('Serration')).centre, 673 / 723);
  // Weapons with no radial hit at all.
  for (const weapon of ['Hek', 'Soma Prime', 'Amprex']) assert.equal(aoeOf(resolved({ weapon, mods: [] })), null, weapon);
});

void test('an Incarnon form throws its own explosion: Braton\'s 3 m, half of the hit; Torid\'s form has none (#264)', () => {
  // Braton Prime's form: 70 direct + 70 Heat AoE (3 m, -10%): centre 0.5. Torid's form is a beam with a chain, no explosion in the data.
  // Mutation: the base weapon's explosion applied to the form (Torid's poison cloud, 40 of 140).
  const braton = aoe({ weapon: 'Braton Prime', mods: ['Serration'], incarnon: ['form'] });
  assert.equal(braton.centre, 0.5);
  assert.equal(braton.radius, 3);
  assert.equal(aoeOf(resolved({ weapon: 'Torid', mods: ['Serration'], incarnon: ['form'] })), null);
  close(aoe({ weapon: 'Torid', mods: ['Serration'] }).centre, 40 / 140);
});

void test('Primary Compression gives Torid\'s Incarnon form no damage bonus, and Braton\'s own form the bonus of its own row (#264)', () => {
  // Wiki's table: Torid "Toxin Cloud" 100%, "Incarnon Form + AoE" 0% (Doesn't Work); Braton only "Incarnon Form + AoE" 100%, Adds.
  // Without a row for the form's attack the form takes the bonus of another attack of the weapon (Torid's cloud) on main.
  // Mutations: the compression rows not filtered by form (Torid's form gains 240%, Braton's plain attack gains the form's row).
  const ttk = (build: Build): number | null => hitEnemy(snapshot, resolved(build), bombard).timeToKill;
  const torid = (extra: object): Build => ({ weapon: 'Torid', mods: ['Serration'], incarnon: ['form'], ...extra });
  assert.equal(ttk(torid(compression)), ttk(torid({})));
  const braton = (extra: object, form: boolean): Build => ({ weapon: 'Braton Prime', mods: ['Serration'], ...(form ? { incarnon: ['form'] } : {}), ...extra });
  assert.equal(ttk(braton(compression, false)), ttk(braton({}, false)), 'the plain Braton has no explosion row');
  assert.ok(defined(ttk(braton(compression, true))) < defined(ttk(braton({}, true))), 'the form\'s row gives its bonus');
  close(aoe(braton(compression, true)).radius, 0.6);
});

void test('Primary Compression across the Incarnon families: plain weapons that only had the form\'s row drop to x1, Miter\'s form reads its own row (#264)', () => {
  // Wiki table: Strun, Latron, Gorgon, Burston plain attacks have no explosion row (x1); only "Incarnon Form + AoE" exists. Miter has a
  // "Charged Shot" row (0.2 m, x1.16 at rank 5) for the plain attack and "Incarnon Form + AoE" (3 m, multiplies: x3.4) for the form.
  // On main Strun/Latron plain took x4.2 and Miter's form x1.16. Mutation: rows not filtered by form.
  const shot = (build: Build): number => resolved(build).damage.projectileTotal;
  const ratio = (weapon: string, form: boolean): number => {
    const base: Build = { weapon, mods: [], ...(form ? { incarnon: ['form'] } : {}) };
    return shot({ ...base, ...compression }) / shot(base);
  };
  close(ratio('Strun', false), 1);
  close(ratio('Latron Prime', false), 1);
  close(ratio('Miter', true), 3.4);
  close(ratio('Latron Prime', true), 4.2);
});

void test('an Incarnon form\'s explosion share is the part of the hit that is not direct: Latron Prime 0.737, not its direct share (#264)', () => {
  // Latron Prime's form: incarnonFormDirectShare 0.263, explosion share 1 - 0.263 = 0.737 (Braton's 0.5 cannot tell the two apart).
  // Mutation: centre = incarnonFormDirectShare.
  close(aoe({ weapon: 'Latron Prime', mods: [], incarnon: ['form'] }).centre, 0.736842105263158);
  close(aoe({ weapon: 'Miter', mods: [], incarnon: ['form'] }).centre, 0.5714285714285714);
});

/** The room of a hit, with the setup it ran on. */
function missionOf(build: Build, options: Partial<HitOptions> & { move?: 'on' | 'off'; noAoe?: boolean } = {}): { room: MissionResult; setup: RoomSetup } {
  const { move = 'off', noAoe, ...rest } = options;
  let setup: RoomSetup | undefined;
  const hit = hitEnemy(snapshot, resolved(build), bombard, {
    ...rest, mission: missionOptions({ layouts: 4, move }), missionHook: { setup: (made) => { setup = made; }, noAoe },
  });
  return { room: defined(hit.mission), setup: defined(setup) };
}

void test('a launcher scores higher in the default room than the same build with the radial hit switched off, and kills by explosion (#264)', () => {
  // Kuva Zarr + Firestorm vs Bombard 30 in the default room (50 enemies, 3 s respawn): the explosion kills neighbours (spreadKills > 0).
  // Mutations: the explosion not run (equal scores, 0 spread kills), the hook not switching it off.
  for (const move of ['off', 'on'] as const) {
    const build = zarr('Serration', 'Firestorm');
    const withAoe = missionOf(build, { move });
    const without = missionOf(build, { move, noAoe: true });
    assert.ok(withAoe.room.score > without.room.score, `${move}: ${String(withAoe.room.score)} vs ${String(without.room.score)}`);
    assert.ok(withAoe.room.spreadKills > 0, `${move}: spread kills ${String(withAoe.room.spreadKills)}`);
    assert.equal(without.room.spreadKills, 0);
    assert.equal(withAoe.setup.explosions?.[0].radius, 8.68);
    assert.equal(without.setup.explosions, undefined);
  }
});

void test('a wider blast clears more of the room, and the single-target numbers do not move with the radius (#264)', () => {
  // Firestorm only changes the radius: time to kill and dps are the same, the room gets more kills (Bombard 30: 18.25 against 16.75).
  // Mutations: the multiplier left out of the room (equal kills), the radius feeding the single-target damage.
  const plain = missionOf(zarr('Serration'));
  const firestorm = missionOf(zarr('Serration', 'Firestorm'));
  const plainHit = hitEnemy(snapshot, resolved(zarr('Serration')), bombard);
  const firestormHit = hitEnemy(snapshot, resolved(zarr('Serration', 'Firestorm')), bombard);
  assert.equal(firestormHit.timeToKill, plainHit.timeToKill);
  assert.equal(firestormHit.totalDps, plainHit.totalDps);
  assert.ok(firestorm.room.kills > plain.room.kills, `${String(firestorm.room.kills)} vs ${String(plain.room.kills)}`);
});

void test('weapons with no radial hit: the room is the one without the explosion hook, and the setup has no explosion (#264)', () => {
  // The identity at the edge: `explosions` is absent from the setup (not an empty explosion), so the loop is the one that ran before #264.
  // Mutation: an explosion with a centre of 0 or a radius of 0 in the setup of a weapon with no radial hit.
  for (const build of [{ weapon: 'Hek', mods: ['Serration'] }, { weapon: 'Soma Prime', mods: ['Serration'] }, { weapon: 'Skana', mods: ['Pressure Point'] }, { weapon: 'Torid', mods: ['Serration'], incarnon: ['form'] }] satisfies Build[]) {
    for (const move of ['off', 'on'] as const) {
      const on = missionOf(build, { move });
      const off = missionOf(build, { move, noAoe: true });
      assert.equal(on.setup.explosions, undefined, `${build.weapon} ${move}`);
      // Torid's form has no explosion but chains since #334 (tests/room-chain.test.ts), so only its explosion is absent.
      if (build.weapon !== 'Torid') assert.deepEqual(on.room, off.room, `${build.weapon} ${move}`);
    }
  }
});
