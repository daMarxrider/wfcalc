/**
 * A run whose on-kill stacks raise the fire rate of a trigger that never idles (Berserker Fury) has the limits of every other run, with the
 * pulls counted at the caps' fire rate (docs/performance_research.md, appendix C, section 25): never given up when it fits, and sooner when not.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuild, type Build, type ResolvedBuild } from '../src/engine/build.ts';
import { cappedBuild, fewestClearSeconds, fewestRunSeconds, fewestSimulatedRunSeconds, firedWithin, GROUP_SIZE, hitEnemy, mostSteadyRoom, pullCeiling, type CollectedFight } from '../src/engine/damage.ts';
import { missionOptions } from '../src/engine/room.ts';
import type { ModData, Snapshot, WeaponData } from '../src/types.ts';
import { defined, weapon } from './builders.ts';
import { drawn, game, planOf, seeded, type Shape } from './leaf-ceiling-check.ts';
import { checkFits, mods, runOf, type Run, type RunCase } from './run-limit-check.ts';

const FURY = 'Berserker Fury';
const KILLS = 10;

/** The fewest seconds the kills of a run are proven to take: 0 when nothing is claimed. */
const provenOf = ({ build, scaled, options }: Run, world: Snapshot = game): number => fewestRunSeconds(world, build, scaled, { ...options, limit: 16384 });
const killsOf = (run: Run): number => KILLS * defined(run.whole.timeToKill);

const nikana = (...names: string[]): Build => ({ weapon: 'Nikana Prime', mods: mods(FURY, 'Primed Pressure Point', ...names) });
interface Fury extends Omit<RunCase, 'kills' | 'level'> { what: string; level?: number; /** The fewest seconds of its kills, as proven. */ fewest: number }
const RUNS: Fury[] = [
  { what: 'stacks it earns', input: nikana('Organ Shatter', 'Blood Rush'), fewest: 208.7461 },
  { what: 'stacks it starts with and loses in long fights', input: { ...nikana(), stackMode: 'max' }, level: 150, fewest: 1388.6895 },
  { what: 'Gas past ten stacks', input: { weapon: 'Nikana Prime', mods: mods(FURY, 'Weeping Wounds', 'Primed Fever Strike', 'Molten Impact', 'Quickening', 'Melee Prowess', 'Virulent Scourge'), comboHits: 220 }, fewest: 261.6455 },
  { what: 'Heat', input: { weapon: 'Glaive Prime', mods: mods(FURY, 'Molten Impact', 'Volcanic Edge', 'Weeping Wounds'), comboHits: 220 }, fewest: 87.8457 },
  { what: 'three on-kill sources', input: { weapon: 'Kronen Prime', mods: mods(FURY, 'Galvanized Steel', 'Galvanized Elementalist', 'Primed Pressure Point', 'Virulent Scourge') }, fewest: 36.3691 },
  { what: 'heavy attacks', input: { weapon: 'Gram Prime', mods: mods(FURY, 'Primed Pressure Point', 'Killing Blow'), heavyAttack: true }, fewest: 56.7158 },
  { what: 'a group it spreads nothing to', input: nikana('Organ Shatter'), targets: GROUP_SIZE, fewest: 208.7461 },
  { what: 'a group it spreads Gas to', input: { weapon: 'Nikana Prime', mods: mods(FURY, 'Primed Fever Strike', 'Molten Impact', 'Weeping Wounds') }, targets: GROUP_SIZE, fewest: 886.4277 },
];

for (const { what, fewest, level = 60, ...one } of RUNS) {
  void test(`a run that fits is never given up: ${what}`, () => {
    const run = runOf({ ...one, level, kills: KILLS });
    checkFits(run, what);
    const proven = provenOf(run);
    assert.ok(Math.abs(proven / fewest - 1) < 1e-5 && proven < killsOf(run), `${String(proven)} s of ${String(killsOf(run))} s, not ${String(fewest)} s`);
  });

  void test(`one that does not fit is given up before its first fight: ${what}`, () => {
    const run = runOf({ ...one, level, kills: KILLS });
    const [asked, kill] = [run.workUnder(provenOf(run) * 0.999), run.workUnder(Infinity, { kills: 1 })];
    assert.ok(asked < 0.5 * kill, `${String(asked)} for the limits, ${String(kill)} for one kill`);
  });
}

