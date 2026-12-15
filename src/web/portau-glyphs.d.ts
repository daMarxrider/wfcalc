/** Types for portau-glyphs.js (reading a Portau card's corner index, issue #310). */
import type { Image, Point } from './portau-vision.js';

export interface Patch { w: number; h: number; x: number; y: number; data: number[] }
export interface Template { kind: number; suit: string; patch: Patch }
export declare const WINDOW_W: number;
export declare const WINDOW_H: number;
export declare function inQuad(quad: Point[], u: number, v: number): Point;
export declare function windowInk(img: Image, quad: Point[]): Float32Array;
export declare function patchFrom(ink: Float32Array): Patch;
export declare function classify(ink: Float32Array, templates: Template[]): { kind: number; score: number; margin: number; scores: Map<number, number> };
export declare function redInk(img: Image, quad: Point[]): boolean;
export declare function artShare(img: Image, quad: Point[]): number;
