/**
 * The further bounds from one fight of a run (run-bound.ts MoreFightBounds; docs/performance_research.md, appendix B,
 * sections 12 and 13): a run that fits its limit is never given up, the riven picker's rows do not change, and where a
 * bound says something, less is priced.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { hitEnemy, type EnemyHit, type HitOptions } from '../src/engine/damage.ts';
import { pricedOnce } from '../src/engine/pruning.ts';
import { rivenPicker, type RivenPickerRequest } from '../src/engine/riven-picker.ts';
import { RIVEN_ATTRIBUTES } from '../src/engine/riven.ts';
import type { EnemyData } from '../src/types.ts';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();
const named = (names: string[]): { name: string }[] => names.map((name) => ({ name }));
type Bounds = HitOptions['fightBounds'];

interface Target { enemy: string; level: number; kills: number; overguard?: number }
interface Run { label: string; seconds: number; at: (limit: number, fightBounds: Bounds) => EnemyHit; workAt: (limit: number, fightBounds: Bounds) => number }

/** The enemy, with a count of the work done against it: a priced hit reads its health class, once and again for each status that ticks. */
function countedEnemy(name: string): { enemy: EnemyData; work: () => number } {
  let reads = 0;
  const { healthClass, ...rest } = snapshot.enemies[name];
  const enemy = Object.defineProperty({ ...rest }, 'healthClass', { enumerable: true, get: () => { reads++; return healthClass; } }) as EnemyData;
  return { enemy, work: () => reads };
}

/** A run of kills: its real seconds, and what it does (and how much work that is) under a limit. `more`: the rest of the build, its stack mode say. */
function runOf(weapon: string, mods: string[], { enemy, level, kills, overguard }: Target, more: Partial<Build> = {}): Run | null {
  const input: Build = { weapon, mods: named(mods), ...more };
  const build = resolveBuild(snapshot, input);
  if (!pricedOnce(snapshot, input, build)) return null;
  const counted = countedEnemy(enemy);
  const plain = scaleTarget(snapshot, {}, counted.enemy, level);
  const scaled = overguard === undefined ? plain : { ...plain, overguard: plain.health * overguard };
  const at = (limit: number, fightBounds: Bounds): EnemyHit => hitEnemy(snapshot, build, scaled, { steadyStatus: true, kills, input, giveUpSeconds: limit, fightBounds });
  const { timeToKill } = hitEnemy(snapshot, build, scaled, { steadyStatus: true, kills, input });
  if (timeToKill === null) return null;
  const workAt = (limit: number, fightBounds: Bounds): number => {
    const before = counted.work();
    at(limit, fightBounds);
    return counted.work() - before;
  };
  const stacks = more.stackMode ?? 'as counted';
  return { label: `${weapon}: ${mods.join('+')} vs ${enemy} ${String(level)}, ${String(kills)} kills, stacks ${stacks}`, seconds: kills * timeToKill, at, workAt };
}

/** A run is never given up at a limit it fits, and keeps its score to the last digit. */
function assertFits(run: Run, fightBounds: Bounds): void {
  for (const share of [1 + 1e-9, 1.005, 1.02, 1.1, 1.3, 1.6]) {
    const hit = run.at(share * run.seconds, fightBounds);
    assert.ok(!hit.gaveUp, `${run.label}: takes ${String(run.seconds)} s, given up at ${String(share)} times that`);
    assert.equal(hit.timeToKill, run.at(share * run.seconds, false).timeToKill, run.label);
  }
}

const RUNS: [string, string[]][] = [
  ['Ignis Wraith', ['Serration', 'Hellfire']], ['Tonkor', ['Serration', 'Hellfire', 'Cryo Rounds']], ['Kuva Bramma', ['Serration', 'Split Chamber', 'Vital Sense']],
  ['Hek', ['Primed Point Blank', "Hell's Chamber", 'Toxic Barrage']], ['Hek', ['Primed Point Blank', 'Scattering Inferno', 'Frigid Blast', 'Galvanized Hell']],
  ['Hek', ['Primed Point Blank', 'Scattering Inferno', 'Incendiary Coat']],
  ['Soma Prime', ['Serration', 'Hunter Munitions', 'Stormbringer', 'Point Strike']], ['Soma Prime', ['Serration', 'Galvanized Chamber', 'Infected Clip', 'Cryo Rounds']],
  ['Soma Prime', ['Serration', 'Galvanized Chamber', 'Galvanized Aptitude', 'Hellfire', 'Malignant Force']],
  ['Nikana Prime', ['Pressure Point', 'Fever Strike', 'Organ Shatter']], ['Paris Prime', ['Serration', 'Hellfire', 'Malignant Force', 'Split Chamber']],
  ['Tonkor', ['Primed Fast Hands', 'Vile Acceleration', 'Hellfire', 'Thermite Rounds']],
];
const TARGETS: Target[] = [
  { enemy: 'Bombard', level: 60, kills: 10 }, { enemy: 'Bombard', level: 20, kills: 3, overguard: 0.5 }, { enemy: 'Corpus Tech', level: 40, kills: 2 },
  { enemy: 'Elite Crewman', level: 50, kills: 5 }, { enemy: 'Charger', level: 90, kills: 10 },
];
const runs = RUNS.flatMap(([weapon, mods]) => TARGETS.flatMap((target) => [runOf(weapon, mods, target) ?? [], runOf(weapon, mods, target, { stackMode: 'max' }) ?? []].flat()));

