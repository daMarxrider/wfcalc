/** Beam kitguns fire 12 ticks a second with every grip (#465): the wiki's fire rate table for them holds the beam's range. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();
const PRIMARY = ['Brash', 'Palmaris', 'Shrewd', 'Steadyslam', 'Tremor'];
const SECONDARY = ['Gibber', 'Haymaker', 'Lovetap', 'Ramble', 'Ulnaris'];
const kitgun = (chamber: string, grip: string) => defined(snapshot.weapons[`${chamber} / ${grip} / Splat`]);
const total = (chamber: string, grip: string): number => resolveBuild(snapshot, { weapon: kitgun(chamber, grip).name, mods: [], quantize: false }).shotDamage;

for (const chamber of ['Gaze', 'Vermisplicer']) {
  void test(`${chamber}: 12 with every grip, in every attack`, () => {
    for (const grip of [...PRIMARY, ...SECONDARY]) {
      const weapon = kitgun(chamber, grip);
      assert.equal(weapon.stats.fireRate, 12, grip);
      for (const mode of weapon.modes) assert.equal(mode.stats.fireRate, 12, `${grip}, ${mode.name}`);
    }
  });

  void test(`${chamber}: the grip with the most damage a tick has the most damage a second`, () => {
    // With the range as fire rate it was the one with the longest beam: Brash, and Gibber.
    for (const [grips, best, longest] of [[PRIMARY, 'Tremor', 'Brash'], [SECONDARY, 'Haymaker', 'Gibber']] as const) {
      const dps = (grip: string): number => total(chamber, grip) * resolveBuild(snapshot, { weapon: kitgun(chamber, grip).name, mods: [] }).fireRate;
      const ranked = grips.toSorted((a, b) => dps(b) - dps(a));
      assert.equal(ranked[0], best);
      assert.ok(dps(best) > dps(longest));
    }
  });
}

void test('other chambers keep the fire rate of their grip', () => {
  assert.equal(kitgun('Rattleguts', 'Gibber').stats.fireRate, defined(snapshot.modular).KitgunSecondary.Chamber.Rattleguts.FireRate.Gibber);
  assert.notEqual(kitgun('Rattleguts', 'Gibber').stats.fireRate, kitgun('Rattleguts', 'Haymaker').stats.fireRate);
});
