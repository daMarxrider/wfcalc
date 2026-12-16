/** Types for build-vision.js (finding the mod cards on an Upgrades screenshot, issue #321). */
import type { Image } from './portau-vision.js';

export interface Bar { x0: number; x1: number; y: number; thickness: number }
export interface Area { x0: number; y0: number; x1: number; y1: number }
export interface Ink { width: number; height: number; ink: Float32Array }
export interface Dots { rank: number; dots: { x0: number; x1: number }[]; offCentre: number }
/** The equipped cards; `columns` the middles of the four slot columns, `top` the top row's height, `length` a bar's. */
export interface Layout { slots: (Bar | null)[]; exilus: Bar | null; columns: number[]; top: number; length: number }
export declare function cyanMask(img: Image): Uint8Array;
export declare function findBars(img: Image, mask?: Uint8Array): Bar[];
export declare function readDots(img: Image, bar: Bar, mask?: Uint8Array): Dots;
export declare function layoutOf(bars: Bar[]): Layout;
export declare function nameArea(bar: Bar): Area;
export declare function arcaneArea(layout: Layout): Area | null;
export declare function inkOf(img: Image, area: Area, channel?: 'lowest' | 'highest'): Ink;
export declare function otsu(values: ArrayLike<number>): number;
