import test from 'node:test';
import assert from 'node:assert/strict';
import { missionOptions, ROOM_PLAYER, runLayout } from '../src/engine/room.ts';
import type { FightCurve, KillLog, RoomChain, RoomSetup, Spot } from '../src/engine/room.ts';
import { chainOf } from '../src/engine/room-fight.ts';
import { beamStart } from '../src/engine/simulate.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { close, defined } from './builders.ts';

// #334: Torid's Incarnon beam chains in the room. Fake linear curves (one enemy's worth of damage in 1 s) and hand-placed
// enemies, as in mission-aoe-engine.test.ts: a target with `left` health dies `left` seconds after its fight began.
// Wiki Torid Incarnon Genesis: a 2.3 m damage radius at the impact point; from every enemy hit, a chain of up to 5 hops to
// enemies within 7 m of each other, each hop at 75% of the previous one. Each test names the change that turns it red.

const fake: FightCurve = { phase: 0, timeFor: (x) => x, dealtBy: (s) => s, spreadAt: () => [] };
const at = (x: number, y = 0): Spot => ({ x: ROOM_PLAYER.x + x, y: ROOM_PLAYER.y + y });
const torid: RoomChain = { links: 5, falloff: 0.75, range: 7, sphere: 2.3, edge: 1 };

const run = (spots: Spot[], chain?: RoomChain): KillLog[] => {
  const setup: RoomSetup = {
    options: missionOptions({ count: spots.length, respawn: null, layouts: 1, move: 'off' }),
    curves: [fake], cycle: Infinity, reloadTime: 0, minSeconds: 0.01, falloff: () => 1, reach: Infinity, radii: [], health: 100, spots,
    ...(chain ? { chain } : {}),
  };
  const kills: KillLog[] = [];
  runLayout(setup, 1, kills);
  return kills;
};

void test('a chain hops target -> nearest within 7 m -> the next, each hop at 75% of the last (#334)', () => {
  // A line 5 m apart, outside the 2.3 m sphere: the target (index 0) dies at 1 s; hop 1 (5 m) loses 0.75, hop 2 (10 m) 0.5625.
  // Then index 1 is shot (0.25 left, dies at 1.25 s): its chain's hop 1 is index 2 (0.4375 left -> 0.4375 x 0.25 x 0.75 off).
  // Mutations: no chain (kills at 1, 2, 3), a flat 75% per hop (index 2 would lose 0.75 too), hop 2 not compounding.
  const kills = run([at(5), at(10), at(15)], { ...torid, sphere: 0 });
  assert.deepEqual(kills.map((kill) => kill.index), [0, 1, 2]);
  close(kills[0].at, 1);
  close(kills[1].at, 1.25);
  const third = 1 - 0.5625 - 0.25 * 0.75;
  close(kills[2].at, 1.25 + third);
});

void test('a chain stops at the first gap over 7 m, and the range is metres between links, not from the player (#334)', () => {
  // Index 1 is 7.5 m from the target: no hop. Mutation: the range read from the player or no range check (index 1 loses 0.75).
  const kills = run([at(5), at(12.5)], { ...torid, sphere: 0 });
  close(kills[1].at, 2);
});

void test('a chain picks the nearest enemy in range (#334)', () => {
  // Target at 5 m east; index 1 is 3 m from it, index 2 is 6.5 m from it (south) and 7.16 m from index 1. Hop 1: index 1
  // (nearer), hop 2 from index 1: index 2 is past 7 m, the chain ends. Index 1 (0.25 left) is shot next and dies at 1.25 s;
  // its own chain cannot reach index 2 either, which is then shot with all its health. Mutation: the farthest in range picked
  // first (index 2 would lose 0.75 at once).
  const kills = run([at(5), at(8), at(5, -6.5)], { ...torid, sphere: 0 });
  assert.deepEqual(kills.map((kill) => kill.index), [0, 1, 2]);
  close(kills[1].at, 1.25);
  close(kills[2].at, 2.25);
});

