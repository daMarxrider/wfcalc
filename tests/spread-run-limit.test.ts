/**
 * A group run whose build spreads by its Electricity, Gas and Blast procs is given up by what each clear takes at least
 * (docs/performance_research.md, appendix C, section 24): never one that fits, and one that does not fit sooner than by its kills.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cappedBuild, fewestClearSeconds, GROUP_SIZE, hitEnemy, pullCeiling, type CollectedFight } from '../src/engine/damage.ts';
import { spreadPerPull } from '../src/engine/group-share.ts';
import { GRID_SECONDS } from '../src/engine/run-bound.ts';
import { defined, weapon } from './builders.ts';
import { drawn, game, planOf, scaledFor, seeded, type Shape } from './leaf-ceiling-check.ts';
import { checkFits, mods, runOf, type Run, type RunCase } from './run-limit-check.ts';

const KILLS = 10;
const GROUP = { kills: KILLS, targets: GROUP_SIZE };

/** What every clear of a run of at most `allowed` seconds is proven to take, as the run asks it. */
function leastOf({ build, scaled, options }: Pick<Run, 'build' | 'scaled' | 'options'>, allowed: number): number {
  const input = { snapshot: game, build, scaled, options };
  const capped = defined(cappedBuild(input));
  return fewestClearSeconds(input, { capped, ceiling: pullCeiling(input, capped, allowed), allowed });
}

/** The seconds of the clears of a run, one by one. */
function clearsOf({ build, scaled, options }: Pick<Run, 'build' | 'scaled' | 'options'>): number[] {
  const collect: CollectedFight[] = [];
  hitEnemy(game, build, scaled, { ...options, collect });
  return collect.map(({ hit }) => defined(hit.groupTimeToKill));
}

const AMPREX = mods('Serration', 'Stormbringer', 'Rifle Aptitude');
interface Spreading extends RunCase { what: string; /** The answer for 1.2 times the run's seconds. */ least: number; /** The share of its seconds with which the run is given up after some kills. */ later: number }
const SPREADING: Spreading[] = [
  { what: 'Electricity', input: { weapon: 'Amprex', mods: [...AMPREX, ...mods('Vital Sense')] }, ...GROUP, least: 12.6674754873, later: 0.9 },
  { what: 'Gas', input: { weapon: 'Torid', mods: mods('Serration', 'Hellfire', 'Infected Clip', 'Rifle Aptitude') }, ...GROUP, least: 53.816003712, later: 0.9 },
  { what: 'Blast', input: { weapon: 'Tonkor', mods: mods('Serration', 'Hellfire', 'Cryo Rounds', 'Rifle Aptitude') }, ...GROUP, least: 57.7513602812, later: 0.96 },
  { what: 'Electricity and on-kill stacks', input: { weapon: 'Soma Prime', mods: mods('Galvanized Aptitude', 'Galvanized Chamber', 'Stormbringer', 'Serration') }, ...GROUP, least: 10.7943904501, later: 0.7 },
];

for (const { what, least, later, ...one } of SPREADING) {
  void test(`a run that fits its clears is never given up, and every clear takes at least what is proven: ${what}`, () => {
    const run = runOf(one);
    checkFits(run, what);
    const proven = leastOf(run, 1.2 * run.seconds);
    // The exact number: a ceiling a millionth too high would refuse no run here.
    assert.ok(Math.abs(proven / least - 1) < 1e-9, `${String(proven)} s in place of ${String(least)} s`);
    for (const seconds of clearsOf(run)) assert.ok(seconds >= proven, `a clear of ${String(seconds)} s, at least ${String(proven)} s are claimed`);
  });

  void test(`it is given up before its first fight where the limits on its kills say nothing: ${what}`, () => {
    const run = runOf(one);
    const edge = KILLS * leastOf(run, run.seconds);
    // The kills alone fit in these seconds, so nothing but the clears can refuse the run.
    assert.ok(!run.under(edge, { targets: undefined }).gaveUp);
    const [below, above, kill] = [run.workUnder(edge * (1 - 1e-4)), run.workUnder(edge * (1 + 1e-4)), run.workUnder(Infinity, { kills: 1 })];
    assert.ok(below < 0.25 * kill, `${String(below)} for the limits, ${String(kill)} for one kill`);
    assert.ok(above > kill, `given up with a little more than ten of the shortest clears: ${String(above)}, ${String(kill)} for one kill`);
  });

  void test(`after a kill it is given up as soon as the clears left do not fit: ${what}`, () => {
    const run = runOf(one);
    const limit = later * run.seconds;
    const proven = leastOf(run, limit);
    let left = limit;
    let fought = 0;
    for (const seconds of clearsOf(run)) {
      if ((KILLS - fought) * proven > left) break;
      left -= seconds;
      fought++;
    }
    assert.ok(fought > 0 && fought < KILLS - 1 && left > 0, `given up after ${String(fought)} kills`);
    assert.equal(run.under(limit).gaveUp, true);
    // A few hits for the limits, and no fight after the last one needed.
    const [asked, fights] = [run.workUnder(limit), run.workUnder(Infinity, { kills: fought })];
    assert.ok(asked <= fights + 15, `${String(asked)} with the limits, ${String(fights)} for ${String(fought)} kills`);
  });
}

