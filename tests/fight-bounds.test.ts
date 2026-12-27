/**
 * The bounds from one fight of a run (docs/performance_research.md, appendix B, HitOptions.fightBounds): a run that fits its limit is
 * never given up, the rows of the riven picker do not change, and less is priced.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { hitEnemy, type CollectedFight, type EnemyHit } from '../src/engine/damage.ts';
import { pricedOnce } from '../src/engine/pruning.ts';
import { cannotKill, GRID_SECONDS, killSlack, tickSecondsBy, type FightCeiling } from '../src/engine/run-bound.ts';
import { rivenPicker, setKey, type RivenPickerRequest } from '../src/engine/riven-picker.ts';
import { RIVEN_ATTRIBUTES } from '../src/engine/riven.ts';
import type { EnemyData } from '../src/types.ts';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();
const named = (names: string[]): { name: string }[] => names.map((name) => ({ name }));

interface Target { enemy: string; level: number; kills: number; overguard?: number }
interface Run { label: string; seconds: number; at: (limit: number, fightBounds?: boolean) => EnemyHit; workAt: (limit: number, fightBounds: boolean) => number }

/** The enemy, with a count of the work done against it: a priced hit reads its health class, once and again for each status that ticks. */
function countedEnemy(name: string): { enemy: EnemyData; work: () => number } {
  let reads = 0;
  const { healthClass, ...rest } = snapshot.enemies[name];
  const enemy = Object.defineProperty({ ...rest }, 'healthClass', { enumerable: true, get: () => { reads++; return healthClass; } }) as EnemyData;
  return { enemy, work: () => reads };
}

/** A run of kills: its real seconds, and what it does (and how much work that is) under a limit. */
function runOf(weapon: string, mods: string[], { enemy, level, kills, overguard }: Target): Run | null {
  const input: Build = { weapon, mods: mods.map((name) => ({ name })) };
  const build = resolveBuild(snapshot, input);
  if (!pricedOnce(snapshot, input, build)) return null;
  const counted = countedEnemy(enemy);
  const plain = scaleTarget(snapshot, {}, counted.enemy, level);
  const scaled = overguard === undefined ? plain : { ...plain, overguard: plain.health * overguard };
  const at = (limit: number, fightBounds = true): EnemyHit => hitEnemy(snapshot, build, scaled, { steadyStatus: true, kills, input, giveUpSeconds: limit, fightBounds });
  const { timeToKill } = hitEnemy(snapshot, build, scaled, { steadyStatus: true, kills, input });
  if (timeToKill === null) return null;
  const workAt = (limit: number, fightBounds: boolean): number => {
    const before = counted.work();
    at(limit, fightBounds);
    return counted.work() - before;
  };
  return { label: `${weapon}: ${mods.join('+')} vs ${enemy} ${String(level)}, ${String(kills)} kills`, seconds: kills * timeToKill, at, workAt };
}

/** A run is never given up at a limit it fits, and keeps its score to the last digit. */
function assertFits(run: Run): void {
  for (const share of [1 + 1e-9, 1.02, 1.1, 1.3, 1.6]) {
    const hit = run.at(share * run.seconds);
    assert.ok(!hit.gaveUp, `${run.label}: takes ${String(run.seconds)} s, given up at ${String(share)} times that`);
    assert.equal(hit.timeToKill, run.at(share * run.seconds, false).timeToKill, run.label);
  }
}

void test('Heat ticks from the middle of a step on, not from its own time: Ignis Wraith is not given up at 1.02 times its seconds', () => {
  assertFits(defined(runOf('Ignis Wraith', ['Serration'], { enemy: 'Corpus Tech', level: 30, kills: 2 })));
});

void test('Blast lands at four times the rate of its quarter second: Tonkor is not given up at 1.02 times its seconds', () => {
  assertFits(defined(runOf('Tonkor', ['Heavy Caliber', 'Serration'], { enemy: 'Charger', level: 40, kills: 2 })));
});

