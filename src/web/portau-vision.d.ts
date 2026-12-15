/** Types for portau-vision.js (reading a Portau match from a photo, issue #310). */
import type { Template } from './portau-glyphs.js';

export interface Image { width: number; height: number; data: Uint8ClampedArray | Uint8Array }
export type Point = [number, number];
export interface Reading { board: (number | null)[]; hands: [number[], number[]]; notes: string[] }

export declare function useTemplates(list: Template[]): void;
export declare function readImage(img: Image, list?: Template[]): Reading;
export declare function readPhoto(img: Image): Promise<Reading>;
