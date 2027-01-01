/** The limits of a search with one, two and three extra hits up (#449): none is over the build's own numbers, and a pruned search keeps the builds of a full walk. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runShard } from '../src/engine/bruteforce.ts';
import type { Build } from '../src/engine/build.ts';
import { uncovered } from '../src/engine/leaf-ceiling.ts';
import { checkShape, game, planOf, scaledFor, type Shape } from './leaf-ceiling-check.ts';

const shape = (weapon: string, base: Partial<Build>, always: string[], request: Shape['request'] = {}): Shape => ({ weapon, always, tight: 0, request: { enemy: 'Bombard', level: 100, ...request, base } });
const CORPUS = { enemy: 'Corpus Tech', level: 80 };
const SHAPES: Record<string, Shape> = {
  'Toxic Lash': shape('Soma Prime', { buffs: ['toxic-lash'] }, ['Vital Sense']),
  'Toxic Lash past shields': shape('Hek', { buffs: ['toxic-lash'] }, ['Primed Point Blank'], CORPUS),
  'Toxic Lash on melee': shape('Nikana Prime', { buffs: ['toxic-lash', 'roar'] }, ['Pressure Point']),
  "Xata's Whisper on the head": shape('Lex Prime', { buffs: ['xatas-whisper'], hit: 'head' }, ['Hornet Strike']),
  "Xata's Whisper on a shot that explodes": shape('Kuva Bramma', { buffs: ['xatas-whisper'], hit: 'head' }, ['Serration']),
  'Resupply, Heat, a type the mods can have': shape('Soma Prime', { buffs: ['resupply'] }, ['Hellfire']),
  'Resupply, Electricity on shields': shape('Soma Prime', { buffs: ['resupply'], resupplyElement: 'electricity' }, ['Serration'], CORPUS),
  'two of one element': shape('Soma Prime', { buffs: ['toxic-lash', 'resupply', 'roar'], resupplyElement: 'toxin' }, ['Primed Bane of Grineer']),
  'all three': shape('Vectis Prime', { buffs: ['toxic-lash', 'xatas-whisper', 'resupply'], resupplyElement: 'viral', hit: 'head' }, ['Serration']),
  'all three, with flat base damage': shape('Soma', { buffs: ['toxic-lash', 'xatas-whisper', 'resupply'], resupplyElement: 'cold', incarnon: ['Fortress Salvo'] }, ['Vital Sense'], CORPUS),
};
for (const [index, [label, one]] of Object.entries(SHAPES).entries()) {
  void test(`no number of the ceiling is below the build's own: ${label}`, () => { checkShape(one, index + 449); });
}

const MODS = ['Serration', 'Galvanized Chamber', 'Point Strike', 'Vital Sense', 'Vile Acceleration', 'Hellfire', 'Stormbringer', 'Infected Clip', 'Cryo Rounds', 'Primed Bane of Grineer'];
for (const buffs of [['toxic-lash'], ['toxic-lash', 'xatas-whisper'], ['toxic-lash', 'xatas-whisper', 'resupply']]) {
  for (const objective of ['ttk', 'group'] as const) {
    void test(`a search with limits keeps the builds of a full walk: ${buffs.join(', ')}, ${objective}`, () => {
      const plan = planOf('Soma Prime', MODS, { objective, kills: 10, base: { buffs, resupplyElement: 'viral' } });
      assert.equal(uncovered(game, plan, scaledFor(plan)), null);
      const pruned = runShard(game, plan, { limit: 20 });
      const full = runShard(game, plan, { limit: 20, prune: false });
      assert.deepEqual(pruned.top, full.top);
      assert.ok(pruned.evaluated < full.evaluated, `${String(pruned.evaluated)} of ${String(full.evaluated)}`);
    });
  }
}