/** The work of all runs at `share` of their seconds. */
const workOf = (list: Run[], share: number, fightBounds: Bounds): number => list.reduce((sum, { seconds, workAt }) => sum + workAt(share * seconds, fightBounds), 0);

void test('the first fight as a floor: no run is given up at a limit it fits', () => {
  assert.ok(runs.length > 80, `${String(runs.length)} runs`);
  for (const run of runs) assertFits(run, { firstFight: true });
});

void test('the first fight as a floor: runs that take 1.02 times their limit are less work than with claims 1 and 2 alone', () => {
  // Just past the limit is where the floor tells: further out, claims 1 and 2 give most runs up before their first fight.
  const alone = workOf(runs, 1 / 1.02, true);
  const withFloor = workOf(runs, 1 / 1.02, { firstFight: true });
  assert.ok(withFloor < 0.97 * alone, `${String(withFloor)} of ${String(alone)}`);
});

void test('the first fight says nothing past its first magazine: a Tonkor that reloads mid-fight starts faster elsewhere in the cycle', () => {
  // Fights that outlast the first magazine are up to 3.7% shorter from mid-cycle (appendix B, section 7): ten times the first fight is more than the run.
  const run = defined(runOf('Tonkor', ['Primed Fast Hands', 'Vile Acceleration', 'Hellfire', 'Thermite Rounds'], { enemy: 'Bombard', level: 80, kills: 10 }));
  const first = defined(runOf('Tonkor', ['Primed Fast Hands', 'Vile Acceleration', 'Hellfire', 'Thermite Rounds'], { enemy: 'Bombard', level: 80, kills: 1 }));
  assert.ok(10 * first.seconds > 1.005 * run.seconds, `first fight ${String(first.seconds)} s, run ${String(run.seconds)} s`);
  assertFits(run, { firstFight: true });
});

const GALVANIZED = ['Serration', 'Galvanized Chamber', 'Galvanized Aptitude', 'Hellfire', 'Malignant Force'];

void test('a run that starts below its on-kill caps takes its floor from the fight at the caps, not from its own first fight', () => {
  // Its later fights, at more stacks, are faster than its first: ten times the first fight is more than the run.
  const run = defined(runOf('Soma Prime', GALVANIZED, { enemy: 'Bombard', level: 60, kills: 10 }));
  const first = defined(runOf('Soma Prime', GALVANIZED, { enemy: 'Bombard', level: 60, kills: 1 }));
  assert.ok(10 * first.seconds > 1.02 * run.seconds, `first fight ${String(first.seconds)} s, run ${String(run.seconds)} s`);
  assertFits(run, { firstFight: true });
});

void test('the fight at the caps is priced for the floor alone, and pays for itself in a run that is too slow', () => {
  const run = defined(runOf('Soma Prime', GALVANIZED, { enemy: 'Charger', level: 90, kills: 10 }));
  // A run that fits pays for the extra fight.
  assert.ok(run.workAt(1.3 * run.seconds, { firstFight: true }) > run.workAt(1.3 * run.seconds, true));
  assert.ok(run.workAt(run.seconds / 1.3, { firstFight: true }) < run.workAt(run.seconds / 1.3, true));
});

void test('no fight is priced for a floor that ends with a short first magazine: a bow below its caps', () => {
  const run = defined(runOf('Paris Prime', ['Serration', 'Galvanized Chamber', 'Hellfire'], { enemy: 'Bombard', level: 60, kills: 10 }));
  for (const share of [1.3, 1 / 1.3]) assert.equal(run.workAt(share * run.seconds, { firstFight: true }), run.workAt(share * run.seconds, true));
  assertFits(run, { firstFight: true });
});

void test('the first fight says nothing with Cold procs: a longer cut of its last step can deal less', () => {
  // The freeze takes no procs and leaves three stacks, so the kill is not past every cut that falls short: with Cold let in, this run was given up at its own seconds.
  const run = defined(runOf('Kohm', ['Primed Chilling Grasp', 'Primed Ammo Stock'], { enemy: 'Heavy Gunner', level: 50, kills: 2 }));
  assertFits(run, { firstFight: true });
  assert.equal(run.workAt(run.seconds / 1.2, { firstFight: true }), run.workAt(run.seconds / 1.2, true));
});

