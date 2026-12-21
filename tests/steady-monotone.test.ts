import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();

/** Steady time to kill of a Slash build (no Heat, no Blast) with a riven of +`percent`% Status Duration. */
function steadyTimeToKill(percent: number): number {
  const build: Build = {
    weapon: 'Soma Prime',
    mods: ['Hunter Munitions', 'Serration', 'Split Chamber', 'Vital Sense', 'Point Strike', 'Rifle Elementalist'].map((name) => ({ name })),
    riven: { stats: ['status-duration'], values: { 'status-duration': percent } },
  };
  const scaled = scaleEnemy(snapshot, defined(findEnemy(snapshot, 'Heavy Gunner').item), 150, { steelPath: true });
  return defined(hitEnemy(snapshot, resolveBuild(snapshot, build), scaled, { steadyStatus: true, kills: 10 }).timeToKill);
}

// #352: a proc ticks once a second whatever its duration (wiki: Damage over Time), so Status Duration
// that adds no whole tick (6.6 s still gives 6 ticks) leaves the early ticks as they were. The estimate
// spread them over the stretched duration and lost up to 9% of the early DoT.
void test('Status Duration that adds no whole tick does not slow a Slash build in the steady estimate', () => {
  const base = steadyTimeToKill(0.0001);
  for (const percent of [5, 10, 15]) {
    assert.ok(steadyTimeToKill(percent) <= base * (1 + 1e-9), `+${String(percent)}%: ${String(steadyTimeToKill(percent))} s against ${String(base)} s`);
  }
});

/** Steady time to kill of an Ignis Wraith (a beam with a Heat chain) with a riven of +`percent`% Fire Rate, one kill. */
function beamTimeToKill(percent: number): number {
  const build: Build = {
    weapon: 'Ignis Wraith',
    mods: ['Serration', 'Hunter Munitions', 'Critical Delay', 'Vital Sense', 'Split Chamber', 'Continuous Misery', 'Rifle Elementalist'].map((name) => ({ name })),
    riven: { stats: ['fire-rate'], values: { 'fire-rate': percent } },
  };
  const scaled = scaleEnemy(snapshot, defined(findEnemy(snapshot, 'Heavy Gunner').item), 150, { steelPath: true });
  return defined(hitEnemy(snapshot, resolveBuild(snapshot, build), scaled, { steadyStatus: true, kills: 1 }).timeToKill);
}

// #352: a proc deals the damage of the hit that seeded it, so a beam's DoT takes the ramp of the fire
// behind it. The estimate priced each step's ticks at the ramp of the step's own fire: a step in the
// reload with a sliver of fresh fire at its end (the restart's low share) lost a fifth of its DoT, and
// +144% Fire Rate killed 1.1% slower than +141%.
void test('More Fire Rate does not slow a beam in the steady estimate when a magazine restarts inside a step', () => {
  let previous = Infinity;
  for (let percent = 132; percent <= 156; percent += 3) {
    const seconds = beamTimeToKill(percent);
    assert.ok(seconds <= previous * (1 + 1e-9), `+${String(percent)}%: ${String(seconds)} s after ${String(previous)} s`);
    previous = seconds;
  }
});

// #352: the step that holds the kill is shrunk onto it, and the shorter step's earlier midpoint has
// less DoT, so it can fall just short. The fight booked that step and took one more: +186% Status
// Duration killed 0.04% later than +183% on this Slash build. The kill is now narrowed between the
// two (SteadyFight.killIn); what is left is the shrink's tolerance, a millionth.
void test('More Status Duration does not land the kill a step later in the steady estimate', () => {
  const mods = ['Hunter Munitions', 'Serration', 'Critical Delay', 'Vital Sense', 'Split Chamber', 'Continuous Misery', 'Rifle Elementalist'].map((name) => ({ name }));
  const scaled = scaleEnemy(snapshot, defined(findEnemy(snapshot, 'Heavy Gunner').item), 150, { steelPath: true });
  const seconds = (percent: number): number => defined(hitEnemy(snapshot, resolveBuild(snapshot, {
    weapon: 'Soma Prime', mods, riven: { stats: ['status-duration'], values: { 'status-duration': percent } },
  }), scaled, { steadyStatus: true, kills: 1 }).timeToKill);
  assert.ok(seconds(186) <= seconds(183) * (1 + 1e-6), `+186%: ${String(seconds(186))} s against ${String(seconds(183))} s`);
});
