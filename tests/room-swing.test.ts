import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import type { Build } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import type { ScaledEnemy } from '../src/engine/enemy.ts';
import { swingAssumption } from '../src/engine/mission.ts';
import { aoeOf } from '../src/engine/room-aoe.ts';
import { BuffClock } from '../src/engine/room-burn.ts';
import { NO_PULL, swingOf } from '../src/engine/room-fight.ts';
import { missionOptions, ROOM_PLAYER, runLayout, runRoom } from '../src/engine/room.ts';
import type { KillLog, MissionResult, PullDamage, RoomSetup, RoomSwing, Spot } from '../src/engine/room.ts';
import { close, defined } from './builders.ts';

// #396: a melee swing hits every enemy in its arc. By hand first: enemies of 1 health, 2 s of swings each, two swings a second.

const at = (x: number, y = 0): Spot => ({ x: ROOM_PLAYER.x + x, y: ROOM_PLAYER.y + y });
const FIGHT = 2;
const swing: RoomSwing = { followThrough: 0.5, direct: 1, pulls: (seconds) => 2 * seconds, lasts: 6, statuses: [true, true] };

interface Over { pull?: Partial<PullDamage>; spread?: number[]; setup?: Partial<RoomSetup> }

/** The kills of a room of hand-placed enemies around a standing player, no respawns, reach 3 m. */
function run(spots: Spot[], { pull = {}, spread = [0, 0], setup = {} }: Over = {}): KillLog[] {
  const kills: KillLog[] = [];
  runLayout({
    options: missionOptions({ count: spots.length, respawn: null, pack: 1 }), spots,
    curves: [{ phase: 0, timeFor: (x) => x * FIGHT, dealtBy: (s) => Math.min(1, s / FIGHT), spreadAt: () => spread, pullAt: () => ({ ...NO_PULL, ...pull }) }],
    cycle: Infinity, reloadTime: 0, minSeconds: 0, falloff: () => 1, reach: 3, radii: [3, 3], health: 1, swing, ...setup,
  }, 1, kills);
  return kills;
}
const diesAt = (kills: KillLog[], index: number): number => kills.find((kill) => kill.index === index)?.at ?? NaN;

void test('each further enemy in the swing takes follow-through^k of the damage, the ones behind nothing (#396, wiki)', () => {
  // The first dies at 2 s: the second has 0.5 left, the third 0.75. The second takes 1 s, and the third 0.5 x 0.5 more: 1 s. The one behind is fresh.
  const kills = run([at(1), at(1.5), at(2), at(-2.5)]);
  assert.deepEqual(kills.map((kill) => kill.index), [0, 1, 2, 3]);
  [2, 3, 4, 6].forEach((seconds, index) => { close(diesAt(kills, index), seconds, 1e-9); });
});

void test('the swing covers the half circle towards the target, as far as it reaches (#396)', () => {
  const second = (spot: Spot, over?: Over): number => diesAt(run([at(1), spot], over), 1);
  close(second(at(0, 2)), 3, 1e-9);
  close(second(at(-0.01, 2)), 4, 1e-9);
  close(second(at(2.99)), 3, 1e-9);
  // 3.01 m is out of reach: hit by nobody, never a target.
  assert.ok(Number.isNaN(second(at(3.01))));
  // Without a swing in the setup (a gun, a slam, a throw) the target alone is hit.
  close(second(at(1.5), { setup: { swing: undefined } }), 4, 1e-9);
  // Half of the hit is an explosion: the blade carries 0.5 x 0.5 on.
  close(second(at(1.5), { setup: { swing: { ...swing, direct: 0.5 } } }), 3.5, 1e-9);
});