void test('the most tick-seconds of a status, at one pull a second', () => {
  const integral = (seconds: number): number => (seconds > 0 ? seconds ** 2 / 2 : 0);
  // Heat's grid steps of a 2 s fight, by hand: [1, 1.5], [1.5, 1.75] and [1.75, 2], each read at its midpoint.
  const heat = 0.5 * 1.25 + 0.25 * 1.625 + 0.25 * 1.875;
  assert.ok(tickSecondsBy('heat', 2, integral) >= heat);
  assert.ok(tickSecondsBy('heat', 2, integral) < 1.25 * heat);
  assert.equal(tickSecondsBy('heat', 1, integral), 0);
  // A magazine that ends in the middle of the step [1, 1.5]: read there, the step sees all of it, more than the time's own integral over the step.
  const oneMagazine = (seconds: number): number => (seconds <= 1.25 ? integral(seconds) : integral(1.25) + 1.25 * (seconds - 1.25));
  assert.ok(tickSecondsBy('heat', 1.5, oneMagazine) >= 0.5 * 1.25);
  assert.equal(tickSecondsBy('blast', 1.75, integral), 4 * integral(0.25));
  assert.equal(tickSecondsBy('slash', 3, integral), 2);
  assert.equal(tickSecondsBy('toxin', 3, integral), 2);
  assert.equal(tickSecondsBy('electricity', 3, integral), 4.5);
  assert.equal(tickSecondsBy('gas', 3, integral), 4.5);
});

void test('the slack of a kill is added, so a fight of a few milliseconds has it too', () => {
  assert.ok(killSlack(0.001) >= 1e-6 * 0.5);
  assert.ok(killSlack(80) >= 1e-6 * 10);
});

void test('one fight: its pulls and each status on the layer where it weighs most, against the pools', () => {
  const ceiling: FightCeiling = {
    most: { pools: { overguard: 0, shield: 100, health: 100 }, direct: { overguard: 0, shield: 10, health: 10, bypass: 0 }, dot: { shield: 0, health: 0 }, heatPerSecond: { shield: 0, health: 0 }, heatSeconds: 6 },
    ticking: [],
  };
  assert.ok(cannotKill(ceiling, 19, () => 0));
  assert.ok(!cannotKill(ceiling, 20, () => 0));
  // Electricity that only ticks on the shields and Slash, a second later, on the health: 5 pulls deal 50, their ticks the other 150.
  // One maximum over the summed ticks would count half of them (the hole of #407's bound, docs/performance_research.md, appendix A) and ask for 8 pulls.
  const ticking: FightCeiling['ticking'] = [{ type: 'electricity', ticks: 6, shield: 5, health: 0 }, { type: 'slash', ticks: 6, shield: 0, health: 5 }];
  assert.ok(!cannotKill({ ...ceiling, ticking }, 5, () => 15));
  assert.ok(cannotKill({ ...ceiling, ticking }, 5, () => 12));
});

void test('a fight stays on its time grid for GRID_SECONDS, whatever its Status Duration, with a Heat chain or without', () => {
  const plain = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 100);
  const endless = { ...plain, health: 1e15 };
  for (const mods of [['Serration'], ['Serration', 'Hellfire']]) {
    const build = resolveBuild(snapshot, { weapon: 'Soma Prime', mods: named(mods) });
    // Bonuses from the lowest factor (0.1) on; at 1.26 the breaks cost the most.
    for (const statusDurationBonus of [-0.9, -0.5, 0, 0.41, 1.26, 3, 20]) {
      const collect: CollectedFight[] = [];
      hitEnemy(snapshot, { ...build, statusDurationBonus }, endless, { steadyStatus: true, collect });
      const trace = defined(defined(collect[0].fight).trace);
      // The start, 48 steps and the kill at the settled rate.
      assert.equal(trace.length, 50);
      assert.ok(trace[48].t > GRID_SECONDS, `${mods.join('+')} ${String(statusDurationBonus)}: leaves the grid at ${String(trace[48].t)} s`);
    }
  }
});