void test('a run of two kills is asked with the status stacks its whole time can hold', () => {
  // Viral and Electricity: a ceiling made for a kill's share of a group's seconds holds fewer Viral stacks, and would refuse the run too early.
  const run = runOf({ input: { weapon: 'Soma Prime', mods: mods('Serration', 'Cryo Rounds', 'Infected Clip', 'Stormbringer', 'Split Chamber') }, kills: 2, targets: GROUP_SIZE, enemy: 'Charger', level: 90 });
  checkFits(run, 'two kills');
  const edge = 2 * leastOf(run, run.seconds);
  const kill = run.workUnder(Infinity, { kills: 1 });
  assert.ok(run.workUnder(edge * 0.99) < 0.5 * kill && run.workUnder(edge * 1.01) > kill, `${String(edge)} s of ${String(run.seconds)} s`);
});

void test('what one pull takes from each enemy beside the target: the health side of its Electricity, Gas and Blast', () => {
  const { build, scaled } = runOf({ input: { weapon: 'Hek', mods: [] }, ...GROUP });
  const entry = (type: 'electricity' | 'gas' | 'blast' | 'heat', dps: number, ticks: number) => ({ ...defined(hitEnemy(game, { ...build, forcedProcs: [{ type, chance: 1, requiresCrit: false }] }, scaled).dot.find((dot) => dot.type === type)), dps, ticks, procsPerSecond: 3 });
  const hit = { dot: [entry('electricity', 60, 6), entry('gas', 40, 4), entry('blast', 8, 1), entry('heat', 1000, 6)] };
  const spread = (statusDurationBonus: number) => defined(spreadPerPull({ ...build, statusDurationBonus }, { hit, pulls: 2 }, { targets: 2, health: 1 }));
  assert.deepEqual(spread(1), { chain: 50, tick: 10, burst: 40, blastProcs: 1.5, fuse: 3 });
  // A status never lasts less than a tenth of its time.
  assert.ok(Math.abs(spread(-2).fuse - 0.15) < 1e-12);
});

const NOTHING: [string, RunCase][] = [
  ['Primary Debilitate', { input: { weapon: 'Amprex', mods: AMPREX, arcanes: ['Primary Debilitate'] }, ...GROUP }],
  ['an enemy without health', { input: { weapon: 'Amprex', mods: AMPREX }, ...GROUP, enemy: 'Corpus Tech', health: 0 }],
  ['one target', { input: { weapon: 'Amprex', mods: AMPREX }, ...GROUP, targets: 1 }],
  ['less than two targets', { input: { weapon: 'Amprex', mods: AMPREX }, ...GROUP, targets: 1.9 }],
  ['no group', { input: { weapon: 'Amprex', mods: AMPREX }, kills: KILLS }],
  ["a kitgun's zone", { input: { weapon: 'Catchmoon / Gibber / Bashrack', mods: [], arcanes: ['Residual Malodor'] }, ...GROUP, enemy: 'Charger', level: 20 }],
  ['Exodia Force', { input: { weapon: 'Balla / Kroostra / Vargeet Jai II', mods: mods('Pressure Point'), arcanes: ['Exodia Force'] }, ...GROUP, enemy: 'Corpus Tech', level: 30 }],
  ['overspheres', { input: { weapon: 'Corecracker', mods: [] }, ...GROUP, level: 30 }],
];
for (const [what, one] of NOTHING) {
  void test(`nothing is claimed about the clears with ${what}`, () => {
    const run = runOf(one);
    assert.equal(leastOf(run, 1.2 * run.seconds), 0);
    checkFits(run, what);
  });
}

