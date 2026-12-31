/** The simulated re-rank grows until no later build can beat the best simulations (#230). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, bruteForceFromCombinations, planBruteForce, runShard, type ScoredCombination } from '../src/engine/bruteforce.ts';
import { leastEstimate, MAX_KEPT, MIN_MARGIN, marginFor, mayBeat, simulateUntilSafe, simulationRatio, type Kept } from '../src/engine/rerank.ts';
import { roomReaching } from '../src/engine/riven-search.ts';
import { noKillBelow, roomRateScale } from '../src/engine/room.ts';
import { wholeRounds } from './builders.ts';

const build = (score: number, name: string): ScoredCombination => ({ mods: [{ name }], score });
const names = (builds: ScoredCombination[]): string[] => builds.map((b) => b.mods[0].name);

/** `count` builds named b0.. with estimates 100 x decay^i; the simulation says what `sims` says (by name, else the estimate). */
function fixture(count: number, sims: Record<string, number> = {}, decay = 0.7): {
  walks: number[]; simulated: string[][]; walk: (keep: number) => Promise<Kept>; simulate: (s: ScoredCombination[]) => Promise<ScoredCombination[]>;
} {
  const all = Array.from({ length: count }, (_, i) => build(100 * decay ** i, `b${String(i)}`));
  const walks: number[] = [];
  const simulated: string[][] = [];
  return {
    walks, simulated,
    walk: (keep) => { walks.push(keep); return Promise.resolve({ top: all.slice(0, keep), complete: all.length < keep }); },
    simulate: (slice) => {
      simulated.push(names(slice));
      return Promise.resolve(slice.map((b) => ({ ...b, score: sims[b.mods[0].name] ?? b.score })));
    },
  };
}

void test('a build the estimate put outside the first keep, that simulates best, is found by widening the walk', async () => {
  // Chunk 2, keep 8, estimates fall 3% a build. b10 (estimate 73.7) simulates to 85, above the 60 of b0 to b9.
  const f = fixture(60, { ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`b${String(i)}`, 60])), b10: 85 }, 0.97);
  const result = await simulateUntilSafe({ chunk: 2, limit: 1, walk: f.walk, simulate: f.simulate });
  assert.deepEqual(f.walks, [8, MAX_KEPT]);
  assert.ok(names(result.ranked).includes('b10'));
  assert.equal(Math.max(...result.ordered.map((b) => b.score)), 85);
  assert.equal(result.proven, true);
  assert.deepEqual(names(result.ranked), names(result.ordered));
});

void test('it stops at the first chunk when the next estimate is clearly below the best simulation', async () => {
  const f = fixture(40, { b0: 100 });
  const result = await simulateUntilSafe({ chunk: 2, limit: 1, walk: f.walk, simulate: f.simulate });
  assert.deepEqual(f.simulated, [['b0', 'b1']]);
  assert.deepEqual(f.walks, [8]);
  assert.equal(result.proven, true);
});

void test('the limit-th best simulation is the bar, not the best', async () => {
  const sims = { b0: 100, b1: 1, b2: 1, b3: 1, b4: 1, b5: 1, b6: 1, b7: 1, b8: 1, b9: 1, b10: 1, b11: 1, b12: 1, b13: 1, b14: 1, b15: 1, b16: 1 };
  const one = fixture(40, sims);
  const first = await simulateUntilSafe({ chunk: 2, limit: 1, walk: one.walk, simulate: one.simulate });
  const three = fixture(40, sims);
  const third = await simulateUntilSafe({ chunk: 2, limit: 3, walk: three.walk, simulate: three.simulate });
  assert.equal(first.ranked.length, 2);
  // Third place is a 1: builds go on until an estimate x 1.2 falls below 1 (estimate 0.83: b13).
  assert.ok(third.ranked.length >= 14, `simulated on for the third place: ${String(third.ranked.length)}`);
});