void test('every enemy in the 2.3 m sphere takes the hit and starts its own chain (#334)', () => {
  // Target at 5 m; index 1 is 2 m from it (in the sphere), index 2 is 6 m past index 1 and 8 m from the target.
  // Sphere: index 1 loses 1 x edge 1. It dies with the target (spread kill). Chains: the target's hop 1 is index 1 (dying, still
  // in the room), hop 2 index 2 (6 m from index 1) at 0.5625; index 1's own chain: hop 1 index 2 at 0.75. Index 2: 1 - 0.5625 - 0.75 < 0.
  // Mutations: no sphere (index 1 loses only 0.75, survives), no chain from sphere enemies (index 2 keeps 0.4375).
  const kills = run([at(5), at(7), at(13)], torid);
  assert.equal(kills.length, 3);
  for (const kill of kills) close(kill.at, 1);
  assert.equal(kills.filter((kill) => kill.bySpread).length, 2);
});

void test('an enemy in the sphere but not struck by the beam takes no multishot: 1 / multishot of the hit (#334)', () => {
  // Multishot 4: the sphere enemy 2 m away loses 0.25, and its chain starts at 0.25 (no other enemy here).
  // The target's own chain hops to it too (2 m, at 0.75): 1 - 0.25 - 0.75 = 0, so it dies with the target.
  // Placed 8 m away from everything else, a third enemy shows the 0.25 x 0.75 hop from the sphere enemy is the only one it gets.
  const kills = run([at(5), at(7)], { ...torid, edge: 0.25 });
  close(kills[1].at, 1);
  const lone = run([at(5), at(7.2), at(12.2)], { ...torid, links: 1, edge: 0.25 });
  // links 1: the target's hop goes to index 1 (0.75); index 1's own hop to index 2 (5 m) at 0.25 x 0.75 = 0.1875. Index 1 has 0 left.
  close(lone[1].at, 1);
  close(lone[2].at, 1 + 1 - 0.1875);
});

void test('Torid\'s form gets the chain with the wiki numbers, the sphere scaled by blast radius; its base form gets none (#334)', () => {
  // Mutations: the chain built for the grenade too, Firestorm left off the sphere, multishot ignored at the edge.
  const snapshot = loadSnapshot();
  const form = resolveBuild(snapshot, { weapon: 'Torid', mods: ['Serration', 'Firestorm', 'Split Chamber'], incarnon: ['form'] });
  const chain = chainOf(form);
  assert.ok(chain);
  assert.equal(chain.links, 5);
  assert.equal(chain.falloff, 0.75);
  assert.equal(chain.range, 7);
  close(chain.sphere, 2.3 * form.blastRadiusMultiplier);
  assert.ok(form.blastRadiusMultiplier > 1);
  close(chain.edge, 1 / form.multishot);
  assert.equal(chainOf(resolveBuild(snapshot, { weapon: 'Torid', mods: ['Serration'] })), null);
});

void test('Incarnon beams ramp like beams, and Incarnon projectiles of a beam weapon do not (wiki Continuous Weapon, #334)', () => {
  // The wiki attack Trigger of the form: Torid's and Boar's forms are Held beams (start at 20%), Atomos's form fires
  // Semi-Auto projectiles, so it has no ramp; the base Atomos is a beam. Mutation: the weapon's trigger read for the form.
  const snapshot = loadSnapshot();
  const ramp = (weapon: string, incarnon: boolean): number | null => beamStart(resolveBuild(snapshot, { weapon, mods: [], ...(incarnon ? { incarnon: ['form'] } : {}) }));
  assert.equal(ramp('Torid', true), 0.2);
  assert.equal(ramp('Torid', false), null);
  assert.equal(ramp('Boar Prime', true), 0.2);
  assert.equal(ramp('Atomos', true), null);
  assert.equal(ramp('Atomos', false), 0.2);
  assert.equal(ramp('Onos', true), null);
  // Furis's form is a beam with no ramp (wfsim's in-game floor; the wiki gives none): it starts at full damage.
  assert.equal(ramp('Furis', true), 1);
  assert.equal(ramp('Mk1-Furis', true), 1);
});