void test('a swing stronger than its target needed carries all its damage on (#396)', () => {
  // One swing takes 4 s here and the target needs 2 s of it. The swing is worth 3 enemies: 1.5 for the second, 0.75 for the third.
  const one = { ...swing, pulls: () => 1 };
  const kills = run([at(1), at(1.5), at(2)], { pull: { hit: 3 }, setup: { minSeconds: 4, swing: one } });
  assert.deepEqual(kills.map((kill) => [kill.index, kill.at, kill.bySpread]), [[0, 4, false], [1, 4, true], [2, 8, false]]);
  // Worth less than the target took (its statuses did the rest): what the target took, here all of the next one's health too.
  const weak = run([at(1), at(1.5)], { pull: { hit: 0.5 }, setup: { swing: { ...one, followThrough: 1 }, minSeconds: 2.5 } });
  assert.deepEqual(weak.map((kill) => kill.at), [2.5, 2.5]);
});

void test('the statuses on a survivor burn on, at its share (#396)', () => {
  // 4 swings of 0.2 at 0.5: 0.4, of which 2 / 12 has landed; the other 1/3 burns over 5 s, 1/15 a second, next to 0.5 of the weapon.
  close(diesAt(run([at(1), at(1.5)], { pull: { bleed: 0.2 } }), 1), 2 + 0.5 / (0.5 + 1 / 15), 1e-6);
  // Electricity burns its host just the same, and all within 3 m of it: here one behind the player, whom no swing hits, shot next.
  const shocked = (shock: number): KillLog[] => run([at(1), at(1.5), at(-1.2)], { pull: { shock } });
  // 1.2 a swing is 0.4 a second on both for 5 s: 0.5 + 0.4 of the third a second, before its host burns out at 3.25 s.
  close(diesAt(shocked(1.2), 2), 2 + 1 / 0.9, 1e-6);
  // Twice that: the host is gone after 0.5 / 0.8 = 0.625 s, and its arc with it. 1 - 1.3 x 0.625 is left for the weapon alone.
  close(diesAt(shocked(2.4), 1), 2.625, 1e-6);
  close(diesAt(shocked(2.4), 2), 2.625 + (1 - 1.3 * 0.625) / 0.5, 1e-6);
});

void test('Electricity, Gas and Blast spread from every enemy hit (#396)', () => {
  // The third stands 3.5 m from the target and 2.5 m from the second, out of the swing: it takes 0.5 x 2.1 from the second when the target dies.
  const spots = [at(1), at(2), at(4.5)];
  const reached = (statuses: boolean[], amount = 2.1): boolean => run(spots, { spread: [amount, 0], setup: { swing: { ...swing, statuses } } }).some((kill) => kill.index === 2 && kill.at === 2);
  assert.ok(reached([true, true]));
  assert.ok(!reached([false, true]));
  assert.ok(!reached([true, true], 1.9));
});

void test('every enemy hit leaves its own Gas cloud, a survivor with the last swing\'s Gas in it (#396)', () => {
  const gas = { procs: 2, perPull: 1, pulls: (seconds: number) => 2 * seconds, seconds: 6, ticks: 6 };
  // Target: 3 stacks for 4.5 s (room-burn.test.ts), 0.03 a second on the second enemy at 1 m. Second: 4 stacks at half, 0.02, on itself. 0.5 left.
  close(diesAt(run([at(1), at(2)], { pull: { gasTick: 0.01 }, setup: { gas } }), 1), 2 + 0.5 / (0.5 + 0.03 + 0.02), 1e-6);
});

