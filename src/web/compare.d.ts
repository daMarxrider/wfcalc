// Types for what TypeScript imports from compare.js (plain JS: the browser loads it as is).
export interface Compared {
  projectileTotal: number; burstDps: number; sustainedDps: number; averageShotDamage: number; critChance: number; critMultiplier: number;
  statusChance: number; multishot: number; fireRate: number; magazineSize: number; reloadTime: number;
  damage: Record<string, number>; elements: { type: string }[];
  target?: { timeToKill: number | null; shotsToKill: number | null; dot: { dps: number }[] } | null;
}
type Tone = '' | 'up' | 'down';
export interface StatRow { section: string; label: string; form: string; digits: number; a: number | null; b: number | null; change: { text: string; tone: Tone } }
export function compareStats(a: Compared, b: Compared): StatRow[];
export function verdict(a: Pick<Compared, 'target'>, b: Pick<Compared, 'target'>, nameB: string, nameA: string): { who: string; text: string; tone: Tone; detail: string };
export interface ComparedBuild { mods: { name: string; rank?: number }[]; [field: string]: unknown }
export function inFightOf<B extends object>(current: object, build: B): B;
export interface Differences {
  onlyA: string[]; onlyB: string[]; shared: string[]; reordered: boolean;
  ranks: { name: string; a: number | null; b: number | null }[];
  settings: { label: string; a: string; b: string }[];
}
export function buildDifferences(a: ComparedBuild, b: ComparedBuild, maxRank?: (name: string) => number | undefined): Differences;
