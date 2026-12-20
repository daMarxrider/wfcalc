// #357: a run of kills earns its own on-kill stacks (Galvanized mods, on-kill arcanes). Each kill adds
// one up to the cap and resets the timer; when the timer runs out one stack is lost (wiki: Galvanized
// Chamber). Before, the On-kill field (default 0) held for the whole run, so Galvanized Chamber was a
// weaker Split Chamber.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { hitEnemy, magazineCycle, nextKillStacks, type HitOptions } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import type { BuildUpSource } from '../src/engine/arcanes.ts';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();
const scaled = scaleEnemy(snapshot, defined(findEnemy(snapshot, 'Heavy Gunner').item), 100, {});
const mods = ['Galvanized Chamber', 'Serration', 'Hunter Munitions', 'Vital Sense', 'Point Strike', 'Rifle Elementalist', 'Critical Delay'].map((name) => ({ name }));
const chamber = (extra: Partial<Build> = {}): Build => ({ weapon: 'Soma Prime', mods, ...extra });
const pinned = (stacks: number): Build => chamber({ sourceStacks: { 'Galvanized Chamber': stacks } });
const hit = (input: Build, options: HitOptions) => hitEnemy(snapshot, resolveBuild(snapshot, input), scaled, { input, ...options });
const ttk = (input: Build, options: HitOptions): number => defined(hit(input, options).timeToKill);

void test('each kill adds a stack up to the cap; a fight longer than the timer loses one per timer first', () => {
  const source: BuildUpSource = { name: 'Galvanized Chamber', trigger: 'kill', chance: 1, seconds: 20, stacks: 0, cap: 5, gains: true };
  let stacks = 0;
  const run = [stacks];
  for (let kill = 1; kill < 10; kill++) {
    stacks = nextKillStacks(source, stacks, 7);
    run.push(stacks);
  }
  assert.deepEqual(run, [0, 1, 2, 3, 4, 5, 5, 5, 5, 5]);
  // 45 s at 5 stacks: two timers ran out (5 -> 3), then the kill adds one.
  assert.equal(nextKillStacks(source, 5, 45), 4);
  assert.equal(nextKillStacks(source, 1, 45), 1);
});

void test('the steady run of 10 kills is its kills fought one by one at 0, 1, 2, 3, 4 and then 5 stacks', () => {
  const run = ttk(chamber(), { kills: 10, steadyStatus: true });
  // By hand: each kill at its stacks (the On-kill field starts at 0), from where the magazine was.
  const stacks = [0, 1, 2, 3, 4, 5, 5, 5, 5, 5];
  const cycle = magazineCycle(resolveBuild(snapshot, chamber()));
  let seconds = 0;
  let phase: number | undefined;
  for (const count of stacks) {
    const input = pinned(count);
    const resolved = resolveBuild(snapshot, input);
    const fight = defined(hitEnemy(snapshot, phase === undefined ? resolved : { ...resolved, startPhase: phase }, scaled, { input, kills: 1, steadyStatus: true }).timeToKill);
    assert.ok(fight < 20, `each fight is inside the 20 s timer: ${String(fight)} s`);
    seconds += fight;
    phase = (phase === undefined ? fight : phase + fight) % cycle;
  }
  assert.ok(Math.abs(run - seconds / 10) < 1e-9 * run, `run ${String(run)} s against ${String(seconds / 10)} s by hand`);
  // The premise: it is much faster than the run without the earned stacks.
  assert.ok(run < ttk(pinned(0), { kills: 10, steadyStatus: true }) * 0.9);
});

void test('one kill alone is unchanged: it fights with the On-kill field, as before', () => {
  for (const options of [{ steadyStatus: true }, { simulate: true }] as HitOptions[]) {
    assert.equal(ttk(chamber(), { ...options, kills: 1 }), ttk(pinned(0), { ...options, kills: 1 }));
    assert.equal(ttk(chamber({ conditions: { onKill: 5 } }), { ...options, kills: 1 }), ttk(pinned(5), { ...options, kills: 1 }));
  }
});

void test('a run that starts at the cap with fights inside the timer keeps every stack, in both scorers', () => {
  for (const options of [{ steadyStatus: true }, { simulate: true }] as HitOptions[]) {
    assert.equal(ttk(chamber({ conditions: { onKill: 5 } }), { ...options, kills: 10 }), ttk(pinned(5), { ...options, kills: 10 }));
  }
});

void test('the simulated run earns the same stacks: it lands between the runs pinned at 0 and at 5, close to the estimate', () => {
  const simulated = ttk(chamber(), { kills: 10, simulate: true });
  assert.ok(simulated < ttk(pinned(0), { kills: 10, simulate: true }) * 0.9);
  assert.ok(simulated > ttk(pinned(5), { kills: 10, simulate: true }));
  const steady = ttk(chamber(), { kills: 10, steadyStatus: true });
  assert.ok(Math.abs(steady / simulated - 1) < 0.03, `steady ${String(steady)} s against simulated ${String(simulated)} s`);
});
