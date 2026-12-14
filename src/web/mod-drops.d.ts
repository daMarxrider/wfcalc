// Types for what TypeScript imports from mod-drops.js (plain JS: the browser loads it as is).
export function modDropsButton(name: string | undefined, riven: boolean, index: number): string;
export function openModDrops(name: string | undefined, riven: boolean, deps: { showTab: (name: string) => void; openItemDrops: (name: string) => unknown }): boolean;
