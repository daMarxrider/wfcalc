import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { explosionsOf as attacksOf } from '../src/engine/attacks.ts';
import { resolveBuild, resolveExplosion } from '../src/engine/build.ts';
import type { Build } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import type { ScaledEnemy } from '../src/engine/enemy.ts';
import type { Blow, Explosion } from '../src/engine/room-aoe.ts';
import { missionOptions, ROOM_PLAYER, runLayout } from '../src/engine/room.ts';
import type { FightCurve, KillLog, MissionResult, RoomSetup } from '../src/engine/room.ts';
import { close, defined } from './builders.ts';

// #411, part A: a neighbour takes the explosion's own hit (its damage types, crit and status, no headshot bonus), once per trigger pull.
// The numbers are the weapons' wiki stats worked out by hand. The Charger has no armour and no shields.

const snapshot = loadSnapshot();
const enemyAt = (name: string, level: number): ScaledEnemy => scaleEnemy(snapshot, defined(findEnemy(snapshot, name).item), level);
const charger = enemyAt('Charger', 30);
/** What a Charger takes of one point of a damage type. */
const takes = (type: string): number => 1 + ((snapshot.modifiers[type] as Record<string, number | undefined>)[charger.enemy.healthClass] ?? 0) / 100;

function roomOf(build: Build, { enemy = charger, simulate = false }: { enemy?: ScaledEnemy; simulate?: boolean } = {}): { mission: MissionResult; setup: RoomSetup } {
  let setup: RoomSetup | undefined;
  const hit = hitEnemy(snapshot, resolveBuild(snapshot, build), enemy, {
    steadyStatus: !simulate, simulate, kills: 10, input: build, mission: missionOptions({ layouts: 4 }), missionHook: { setup: (made) => { setup = made; } },
  });
  return { mission: defined(hit.mission), setup: defined(setup) };
}
const explosionsOf = (build: Build, simulate = false): Explosion[] => defined(roomOf(build, { simulate }).setup.explosions);
/** The first trigger pull's blow of the build's only explosion, `hit` in damage. */
function firstBlow(build: Build, simulate = false): Blow {
  const [explosion, second] = explosionsOf(build, simulate) as [Explosion, Explosion | undefined];
  assert.equal(second, undefined, `${build.weapon} has one explosion`);
  const blow = explosion.blowAt(0);
  return { ...blow, hit: blow.hit * charger.health };
}

void test('Kuva Bramma: a neighbour takes 839 Blast at 35% x 2.1, none of the arrow\'s 187 Impact (#411)', () => {
  // The 60% bonus element is turned off by asking for 0. Average crit 1 + 0.35 x 1.1 = 1.385. A Blast proc (21%) costs its holder 30% of the 839.
  // Mutations: the merged hit (1,026 damage), the explosion's status left out, the proc seeded by the merged hit.
  const { hit, strike, dot, arcs, clouds } = firstBlow({ weapon: 'Kuva Bramma', mods: [], elementBonus: { type: 'heat', value: 0 } });
  close(hit, 839 * 1.385 * takes('blast'), 2e-3);
  close(strike, 0.21 * 0.3 * 839 * 1.385 * takes('blast'), 2e-3);
  assert.deepEqual([dot, arcs, clouds], [0, 0, 0]);
});

void test('Stahlta\'s alt-fire: 1,200 Radiation at 40% x 3; its 600 physical damage and its Slash procs stay on the target (#411)', () => {
  // Average crit 1 + 0.4 x 2 = 1.8. Radiation deals no damage over time. Mutation: the projectile's 300 Slash bleeding on the neighbours.
  const blow = firstBlow({ weapon: 'Stahlta', mode: 'Alt-Fire', mods: [] });
  close(blow.hit, 1200 * 1.8 * takes('radiation'), 2e-3);
  assert.deepEqual([blow.strike, blow.dot, blow.arcs, blow.clouds, blow.burst], [0, 0, 0, 0, 0]);
});

void test('Afentis Prime: 250 Heat + 800 Blast, a guaranteed Heat proc and 10% status, not the spear\'s 30% (#411)', () => {
  // Damage types round to 1/32 of the 1,050 (32.8): 262.5 Heat + 787.5 Blast, a quarter and three quarters.
  // Average crit 1 + 0.26 x 1.6 = 1.416. Heat procs a pull: 1 forced + 0.1 x 1/4; six ticks of half the 1,050, and the ticks' own +1 (under 0.1%).
  // Blast procs: 0.1 x 3/4 at 30%. Mutations: the spear's status chance (Blast x3), its forced Impact proc instead of the explosion's Heat.
  const { hit, strike, dot } = firstBlow({ weapon: 'Afentis Prime', mode: 'Semi', mods: [] });
  const crit = 1.416;
  close(hit, (262.5 * takes('heat') + 787.5 * takes('blast')) * crit, 2e-3);
  close(dot, (1 + 0.1 * 0.25) * 6 * 0.5 * 1050 * crit * takes('heat'), 5e-3);
  close(strike, 0.1 * 0.75 * 0.3 * 1050 * crit * takes('blast'), 2e-3);
});

