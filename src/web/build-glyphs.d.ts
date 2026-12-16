/** Types for build-glyphs.js (reading a mod card's name by drawing the candidates, issue #321). */
import type { Ink } from './build-vision.js';

export interface Part { x0: number; y0: number; x1: number; y1: number; size: number }
export interface TextLine { top: number; baseline: number; x0: number; x1: number; parts: Part[] }
/** A normalised line: LINE_H rows, capitals CAP high. */
export interface Line { width: number; height: number; ink: Float32Array; scale: number }
export interface Picture { width: number; ink: Float32Array }
export interface Glyph { w: number; data: Float32Array }
export interface GlyphModel { gap: number; space: number; glyphs: Record<string, Glyph>; unknown: Glyph }
export declare const CAP: number;
export declare const LINE_H: number;
export declare const CAP_TOP: number;
export declare const BASELINE: number;
export declare function componentsOf(area: Ink): Part[];
export declare function linesOf(area: Ink): TextLine[];
export declare function normaliseLine(area: Ink, line: TextLine): Line;
export declare function charactersOf(line: Picture): Part[];
export declare function cutGlyph(line: Picture, x0: number, x1: number): Glyph;
export declare function renderName(text: string, model: GlyphModel): Picture;
export declare function blurred(line: Picture): Picture;
export declare function standardised(line: Picture): Picture;
export declare function fit(line: Picture, drawn: Picture): number;
export declare function distance(line: Picture, drawn: Picture): number;
export interface GlyphJson { w: number; data: number[] }
export interface GlyphModelJson { gap: number; space: number; glyphs: Record<string, GlyphJson>; unknown: GlyphJson }
export declare function glyphModel(json: GlyphModelJson): GlyphModel;
