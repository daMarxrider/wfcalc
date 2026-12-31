/** The effects of #457 in the GPU's reduced model (JS copy; tests/gpu-browser.test.ts holds the shader against it). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, bruteForceFromCombinations, gpuPlan, scoreCombinations, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { gpuModel } from '../src/engine/gpu-model.ts';
import { cpuSearch, devicePipeline, gpuSearch, P, proxyScore } from '../src/web/gpu-search.js';
import { byCodeUnit } from '../src/sort.ts';
import { defined } from './builders.ts';
import { EFFECTS } from './gpu-effects-cases.ts';

const snapshot = loadSnapshot();
const key = (names: readonly string[]): string => [...names].sort(byCodeUnit).join();

for (const [name, request] of EFFECTS) {
  void test(`the reduced model scores every build like the exact ranking: ${name}`, () => {
    // Builds of four mods: few enough to score every one, and the fights are long enough for reloads to count.
    const model = { ...gpuModel(snapshot, request, 5000), slots: 4 };
    const top = cpuSearch(model).map(({ combo, score }) => ({ score, names: combo.map((i) => model.candidates[i]) }));
    assert.ok(top.length >= 100, `only ${String(top.length)} builds`);
    const fixed = new Set((request.fixed ?? []).map(String));
    const exact = new Map(scoreCombinations(snapshot, gpuPlan(snapshot, request), top.map(({ names }) => names), 5000, { prune: false }).top
      .map((build) => [key(build.mods.map((entry) => entry.name).filter((entry) => !fixed.has(entry))), build.score]));
    for (const { score, names } of top) {
      const ratio = score / defined(exact.get(key(names)));
      assert.ok(Math.abs(ratio - 1) < 0.02, `proxy/exact ${String(ratio)}: ${names.join(', ')}`);
    }
    // The best build is at the very top of the shortlist.
    const best = Math.max(...exact.values());
    const place = top.findIndex(({ names }) => exact.get(key(names)) === best);
    assert.ok(place >= 0 && place < 20, `the best build is number ${String(place + 1)} of ${String(top.length)}`);
  });
}

void test('Lex Prime with Secondary Enervate: the example of #457', () => {
  const request = { weapon: 'Lex Prime', enemy: 'Bombard', level: 150, pool: 60, simulate: false, limit: 1, workers: 1, form: 'normal' as const, base: { arcanes: ['Secondary Enervate'] } };
  const model = gpuModel(snapshot, request, 1);
  const proxy = (names: string[]): number => proxyScore(model, names.map((name) => model.candidates.indexOf(name)));
  const exact = (names: string[]): number => scoreCombinations(snapshot, gpuPlan(snapshot, request), [names], 1).top[0].score;
  for (const added of ['Primed Target Cracker', 'Primed Pistol Gambit']) {
    assert.ok(model.candidates.includes(added), added);
    const gain = (score: (names: string[]) => number): number => score(['Hornet Strike', added]) / score(['Hornet Strike']);
    assert.ok(Math.abs(gain(proxy) / gain(exact) - 1) < 1e-3, `${added}: ${String(gain(proxy))} instead of ${String(gain(exact))}`);
  }
});

void test('a build without these effects skips them', () => {
  for (const weapon of ['Soma Prime', 'Lex Prime', 'Nikana Prime']) assert.equal(gpuModel(snapshot, { weapon, enemy: 'Bombard' }, 1).params[P.lateStats], 0);
  assert.equal(gpuModel(snapshot, defined(EFFECTS.find(([name]) => name === 'Melee Duplicate'))[1], 1).params[P.lateStats], 1);
});

const EIGHT = ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Hellfire', 'Stormbringer', 'Infected Clip', 'Cryo Rounds'];
/** A browser with a GPU that must not be used. */
async function withIdleGpu<T>(run: () => Promise<T>): Promise<T> {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { gpu: { requestAdapter: () => Promise.resolve({ info: { description: 'test' } }) } } });
  try {
    return await run();
  } finally {
    if (before) Object.defineProperty(globalThis, 'navigator', before);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
}

for (const [label, fixed, base] of [
  ['eight fixed mods', EIGHT, {}],
  ['seven and a riven', EIGHT.slice(1), { riven: { stats: ['damage', 'multishot'], roll: 1 } }],
] as [string, string[], BruteForceRequest['base']][]) {
  void test(`with every slot fixed the GPU search returns the one build: ${label}`, async () => {
    const request = { weapon: 'Soma Prime', enemy: 'Bombard', level: 100, simulate: false, limit: 1, workers: 1, form: 'normal' as const, fixed, base };
    const model = gpuModel(snapshot, request, 100);
    assert.equal(model.slots, 0);
    const found = await withIdleGpu(() => gpuSearch(model));
    assert.deepEqual(found.winners.map(({ combo }) => combo), [[]]);
    const [onCpu, onGpu] = [await bruteForce(snapshot, request), await bruteForceFromCombinations(snapshot, request, [[]], { combinations: model.combinations, elapsedMs: 0 })];
    assert.equal(onGpu.builds.length, 1);
    assert.equal(onGpu.builds[0].timeToKill, onCpu.builds[0].timeToKill);
    assert.deepEqual(onGpu.builds[0].mods, onCpu.builds[0].mods);
  });
}

/** An adapter whose devices note when they are destroyed. */
function countingAdapter(): { adapter: unknown; destroyed: string[]; made: () => number; lose: (index: number) => void } {
  const destroyed: string[] = [];
  const losers: (() => void)[] = [];
  const adapter = {
    limits: { maxStorageBufferBindingSize: 1 },
    requestDevice: () => {
      const id = String(losers.length);
      const lost = new Promise<void>((resolve) => { losers.push(resolve); });
      return Promise.resolve({
        id, lost, destroy: () => { destroyed.push(id); },
        createShaderModule: ({ code }: { code: string }) => ({ getCompilationInfo: () => Promise.resolve({ messages: code.includes('broken') ? [{ type: 'error', lineNum: 1, message: 'no' }] : [] }) }),
        createComputePipelineAsync: () => Promise.resolve({}),
      });
    },
  };
  return { adapter, destroyed, made: () => losers.length, lose: (index) => { losers[index](); } };
}

void test('two searches with different shaders keep a device each, and each is used again', async () => {
  const { adapter, destroyed, made, lose } = countingAdapter();
  const [search, riven] = await Promise.all([devicePipeline(adapter, 'search'), devicePipeline(adapter, 'riven')]);
  assert.notEqual(search.device, riven.device);
  assert.deepEqual(destroyed, []);
  // Two at once with the same shader share one device.
  const again = await Promise.all([devicePipeline(adapter, 'search'), devicePipeline(adapter, 'search')]);
  assert.ok(again.every(({ device }) => device === search.device) && made() === 2);
  // A lost device is made anew; the other one stays.
  lose(0);
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.notEqual((await devicePipeline(adapter, 'search')).device, search.device);
  assert.equal((await devicePipeline(adapter, 'riven')).device, riven.device);
});

void test('a shader that does not compile is tried again the next time', async () => {
  const { adapter, destroyed, made } = countingAdapter();
  await assert.rejects(devicePipeline(adapter, 'broken'), /WebGPU shader/);
  await assert.rejects(devicePipeline(adapter, 'broken'), /WebGPU shader/);
  assert.ok(made() === 2 && destroyed.length === 2);
});
