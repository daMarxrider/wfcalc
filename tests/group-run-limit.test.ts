/**
 * A group run is given up by its kills' share of the seconds only when it spreads nothing (docs/performance_research.md, appendix C,
 * section 23): never one that fits, and one that does not fit sooner than by its clears alone.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuild, type Build, type BuildMod } from '../src/engine/build.ts';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import { GROUP_SIZE, hitEnemy, type EnemyHit, type HitOptions } from '../src/engine/damage.ts';
import type { ScaledEnemy } from '../src/engine/enemy.ts';
import { killShare } from '../src/engine/group-share.ts';
import { pricedOnce } from '../src/engine/pruning.ts';
import type { Snapshot } from '../src/types.ts';
import { defined } from './builders.ts';
import { countedEnemy } from './counted-enemy.ts';
import { game } from './leaf-ceiling-check.ts';

const KILLS = 5;
const mods = (...names: string[]): BuildMod[] => names.map((name) => ({ name }));

const GROUP = { targets: GROUP_SIZE };

interface Case { what: string; input: Build; enemy: string; level: number; overguard?: number }
interface Run { whole: EnemyHit; /** Seconds of all its clears. */ clears: number; under: (giveUpSeconds: number, options?: HitOptions) => EnemyHit; work: () => number }

/** A build's group run, priced to its end and under limits, with a count of the work done on it. */
function runOf({ what, input, enemy, level, overguard }: Case, { targets, world = game, health, kills = KILLS }: { targets: number | undefined; world?: Snapshot; health?: number; kills?: number } = GROUP): Run {
  const counted = countedEnemy(world.enemies[enemy]);
  const plain = scaleTarget(world, { overguard }, counted.enemy, level);
  const scaled: ScaledEnemy = health === undefined ? plain : { ...plain, health };
  const build = resolveBuild(world, input);
  assert.ok(pricedOnce(world, input, build), `${what}: a limit is only safe where the first run is the score`);
  const under = (giveUpSeconds?: number, options: HitOptions = {}): EnemyHit => hitEnemy(world, build, scaled, { steadyStatus: true, kills, input, targets, giveUpSeconds, ...options });
  const whole = under();
  const each = defined(whole.timeToKill, `${what}: a kill`);
  return { whole, clears: kills * (whole.groupTimeToKill ?? each), under, work: counted.work };
}

/** A run under limits just above and just below its real seconds: priced to the same bits where it fits. */
function checkLimits(what: string, { whole, clears, under }: Run): void {
  for (const factor of [1 + 1e-8, 1 + 1e-6, 1.001, 1.02, 1.3, 2]) assert.deepEqual(under(clears * factor), whole, `${what}: given up with ${String(factor)} times the seconds it takes`);
  for (const factor of [1 - 1e-6, 0.99]) {
    // The last kill is not asked about once it is priced: a run just too long may also finish.
    const late = under(clears * factor);
    if (!late.gaveUp) assert.deepEqual(late, whole);
  }
  assert.equal(under(clears / 4).gaveUp, true, what);
}

const QUIET: Case[] = [
  { what: 'a shotgun', input: { weapon: 'Hek', mods: mods('Point Blank', "Hell's Chamber") }, enemy: 'Bombard', level: 30 },
  { what: 'a rifle on shields', input: { weapon: 'Soma Prime', mods: mods('Serration', 'Infected Clip', 'Cryo Rounds') }, enemy: 'Corpus Tech', level: 30 },
  { what: 'on-kill stacks it earns', input: { weapon: 'Soma Prime', mods: mods('Serration', 'Galvanized Chamber'), arcanes: ['Primary Merciless'] }, enemy: 'Bombard', level: 30 },
  { what: 'on-kill stacks it starts with', input: { weapon: 'Soma Prime', mods: mods('Serration', 'Galvanized Chamber'), conditions: { onKill: true } }, enemy: 'Bombard', level: 30 },
  { what: 'melee, which never reloads', input: { weapon: 'Nikana Prime', mods: mods('Pressure Point', 'Fever Strike') }, enemy: 'Bombard', level: 30 },
  { what: 'a beam that chains without Electricity', input: { weapon: 'Atomos', mods: mods('Hornet Strike') }, enemy: 'Bombard', level: 30 },
  { what: 'an explosion without Blast', input: { weapon: 'Acceltra Prime', mods: mods('Serration') }, enemy: 'Bombard', level: 30 },
  { what: 'Overguard', input: { weapon: 'Lex Prime', mods: mods('Hornet Strike', 'Pathogen Rounds') }, enemy: 'Bombard', level: 30, overguard: 4000 },
  { what: 'a zaw', input: { weapon: 'Balla / Kroostra / Vargeet Jai II', mods: mods('Pressure Point') }, enemy: 'Bombard', level: 10 },
  { what: 'a kitgun', input: { weapon: 'Rattleguts / Haymaker / Splat', mods: mods('Hornet Strike') }, enemy: 'Bombard', level: 10 },
];

