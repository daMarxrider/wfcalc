// Types for what TypeScript imports from find-progress.js (plain JS: the browser loads it as is).
export interface StatusUpdate { label: string; done?: number; total?: number; unit?: string }
export const STATUS_KEY: string;
export const PAINT_MS: number;
export const STALL_MS: number;
export function statusLineEnabled(storage: Pick<Storage, 'getItem'> | null | undefined): boolean;
export function formatCount(update: Partial<StatusUpdate>): string;
export function statusText(update: StatusUpdate, quietMs: number): string;
export function createStatusLine(options: {
  paint: (text: string) => void;
  now?: () => number;
  every?: (fn: () => void, ms: number) => unknown;
  cancel?: (timer: never) => void;
}): { update: (next: StatusUpdate) => void; stop: () => void };
