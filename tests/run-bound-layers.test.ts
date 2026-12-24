import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild, type ResolvedBuild } from '../src/engine/build.ts';
import { fewestRunSeconds, hitEnemy } from '../src/engine/damage.ts';
import { fewestPulls, type PullCeiling } from '../src/engine/run-bound.ts';

// The ticks of one pull on two layers (docs/a1-proof.md): Electricity ticks at once and Slash a second later, so a
// pull's Electricity can tick on the shields and its Slash on the health, each where it is worth most.

const snapshot = loadSnapshot();

const nothing: PullCeiling = {
  pools: { overguard: 0, shield: 0, health: 0 },
  direct: { overguard: 0, shield: 0, health: 0, bypass: 0 },
  dot: { shield: 0, health: 0 },
  heatPerSecond: { shield: 0, health: 0 },
  heatSeconds: 6,
};

void test('two statuses of one pull can each tick on the layer they are worth most on', () => {
  // One pull: its Electricity takes the 60 shields, its Slash then the 60 health. One maximum over their sum asked for 1.8 pulls.
  const electricity = { shield: 60, health: 6 };
  const slash = { shield: 6, health: 60 };
  const pull = { ...nothing, pools: { overguard: 0, shield: 60, health: 60 }, dot: { shield: 66, health: 66 }, parts: [electricity, slash] };
  assert.ok(fewestPulls(pull, 1, 60) <= 1, `${String(fewestPulls(pull, 1, 60))} pulls, and one pull does it`);
});

void test('statuses that tick over the same seconds share their layers: one entry, one maximum', () => {
  // Slash and Toxin tick together: 66 on either layer, 120 points of pools, 1.8 pulls and no fewer.
  const together = { ...nothing, pools: { overguard: 0, shield: 60, health: 60 }, dot: { shield: 66, health: 66 }, parts: [{ shield: 66, health: 66 }] };
  const pulls = fewestPulls(together, 1, 60);
  assert.ok(pulls > 1.8 && pulls < 1.82, String(pulls));
  // A ceiling without parts is read the same way.
  assert.equal(fewestPulls({ ...together, parts: undefined }, 1, 60), pulls);
});

/** A Braton pushed to one pull a magazine with Electricity and Slash procs that deal nearly all its damage. */
function pushed(push: Partial<ResolvedBuild>): ResolvedBuild {
  return {
    ...resolveBuild(snapshot, { weapon: 'Braton', mods: [] }),
    damage: { perProjectile: { electricity: 50, slash: 50 }, projectileTotal: 100 } as ResolvedBuild['damage'],
    statusChance: 1, multishot: 1, critChance: 0, magazineSize: 1, fireRate: 10, spoolSeconds: 0, ...push,
  };
}

// Shields and armour: the Electricity of the one pull breaks the shields, its Slash kills past the armour. Each kill takes
// one pull, and the second pull waits for the reload.
const SPLIT: [string, Partial<ResolvedBuild>, number][] = [
  // 6.75 s; one maximum over the summed ticks "proved" 10.02 s.
  ['one tick a proc (Status Duration -70%)', { dotSeed: 316_228, statusDurationBonus: -0.7, reloadTime: 4.9 }, 6.75],
  // 16.79 s; "proved" 20.01 s.
  ['six ticks a proc', { dotSeed: 56_234, statusDurationBonus: 0, reloadTime: 9.9 }, 16.79],
];

for (const [label, push, expected] of SPLIT) {
  void test(`no run is faster than its proven minimum, Electricity on the shields and Slash on the health: ${label}`, () => {
    const build = pushed(push);
    const scaled = scaleTarget(snapshot, {}, snapshot.enemies['Loki Specter'], 100);
    assert.ok(scaled.shield > 0 && scaled.armor > 0);
    const options = { steadyStatus: true, kills: 2 };
    const hit = hitEnemy(snapshot, build, scaled, options);
    assert.ok(hit.timeToKill !== null);
    const seconds = 2 * hit.timeToKill;
    // The case is the one meant: a pull a kill.
    assert.ok(Math.abs(seconds - expected) < 0.01 && Math.abs(hit.shotsToKill - 1) < 1e-6, `${String(seconds)} s, ${String(hit.shotsToKill)} pulls a kill`);
    for (const share of [1 + 1e-9, 1.5, 20]) {
      const proven = fewestRunSeconds(snapshot, build, scaled, { ...options, limit: share * seconds });
      assert.ok(proven <= seconds, `takes ${String(seconds)} s, "proven" ${String(proven)} s`);
    }
    for (const share of [1 + 1e-9, 1.01, 1.4]) assert.ok(hitEnemy(snapshot, build, scaled, { ...options, giveUpSeconds: share * seconds }).gaveUp !== true, `given up at a limit of ${String(share)} times its time`);
    // The bound still says something: half the time is not enough.
    assert.ok(hitEnemy(snapshot, build, scaled, { ...options, giveUpSeconds: 0.5 * seconds }).gaveUp === true);
  });
}