/** Builds whose clear is shorter than one kill for each enemy: a limit on a fifth of the seconds is wrong for each of them. */
const SPREADING: Case[] = [
  { what: 'Electricity', input: { weapon: 'Soma Prime', mods: mods('Stormbringer', 'Serration') }, enemy: 'Bombard', level: 30 },
  { what: 'Gas', input: { weapon: 'Soma Prime', mods: mods('Hellfire', 'Infected Clip', 'Serration') }, enemy: 'Bombard', level: 30 },
  { what: 'Blast', input: { weapon: 'Kohm', mods: mods('Incendiary Coat', 'Chilling Grasp') }, enemy: 'Bombard', level: 30 },
  { what: 'a guaranteed Electricity status', input: { weapon: 'Simulor', mods: [] }, enemy: 'Bombard', level: 30 },
  { what: 'a beam that chains, with Electricity', input: { weapon: 'Amprex', mods: [] }, enemy: 'Bombard', level: 30 },
  { what: 'an explosion with Blast', input: { weapon: 'Tonkor', mods: mods('Serration') }, enemy: 'Charger', level: 20 },
  { what: "a kitgun's zone", input: { weapon: 'Catchmoon / Gibber / Bashrack', mods: [], arcanes: ['Residual Malodor'] }, enemy: 'Charger', level: 20 },
  { what: 'Exodia Force on a zaw', input: { weapon: 'Balla / Kroostra / Vargeet Jai II', mods: mods('Pressure Point'), arcanes: ['Exodia Force'] }, enemy: 'Corpus Tech', level: 30 },
  { what: "Corecracker's overspheres", input: { weapon: 'Corecracker', mods: [] }, enemy: 'Bombard', level: 30 },
  { what: 'Melee Scourge', input: { weapon: 'Nikana Prime', mods: mods('Pressure Point'), arcanes: ['Melee Scourge'] }, enemy: 'Bombard', level: 30 },
  { what: 'Secondary Encumber', input: { weapon: 'Lex Prime', mods: mods('Hornet Strike'), arcanes: ['Secondary Encumber'] }, enemy: 'Charger', level: 20 },
  { what: 'Primary Debilitate', input: { weapon: 'Braton Prime', mods: mods('Hellfire', 'Stormbringer', 'Serration'), arcanes: ['Primary Debilitate'] }, enemy: 'Bombard', level: 60 },
  { what: 'Electricity on a zaw', input: { weapon: 'Balla / Kroostra / Vargeet Jai II', mods: mods('Pressure Point', 'Shocking Touch') }, enemy: 'Bombard', level: 30 },
  { what: 'Electricity on a kitgun', input: { weapon: 'Rattleguts / Haymaker / Splat', mods: mods('Convulsion', 'Hornet Strike') }, enemy: 'Bombard', level: 10 },
];

for (const one of QUIET) {
  void test(`a run that spreads nothing is only given up when it does not fit: ${one.what}`, () => {
    const run = runOf(one);
    assert.ok(Math.abs(run.clears / (KILLS * GROUP_SIZE * defined(run.whole.timeToKill)) - 1) < 1e-12, 'it spreads');
    checkLimits(one.what, run);
  });

  void test(`it is given up before its first fight, as its kills are for a fifth of the seconds: ${one.what}`, () => {
    const group = runOf(one);
    const kills = runOf(one, { targets: undefined });
    const limit = group.clears / 5;
    const count = ({ under, work }: Run, seconds: number, options?: HitOptions): number => {
      const before = work();
      assert.equal(under(seconds, options).gaveUp, true, one.what);
      return work() - before;
    };
    // The same questions with the same seconds: the same work, and none of it on a fight.
    const asked = count(group, limit);
    assert.equal(asked, count(kills, killShare(limit, GROUP_SIZE)));
    const before = group.work();
    group.under(Infinity, { kills: 1 });
    assert.ok(asked < 0.5 * (group.work() - before), `${String(asked)} for the limits, ${String(group.work() - before)} for one kill`);
  });
}

