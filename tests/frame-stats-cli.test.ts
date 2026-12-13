/**
 * The CLI report prints the Warframe stats when a frame is given (#268), as a `frame` line in the text
 * report and a `frameStats` object in the JSON, and prints neither without one.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/wfcalc', import.meta.url));
const calc = (args: string[]) => {
  const run = spawnSync(BIN, ['calc', 'Braton', '--enemy', 'Bombard', '--level', '30', '--mod', 'Serration', ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
};

void test('calc --json with --frame carries frameStats; without it the key is absent', () => {
  const { frameStats } = JSON.parse(calc(['--frame', 'Gauss', '--frame-mods', 'Rush,Stretch', '--json'])) as { frameStats: { frame: string; metersPerSecond: number; abilityRange: number; energyMax: number } };
  assert.equal(frameStats.frame, 'Gauss');
  assert.ok(Math.abs(frameStats.metersPerSecond - 13.65) < 1e-9);
  assert.ok(Math.abs(frameStats.abilityRange - 1.45) < 1e-9);
  assert.equal(frameStats.energyMax, 225);
  const without = JSON.parse(calc(['--json'])) as object;
  assert.equal('frameStats' in without, false);
});

void test('the text report has a frame line with the frame, sprint speed and energy; no line without a frame', () => {
  const text = calc(['--frame', 'Gauss', '--frame-mods', 'Rush,Primed Flow']);
  assert.match(text, /^ {2}frame {8}Gauss: sprint 13\.65 m\/s \(stat 1\.4\), range x1, duration x1, efficiency x1, energy 641\.25$/m);
  assert.doesNotMatch(calc([]), /^ {2}frame {8}/m);
});