void test('nothing is asked about a fight that may leave its time grid, the seconds without fire included', () => {
  const { enemy, work } = countedEnemy('Bombard');
  // 100 s of reload: a run of 2 kills in 150 s has a fight of 75 s, and both may end 100 s past the grid's end.
  const build = { ...resolveBuild(snapshot, { weapon: 'Soma Prime', mods: named(['Serration']) }), reloadTime: 100 };
  const scaled = scaleTarget(snapshot, {}, enemy, 10);
  const workAt = (giveUpSeconds: number, fightBounds: boolean): number => {
    const before = work();
    hitEnemy(snapshot, build, scaled, { steadyStatus: true, kills: 2, giveUpSeconds, fightBounds });
    return work() - before;
  };
  assert.equal(workAt(150, true), workAt(150, false));
  // Short enough for the grid: asked, for a hit or two more in a run that fits.
  assert.ok(workAt(60, true) > workAt(60, false));
});

const RUNS: [string, string[]][] = [
  ['Ignis Wraith', ['Serration', 'Hellfire']], ['Tonkor', ['Serration', 'Hellfire', 'Cryo Rounds']], ['Kuva Bramma', ['Serration', 'Split Chamber', 'Vital Sense']],
  ['Hek', ['Primed Point Blank', "Hell's Chamber", 'Toxic Barrage']], ['Hek', ['Primed Point Blank', 'Scattering Inferno', 'Frigid Blast', 'Galvanized Hell']],
  ['Soma Prime', ['Serration', 'Hunter Munitions', 'Stormbringer', 'Point Strike']], ['Soma Prime', ['Serration', 'Galvanized Chamber', 'Infected Clip', 'Cryo Rounds']],
  ['Nikana Prime', ['Pressure Point', 'Fever Strike', 'Organ Shatter']], ['Paris Prime', ['Serration', 'Hellfire', 'Malignant Force', 'Split Chamber']],
];
const TARGETS: Target[] = [
  { enemy: 'Bombard', level: 60, kills: 10 }, { enemy: 'Bombard', level: 20, kills: 3, overguard: 0.5 }, { enemy: 'Corpus Tech', level: 40, kills: 2 },
  { enemy: 'Elite Crewman', level: 50, kills: 5 }, { enemy: 'Charger', level: 90, kills: 10 },
];
const runs = RUNS.flatMap(([weapon, mods]) => TARGETS.flatMap((target) => runOf(weapon, mods, target) ?? []));

void test('no run is given up at a limit it fits', () => {
  assert.ok(runs.length > 35, `${String(runs.length)} runs`);
  for (const run of runs) assertFits(run);
});

void test('runs that take 1.4 times their limit are less work', () => {
  let without = 0;
  let withBounds = 0;
  for (const { seconds, workAt } of runs) {
    without += workAt(seconds / 1.4, false);
    withBounds += workAt(seconds / 1.4, true);
  }
  assert.ok(withBounds < 0.7 * without, `${String(withBounds)} of ${String(without)}`);
});

