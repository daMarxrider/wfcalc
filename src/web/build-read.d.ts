/** Types for build-read.js (a build from an Upgrades screenshot, issue #321). */
import type { Image } from './portau-vision.js';
import type { Dots } from './build-vision.js';
import type { GlyphModel, Picture } from './build-glyphs.js';

export type { GlyphModel } from './build-glyphs.js';
export interface Prepared { plain: Picture; standard: Picture }
export type Draw = (text: string) => Prepared;
export interface Ranked { name: string; distance: number }
export interface CardReading { name: string; rank: number; sure: boolean; alternatives: string[] }
export interface ArcaneReading { name: string; sure: boolean; alternatives: string[] }
export interface BuildReading { found: boolean; slots: (CardReading | null)[]; exilus: CardReading | null; arcane: ArcaneReading | null }
export interface ModChoice { name: string; maxRank?: number; isExilus?: boolean }
export declare function drawerFor(model: GlyphModel): Draw;
export declare function prepare(line: Picture): Prepared;
export declare function rankNames(lines: Prepared[], names: string[], draw: Draw, shortlist?: number): Ranked[];
export declare function rankFrom(dots: Dots, maxRank: number | undefined): number;
export interface GlyphModels { mods: GlyphModel; arcanes: GlyphModel }
export declare function readBuild(img: Image, options: { mods: ModChoice[]; arcanes?: string[]; models: GlyphModels }): BuildReading;