for (const one of SPREADING) {
  void test(`a run that spreads is only given up when its clears do not fit: ${one.what}`, () => {
    const run = runOf(one);
    assert.ok(run.clears < 0.99 * KILLS * GROUP_SIZE * defined(run.whole.timeToKill), `it clears in ${String(run.clears / KILLS / defined(run.whole.timeToKill))} kills`);
    checkLimits(one.what, run);
  });
}

void test('Secondary Irradiate only raises the group damage per second, and its runs keep the limits of one kill', () => {
  const one: Case = { what: 'Secondary Irradiate', input: { weapon: 'Lex Prime', mods: mods('Heated Charge', 'Convulsion'), arcanes: ['Secondary Irradiate'] }, enemy: 'Bombard', level: 30 };
  checkLimits(one.what, runOf(one));
});

void test('groups of other sizes are asked about their own number of kills', () => {
  for (const targets of [2, 3, 8, 2.9]) {
    const run = runOf(QUIET[0], { targets });
    assert.ok(Math.abs(run.clears / (KILLS * Math.floor(targets) * defined(run.whole.timeToKill)) - 1) < 1e-12);
    checkLimits(`${String(targets)} enemies`, run);
  }
});

void test('without a group the seconds are those of the kills', () => {
  for (const targets of [undefined, 1]) for (const one of QUIET) checkLimits(one.what, runOf(one, { targets }));
});

void test('an enemy without health has no clear: the seconds are those of the kills', () => {
  const run = runOf({ what: 'shields only', input: { weapon: 'Soma Prime', mods: mods('Serration') }, enemy: 'Corpus Tech', level: 60 }, { ...GROUP, health: 0 });
  assert.equal(run.whole.groupTimeToKill, null);
  checkLimits('shields only', run);
});

void test('a type a build only deals with on-kill stacks counts as spreading', () => {
  const storm = game.mods.Stormbringer;
  const [effect] = storm.effects;
  const world: Snapshot = { ...game, mods: { ...game.mods, 'Late Storm': { ...storm, name: 'Late Storm', id: 'Late Storm', effects: [{ ...effect, value: 3, raw: '+300% Electricity for 20s. Stacks up to 5x.', condition: 'onKill', maxStacks: 5 }] } } };
  const one: Case = { what: 'on-kill Electricity', input: { weapon: 'Soma Prime', mods: mods('Late Storm', 'Serration') }, enemy: 'Bombard', level: 30 };
  const run = runOf(one, { ...GROUP, world });
  // Its first kill spreads nothing, the later ones do.
  const first = run.under(Infinity, { kills: 1 });
  assert.ok(Math.abs(defined(first.groupTimeToKill) / defined(first.timeToKill) / GROUP_SIZE - 1) < 1e-12);
  assert.ok(run.clears < 0.95 * KILLS * GROUP_SIZE * defined(run.whole.timeToKill));
  checkLimits(one.what, run);
});

void test('one fight is stopped at its share of the seconds left, not at all of them', () => {
  // The limits on a whole run say nothing of this one. Its trigger never stops, so a fight ends at the first step past its seconds.
  const run = runOf({ what: 'melee', input: { weapon: 'Nikana Prime', mods: mods('Pressure Point', 'Fever Strike', 'Galvanized Steel') }, enemy: 'Corpus Tech', level: 100 }, { ...GROUP, kills: 2 });
  const each = defined(run.whole.timeToKill);
  const work = (kills: number): number => {
    const before = run.work();
    assert.equal(run.under(kills * each * GROUP_SIZE).gaveUp, true);
    return run.work() - before;
  };
  // Seconds for 0.9 kills: the first fight is not finished. For 1.05 kills: it is, and the second does not fit.
  const [stopped, finished] = [work(0.9), work(1.05)];
  assert.ok(stopped > 10 && stopped < finished, `${String(stopped)} against ${String(finished)}`);
});