void test('Latron Prime\'s Incarnon form: 70 Puncture + 70 Heat at 44% x 3.4; an evolution\'s +6 base damage counts on the explosion and ignores its falloff (#411)', () => {
  // Average crit 1 + 0.44 x 2.4 = 2.056 (its own first Puncture procs add under 1%). Flat: 6 of 146.
  // Mutations: the form's 50 Impact in the hit, the flat damage left out, its share scaled by the falloff.
  const form: Build = { weapon: 'Latron Prime', mods: [], incarnon: ['form'] };
  const perPoint = (0.5 * takes('puncture') + 0.5 * takes('heat')) * 2.056;
  close(firstBlow(form).hit, 140 * perPoint, 1e-2);
  assert.equal(explosionsOf(form)[0].flatShare, 0);
  const evolved: Build = { ...form, incarnon: ['form', 'EVO2:Riddled Target'] };
  close(firstBlow(evolved).hit, 146 * perPoint, 1e-2);
  close(explosionsOf(evolved)[0].flatShare, 6 / 146, 1e-6);
});

void test('an explosion forces its own procs only, not the attack\'s as well (#411)', () => {
  // Mutation: the attack's forced procs on the explosion (Impact and Heat for Afentis Prime, Electricity twice for Grimoire).
  const forced = (build: Build): string[][] => {
    const resolved = resolveBuild(snapshot, build);
    return attacksOf(resolved).map((attack) => resolveExplosion(snapshot, resolved, attack).forcedProcs.map(({ type }) => type));
  };
  assert.deepEqual(forced({ weapon: 'Afentis Prime', mode: 'Semi', mods: [] }), [['heat']]);
  assert.deepEqual(forced({ weapon: 'Grimoire', mode: 'Active Attack', mods: [] }), [['electricity']]);
});

void test('the explosion\'s Electricity arcs and its Gas makes clouds, for half the damage a tick (#411)', () => {
  // Kuva Bramma with Stormbringer (+90%): 839 Blast + 755.1 Electricity; 0.21 x 0.9/1.9 procs a pull, six ticks of half the base, raised by the +90% again.
  // Mutation: arcs or clouds left out.
  const bramma: Build = { weapon: 'Kuva Bramma', mods: [], elementBonus: { type: 'heat', value: 0 } };
  const arcing = firstBlow({ ...bramma, mods: ['Stormbringer'] });
  close(arcing.arcs, 0.21 * (0.9 / 1.9) * 6 * 0.5 * 839 * 1.385 * 1.9 * takes('electricity'), 3e-2);
  assert.deepEqual([arcing.dot, arcing.clouds], [0, 0]);
  const gas = firstBlow({ ...bramma, mods: ['Infected Clip', 'Hellfire'] });
  assert.ok(gas.clouds > 0);
  assert.deepEqual([gas.dot, gas.arcs], [0, 0]);
});

void test('statuses of the explosion do not land through Overguard (#411)', () => {
  // Overguard far above what one pull deals: the blow hurts, but brings no status. Mutation: the statuses paid in full.
  const build: Build = { weapon: 'Afentis Prime', mode: 'Semi', mods: [] };
  const guarded = defined(roomOf(build, { enemy: { ...charger, overguard: 1e7 } }).setup.explosions)[0].blowAt(0);
  assert.ok(guarded.hit > 0);
  assert.ok(guarded.dot < 0.01 * firstBlow(build).dot, String(guarded.dot));
});

void test('neither a headshot nor Condition Overload raises the explosion, and Serration does (#411)', () => {
  // Wiki: "The explosion has a 1x headshot multiplier"; bonuses "that only affect direct hit and not AoE such as Condition Overload".
  const build: Build = { weapon: 'Stahlta', mode: 'Alt-Fire', mods: [] };
  const plain = firstBlow(build).hit;
  close(firstBlow({ ...build, hit: 'head' }).hit, plain);
  const aptitude: Build = { ...build, mods: ['Galvanized Aptitude'], stackMode: 'max' };
  const direct = resolveBuild(snapshot, { ...aptitude, conditions: { statusTypes: 5 } }).damage.projectileTotal;
  assert.ok(direct > resolveBuild(snapshot, build).damage.projectileTotal, 'the bonus is on for the whole shot');
  close(firstBlow({ ...aptitude, conditions: { statusTypes: 5 } }).hit, plain);
  close(firstBlow({ ...build, mods: ['Serration'] }).hit, 2.65 * plain, 2e-3);
});

void test('the estimate and the simulation play the same explosion (#411)', () => {
  const build: Build = { weapon: 'Afentis Prime', mode: 'Semi', mods: ['Serration', 'Malignant Force', 'Rime Rounds'] };
  assert.deepEqual(firstBlow(build, true), firstBlow(build));
});

void test('several explosions are hits of their own: Proboscis Cernos has two, each with its radius (#411)', () => {
  // Appendages 9 m and the shot's explosion 7 m. Mutation: one explosion with both damages at the biggest one's radius.
  assert.deepEqual(explosionsOf({ weapon: 'Proboscis Cernos', mode: 'Charged Shot', mods: [] }).map(({ radius }) => radius).sort((a, b) => a - b), [7, 9]);
});

