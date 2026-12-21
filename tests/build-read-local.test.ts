/**
 * Reading real Upgrades screenshots (issue #321). The screenshots are the owner's and stay out of
 * the repo (tests/fixtures/build-import-local/, git-ignored): without them these tests skip.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { decodePng } from '../tools/png.ts';
import { loadSnapshot, modsForWeapon } from '../src/data.ts';
import { arcaneSlotsOf } from '../src/engine/build.ts';
import { glyphModel, type GlyphModelJson } from '../src/web/build-glyphs.js';
import { readBuild } from '../src/web/build-read.js';

const DIR = new URL('./fixtures/build-import-local/', import.meta.url);
const json = JSON.parse(readFileSync(new URL('../src/web/build-import/glyphs.json', import.meta.url), 'utf8')) as { mods: GlyphModelJson; arcanes: GlyphModelJson };
const models = { mods: glyphModel(json.mods), arcanes: glyphModel(json.arcanes) };

function choicesFor(weaponName: string) {
  const snapshot = loadSnapshot();
  const weapon = Object.values(snapshot.weapons).find((w) => w.name === weaponName);
  if (!weapon) throw new Error(`no weapon ${weaponName}`);
  const slots = arcaneSlotsOf(weapon);
  return {
    mods: modsForWeapon(snapshot, weapon).filter((mod) => !mod.conclave).map((mod) => ({ name: mod.name, maxRank: mod.maxRank, isExilus: Boolean(mod.isExilus) })),
    arcanes: Object.values(snapshot.arcanes).filter((arcane) => arcane.slot && slots.includes(arcane.slot)).map((arcane) => arcane.name),
  };
}

const ACCELTRA = {
  slots: [['Vital Sense', 5], ['Primed Cryo Rounds', 10], ['Malignant Force', 3], ['Galvanized Chamber', 10], ['Serration', 10], ['Primed Firestorm', 10], ['Vigilante Fervor', 5], ['Critical Delay', 5]],
  exilus: ['Vigilante Supplies', 5],
  arcane: 'Primary Compression',
};

for (const file of ['acceltra-full.png', 'acceltra-grid.png']) {
  const path = new URL(file, DIR);
  void test(`${file}: every mod, rank, the Exilus and the arcane`, { skip: !existsSync(path) && 'the local screenshots are not here' }, () => {
    const read = readBuild(decodePng(readFileSync(path)), { ...choicesFor('Acceltra Prime'), models });
    assert.deepEqual(read.slots.map((slot) => slot && [slot.name, slot.rank]), ACCELTRA.slots);
    assert.deepEqual(read.exilus && [read.exilus.name, read.exilus.rank], ACCELTRA.exilus);
    assert.equal(read.arcane?.name, ACCELTRA.arcane);
  });
}
