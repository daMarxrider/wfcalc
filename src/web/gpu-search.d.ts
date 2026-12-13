// Types for what TypeScript imports from gpu-search.js (plain JS: the browser loads it as is).
import type { GpuModel } from '../engine/gpu-model.ts';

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
export const SET_VECTOR: number;
/** The DoT statuses whose damage a kill spreads to its neighbours in the mission room, and the table's axes (gpu-search.js ROOM). */
export const ROOM_SPREAD: readonly { type: number; radius: number; growth: number; life?: number; burst?: { delay: number; multiplier: number } }[];
export const ROOM: { from: number; to: number; steps: number; spread: number; reach: number; rows: number; stacks: number; near: number };
/** Where the room table starts in a model's `params`, and how many cells it has. */
export const ROOM_TABLE: number;
export const ROOM_CELLS: number;
/** The room's score of a kill that takes 1 / score seconds with this spread share and blast radius bonus; the score itself without a room. */
export function roomScore(params: number[], score: number, spread: number, bonus: number): number;
export const UP: { status: number; anyStatus: number; crit: number; hit: number; kill: number };
export function binomial(n: number, k: number): number;
export function critTierAverage(crit: number, tier: number, perTier: number): number;
export function proxyScore(model: GpuModel, combo: number[]): number;
export function cpuSearch(model: GpuModel, limit?: number): { combo: number[]; score: number }[];

/** The best `limit` (score, combination) pairs; exact score ties are broken by sorted mod names. */
export class TopList {
  constructor(limit: number, names?: readonly string[] | null);
  threshold: number;
  add(score: number, combo: number[]): void;
  trim(): void;
  result(): { combo: number[]; score: number }[];
}
/** The float32 just below a positive score. */
export function justBelow(score: number): number;
/** The bar for the rerun after a dispatch overflowed the hit buffer; always above `threshold`. */
export function raisedThreshold(threshold: number, scores: number[], keep: number): number;
