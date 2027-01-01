/** For the tests of the GPU model's short cuts: the models they apply to, every build of four mods, and broken copies of the code. */
import { readFileSync } from 'node:fs';
import { loadSnapshot } from '../src/data.ts';
import type { BruteForceRequest } from '../src/engine/bruteforce.ts';
import { gpuModel, type GpuModel } from '../src/engine/gpu-model.ts';
import { defined } from './builders.ts';
import * as copy from '../src/web/gpu-search.js';

const snapshot = loadSnapshot();
const FIGHT = { enemy: 'Bombard', level: 150, pool: 11, simulate: true, kills: 1, limit: 1, workers: 1 };

/** Four mods a build: few enough to price every one, and the fights are long enough for reloads to count. */
export const fourMods = (request: Partial<BruteForceRequest> & { weapon: string }, reloadTiming = false): GpuModel =>
  ({ ...gpuModel(snapshot, { ...FIGHT, ...request }, 20, { reloadTiming }), slots: 4 });

const MAX = { stackMode: 'max' as const };
const AIMING = { ...MAX, conditions: { aiming: 1 } };
const PLATED = { ...MAX, arcanes: ['Primary Plated Round'] };
/** Made when first asked for, then kept. */
const once = <T>(make: () => T): (() => T) => { let made: T | undefined; return () => (made ??= make()); };
export const MODELS = {
  plated: once(() => fourMods({ weapon: 'Latron Prime', base: PLATED })),
  platedRun: once(() => fourMods({ weapon: 'Latron Prime', kills: 10, base: PLATED })),
  awakening: once(() => fourMods({ weapon: 'Lex Prime', base: { ...AIMING, warframeArcanes: ['Arcane Awakening'] } }, true)),
  springLoaded: once(() => fourMods({ weapon: 'Latron Prime', fixed: ['Spring-Loaded Chamber'], base: AIMING }, true)),
  overdrive: once(() => fourMods({ weapon: 'Athodai', base: { ...MAX, hit: 'head' } })),
  blight: once(() => fourMods({ weapon: 'Hek', base: { ...MAX, arcanes: ['Primary Blight'] } })),
};

/** The builds of a model: every combination of its slots. */
export function builds(model: GpuModel): number[][] {
  const pick = (size: number, from: number): number[][] => (size === 0 ? [[]]
    : Array.from({ length: model.candidates.length - from }, (_, i) => from + i).flatMap((first) => pick(size - 1, first + 1).map((rest) => [first, ...rest])));
  return pick(model.slots, 0);
}

export const names = (model: GpuModel, combo: number[]): string => combo.map((i) => model.candidates[i]).join(', ');

/** The code of gpu-search.js with one piece replaced: the test that guards the piece must fail on it. */
export async function broken(from: string, to: string): Promise<typeof copy> {
  const code = readFileSync(new URL('../src/web/gpu-search.js', import.meta.url), 'utf8');
  if (code.split(from).length !== 2) throw new Error(`not once in gpu-search.js: ${from}`);
  return await import(`data:text/javascript;base64,${Buffer.from(code.replace(from, () => to)).toString('base64')}`) as typeof copy;
}

const scored = new WeakMap<GpuModel, { combo: number[]; score: number }[]>();
/** Every build of a model that can kill, with its score by the unchanged code and without a bar. */
export function scoredBuilds(model: GpuModel): { combo: number[]; score: number }[] {
  const known = scored.get(model) ?? builds(model).map((combo) => ({ combo, score: copy.proxyScore(model, combo) })).filter(({ score }) => score > 0);
  scored.set(model, known);
  return known;
}

/** Builds a copy loses or changes when each one is priced against a bar just under its own score: the first `atMost` found. */
export function lostAtTheirOwnBar(model: GpuModel, proxyScore = copy.proxyScore, atMost = 5): string[] {
  const lost: string[] = [];
  for (const { combo, score } of scoredBuilds(model)) {
    const got = proxyScore(model, combo, { bar: score * (1 - 1e-12), fights: 0 });
    if (got !== score) lost.push(`${names(model, combo)}: ${String(got)} instead of ${String(score)}`);
    if (lost.length === atMost) break;
  }
  return lost;
}

/** The `place`-th best score of a model's builds. */
export const barAt = (model: GpuModel, place: number): number => defined(scoredBuilds(model).map(({ score }) => score).sort((a, b) => b - a).at(place - 1));
