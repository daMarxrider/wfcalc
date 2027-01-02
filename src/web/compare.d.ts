// Types for what TypeScript imports from compare.js (plain JS: the browser loads it as is).
export interface Compared { projectileTotal: number; burstDps: number; sustainedDps: number; target?: { timeToKill: number | null } | null }
export interface StatRow {
  label: string; digits: number; time: boolean; a: number | null; b: number | null;
  change: { text: string; tone: '' | 'up' | 'down' };
}
export function compareStats(a: Compared, b: Compared): StatRow[];