// The room loop, with a fake explosion: a fight of 2 s, a trigger pull a second, statuses of 6 s; health 100, so 10 damage is 0.1.
const FIGHT = 2;
const linear: FightCurve = { phase: 0, timeFor: (x) => x * FIGHT, dealtBy: (s) => s / FIGHT, spreadAt: () => [] };
function killsWith(blow: Partial<Blow>, metres: number[], reduction = 0.5): KillLog[] {
  const spots = metres.map((x) => ({ x: ROOM_PLAYER.x + 5 + x, y: ROOM_PLAYER.y }));
  const kills: KillLog[] = [];
  runLayout({
    options: missionOptions({ count: spots.length, respawn: null, layouts: 1, move: 'off' }), curves: [linear], cycle: Infinity, reloadTime: 0,
    minSeconds: 0.01, falloff: () => 1, reach: Infinity, radii: [], health: 100, spots,
    explosions: [{ radius: 4, falloff: { start: 0, end: 4, reduction }, flatShare: 0, pulls: (seconds) => seconds, lasts: 6, blowAt: () => ({ hit: 0, burst: 0, strike: 0, dot: 0, arcs: 0, clouds: 0, ...blow }) }],
  }, 1, kills);
  return kills;
}

void test('a status of the explosion ticks in full at the edge of the blast, while its hit fades (#411)', () => {
  // The neighbour 4 m away keeps half of a hit of 0.2: 2 pulls x 0.1 = 0.2 lost, dead 1.6 s after the target.
  close(killsWith({ hit: 0.2 }, [0, 4])[1].at, FIGHT + 0.8 * FIGHT);
  // More than an enemy's worth still counts in full: 2 pulls x 0.6 x 0.5 = 0.6 lost. Mutation: capped at the target's one health (0.5 lost).
  close(killsWith({ hit: 0.6 }, [0, 4])[1].at, FIGHT + 0.4 * FIGHT);
  // A status of 30 a pull: 60 in all, a sixth of it landed by the target's death (2 s of 2 x 6): 0.9 left; the other 0.5 burns over 5 s, 0.1 a second.
  // Dead when 0.5 a second of the gun and 0.1 of the burn have taken 0.9: 1.5 s. Mutations: ticks scaled by the falloff (0.95 left, 1.73 s), the rest of the burn dropped (1.8 s).
  close(killsWith({ dot: 30 }, [0, 4])[1].at, FIGHT + 1.5, 1e-6);
});

void test('Electricity of a neighbour arcs to those within 3 m of it, itself included, once each (#411)', () => {
  // Target at 0, neighbours at 4 m and 6 m: only the first is in the 4 m blast. Arcs of 60 a pull: 120 in all, 0.2 landed on both when the target dies, 1.0 over
  // the next 5 s (0.2 a second). The first has 0.8 left and dies at 0.8 / (0.5 + 0.2) s; its arcs end with it, the second then has 0.8 - 0.2 x that, and 2 s a life.
  const kills = killsWith({ arcs: 60 }, [0, 4, 6]);
  const first = 0.8 / 0.7;
  close(kills[1].at, FIGHT + first, 1e-6);
  // The first neighbour's own fight set the blast off again: first x 1 pull a second on the second one, 2 m away, landed first / 12 of it.
  const again = first * 0.6 * (first / 12);
  const left = 0.8 - 0.2 * first - again;
  const burn = (first * 0.6 * (1 - first / 12)) / (6 - first / 2);
  close(kills[2].at, FIGHT + first + left / (0.5 + burn), 1e-6);
});

void test('ten Blast stacks on a neighbour hurt the others within 5 m, not the neighbour itself (#411)', () => {
  // A burst of 10 a pull, two pulls: a lone neighbour keeps its health, two neighbours take 0.2 from each other.
  close(killsWith({ burst: 10 }, [0, 4])[1].at, 2 * FIGHT);
  close(killsWith({ burst: 10 }, [0, 3, 4])[1].at, FIGHT + 0.8 * FIGHT);
});

void test('weapons without an explosion have none in the room, and one that overkills clears its pack faster than its target\'s health would (#411)', () => {
  for (const weapon of ['Soma Prime', 'Hek', 'Skana']) assert.equal(roomOf({ weapon, mods: [] }).setup.explosions, undefined, weapon);
  const { setup } = roomOf({ weapon: 'Kuva Bramma', mods: ['Serration', 'Split Chamber'] });
  assert.ok(defined(setup.explosions)[0].blowAt(0).hit > 1, 'one pull is more than one Charger');
  // The whole blow lands, not the one health the target had: every neighbour in reach of the centre dies with it.
  const kills: KillLog[] = [];
  const { x, y } = ROOM_PLAYER;
  runLayout({ ...setup, options: missionOptions({ count: 3, respawn: null, layouts: 1, move: 'off' }), spots: [{ x: x + 5, y }, { x: x + 5.5, y }, { x: x + 5, y: y + 0.5 }] }, 1, kills);
  assert.equal(new Set(kills.map((kill) => kill.at)).size, 1);
});