void test('one fight within both limits: no run is given up at a limit it fits, whatever the factor', () => {
  // Every third run, so each weapon and each target is in: the factor only moves the two limits.
  for (const pair of [1.05, 2, 6]) for (const run of runs.filter((_, i) => i % 3 === 0)) assertFits(run, { pair });
});

void test('one fight within both limits: a Slash bow with many kills is given up before a fight that claims 1 and 2 let through', () => {
  // The one kind of run found in 12,000 where the pair tells: its ticks make claim 1 loose, its reloads claim 2.
  const run = defined(runOf('Paris Prime', ['Serration', 'Hunter Munitions', 'Vital Sense', 'Point Strike'], { enemy: 'Charger', level: 20, kills: 10 }));
  for (const pair of [1.2, 1.5]) {
    assertFits(run, { pair });
    assert.ok(run.workAt(0.8 * run.seconds, { pair }) < run.workAt(0.8 * run.seconds, true));
  }
});

void test('one fight within both limits: a factor of 1 or less asks nothing', () => {
  const run = runs[0];
  for (const pair of [1, 0.5, 0]) assert.equal(run.workAt(run.seconds / 1.3, { pair }), run.workAt(run.seconds / 1.3, true));
});

const without = (kept: string[]): string[] => RIVEN_ATTRIBUTES.map((attribute) => attribute.id).filter((id) => !kept.includes(id));
const some = {
  level: 150, kills: 10, limit: 4, workers: 1, swaps: false, replaceRiven: true,
  rivenExclude: without(['damage', 'multishot', 'crit-chance', 'crit-damage', 'reload', 'status-duration', 'heat', 'zoom']), rivenExcludeMalus: without(['reload']),
};
// `work`: what the floor does to the work of the pick. In a pick this small a fight priced for the floor alone can cost more than it saves ('any').
const PICKS: { what: string; work: 'less' | 'same' | 'any'; request: RivenPickerRequest }[] = [
  { what: 'every status on a shotgun', work: 'any', request: { ...some, weapon: 'Hek', enemy: 'Bombard', mods: named(['Toxic Barrage', 'Scattering Inferno', "Hell's Chamber", 'Primed Point Blank', 'Scattered Justice']) } },
  { what: 'a rifle at its on-kill caps, kills per minute', work: 'less', request: { ...some, weapon: 'Soma Prime', enemy: 'Bombard', level: 60, objective: 'kpm', base: { stackMode: 'max' }, mods: named(['Malignant Force', 'Galvanized Chamber', 'Serration', 'Vile Acceleration', 'Vital Sense', 'Critical Delay']) } },
  { what: 'a rifle below its on-kill caps', work: 'any', request: { ...some, weapon: 'Soma Prime', enemy: 'Bombard', level: 60, mods: named(['Malignant Force', 'Galvanized Chamber', 'Serration', 'Vital Sense', 'Critical Delay']) } },
  { what: 'a rifle without on-kill stacks', work: 'less', request: { ...some, weapon: 'Soma Prime', enemy: 'Bombard', level: 60, mods: named(['Primed Cryo Rounds', 'Malignant Force', 'Serration', 'Vital Sense']) } },
  { what: 'Cold, where the floor says nothing', work: 'same', request: { ...some, weapon: 'Soma Prime', enemy: 'Bombard', level: 60, rivenExclude: without(['damage', 'multishot', 'crit-chance', 'crit-damage', 'reload', 'zoom']), mods: named(['Primed Cryo Rounds', 'Serration', 'Vital Sense']) } },
  { what: 'a melee weapon', work: 'less', request: { ...some, weapon: 'Nikana Prime', enemy: 'Bombard', mods: named(['Primed Fever Strike', 'Molten Impact', 'Condition Overload', 'Primed Pressure Point', 'Organ Shatter']) } },
];
for (const { what, work, request } of PICKS) {
  void test(`riven picker: the same rows with the first fight as a floor, for less work where it tells: ${what}`, async () => {
    const name = defined(request.enemy);
    const pick = async (fightBounds: Bounds): Promise<{ rows: unknown; work: number }> => {
      const { enemy, work } = countedEnemy(name);
      const { picks, replacedCounts, evaluated, baseline } = await rivenPicker({ ...snapshot, enemies: { ...snapshot.enemies, [name]: enemy } }, { ...request, fightBounds });
      return { rows: { picks, replacedCounts, evaluated, baseline }, work: work() };
    };
    const alone = await pick(true);
    const withFloor = await pick({ firstFight: true });
    assert.deepEqual(withFloor.rows, alone.rows);
    if (work === 'less') assert.ok(withFloor.work < alone.work, `${String(withFloor.work)} of ${String(alone.work)}`);
    if (work === 'same') assert.equal(withFloor.work, alone.work);
    // Both further bounds at once change no row either.
    assert.deepEqual((await pick({ firstFight: true, pair: 2 })).rows, alone.rows);
  });
}
