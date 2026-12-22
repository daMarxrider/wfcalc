import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import type { Build } from '../src/engine/build.ts';
import { extraSpreadOf, hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import type { ScaledEnemy } from '../src/engine/enemy.ts';
import { influenceMiss } from '../src/engine/influence.ts';
import { irradiateRadius } from '../src/engine/room-fight.ts';
import { missionOptions } from '../src/engine/room.ts';
import type { FightCurve, MissionResult, RoomSetup } from '../src/engine/room.ts';
import { close, defined } from './builders.ts';

// #389: area effects of real builds in the mission room, against the wiki's numbers worked out by hand.

const snapshot = loadSnapshot();
/** A Charger has no armour and no shields, and takes neutral damage from everything but Heat and Slash. */
const enemyAt = (name: string, level: number): ScaledEnemy => scaleEnemy(snapshot, defined(findEnemy(snapshot, name).item), level);

interface Room { mission: MissionResult; setup: RoomSetup; curve: FightCurve; seconds: number }

function room(build: Build, enemy: ScaledEnemy, over: { count?: number; pack?: number; simulate?: boolean } = {}): Room {
  const { count, pack, simulate = false } = over;
  let setup = null as RoomSetup | null;
  const hit = hitEnemy(snapshot, resolveBuild(snapshot, build), enemy, {
    steadyStatus: !simulate, simulate, kills: 10, input: build,
    mission: missionOptions({ count, pack, layouts: 4 }), missionHook: { setup: (made) => { setup = made; } },
  });
  const made = defined(setup);
  return { mission: defined(hit.mission), setup: made, curve: made.curves[0], seconds: defined(hit.timeToKill) };
}

const bratonGas: Build = { weapon: 'Braton Prime', mods: ['Infected Clip', 'Hellfire'] };

void test('one Gas stack ticks for half the base damage, and Status Duration keeps the cloud longer (#389)', () => {
  // Braton Prime: 35 base damage, 12% critical chance at 2x. Wiki: 35 x 0.5 x (1 + 0.12) = 19.6 a tick and stack, and one +1 x 0.5 shared by the stacks.
  const { curve, seconds, setup } = room(bratonGas, enemyAt('Charger', 30));
  const { gasTick } = defined(curve.pullAt?.(seconds));
  assert.ok(gasTick >= 19.6 && gasTick <= 20.2, String(gasTick));
  assert.equal(defined(setup.gas).ticks, 6);
  // Continuous Misery: +100% Status Duration.
  const longer = defined(room({ ...bratonGas, mods: ['Infected Clip', 'Hellfire', 'Continuous Misery'] }, enemyAt('Charger', 30)).setup.gas);
  assert.equal(longer.seconds, 12);
  assert.equal(longer.ticks, 12);
});

void test('the lingering cloud kills more in a pack, the same alone, and in the simulation too (#389)', () => {
  const gas: Build = { weapon: 'Braton Prime', mods: ['Infected Clip', 'Hellfire', 'Serration', 'Split Chamber', 'Rifle Aptitude', 'Malignant Force', 'Thermite Rounds', 'Vital Sense'] };
  for (const simulate of [false, true]) {
    const lancer = enemyAt('Lancer', 60);
    const [alone, pack, apart] = [{ count: 1 }, { count: 50 }, { count: 50, pack: 1 }].map((over) => room(gas, lancer, { ...over, simulate }).mission);
    assert.equal(alone.spreadKills, 0);
    // main: 32.1 steady and 36.5 simulated in a pack (8 layouts), without the lingering cloud.
    assert.ok(pack.killsPerMinute > 1.05 * apart.killsPerMinute, `${String(pack.killsPerMinute)} in packs, ${String(apart.killsPerMinute)} apart`);
  }
});

const influencer = (weapon: string, mods: string[], over: Partial<Build> = {}): Build => ({ weapon, mods, arcanes: [{ name: 'Melee Influence', rank: 5 }], ...over });
/** Averages 1 + chance x (multiplier - 1) for a crit chance under 100%. */
const crit = (chance: number, multiplier: number): number => 1 + chance * (multiplier - 1);

void test('Melee Influence spreads the element\'s damage and its status, faction damage once more on each (#389, wiki example)', () => {
  // The wiki's Skana: 120 base, Pressure Point +120%, Vicious Frost, Virulent Scourge and Voltaic Strike 60% each. An Electricity
  // proc spreads 120 x 2.2 x 0.6 = 158.4 Electricity, and a status of 120 x 2.2 x 1.6 / 2 = 211.2 a tick; a Viral proc 316.8 Viral.
  const mods = ['Pressure Point', 'Vicious Frost', 'Virulent Scourge', 'Voltaic Strike'];
  const enemy = enemyAt('Charger', 30);
  const resolved = resolveBuild(snapshot, influencer('Skana', mods));
  close(defined(resolved.damage.perProjectile.electricity), 158.4, 0.1);
  close(defined(resolved.damage.perProjectile.viral), 316.8, 0.1);
  assert.deepEqual(resolved.influence, { radius: 20, seconds: 18 });
  const { curve } = room(influencer('Skana', mods), enemy);
  // At the fight's first moment no Viral stack amplifies anything. One proc a hit at most: chance x share of the hit's damage.
  const pull = defined(curve.pullAt?.(0));
  const total = resolved.damage.projectileTotal;
  const proc = (damage: number): number => resolved.statusChance * (damage / total);
  const average = crit(resolved.critChance, resolved.critMultiplier);
  assert.ok(resolved.statusChance < 1);
  close(pull.strike, (158.4 * proc(158.4) + 316.8 * proc(316.8)) * average, 0.1);
  close(pull.arcs, 6 * 211.2 * proc(158.4) * average, 6);
  assert.equal(pull.dot, 0);
  // Bane mods: counted on the hit already, once more on what spreads; three times on the status.
  const bane = defined(room(influencer('Skana', [...mods, 'Smite Infested']), enemy).curve.pullAt?.(0));
  const faction = 1 + defined(resolveBuild(snapshot, influencer('Skana', [...mods, 'Smite Infested'])).factionBonus.infested);
  close(bane.strike / pull.strike, faction ** 2, 1e-6);
  close(bane.arcs / pull.arcs, faction ** 3, 0.01);
});

void test('only Electricity procs start Melee Influence, at 20% each (#389, wiki)', () => {
  const miss = (build: Build): number => influenceMiss(resolveBuild(snapshot, build));
  // The wiki's Skana in 1/32 steps of 264: Electricity 156.75 of 734.25; status chance 16% x (1 + 3 x 60%) = 44.8%. Viral does not count.
  close(miss(influencer('Skana', ['Pressure Point', 'Vicious Frost', 'Virulent Scourge', 'Voltaic Strike'])), 1 - 0.448 * (156.75 / 734.25) * 0.2, 1e-6);
  // Gas next to Electricity (Heat + Toxin first): 71.25 of 333.75.
  close(miss(influencer('Skana', ['Volcanic Edge', 'Virulent Scourge', 'Voltaic Strike'])), 1 - 0.448 * (71.25 / 333.75) * 0.2, 1e-6);
  // A Prova Vandal slam is all Electricity: one forced proc, and one more on 10% of the slams.
  close(miss(influencer('Prova Vandal', [], { mode: 'Slam Attack' })), 0.8 * (1 - 0.1 * 0.2), 1e-6);
  assert.equal(miss(influencer('Skana', ['Volcanic Edge', 'Virulent Scourge'])), 1);
});

void test('Melee Influence does nothing without a source of Electricity procs (#389)', () => {
  const base = ['Primed Pressure Point', 'Organ Shatter', 'Primed Fury', 'Weeping Wounds', 'Condition Overload', 'Blood Rush'];
  const lancer = enemyAt('Lancer', 100);
  const elements = { gas: ['Volcanic Edge', 'Virulent Scourge'], viral: ['Vicious Frost', 'Virulent Scourge'], none: [] };
  for (const [name, mods] of Object.entries(elements)) for (const simulate of [false, true]) {
    const build = influencer('Nikana Prime', [...base, ...mods]);
    assert.deepEqual(room(build, lancer, { count: 50, simulate }).mission, room({ ...build, arcanes: [] }, lancer, { count: 50, simulate }).mission, name);
  }
});

void test('Electricity starts Melee Influence and Viral spreads with it (#389)', () => {
  const mods = ['Primed Pressure Point', 'Vicious Frost', 'Virulent Scourge', 'Voltaic Strike', 'Organ Shatter', 'Primed Fury'];
  const build = influencer('Nikana Prime', mods);
  const lancer = enemyAt('Lancer', 100);
  assert.ok(room(build, lancer, { count: 50 }).mission.killsPerMinute > room({ ...build, arcanes: [] }, lancer, { count: 50 }).mission.killsPerMinute);
  // At the fight's first moment: both elements' damage x their chance to proc, Viral's twice as large and twice as likely.
  const resolved = resolveBuild(snapshot, build);
  const { viral = 0, electricity = 0 } = resolved.damage.perProjectile;
  assert.ok(resolved.statusChance < 1 && viral > 0 && electricity > 0);
  const { strike } = defined(room(build, enemyAt('Charger', 30)).curve.pullAt?.(0));
  close(strike, resolved.statusChance * (viral ** 2 + electricity ** 2) / resolved.damage.projectileTotal * crit(resolved.critChance, resolved.critMultiplier), 0.5);
});

void test('a slam with a forced Electricity proc starts Melee Influence (#389, wiki: Weapons With Forced Electric Procs)', () => {
  const slam = influencer('Prova Vandal', ['Primed Pressure Point', 'Organ Shatter'], { mode: 'Slam Attack' });
  assert.deepEqual(resolveBuild(snapshot, slam).influence, { radius: 20, seconds: 18 });
  const lancer = enemyAt('Lancer', 100);
  const kpm = (build: Build, count: number): number => room(build, lancer, { count }).mission.killsPerMinute;
  assert.equal(kpm(slam, 1), kpm({ ...slam, arcanes: [] }, 1));
  assert.ok(kpm(slam, 50) > kpm({ ...slam, arcanes: [] }, 50));
});

void test('Exodia Force does not count Condition Overload (#389, wiki)', () => {
  // Pressure Point +120%, Condition Overload +80% x 3 status types: 2.2 of the 4.6 times base damage are left.
  const zaw: Build = { weapon: 'Balla / Kroostra / Vargeet Jai II', mods: ['Pressure Point', 'Condition Overload'], arcanes: [{ name: 'Exodia Force', rank: 3 }], conditions: { statusTypes: 3 } };
  const charger = enemyAt('Charger', 30);
  const exodia = (build: Build): number => extraSpreadOf(snapshot, resolveBuild(snapshot, build), charger, 5)[0];
  assert.ok(exodia(zaw) > 0);
  close(exodia(zaw), exodia({ ...zaw, mods: ['Pressure Point'] }), 1e-6);
});

void test('Melee Influence needs a strike or a slam, not a glaive, and an elemental status (#389)', () => {
  const mods = ['Voltaic Strike'];
  assert.equal(resolveBuild(snapshot, influencer('Glaive Prime', mods)).influence, null);
  const lancer = enemyAt('Lancer', 60);
  const physical = influencer('Nikana Prime', ['Primed Pressure Point', 'Organ Shatter', 'Primed Fury', 'Weeping Wounds']);
  assert.deepEqual(room(physical, lancer).mission, room({ ...physical, arcanes: [] }, lancer).mission);
});

void test('Melee Influence in the room: more kills the more enemies stand near, none for a lone one, simulated as estimated (#389)', () => {
  const electric = influencer('Nikana Prime', ['Primed Pressure Point', 'Shocking Touch', 'Voltaic Strike', 'Organ Shatter', 'Primed Fury', 'Weeping Wounds', 'Condition Overload', 'Blood Rush']);
  const lancer = enemyAt('Lancer', 100);
  const kpm = (build: Build, over: Parameters<typeof room>[2]): number => room(build, lancer, over).mission.killsPerMinute;
  assert.equal(kpm(electric, { count: 1 }), kpm({ ...electric, arcanes: [] }, { count: 1 }));
  const steady = [1, 6, 50].map((count) => kpm(electric, { count }));
  assert.ok(steady[0] < steady[1] && steady[1] < steady[2], String(steady));
  // Measured (8 layouts): 9.6 kills a minute without the arcane, 21.9 with it, estimate and simulation alike.
  assert.ok(steady[2] > 1.8 * kpm({ ...electric, arcanes: [] }, { count: 50 }));
  const simulated = kpm(electric, { count: 50, simulate: true });
  assert.ok(Math.abs(simulated / steady[2] - 1) < 0.05, `simulated ${String(simulated)}, steady ${String(steady[2])}`);
});

void test('Secondary Irradiate reaches the room: hits on 10 Radiation stacks strike the pack (#389)', () => {
  // Wiki: 80% within 4.5 m at rank 0, 180% within 7 m at rank 5.
  close(irradiateRadius(0.8), 4.5);
  close(irradiateRadius(1.8), 7);
  assert.equal(irradiateRadius(0), 0);
  const plain: Build = { weapon: 'Lex Prime', mods: ['Hornet Strike', 'Barrel Diffusion', 'Lethal Torrent', 'Convulsion', 'Heated Charge', 'Jolt', 'Scorch', 'Primed Target Cracker'] };
  const build: Build = { ...plain, arcanes: [{ name: 'Secondary Irradiate', rank: 5 }] };
  const bombard = enemyAt('Bombard', 60);
  for (const simulate of [false, true]) {
    assert.equal(room(build, bombard, { count: 1, simulate }).mission.killsPerMinute, room(plain, bombard, { count: 1, simulate }).mission.killsPerMinute);
    assert.ok(room(build, bombard, { count: 50, simulate }).mission.killsPerMinute > 1.1 * room(plain, bombard, { count: 50, simulate }).mission.killsPerMinute);
  }
  // Early in the fight there are no 10 stacks: the first second spreads nothing worth counting.
  const { curve, seconds } = room(build, bombard);
  assert.ok(curve.spreadAt(seconds)[6] > 0);
  assert.ok(curve.spreadAt(0.25 * seconds)[6] < 0.25 * curve.spreadAt(seconds)[6]);
  // The body hit whatever the aim: no headshot multiplier on what spreads.
  const head = { ...resolveBuild(snapshot, build), hitZone: 'head' as const };
  close(extraSpreadOf(snapshot, head, bombard, 5)[3], extraSpreadOf(snapshot, resolveBuild(snapshot, build), bombard, 5)[3], 1e-6);
});

void test('Secondary Irradiate does not spread the damage of Galvanized Shot (#389, wiki)', () => {
  // Hornet Strike +220%, and on kill +40% for each of 3 status types: 3.2 + 1.2 = 4.4 times the base damage, of which 3.2 spread.
  const at = (onKill: boolean): { hit: number; spread: number } => {
    const build = resolveBuild(snapshot, {
      weapon: 'Lex Prime', mods: ['Hornet Strike', 'Heated Charge', 'Jolt', 'Scorch', 'Convulsion', 'Galvanized Shot'],
      arcanes: [{ name: 'Secondary Irradiate', rank: 5 }], conditions: { statusTypes: 3, onKill },
    });
    return { hit: build.damage.projectileTotal, spread: extraSpreadOf(snapshot, build, enemyAt('Charger', 30), 20)[3] };
  };
  const [plain, stacked] = [at(false), at(true)];
  close(stacked.hit / plain.hit, 4.4 / 3.2, 1e-6);
  assert.ok(plain.spread > 0);
  close(stacked.spread / plain.spread, 1, 1e-6);
});