void test('Melee Influence: each enemy hit can start it and spreads its own strikes, the killing one never (#396, #389)', () => {
  const influence = { radius: 20, seconds: 18, lasts: 6, miss: 0.5, pulls: () => 1 };
  const one = { ...swing, pulls: () => 1 };
  const outside = at(-10);
  const spots = [at(1), at(2), outside];
  const taken = (hit: number, strike: number): boolean => run(spots, { pull: { hit, strike }, setup: { reach: 3, influence, swing: one, minSeconds: 2.5 } }).some((kill) => kill.index === 2);
  // One strike kills the target: it spreads nothing. The second survives and spreads its half; two enemies hit are two rolls.
  const up = new BuffClock(18).fight(0, 2.5, 2, 0.5);
  assert.ok(taken(1, 1.001 / (0.5 * up)));
  assert.ok(!run(spots.slice(0, 2).concat(outside), { pull: { hit: 1, strike: 0.999 / (0.5 * up) }, setup: { influence, swing: one, minSeconds: 2.5 } }).some((kill) => kill.index === 2 && kill.at === 2.5));
  assert.ok(run(spots, { pull: { hit: 1, strike: 1.001 / (0.5 * up) }, setup: { influence, swing: one, minSeconds: 2.5 } }).some((kill) => kill.index === 2 && kill.at === 2.5));
  // The swing kills the second too: nobody spreads.
  assert.ok(!taken(2, 1000));
});

void test('a walking player steps in when the swing then hits more, and never for a lone enemy (#396)', () => {
  const movement = { stats: { metersPerSecond: 7.5, acceleration: 1e6, abilityRange: 1 }, abilities: [], engage: 2 };
  const walk = (spots: Spot[], over: Partial<RoomSetup> = {}): KillLog[] => run(spots, { setup: { reach: 2, movement, ...over } });
  // 18 m of walking, then 2 s. A second enemy 3.5 m behind it is out of reach from anywhere: the same.
  const alone = diesAt(walk([at(20)]), 0);
  close(alone, 18 / 7.5 + 2, 1e-3);
  assert.equal(diesAt(walk([at(20), at(23.5)]), 0), alone);
  // One 1.4 m behind it: from 0.5 m the swing reaches both. 1.5 m more to walk (0.2 s) for half an enemy more.
  const pair = walk([at(20), at(21.4)]);
  close(diesAt(pair, 0), alone + 1.5 / 7.5, 1e-3);
  close(diesAt(pair, 1) - diesAt(pair, 0), 1, 1e-3);
  // From 1 m on it would do for one 0.9 m behind: no further than needed.
  close(diesAt(walk([at(20), at(20.9)]), 0), alone + 1 / 7.5, 1e-3);
  // Not worth it: a swing that carries 1% on, or a neighbour the target's own Electricity kills anyway.
  assert.equal(diesAt(walk([at(20), at(21.4)], { swing: { ...swing, followThrough: 0.01 } }), 0), alone);
  close(diesAt(run([at(20), at(21.4)], { spread: [1, 0], setup: { reach: 2, movement } }), 0), alone, 1e-9);
});

const snapshot = loadSnapshot();
const enemyAt = (name: string, level: number): ScaledEnemy => scaleEnemy(snapshot, defined(findEnemy(snapshot, name).item), level);
const BASE = ['Primed Pressure Point', 'Organ Shatter', 'Primed Fury', 'Weeping Wounds', 'Condition Overload', 'Blood Rush'];
const VIRAL = [...BASE, 'Vicious Frost', 'Virulent Scourge'];
const ELECTRIC = [...BASE, 'Shocking Touch', 'Voltaic Strike'];
const influence = [{ name: 'Melee Influence', rank: 5 }];

function room(input: Build, enemy: ScaledEnemy, { count = 50, simulate = false } = {}): { mission: MissionResult; setup: RoomSetup } {
  let setup = null as RoomSetup | null;
  const build = { comboHits: 220, ...input };
  const hit = hitEnemy(snapshot, resolveBuild(snapshot, build), enemy, {
    steadyStatus: !simulate, simulate, kills: 10, input: build, mission: missionOptions({ count }), missionHook: { setup: (made) => { setup = made; } },
  });
  return { mission: defined(hit.mission), setup: defined(setup) };
}

