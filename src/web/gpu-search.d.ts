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
export const ROOM: { from: number; step: number; size: number; spread: number; reach: number; stacks: number; near: number };
export const ROOM_SPREAD: { type: number; radius: number; growth: number; life?: number; burst?: { delay: number; multiplier: number } }[];
export function roomWork(params: number[], bonus: number, spread?: number): number;
export const UP: { status: number; anyStatus: number; crit: number; hit: number; kill: number };
export function binomial(n: number, k: number): number;
export function critTierAverage(crit: number, tier: number, perTier: number): number;
export function proxyScore(model: GpuModel, combo: number[]): number;
export function cpuSearch(model: GpuModel, limit?: number): { combo: number[]; score: number }[];
