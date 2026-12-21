/**
 * Warframes Module:Warframes/data has and WFCD has not exported yet (Update 45's Brysko on patch
 * day), matched by internal name so WFCD's own copy takes over. Same fields, same base (rank 0) values.
 * Left out: rows the wiki marks `_IgnoreEntry` (Sevagoth's Shadow and Sevagoth Prime's Shadow, forms
 * rather than frames), and unreleased or hidden rows (no `Introduced`, CodexSecret, no Health:
 * Kullervo Prime, Stalker).
 */
import type { WarframeData } from '../../src/types.ts';
import { lookup } from '../../src/lookup.ts';

type Loose = Record<string, unknown>;

/** Adds to `out` the module's frames that WFCD (`wfcdInternals`) lacks; returns their names. */
export function addWikiOnlyWarframes(out: Record<string, WarframeData>, module: { Warframes?: Record<string, Loose> }, wfcdInternals: Set<string>): string[] {
  const added: string[] = [];
  for (const frame of Object.values(module.Warframes ?? {})) {
    const name = typeof frame.Name === 'string' ? frame.Name : '';
    const released = frame.Introduced !== undefined && frame.CodexSecret !== true && frame._IgnoreEntry !== true && Number(frame.Health) > 0;
    if (frame.Type !== 'Warframe' || !released || !name || wfcdInternals.has(String(frame.InternalName)) || lookup(out, name)) continue;
    out[name] = {
      id: name,
      name,
      health: Number(frame.Health ?? 0),
      shield: Number(frame.Shield ?? 0),
      armor: Number(frame.Armor ?? 0),
      energy: Number(frame.Energy ?? 0),
      sprintSpeed: Number(frame.Sprint ?? 0),
      abilities: Object.values((frame.Abilities ?? {}) as Record<string, unknown>).map(String),
    };
    added.push(name);
  }
  return added;
}