void test('which attacks have follow-through (#396, wiki)', () => {
  const share = (build: Build): number | null => resolveBuild(snapshot, build).followThrough;
  assert.equal(share({ weapon: 'Skana', mods: [] }), 0.6);
  assert.equal(share({ weapon: 'Nikana Prime', mods: [], heavyAttack: true }), 0.7);
  assert.equal(share({ weapon: 'Glaive Prime', mods: [] }), 0.7);
  // "(Heavy) Slam Attacks", "Glaive throws and explosions", projectiles; a gunblade's heavy attack is a shot, a glaive's a throw.
  for (const mode of ['Slam Attack', 'Heavy Slam Attack']) assert.equal(share({ weapon: 'Nikana Prime', mods: [], mode }), null, mode);
  for (const mode of ['Throw', 'Charged Throw', 'Throw Bounce Explosion']) assert.equal(share({ weapon: 'Glaive Prime', mods: [], mode }), null, mode);
  assert.equal(share({ weapon: 'Glaive Prime', mods: [], heavyAttack: true }), null);
  assert.equal(share({ weapon: 'Redeemer Prime', mods: [] }), 0.5);
  assert.equal(share({ weapon: 'Redeemer Prime', mods: [], heavyAttack: true }), null);
  assert.equal(share({ weapon: 'Exalted Blade', mods: [] }), null);
  assert.equal(share({ weapon: 'Hek', mods: [] }), null);
});

void test('a swing counts no slam and no explosion; an Incarnon form only its blade (#396)', () => {
  let swings = 0;
  for (const weapon of Object.values(snapshot.weapons)) {
    const build = resolveBuild(snapshot, { weapon: weapon.name, mods: [] });
    if (!swingOf(build)) continue;
    swings++;
    assert.equal(aoeOf(build), null, weapon.name);
    assert.equal(swingOf(build)?.direct, 1, weapon.name);
  }
  assert.ok(swings > 200, String(swings));
  const okina = resolveBuild(snapshot, { weapon: 'Okina', mods: [], incarnon: ['form'] });
  close(defined(swingOf(okina)).direct, 0.5, 1e-9);
});

void test('one swing\'s direct damage in whole enemies, by hand (#396)', () => {
  // A Charger has no armour and no shields: a swing is its damage to health x the average crit, over the enemy's health.
  const plain: Build = { weapon: 'Skana', mods: [], comboHits: 0 };
  const charger = enemyAt('Charger', 30);
  const { setup } = room(plain, charger);
  const build = resolveBuild(snapshot, plain);
  const hit = hitEnemy(snapshot, build, charger);
  const perSwing = hit.breakdown.reduce((sum, entry) => sum + entry.toHealth, 0) * (1 + build.critChance * (build.critMultiplier - 1));
  close(defined(setup.curves[0].pullAt?.(0)).hit, perSwing / charger.health, 1e-6);
});

void test('one swing\'s own statuses, by hand (#396)', () => {
  // Skana, 120 base; +60% of one element: a Toxin or Electricity tick is half of 120 x 1.6 = 96, a Slash tick 0.35 x 120 = 42, six ticks each (plus the flat 1 a tick).
  const charger = enemyAt('Charger', 30);
  const pullOf = (mod: string): { pull: PullDamage; per: (type: 'slash' | 'toxin' | 'electricity') => number } => {
    const plain: Build = { weapon: 'Skana', mods: [mod], comboHits: 0 };
    const build = resolveBuild(snapshot, plain);
    const average = 1 + build.critChance * (build.critMultiplier - 1);
    const per = (type: 'slash' | 'toxin' | 'electricity'): number => 6 * build.statusChance * (build.damage.perProjectile[type] ?? 0) / build.damage.projectileTotal * average;
    return { pull: defined(room(plain, charger).setup.curves[0].pullAt?.(0)), per };
  };
  const toxin = pullOf('Virulent Scourge');
  close(toxin.pull.bleed / (96 * toxin.per('toxin') + 42 * toxin.per('slash')), 1, 0.02);
  assert.equal(toxin.pull.shock, 0);
  const electric = pullOf('Voltaic Strike');
  close(electric.pull.shock / (96 * electric.per('electricity')), 1, 0.02);
  close(electric.pull.bleed / (42 * electric.per('slash')), 1, 0.03);
});

