// Types for what TypeScript imports from live.js (plain JS: the browser loads it as is).
import type { TraderView } from '../drops/worldstate.ts';

export function stateText(view: TraderView, now: number): string;
export function needsReload(reply: { baro: TraderView | null; resurgence: TraderView | null }, now: number): boolean;
export function showLive(name: 'baro' | 'resurgence'): void;