void test('Secondary Irradiate does not enter a clear, so its runs are given up by their clears', () => {
  const run = runOf({ input: { weapon: 'Lex Prime', mods: mods('Heated Charge', 'Convulsion'), arcanes: ['Secondary Irradiate'] }, ...GROUP });
  checkFits(run, 'Secondary Irradiate');
  const least = leastOf(run, 1.2 * run.seconds);
  assert.ok(least > 1.5 * defined(run.whole.timeToKill));
  for (const seconds of clearsOf(run)) assert.ok(seconds >= least);
});

void test('whole enemies are counted, in groups of any size', () => {
  const soma = { input: { weapon: 'Soma Prime', mods: mods('Serration', 'Stormbringer') }, kills: KILLS };
  const least = [2, 3, 8].map((targets) => {
    const run = runOf({ ...soma, targets });
    checkFits(run, `${String(targets)} enemies`);
    return leastOf(run, 1000);
  });
  assert.ok(least[0] < least[1] && least[1] < least[2], least.join(' '));
  assert.equal(leastOf(runOf({ ...soma, targets: 2.9 }), 1000), least[0]);
});

void test('a fight that leaves the time grid may carry more than its pulls: it counts as no more than the grid less a reload', () => {
  // Past its 48 steps a fight books the rate of the last one through its reloads, here of a minute each.
  const slow = weapon({ gas: 1000, heat: 25, critChance: 0, critMultiplier: 1, fireRate: 10, magazineSize: 150, reloadTime: 60 }, { name: 'Slow Reloader' });
  const world = { ...game, weapons: { ...game.weapons, [slow.name]: slow } };
  const run = runOf({ input: { weapon: slow.name, mods: [] }, kills: 2, targets: GROUP_SIZE, enemy: 'Charger', level: 1, health: 1_872_000, world });
  assert.ok(defined(run.whole.timeToKill) > 2 * GRID_SECONDS);
  const least = leastOf(run, 1.2 * run.seconds);
  assert.ok(least > 0 && least <= GRID_SECONDS - 60, String(least));
  checkFits(run, slow.name);
});

const SHAPES: (Shape & { enemy: string; level: number; close: number })[] = [
  { weapon: 'Kohm', always: ['Incendiary Coat', 'Chilling Grasp'], enemy: 'Bombard', level: 60, close: 10 },
  { weapon: 'Ignis Wraith', always: ['Infected Clip', 'Galvanized Chamber'], enemy: 'Charger', level: 100, close: 10 },
  { weapon: 'Soma Prime', always: ['Stormbringer', 'Galvanized Aptitude'], enemy: 'Corpus Tech', level: 80, close: 1 },
  { weapon: 'Amprex', always: ['Hellfire', 'Infected Clip'], enemy: 'Bombard', level: 80, close: 1 },
];
for (const { enemy, level, close, ...shape } of SHAPES) {
  void test(`random builds: no run that fits is given up, no clear is shorter than proven: ${shape.weapon}`, (t) => {
    const plan = planOf(shape.weapon, [], { objective: 'group', kills: KILLS, enemy, level });
    assert.equal(scaledFor(plan).enemy.name, enemy);
    let near = 0;
    for (const { mods: set } of drawn(shape, plan, seeded(24))) {
      const run = runOf({ input: { weapon: shape.weapon, mods: set }, ...GROUP, enemy, level });
      const what = JSON.stringify(run.options.input);
      assert.deepEqual(run.under(run.seconds * (1 + 1e-8)), run.whole, what);
      const least = leastOf(run, run.seconds);
      const shortest = Math.min(...clearsOf(run));
      assert.ok(least > 0 && least <= shortest, `${what}: a clear of ${String(shortest)} s, at least ${String(least)} s are claimed`);
      if (least > 0.7 * shortest) near++;
    }
    t.diagnostic(`${String(near)} of 40 are close`);
    assert.ok(near >= close, `only ${String(near)} of 40 clears come close to what is proven`);
  });
}
