/** What the tests of the limits on a run of kills share: one build's run, priced to its end and under limits, with a count of the work done on it. */
import assert from 'node:assert/strict';
import { resolveBuild, type Build, type BuildMod, type ResolvedBuild } from '../src/engine/build.ts';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import { hitEnemy, type EnemyHit, type HitOptions } from '../src/engine/damage.ts';
import type { ScaledEnemy } from '../src/engine/enemy.ts';
import { pricedOnce } from '../src/engine/pruning.ts';
import type { Snapshot } from '../src/types.ts';
import { defined } from './builders.ts';
import { countedEnemy } from './counted-enemy.ts';
import { game } from './leaf-ceiling-check.ts';

export const mods = (...names: string[]): BuildMod[] => names.map((name) => ({ name }));

export interface RunCase { input: Build; kills: number; enemy?: string; level?: number; targets?: number; /** Health in place of the enemy's own. */ health?: number; world?: Snapshot }
export interface Run {
  build: ResolvedBuild; scaled: ScaledEnemy; options: HitOptions;
  /** The run priced to its end, and the seconds a limit on it counts: of all its clears, or of its kills without a group. */
  whole: EnemyHit; seconds: number;
  under: (giveUpSeconds: number, options?: HitOptions) => EnemyHit;
  /** The work of pricing it with a limit. */
  workUnder: (giveUpSeconds: number, options?: HitOptions) => number;
}

export function runOf({ input, kills, enemy = 'Bombard', level = 40, targets, health, world = game }: RunCase): Run {
  const counted = countedEnemy(world.enemies[enemy]);
  const plain = scaleTarget(world, {}, counted.enemy, level);
  const scaled = health === undefined ? plain : { ...plain, health };
  const build = resolveBuild(world, input);
  assert.ok(pricedOnce(world, input, build), 'a limit is only safe where the first run is the score');
  const options = { steadyStatus: true, kills, input, targets };
  const under = (giveUpSeconds: number, more: HitOptions = {}): EnemyHit => hitEnemy(world, build, scaled, { ...options, giveUpSeconds, ...more });
  const workUnder = (giveUpSeconds: number, more?: HitOptions): number => {
    const before = counted.work();
    under(giveUpSeconds, more);
    return counted.work() - before;
  };
  const whole = hitEnemy(world, build, scaled, options);
  return { build, scaled, options, whole, seconds: kills * (whole.groupTimeToKill ?? defined(whole.timeToKill)), under, workUnder };
}

/** Limits just above the real seconds of a run and well above them: it is priced to the same bits. */
export function checkFits({ whole, seconds, under }: Run, what: string): void {
  for (const factor of [1 + 1e-8, 1 + 1e-6, 1.001, 1.02, 1.1, 1.5]) assert.deepEqual(under(seconds * factor), whole, `${what}: given up with ${String(factor)} times the seconds it takes`);
}
