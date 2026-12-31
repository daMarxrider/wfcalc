/**
 * Writes each fire mode's reach (`range`, metres; #265), a beam's rounds per shot (`ammoCost` below 1; #464) and a swing's
 * follow-through (`followThrough`; #396) into data/snapshot.json from the wiki modules cached in data/raw, without a rebuild: a hit-scan beam's
 * `Range` below the 300 m hit-scan limit (Ignis Wraith 27), a melee swing's `MeleeRange` and its
 * `FollowThrough`. The rules are tools/lib/attack-facts.ts `reachOf` and `followThroughOf`, the same code
 * `build-data.ts` runs, so a rebuild gives the same values and this is only the shortcut for a snapshot
 * built before the rule existed.
 *
 * The modes are matched by weapon and attack name, as build-data matches them. A mode whose facts lack
 * a value loses a stale one, so a second run changes nothing. A module that is not cached
 * (module-weapons-archwing.lua is missing from some checkouts) is named and skipped: its weapons are
 * not in the facts and keep what the snapshot has.
 *
 *   node tools/patch-weapon-reach.ts          # write
 *   node tools/patch-weapon-reach.ts --check  # exit 1 when the snapshot would change
 *   node tools/patch-weapon-reach.ts --raw=DIR  # a data/raw folder of another checkout (worktrees have none)
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { attackFactsFrom } from './lib/attack-facts.ts';
import { parseLuaModule } from './parse-lua.ts';
import type { Snapshot } from '../src/types.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const SNAPSHOT = join(ROOT, 'data/snapshot.json');
const MODULES = ['module-weapons-primary.lua', 'module-weapons-secondary.lua', 'module-weapons-melee.lua', 'module-weapons-archwing.lua'];

type Facts = ReturnType<typeof attackFactsFrom>;

/** Wiki attack facts of the cached weapon modules, by weapon then attack name. */
export function cachedFacts(raw: string): Facts {
  const modules: Record<string, unknown>[] = [];
  for (const file of MODULES) {
    const path = join(raw, file);
    if (!existsSync(path)) {
      console.log(`  ${file} is not cached: its weapons keep their snapshot values`);
      continue;
    }
    modules.push(parseLuaModule(readFileSync(path, 'utf8')) as Record<string, unknown>);
  }
  return attackFactsFrom(modules);
}

const LABEL = { range: '', followThrough: 'follow-through ', ammoCost: 'rounds per shot ' };

/** Only a beam's rounds per tick are written here: the exalted weapons' costs are energy, not rounds. */
const isHalfRounds = (cost = 1): boolean => cost < 1;

/** Sets each mode's range, follow-through and rounds per shot from the facts. Returns one line per value that changed. */
export function applyReach(snapshot: Snapshot, facts: Facts): string[] {
  const changed: string[] = [];
  for (const weapon of Object.values(snapshot.weapons)) {
    const known = facts.get(weapon.name);
    if (!known) continue;
    for (const mode of weapon.modes) {
      const facts = known.get(mode.name);
      for (const key of ['range', 'followThrough', 'ammoCost'] as const) {
        const value = facts?.[key];
        if (mode[key] === value) continue;
        if (key === 'ammoCost' && !isHalfRounds(value ?? mode.ammoCost)) continue;
        if (value === undefined) Reflect.deleteProperty(mode, key);
        else mode[key] = value;
        changed.push(`${weapon.name} / ${mode.name}: ${LABEL[key]}${String(value)}`);
      }
    }
  }
  return changed;
}

function main(): void {
  const check = process.argv.includes('--check');
  const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as Snapshot;
  const changed = applyReach(snapshot, cachedFacts(process.argv.find((arg) => arg.startsWith('--raw='))?.slice(6) ?? join(ROOT, 'data/raw')));
  for (const line of changed) console.log(`  ${line}`);
  console.log(`${String(changed.length)} mode(s) ${check ? 'would change' : 'updated'}`);
  if (check) process.exitCode = changed.length ? 1 : 0;
  else if (changed.length) writeFileSync(SNAPSHOT, JSON.stringify(snapshot));
}

if (process.argv[1] === new URL(import.meta.url).pathname) main();
