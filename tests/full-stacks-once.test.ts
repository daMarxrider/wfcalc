/**
 * A run's proven minimum prices the build at its on-kill caps (atFullStacks). A build already there is not resolved
 * again for it (only once without the stacks); one below its caps is, or the minimum would be too slow and lose a good build.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { fewestRunSeconds, hitEnemy } from '../src/engine/damage.ts';
import type { ModData, Snapshot } from '../src/types.ts';

const plain = loadSnapshot();
const STACKING = 'Galvanized Chamber';

/** The snapshot, with a count of how often the on-kill mod's effects are read: every resolved build reads them. */
function countedSnapshot(): { snapshot: Snapshot; reads: () => number } {
  let reads = 0;
  const { effects, ...rest } = plain.mods[STACKING];
  const mod = Object.defineProperty({ ...rest }, 'effects', { enumerable: true, get: () => { reads++; return effects; } }) as ModData;
  return { snapshot: { ...plain, mods: { ...plain.mods, [STACKING]: mod } }, reads: () => reads };
}

const buildAt = (extra: Partial<Build>): Build => ({
  weapon: 'Acceltra Prime', mods: ['Serration', STACKING, 'Vital Sense', 'Point Strike'].map((name) => ({ name })),
  arcanes: [{ name: 'Primary Merciless', rank: 5 }], ...extra,
});

/** Reads of the mod's effects that the proven minimum of a 10-kill run costs on top of the resolved build. */
function minimumOf(extra: Partial<Build>): { seconds: number; real: number; reads: number } {
  const { snapshot, reads } = countedSnapshot();
  const input = buildAt(extra);
  const build = resolveBuild(snapshot, input);
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies['Corrupted Heavy Gunner'], 200);
  const options = { steadyStatus: true, kills: 10, input };
  const before = reads();
  const seconds = fewestRunSeconds(snapshot, build, scaled, { ...options, limit: 1000 });
  const cost = reads() - before;
  const { timeToKill } = hitEnemy(snapshot, build, scaled, options);
  assert.ok(timeToKill !== null);
  return { seconds, real: 10 * timeToKill, reads: cost };
}

void test('a build at every on-kill cap is not resolved again for its proven minimum', () => {
  const max = minimumOf({ stackMode: 'max' });
  const between = minimumOf({ stackMode: 'custom', conditions: { onKill: 1 } });
  assert.ok(max.reads > 0, 'the build without its stacks is not looked at');
  assert.ok(between.reads > max.reads, `reads: ${String(between.reads)} between none and the caps, ${String(max.reads)} at them`);
  assert.ok(max.seconds > 0 && max.seconds <= max.real, `${String(max.seconds)} s proven, ${String(max.real)} s real`);
});

void test('a build below its on-kill caps gets the minimum of the build at them, not its own', () => {
  const max = minimumOf({ stackMode: 'max' });
  const below = minimumOf({ stackMode: 'custom' });
  assert.ok(Math.abs(below.seconds / max.seconds - 1) < 1e-9, `${String(below.seconds)} s below the caps, ${String(max.seconds)} s at them`);
  assert.ok(below.seconds <= below.real);
});
