/**
 * Adds the movement effects (#268) to the mods already in data/snapshot.json, without a rebuild:
 * `+N% Sprint Speed` (Rush, Speed Drift, Armored Agility, Sprint Boost, Amalgam Serration...) as
 * `sprintSpeed` and `+N% Energy Max` (Flow, Primed Flow, Archon Flow...) as `energyMax`.
 *
 * A rebuild (`npm run rebuild`) gets the same result from src/mods/parse.ts on its own, so this is only
 * the shortcut for a snapshot that was built before the parser learnt the two targets. It reads the
 * card text the snapshot already holds, adds just those two effects, drops their lines from
 * `outOfScopeLines`, and clears `partial` when nothing else on the card was left unmatched. Run twice,
 * it changes nothing the second time.
 *
 *   node tools/reparse-movement-mods.ts          # write
 *   node tools/reparse-movement-mods.ts --check  # exit 1 when the snapshot would change
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseModEffects } from '../src/mods/parse.ts';
import type { Effect, Snapshot } from '../src/types.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const SNAPSHOT = join(ROOT, 'data/snapshot.json');
const TARGETS = new Set(['sprintSpeed', 'energyMax']);

/** The effect lines the card's text adds that the stored effects lack. */
export function missingMovementEffects(description: string, stored: readonly Effect[]): Effect[] {
  const have = new Set(stored.filter((effect) => TARGETS.has(effect.target)).map((effect) => effect.raw));
  return parseModEffects([[description]]).effects.filter((effect) => TARGETS.has(effect.target) && !have.has(effect.raw));
}

function main(): void {
  const check = process.argv.includes('--check');
  const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as Snapshot;
  const changed: string[] = [];
  for (const mod of Object.values(snapshot.mods)) {
    const added = missingMovementEffects(mod.description, mod.effects);
    if (!added.length) continue;
    mod.effects.push(...added);
    const lines = new Set(added.map((effect) => effect.raw));
    mod.outOfScopeLines = mod.outOfScopeLines.filter((line) => !lines.has(line));
    const whole = parseModEffects([[mod.description]]);
    if (mod.partial && whole.unmatched.length === 0) mod.partial = false;
    const what = added.map((effect) => [effect.target, String(effect.value)].join(' ')).join(', ');
    changed.push(`${mod.name}: ${what}${mod.partial ? ' (still partial)' : ''}`);
  }
  for (const line of changed) console.log(`  ${line}`);
  console.log(`${String(changed.length)} mod(s) ${check ? 'would change' : 'updated'}`);
  if (check) process.exitCode = changed.length ? 1 : 0;
  else if (changed.length) writeFileSync(SNAPSHOT, JSON.stringify(snapshot));
}

if (process.argv[1] === new URL(import.meta.url).pathname) main();