const without = (setup: RoomSetup): MissionResult => runRoom({ ...setup, swing: undefined });

void test('a lone enemy is the same room to the bit, more enemies never fewer kills than without the swing (#396)', () => {
  const builds: Build[] = [
    { weapon: 'Dark Dagger', mods: VIRAL }, { weapon: 'Orthos Prime', mods: ELECTRIC }, { weapon: 'Fragor Prime', mods: [...BASE, 'Volcanic Edge', 'Vicious Frost'] },
    { weapon: 'Kuva Ghoulsaw', mods: [...BASE, 'Volcanic Edge', 'Virulent Scourge'] }, { weapon: 'Nikana Prime', mods: ELECTRIC, arcanes: influence }, { weapon: 'Fragor Prime', mods: VIRAL, heavyAttack: true },
  ];
  for (const build of builds) for (const level of [60, 130]) {
    const lancer = enemyAt('Lancer', level);
    const lone = room(build, lancer, { count: 1 });
    assert.ok(lone.setup.swing);
    assert.deepEqual(lone.mission, without(lone.setup), build.weapon);
    for (const count of [6, 50, 150]) {
      const { mission, setup } = room(build, lancer, { count });
      const before = without(setup);
      assert.ok(mission.killsPerMinute >= before.killsPerMinute, `${build.weapon} ${String(level)} x${String(count)}: ${String(mission.killsPerMinute)} < ${String(before.killsPerMinute)}`);
      if (count === 150 && !build.mods.includes('Volcanic Edge')) assert.ok(mission.killsPerMinute > 1.03 * before.killsPerMinute, `${build.weapon}: no gain`);
    }
  }
});

void test('slams, throws, gunblade shots and guns have no swing in their room (#396)', () => {
  const lancer = enemyAt('Lancer', 60);
  for (const build of [{ weapon: 'Prova Vandal', mods: ELECTRIC, mode: 'Slam Attack', arcanes: influence }, { weapon: 'Glaive Prime', mods: VIRAL, mode: 'Throw' },
    { weapon: 'Redeemer Prime', mods: VIRAL, heavyAttack: true }, { weapon: 'Hek', mods: ['Primed Point Blank'] }] as Build[]) {
    assert.equal('swing' in room(build, lancer, { count: 6 }).setup, false, build.weapon);
  }
});

void test('the estimate and the simulation agree on swings (#396)', () => {
  // Measured: 1.006 to 1.036 Viral, 0.959 to 1.007 with Melee Influence. At level 60 one swing kills; there the rule that a killing strike spreads nothing cut the simulation to 0.74 before `hit`.
  for (const [build, band] of [[{ weapon: 'Nikana Prime', mods: VIRAL }, 0.05], [{ weapon: 'Nikana Prime', mods: ELECTRIC, arcanes: influence }, 0.06]] as [Build, number][]) {
    for (const level of [60, 100, 140]) {
      const [steady, simulated] = [false, true].map((simulate) => room(build, enemyAt('Lancer', level), { simulate }).mission.killsPerMinute);
      assert.ok(Math.abs(simulated / steady - 1) < band, `level ${String(level)}: ${String(simulated)} simulated, ${String(steady)} steady`);
    }
  }
});

void test('a mission result says what it assumes of a swing (#396)', () => {
  const said = (build: Build): string | null => swingAssumption(resolveBuild(snapshot, build));
  assert.match(said({ weapon: 'Skana', mods: [] }) ?? '', /within reach \(2\.5 m\) in the half circle.*x0\.6.*assumption/);
  assert.equal(said({ weapon: 'Hek', mods: [] }), null);
  assert.equal(said({ weapon: 'Glaive Prime', mods: [], mode: 'Throw' }), null);
});
