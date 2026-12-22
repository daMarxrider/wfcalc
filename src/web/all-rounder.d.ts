// Types for what TypeScript imports from all-rounder.js (plain JS: the browser loads it as is).
import type { BruteForceResult } from '../engine/bruteforce.ts';
import type { Aggregate } from '../engine/enemy-set.ts';

type Arcanes = { name: string; rank?: number }[];

export const ARCANE_SET_TRIES: number;
export const NO_KILL_RATIO: number;
export function aggregateRatio(ratios: number[], weights: number[], aggregate: Aggregate): number;
export function arcaneLabel(arcanes: Arcanes): string;
export function arcaneCandidates(winners: Arcanes[], keep?: number): Arcanes[];
export function bestSetResult(results: BruteForceResult[], elapsedMs: number): BruteForceResult;
