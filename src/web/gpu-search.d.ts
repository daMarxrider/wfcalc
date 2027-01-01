// Types for what TypeScript imports from gpu-search.js (plain JS: the browser loads it as is).
import type { GpuModel } from '../engine/gpu-model.ts';
import type { RivenGpuModel } from '../engine/riven-picker.ts';

export const CHANNELS: string[];
export const CH: Record<string, number>;
export const P: Record<string, number>;
export const STRIDE: number;
export const AMMO_SLOTS: number;
export const AMMO_FIELDS: number;
export const UP_SLOTS: number;
export const UP_FIELDS: number;
export const RELOAD_SLOTS: number;
export const RELOAD_FIELDS: number;
export const RELOAD_FOREVER: number;
export const RELOAD_RULE: { timed: number; limit: number; plated: number };
export const SET_VECTOR: number;
export const UP: { status: number; anyStatus: number; crit: number; hit: number; kill: number };
export function binomial(n: number, k: number): number;
export function critTierAverage(crit: number, tier: number, perTier: number): number;
/** The orders of the base elements in `mask` that pair up differently (heat 0, cold 1, electricity 2, toxin 3). */
export function pairings(mask: number): number[][];
/** WGSL of the combination search; `unroll` off for software adapters, `single` and `group` on for models with P.single and P.group. */
export function shaderSource(unroll?: boolean, single?: boolean, group?: boolean): string;
/** WGSL of the riven picker, with the same options. */
export function rivenShaderSource(unroll?: boolean, single?: boolean, group?: boolean): string;
/** Chance a Poisson count with this mean is 10 or more (dot.ts atLeastTen). */
export function atLeastTen(mean: number): number;
/** With `limit`, a build that cannot beat `bar` may score anything up to it, and `fights` counts the fights priced. */
export function proxyScore(model: GpuModel, combo: number[], limit?: { bar: number; fights: number } | null): number;
/** The riven at a position of a riven model (rivenIndex), as the server takes it. */
export function rivenAt(model: { rivenIndex: number[]; candidates: string[] }, riven: number): { stats: string[]; malus?: string };
/** How far the riven shader's scores are from proxyScore on a sample of the rivens. */
export function rivenDrift(model: RivenGpuModel, found: { bestScore: ArrayLike<number>; bestSlot: ArrayLike<number> }): number;
export function cpuSearch(model: GpuModel, limit?: number): { combo: number[]; score: number }[];

/** The best `limit` (score, combination) pairs; exact score ties are broken by sorted mod names. */
export class TopList {
  constructor(limit: number, names?: readonly string[] | null);
  threshold: number;
  add(score: number, combo: number[]): void;
  trim(): void;
  result(): { combo: number[]; score: number }[];
}
/** Above 1: no build outside an all-rounder's per-enemy shortlists can be the set's best by the reduced model. */
export function setMargin(lists: { model: GpuModel; winners: { combo: number[]; score: number }[]; weight: number }[]): number;
/** The float32 just below a positive score. */
export function justBelow(score: number): number;
/** The bar for the rerun after a dispatch overflowed the hit buffer; always above `threshold`. */
export function raisedThreshold(threshold: number, scores: number[], keep: number): number;
/** What a GPU search returns: the kept combinations (candidate indices), and how far the shader is from proxyScore. */
export interface GpuFound { winners: { combo: number[]; score: number }[]; drift: number; adapter: string; timing: { dispatches: number; waitMs: number; setupMs: number } }
export function gpuSearch(model: GpuModel, options?: { onProgress?: (done: number, total: number) => void; signal?: AbortSignal; allowFallback?: boolean }): Promise<GpuFound>;
/** The device and compiled shader of a source, kept between searches; `adapter` is a GPUAdapter. */
export function devicePipeline(adapter: unknown, code: string): Promise<{ device: unknown; pipeline: unknown }>;
