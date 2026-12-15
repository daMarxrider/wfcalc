/** Types for portau-solver.js (Portau best-move solver, issue #309). */
import type { Action, Position } from './portau-game.js';

export interface Weights { now: number; threat: number; joker: number; trade: number; base: number; spread: number }
export declare const HEURISTIC: Readonly<Weights>;

export type RankedAction = Action & { win: number; points: number };
export interface Analysis { actions: RankedAction[]; depth: number; exact: boolean; nodes: number }
export interface AnalyseOptions { timeMs?: number; maxDepth?: number; tradePlies?: number; weights?: Weights }

export declare function analyse(position: Position, options?: AnalyseOptions): Analysis;
export declare function bestAction(position: Position, options?: AnalyseOptions): RankedAction;
export declare function webBotAction(position: Position, random?: () => number): Action;
export declare function greedyAction(position: Position): Action;
