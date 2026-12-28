/**
 * An enemy that counts the work done against it, for tests that a bound saves work. In its own file because it needs the
 * engine: every test imports builders.ts, and tools that pick the affected tests follow the imports.
 */
import type { EnemyData } from '../src/types.ts';
import { StepRates } from '../src/engine/step-rates.ts';

const counts = new WeakMap<EnemyData, { reads: number }>();

/* A step priced from its fight's shared part reads no health class: it counts as the hit it replaces, once and again for each status that ticks. */
const step = Object.getOwnPropertyDescriptor(StepRates.prototype, 'at')?.value as (this: StepRates, ...args: Parameters<StepRates['at']>) => ReturnType<StepRates['at']>;
StepRates.prototype.at = function counting(this: StepRates, ...args) {
  const count = counts.get(this.scaled.enemy);
  if (count) count.reads += 1 + this.dots.length;
  return step.apply(this, args);
};

/** The enemy, with a count of the work done against it: a priced hit reads its health class, once and again for each status that ticks. */
export function countedEnemy({ healthClass, ...rest }: EnemyData): { enemy: EnemyData; work: () => number } {
  const count = { reads: 0 };
  const enemy = Object.defineProperty({ ...rest }, 'healthClass', { enumerable: true, get: () => { count.reads++; return healthClass; } }) as EnemyData;
  counts.set(enemy, count);
  return { enemy, work: () => count.reads };
}