// #380: beams that chain in their normal attack. A star (Kuva Nukor, Tenet Cycron) reaches every link from the main target at
// `falloff` of it; the others hop to hop like Torid's form.

void test('a star chain takes each link from the main target, each at its share of the main beam (#380)', () => {
  // Kuva Nukor-like: 2 links within 9 m at 50%. Index 1 is 6 m east of the target, index 2 is 6 m past index 1 (12 m from the
  // target): out of a star's reach, though a hop from index 1 would get it. Index 3 is 6 m north of the target. The target dies
  // at 1 s; indexes 1 and 3 lose 0.5 each (not 0.5 then 0.25), index 2 nothing.
  // Mutations: star links hopping (index 2 would lose 0.25 and index 3 nothing), the share compounding (index 3 would lose 0.25).
  const star: RoomChain = { links: 2, falloff: 0.5, range: 9, sphere: 0, edge: 1, star: true };
  const kills = run([at(5), at(11), at(17), at(5, 6)], star);
  // Index 3 (7.8 m from the player) is shot next: 0.5 left, dead at 1.5 s; its star reaches index 1 (8.49 m) at 0.5 x 0.5.
  // Index 1 then has 0.25 left (dead at 1.75 s), and its star gives index 2 (6 m) 0.25 x 0.5: 0.875 left, dead at 2.625 s.
  assert.deepEqual(kills.map((kill) => kill.index), [0, 3, 1, 2]);
  close(kills[1].at, 1.5);
  close(kills[2].at, 1.75);
  close(kills[3].at, 2.625);
});

void test('the normal attack of a chaining beam gets the wiki chain; a mode or an Incarnon form without one gets none (#380)', () => {
  // Mutations: the weapon's chain kept for its Incarnon form (Atomos's grenades), Basmu's chain in its Auto mode, star dropped.
  const snapshot = loadSnapshot();
  const of = (weapon: string, extra: object = {}): RoomChain | null => chainOf(resolveBuild(snapshot, { weapon, mods: [], ...extra }));
  assert.deepEqual(of('Amprex'), { links: 3, falloff: 0.5, range: 10, sphere: 0, edge: 1 });
  assert.equal(of('Atomos')?.falloff, 0.75);
  assert.equal(of('Atomos', { incarnon: ['form'] }), null);
  assert.equal(of('Kuva Nukor')?.star, true);
  assert.equal(of('Tenet Cycron')?.falloff, 0.6);
  assert.equal(of('Basmu'), null);
  assert.equal(of('Basmu', { mode: 'Held' })?.links, 5);
  assert.equal(of('Boar Prime', { incarnon: ['form'] })?.links, 2);
  assert.equal(of('Boar Prime'), null);
  assert.equal(of('Synapse'), null);
});

void test('the group objective counts the chain: Kuva Nukor 1 + 0.5 + 0.5, Tenet Cycron 1 + 0.6 + 0.6, Amprex hops at 50% per link (#380)', () => {
  // Five targets in the group, more than any chain reaches. Amprex's Electricity also spreads (its factor adds that on top), so
  // its chain shows in the warning. Mutations: a star compounding (Nukor 1.75), the 75% Torid falloff printed for every chain.
  const snapshot = loadSnapshot();
  const enemy = scaleEnemy(snapshot, defined(findEnemy(snapshot, 'Crewman').item), 50, {});
  const hit = (weapon: string) => hitEnemy(snapshot, resolveBuild(snapshot, { weapon, mods: [] }), enemy, { targets: 5 });
  close(hit('Kuva Nukor').multiTargetFactor, 2);
  close(hit('Tenet Cycron').multiTargetFactor, 2.2);
  assert.ok(hit('Amprex').warnings.includes('Chain: 3 extra target(s) at 50% per link, same profile assumed'));
});
