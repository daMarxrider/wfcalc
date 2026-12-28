import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { parseModular } from '../tools/fetch-modular.ts';

const snapshot = loadSnapshot();
const rateOf = (weapon: string, mode?: string): number => resolveBuild(snapshot, { weapon, mods: [], mode }).fireRate;
const close = (actual: number, expected: number, tolerance: number): void => { assert.ok(Math.abs(actual - expected) <= tolerance, `${String(actual)} != ${String(expected)}`); };

void test('amps fire at the rate of their bursts and charge (#483)', () => {
  // Energy a second on each prism's or scaffold's wiki page, at its energy per shot.
  close(rateOf('Cantic Prism / Pencha Scaffold / Certus Brace') * 3, 14.64, 0.01);
  close(rateOf('Granmu Prism / Exard Scaffold / Certus Brace') * 5, 10.35, 0.01);
  close(rateOf('Cantic Prism / Pencha Scaffold / Certus Brace', 'Pencha Scaffold') * 10, 7.7, 0.01);
  // Exard: 3 shots 0.12 s apart at fire rate 1 (wiki data): 3 / (1 + 3 x 0.12).
  close(rateOf('Granmu Prism / Exard Scaffold / Certus Brace', 'Exard Scaffold'), 2.206, 0.001);
});

void test('a prism picked by its attack name fires as fast as the amp itself (#483)', () => {
  const amp = 'Cantic Prism / Pencha Scaffold / Certus Brace';
  close(rateOf(amp, 'Normal Attack'), rateOf(amp), 1e-9);
  close(rateOf(amp), 4.88, 0.01);
});

void test('an amp part without bursts or charge keeps its fire rate (#483)', () => {
  assert.equal(rateOf('Raplak Prism / Klebrik Scaffold / Certus Brace'), 2);
  assert.equal(rateOf('Raplak Prism / Klebrik Scaffold / Certus Brace', 'Klebrik Scaffold'), 12);
});

void test('Tombfinger: a guaranteed Impact on the projectile, none on its explosions (wiki Tombfinger, Forced Procs; #483)', () => {
  const procs = (weapon: string, mode?: string): string[] => resolveBuild(snapshot, { weapon, mods: [], mode }).forcedProcs.map((proc) => proc.type);
  assert.deepEqual(procs('Tombfinger / Gibber / Zip'), ['impact']);
  assert.deepEqual(procs('Tombfinger / Brash / Zip'), ['impact']);
  assert.deepEqual(procs('Tombfinger / Brash / Zip', 'Normal Attack'), ['impact']);
  assert.deepEqual(procs('Tombfinger / Brash / Zip', 'Charged Explosion'), []);
  assert.deepEqual(procs('Rattleguts / Brash / Zip'), []);
});

void test('fetch-modular takes a chamber\'s forced procs from its weapon entry when the part table has none (#483)', () => {
  const parts = `return { Zaw = { Strike = { A = { Name = "A" } } },
    KitgunPrimary = { Chamber = { Tombfinger = { Name = "Tombfinger" }, Gaze = { Name = "Gaze" } } },
    KitgunSecondary = { Chamber = { Tombfinger = { Name = "Tombfinger" }, Catchmoon = { Name = "Catchmoon", ForcedProcs = { "Slash" } } } } }`;
  const attack = (procs: string): string => `Attacks = { { AttackName = "Normal Attack"${procs} }, { AttackName = "Explosion", ForcedProcs = { "Heat" } } }`;
  const impact = ', ForcedProcs = { "Impact" }';
  const weapons = `return { ["Mote Amp"] = { Class = "Amp" },
    ["Tombfinger (Primary)"] = { ${attack(impact)} }, ["Gaze (Primary)"] = { ${attack('')} },
    ["Catchmoon (Secondary)"] = { ${attack(impact)} } }`;
  const source = parseModular(parts, weapons);
  assert.deepEqual(source.KitgunPrimary.Chamber.Tombfinger.ForcedProcs, ['Impact']);
  // Only the first attack counts, and only in its own slot; a list of the part table stays.
  assert.equal(source.KitgunPrimary.Chamber.Gaze.ForcedProcs, undefined);
  assert.equal(source.KitgunSecondary.Chamber.Tombfinger.ForcedProcs, undefined);
  assert.deepEqual(source.KitgunSecondary.Chamber.Catchmoon.ForcedProcs, ['Slash']);
});