void test('the margin follows the worst simulated / estimate ratio seen', async () => {
  // b1 (estimate 97) simulates at 3x: the margin becomes 3.3. With a fixed 1.2 it stops after the first chunk.
  const f = fixture(80, { b1: 291 }, 0.97);
  const result = await simulateUntilSafe({ chunk: 2, limit: 1, walk: f.walk, simulate: f.simulate });
  assert.equal(result.ranked.length, 6);
  assert.equal(result.proven, true);
});

void test('it ends with the list, whose last walk was complete, and an empty list simulates nothing', async () => {
  const f = fixture(6, { b0: 1, b1: 1, b2: 1, b3: 1, b4: 1, b5: 1 });
  const result = await simulateUntilSafe({ chunk: 4, limit: 1, walk: f.walk, simulate: f.simulate });
  assert.equal(result.ordered.length, 6);
  assert.deepEqual(f.simulated, [['b0', 'b1', 'b2', 'b3'], ['b4', 'b5']]);
  assert.equal(result.proven, true);
  const empty = fixture(0);
  assert.deepEqual((await simulateUntilSafe({ chunk: 4, limit: 1, walk: empty.walk, simulate: empty.simulate })).ordered, []);
});

void test('the cap stops the widening and says the order is not proven', async () => {
  const f = fixture(1000, {}, 0.999);
  const result = await simulateUntilSafe({ chunk: 2, limit: 1, walk: f.walk, simulate: f.simulate, cap: 32 });
  assert.equal(result.proven, false);
  assert.equal(result.kept, 32);
  assert.deepEqual(f.walks, [8, 32]);
});

void test('a list that runs out is widened once, straight to the cap: two walks however far the winner is', async () => {
  // b40 (estimate 100 x 0.97^40) is far outside the first keep of 8 and simulates best; stepping 8, 32, 128 would take three walks.
  const f = fixture(200, { ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`b${String(i)}`, 30])), b40: 80 }, 0.97);
  const result = await simulateUntilSafe({ chunk: 2, limit: 1, walk: f.walk, simulate: f.simulate });
  assert.deepEqual(f.walks, [8, MAX_KEPT]);
  assert.ok(names(result.ranked).includes('b40'));
  assert.equal(result.proven, true);
});

void test('an aborted signal stops between chunks', async () => {
  const f = fixture(40, { b0: 1 });
  const controller = new AbortController();
  const simulate = (slice: ScoredCombination[]): Promise<ScoredCombination[]> => { controller.abort(new Error('stopped')); return f.simulate(slice); };
  await assert.rejects(simulateUntilSafe({ chunk: 2, limit: 1, walk: f.walk, simulate, signal: controller.signal }), /stopped/);
  assert.equal(f.simulated.length, 1);
});

void test('ratios and the margin handle zero, negative and infinite scores', () => {
  assert.equal(simulationRatio(2, 3), 1.5);
  assert.equal(simulationRatio(2, -Infinity), 0);
  assert.equal(simulationRatio(0, 5), null);
  assert.equal(simulationRatio(-Infinity, 5), null);
  assert.equal(simulationRatio(2, Number.NaN), null);
  assert.equal(marginFor(0), MIN_MARGIN);
  assert.equal(marginFor(2), 2.2);
  // Nothing simulated yet to beat, and a build that never kills (-Infinity) cannot beat a finite one.
  assert.ok(mayBeat(1, -Infinity, 1.2));
  assert.ok(!mayBeat(-Infinity, 1, 1.2));
  assert.ok(mayBeat(10, 12, 1.2));
  assert.ok(!mayBeat(10, 12.01, 1.2));
});

/** Hek vs Corpus Tech (the ttk tests below, and the CPU walk); the group case that needs widening is `far`. */
const hek = { weapon: 'Hek', enemy: 'Corpus Tech', level: 150, pool: 11, objective: 'group' as const, simulate: true, limit: 1 };
/**
 * Amprex vs Bombard level 200, group, pool 11: since #240 the group estimate follows the simulation, and Hek's
 * winner (once rank 79) now sits in the first few; this one's simulated winner is estimate rank 32 of 120, past
 * the first keep of 20 a first chunk of 5 gives. With whole rounds per tick: at half rounds (#464) its winner is first in the estimate too.
 */
