/**
 * The snapshot patch (tools/reparse-movement-mods.ts) and a rebuild (tools/build-data.ts buildMods)
 * must give the same effects, `partial` flag and out-of-scope lines for every mod that carries a
 * movement effect, so the next `npm run update` does not flip them. Needs the git-ignored data/raw
 * (module-mods.lua and the Public Export copies); skipped where it is missing.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadSnapshot } from '../src/data.ts';
import { CARD_HEADER } from '../src/mods/parse.ts';
import type { ModData } from '../src/types.ts';

const RAW = fileURLToPath(new URL('../data/raw/module-mods.lua', import.meta.url));
const skip = existsSync(RAW) ? false : 'data/raw is missing';
const snap = loadSnapshot();
const moves = (mod: ModData) => mod.effects.some((effect) => effect.target === 'sprintSpeed' || effect.target === 'energyMax');
const shape = (mod: ModData) => JSON.stringify({ effects: mod.effects.map((effect) => ({ ...effect, raw: undefined })), partial: mod.partial, out: mod.outOfScopeLines });

void test('the card header pattern reads "With Melee Equipped:" like "While Aiming:"', () => {
  assert.equal(CARD_HEADER.exec('With Melee Equipped:\n+30% Sprint Speed')?.[1], 'With Melee Equipped:');
  assert.equal(CARD_HEADER.exec('While Aiming:\n+30% Damage')?.[1], 'While Aiming:');
  assert.equal(CARD_HEADER.exec('+30% Sprint Speed\nWith a thing: x'), null);
});

void test('a rebuild and the snapshot patch agree on all 16 movement mods', { skip }, async () => {
  const { buildMods } = await import('../tools/build-data.ts');
  const built = buildMods([]);
  const movers = Object.values(snap.mods).filter(moves);
  assert.equal(movers.length, 16);
  const differing = movers.filter((mod) => shape(built[mod.name]) !== shape(mod)).map((mod) => mod.name);
  assert.deepEqual(differing, []);
});