void test('the clears are asked with the trigger of the caps, as their ceiling is: ten stacks of Gas deal the same each second at any fire rate', () => {
  // With the run's own, slower trigger its first two fights spread more with each pull than the ceiling grants.
  const run = runOf({ input: { weapon: 'Nikana Prime', mods: mods(FURY, 'Primed Fever Strike', 'Molten Impact', 'Weeping Wounds'), comboHits: 220 }, kills: KILLS, level: 30, targets: GROUP_SIZE });
  checkFits(run, 'Gas');
  const { build, scaled, options, seconds } = run;
  const input = { snapshot: game, build, scaled, options };
  const capped = defined(cappedBuild(input, true));
  assert.ok(capped.fireRate > 1.5 * build.fireRate);
  const least = fewestClearSeconds(input, { capped, ceiling: pullCeiling(input, capped, seconds), allowed: seconds });
  assert.ok(Math.abs(least / 11.6374586782 - 1) < 1e-9, String(least));
});

// Fury on a trigger of our own, for the conditions no weapon of the game needs today.
const frenzy = (value: number, more: string[]): ModData => ({ ...game.mods[FURY], id: 'Frenzy', name: 'Frenzy', classes: ['Pistol'], effects: game.mods[FURY].effects.flatMap((effect) => [effect.target, ...more].map((target) => ({ ...effect, target, value }))) });
const pistol = (reloadTime: number, data: Partial<WeaponData> = {}): WeaponData => weapon({ slash: 40, statusChance: 0.3, reloadTime }, { name: 'Test Pistol', category: 'secondary', type: 'Pistol', modClasses: ['Pistol'], ...data });
function pistolRun(gun: WeaponData, { value = 0.35, more = [], ...rest }: Partial<Build> & { value?: number; more?: string[] } = {}): { run: Run; world: Snapshot } {
  const world = { ...game, weapons: { ...game.weapons, [gun.name]: gun }, mods: { ...game.mods, Frenzy: frenzy(value, more) } };
  return { world, run: runOf({ input: { weapon: gun.name, mods: mods('Frenzy'), ...rest }, kills: KILLS, level: 20, world }) };
}

void test('a gun that never idles has the limits too', () => {
  const { run, world } = pistolRun(pistol(0));
  assert.ok(provenOf(run, world) > 0.3 * killsOf(run));
  checkFits(run, 'a gun without a reload');
});

const REFUSED: [string, ...Parameters<typeof pistolRun>][] = [
  ['it reloads', pistol(1)],
  ['it is a beam, which ramps up', pistol(0, { trigger: 'Held' })],
  ['it spools up', pistol(0, { name: 'Twin Kohmak' })],
  ['kills slow it down', pistol(0), { value: -0.2 }],
  ['they lengthen its statuses as well', pistol(0), { more: ['statusDuration'] }],
  ['its crit chance reads the fire rate (Secondary Enervate)', pistol(0), { arcanes: ['Secondary Enervate'] }],
];
for (const [what, ...given] of REFUSED) {
  void test(`nothing is claimed for a trigger whose fire rate kills change when ${what}`, () => {
    const { run, world } = pistolRun(...given);
    assert.equal(provenOf(run, world), 0);
    checkFits(run, what);
  });
}

void test('the same triggers have a limit when kills leave the fire rate alone', () => {
  for (const gun of [pistol(1), pistol(0, { trigger: 'Held' }), pistol(0, { name: 'Twin Kohmak' })]) {
    const { run, world } = pistolRun(gun, { mods: mods('Galvanized Diffusion') });
    assert.ok(provenOf(run, world) > 0);
  }
});