const without = (kept: string[]): string[] => RIVEN_ATTRIBUTES.map((attribute) => attribute.id).filter((id) => !kept.includes(id));
const some = {
  level: 150, kills: 10, limit: 4, workers: 1, swaps: false, replaceRiven: true,
  rivenExclude: without(['damage', 'multishot', 'crit-chance', 'crit-damage', 'reload', 'status-duration', 'heat', 'zoom']), rivenExcludeMalus: without(['reload']),
};
// Short kills: in longer ones the statuses reach their caps early and one fight says no more than the run.
const PICKS: { what: string; request: RivenPickerRequest }[] = [
  { what: 'every status on a shotgun', request: { ...some, weapon: 'Hek', enemy: 'Bombard', mods: named(['Toxic Barrage', 'Primed Chilling Grasp', 'Scattering Inferno', "Hell's Chamber", 'Primed Point Blank', 'Scattered Justice']) } },
  { what: 'on-kill stacks, kills per minute', request: { ...some, weapon: 'Soma Prime', enemy: 'Bombard', level: 60, objective: 'kpm', mods: named(['Primed Cryo Rounds', 'Malignant Force', 'Galvanized Chamber', 'Serration', 'Vile Acceleration', 'Vital Sense', 'Critical Delay']) } },
  { what: 'Heat and Blast, damage per second, the riven in any slot', request: { ...some, weapon: 'Tonkor', enemy: 'Charger', level: 100, objective: 'dps', replaceRiven: false, mods: named(['Serration', 'Hellfire', 'Cryo Rounds', 'Split Chamber']) } },
  { what: 'shields and a beam', request: { ...some, weapon: 'Ignis Wraith', enemy: 'Corpus Tech', kills: 4, mods: named(['Serration', 'Hellfire', 'Split Chamber']) } },
  { what: 'a bow', request: { ...some, weapon: 'Paris Prime', enemy: 'Bombard', mods: named(['Serration', 'Split Chamber', 'Vital Sense', 'Point Strike', 'Hellfire']) } },
  { what: 'a melee weapon', request: { ...some, weapon: 'Nikana Prime', enemy: 'Bombard', mods: named(['Vicious Frost', 'Primed Fever Strike', 'Molten Impact', 'Condition Overload', 'Primed Pressure Point', 'Organ Shatter']) } },
];
for (const { what, request } of PICKS) {
  void test(`riven picker: the same rows with the bounds and without, for less work: ${what}`, async () => {
    const name = defined(request.enemy);
    const pick = async (asked: RivenPickerRequest): Promise<{ rows: unknown; work: number }> => {
      const { enemy, work } = countedEnemy(name);
      const { picks, replacedCounts, evaluated, baseline } = await rivenPicker({ ...snapshot, enemies: { ...snapshot.enemies, [name]: enemy } }, asked);
      return { rows: { picks, replacedCounts, evaluated, baseline }, work: work() };
    };
    const off = await pick({ ...request, fightBounds: false });
    const on = await pick({ ...request, fightBounds: true });
    assert.deepEqual(on.rows, off.rows);
    assert.ok(on.work < off.work, `${String(on.work)} of ${String(off.work)}`);
    // On unless turned off, by itself or with all pruning.
    assert.equal((await pick(request)).work, on.work);
  });
}

/** The rows a shortlist of `sets` sets of positives can read: down to the best row of the last set. */
function readable(rows: { stats: string[]; score: number }[], sets: number): unknown[] {
  const best = new Map<string, number>();
  for (const { stats, score } of rows) {
    const key = setKey(stats);
    if (!best.has(key) && best.size < sets) best.set(key, score);
  }
  assert.equal(best.size, sets);
  const floor = Math.min(...best.values());
  return rows.filter(({ score }) => score >= floor);
}

void test('the riven search\'s shortlist reads the same rows with the bounds and without, for less work', async () => {
  const sets = 3;
  const { request } = PICKS[0];
  const pick = async (fightBounds: boolean): Promise<{ picks: unknown[]; largest: unknown[]; work: number }> => {
    const { enemy, work } = countedEnemy('Bombard');
    const { picks, largest } = await rivenPicker({ ...snapshot, enemies: { ...snapshot.enemies, Bombard: enemy } }, { ...request, limit: 48, largest: 12, shortlist: { sets, ran: [] }, fightBounds });
    return { picks: readable(picks, sets), largest: readable(defined(largest), sets), work: work() };
  };
  const off = await pick(false);
  const on = await pick(true);
  assert.deepEqual([on.picks, on.largest], [off.picks, off.largest]);
  assert.ok(on.work < off.work, `${String(on.work)} of ${String(off.work)}`);
});