const far = { weapon: 'Amprex', enemy: 'Bombard', level: 200, pool: 11, objective: 'group' as const, simulate: true, limit: 1 };
const simulatedIn = (notes: string[]): number => Number(/the best (\d+) were simulated/.exec(notes.join('\n'))?.[1]);

void test('a simulated search whose winner is far down the estimate order finds it from a tiny first chunk', async () => {
  const snapshot = wholeRounds(loadSnapshot(), 'Amprex');
  const plan = planBruteForce(snapshot, far);
  const candidates = new Set(plan.candidates);
  const combinations = runShard(snapshot, plan, { limit: 120 }).top.map((top) => top.mods.map((mod) => mod.name).filter((name) => candidates.has(name)));
  const gpu = { combinations: combinations.length, elapsedMs: 0 };
  const small = await bruteForceFromCombinations(snapshot, { ...far, rerank: 5 }, combinations, gpu);
  const wide = await bruteForceFromCombinations(snapshot, { ...far, rerank: 120 }, combinations, gpu);
  assert.equal(simulatedIn(wide.notes), 120);
  assert.deepEqual(small.builds[0].mods, wide.builds[0].mods);
  assert.ok(simulatedIn(small.notes) > 32, `the note counts the builds really simulated: ${String(simulatedIn(small.notes))}`);
  assert.equal(simulatedIn(small.notes) % 5, 0, 'whole chunks of the first size are simulated');
  assert.ok(!small.notes.some((note) => note.includes('best guess')));
});

void test('the first chunk is the pool size: a search proven early simulates whole chunks of it', async () => {
  const snapshot = loadSnapshot();
  const request = { ...hek, objective: 'ttk' as const, kills: 1 };
  const plan = planBruteForce(snapshot, request);
  const candidates = new Set(plan.candidates);
  const combinations = runShard(snapshot, plan, { limit: 120 }).top.map((top) => top.mods.map((mod) => mod.name).filter((name) => candidates.has(name)));
  const result = await bruteForceFromCombinations(snapshot, { ...request, rerank: 10 }, combinations, { combinations: combinations.length, elapsedMs: 0 });
  const count = simulatedIn(result.notes);
  assert.equal(count % 10, 0);
  assert.ok(count >= 10 && count < 120, `proven before the list ended: ${String(count)}`);
});


void test('the CPU search widens its walk too: a tiny first chunk simulates past its first keep and finds the same winner', async () => {
  // Hek vs Corpus Tech, ttk of one kill, 9 mods in the pool, walked on the CPU: a first chunk of 5 keeps 20 builds.
  const request = { ...hek, objective: 'ttk' as const, kills: 1, pool: 9, workers: 1 };
  const small = await bruteForce(loadSnapshot(), { ...request, rerank: 5 });
  const wide = await bruteForce(loadSnapshot(), { ...request, rerank: 200 });
  assert.deepEqual(small.builds[0].mods, wide.builds[0].mods);
  assert.ok(simulatedIn(small.notes) > 20, `widened past the first keep of 20: ${String(simulatedIn(small.notes))}`);
});

void test('the least estimate is exactly where mayBeat turns, on the mission\'s scale too', () => {
  const layouts = 8;
  const scale = roomRateScale(layouts);
  const limit = noKillBelow(layouts);
  assert.equal(leastEstimate(-Infinity, 1.2, scale, roomReaching(layouts)), -Infinity);
  // Rooms without a kill, one just past the first kill, and full ones.
  for (const target of [0.2 * limit, 0.9 * limit, 1 / layouts, 0.9, 1.1, 5, 50]) {
    const least = leastEstimate(target, 1.2, scale, roomReaching(layouts));
    const open = (estimate: number): boolean => mayBeat(scale.most(estimate), scale.least(target), 1.2);
    assert.ok(open(least * (1 + 1e-9)), `closed at ${String(least)} for ${String(target)}`);
    assert.ok(!open(least * (1 - 1e-9)), `open below ${String(least)} for ${String(target)}`);
  }
});