void test('why a reload is refused: a slower trigger can fire for more of a window than a faster one', () => {
  const at = (name: string, mod: string, stacks: number): ResolvedBuild => resolveBuild(game, { weapon: name, mods: mods(mod), sourceStacks: { [mod]: stacks } });
  const [slow, fast] = [at('Gorgon', 'Gorgon Frenzy', 0), at('Gorgon', 'Gorgon Frenzy', 1)];
  assert.ok(slow.fireRate < fast.fireRate);
  // 7.2 s into a fight the faster one has been reloading for a while.
  assert.ok(firedWithin(slow, 7.2, 7.2) > 1.15 * firedWithin(fast, 7.2, 7.2));
  assert.ok(firedWithin(slow, 5, 5) < firedWithin(fast, 5, 5));
  // Without a reload the seconds fired in a window are the window, whatever the fire rate.
  for (const stacks of [0, 0.7, 2]) for (const [seconds, life] of [[5, 7.2], [7.2, 7.2], [30, 7.2]]) assert.ok(Math.abs(firedWithin(at('Nikana Prime', FURY, stacks), seconds, life) - Math.min(seconds, life)) < 1e-9);
  const { build, scaled, options } = runOf({ input: { weapon: 'Gorgon', mods: mods('Gorgon Frenzy', 'Serration', 'Split Chamber') }, kills: KILLS });
  assert.equal(cappedBuild({ snapshot: game, build, scaled, options }, true), null);
});

void test('the limits that count pulls with the trigger of the run stay without an answer: rooms', () => {
  const { run: { build, scaled, options }, world } = pistolRun(pistol(0));
  assert.equal(cappedBuild({ snapshot: world, build, scaled, options }), null);
  const mission = missionOptions({ layouts: 1 });
  assert.equal(mostSteadyRoom(world, build, scaled, { ...options, mission }), Infinity);
  const { run: plain } = pistolRun(pistol(0), { mods: mods('Galvanized Diffusion') });
  assert.ok(mostSteadyRoom(world, plain.build, plain.scaled, { ...plain.options, mission }) < Infinity);
});

void test('the step simulation claims nothing for them either: it was proven for a fixed trigger', () => {
  const least = (names: string[]): number => {
    const { build, scaled, options: { input } } = runOf({ input: { weapon: 'Nikana Prime', mods: mods(...names) }, kills: KILLS });
    return fewestSimulatedRunSeconds(game, build, scaled, { simulate: true, kills: KILLS, input, limit: 1e-3 });
  };
  assert.equal(least([FURY, 'Primed Pressure Point']), 0);
  assert.equal(least(['Primed Pressure Point']), 1e-3);
});

const SHAPES: (Shape & { enemy: string; level: number; targets?: number })[] = [
  { weapon: 'Nikana Prime', always: [FURY], enemy: 'Bombard', level: 60 },
  { weapon: 'Glaive Prime', always: [FURY, 'Molten Impact'], enemy: 'Corpus Tech', level: 40 },
  { weapon: 'Nikana Prime', always: [FURY, 'Shocking Touch'], enemy: 'Bombard', level: 80, targets: GROUP_SIZE },
  { weapon: 'Kronen Prime', always: [FURY, 'Molten Impact', 'Primed Fever Strike'], enemy: 'Charger', level: 100, targets: GROUP_SIZE },
];
for (const { enemy, level, targets, ...shape } of SHAPES) {
  void test(`random builds: no run that fits is given up, no kill and no clear is shorter than proven: ${shape.weapon}, ${targets ? 'group' : 'kills'}`, () => {
    let slower = 0;
    for (const { mods: set } of drawn(shape, planOf(shape.weapon, [], { kills: KILLS, enemy, level }), seeded(25))) {
      const run = runOf({ input: { weapon: shape.weapon, mods: set }, kills: KILLS, enemy, level, targets });
      const { build, scaled, options, whole, seconds } = run;
      const what = JSON.stringify(options.input);
      assert.deepEqual(run.under(seconds * (1 + 1e-8)), whole, what);
      const proven = provenOf(run);
      assert.ok(proven > 0 && proven < killsOf(run), `${what}: ${String(proven)} s of ${String(killsOf(run))} s`);
      const input = { snapshot: game, build, scaled, options };
      const capped = defined(cappedBuild(input, true));
      if (capped.fireRate > build.fireRate) slower++;
      const least = fewestClearSeconds(input, { capped, ceiling: pullCeiling(input, capped, seconds), allowed: seconds });
      const collect: CollectedFight[] = [];
      hitEnemy(game, build, scaled, { ...options, collect });
      for (const { hit } of collect) assert.ok(least <= (hit.groupTimeToKill ?? Infinity), `${what}: a clear of ${String(hit.groupTimeToKill)} s, at least ${String(least)} s are claimed`);
      assert.equal(least > 0, targets !== undefined);
    }
    assert.ok(slower > 30, String(slower));
  });
}
