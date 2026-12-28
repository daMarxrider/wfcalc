import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { fewestRunSeconds, hitEnemy } from '../src/engine/damage.ts';
import { pricedOnce } from '../src/engine/pruning.ts';
import { pullsBy } from '../src/engine/dot.ts';
import { creditedPulls, fewestPulls, type PullCeiling } from '../src/engine/run-bound.ts';

const snapshot = loadSnapshot();

const nothing: PullCeiling = {
  pools: { overguard: 0, shield: 0, health: 0 },
  direct: { overguard: 0, shield: 0, health: 0, bypass: 0 },
  dot: { shield: 0, health: 0 },
  heatPerSecond: { shield: 0, health: 0 },
  heatSeconds: 6,
};
const about = (value: number, expected: number): void => { assert.ok(Math.abs(value / expected - 1) < 2e-3, `${String(value)} is not about ${String(expected)}`); };

void test('one layer: the pools over what a pull deals', () => {
  about(fewestPulls({ ...nothing, pools: { overguard: 0, shield: 0, health: 1000 }, direct: { ...nothing.direct, health: 15 }, dot: { shield: 0, health: 5 } }, 10, 60), 500);
});

void test('a pull can hit one layer and tick on another: both count', () => {
  // 10 pulls take the Overguard down while their ticks take the health: 10 pulls, not 20.
  const both = { ...nothing, pools: { overguard: 100, shield: 0, health: 100 }, direct: { ...nothing.direct, overguard: 10 }, dot: { shield: 0, health: 10 } };
  assert.ok(fewestPulls(both, 1, 60) <= 10);
});

void test('bypassing Toxin counts on health while the shields are up', () => {
  const toxin = { ...nothing, pools: { overguard: 0, shield: 1000, health: 100 }, direct: { overguard: 0, shield: 1, health: 10, bypass: 10 } };
  // The Toxin can kill past the shields, so they cost nothing: the health over the Toxin of one pull,
  // less what a fight may leave (0.1% of the 1100 summed pools, all of it health).
  about(fewestPulls(toxin, 1, 60), (100 - 1.1) / 10);
  about(fewestPulls({ ...toxin, direct: { ...toxin.direct, shield: 0 } }, 1, 60), (100 - 1.1) / 10);
  // Without it the shields have to go first.
  about(fewestPulls({ ...toxin, direct: { ...toxin.direct, bypass: 0 } }, 1, 60), 1000 + (100 - 1.1) / 10);
});

void test('a fight ends with 0.1% of the summed pools left, which can be much of a small layer', () => {
  // 1000 Overguard at 100 a pull, 10 health at 0.1 a pull: 10 + 100 pulls. The fight ends at 1.01 pools left,
  // all of it health: 10.1 pulls less, not 0.1% of the 110.
  const small = { ...nothing, pools: { overguard: 1000, shield: 0, health: 10 }, direct: { ...nothing.direct, overguard: 100, health: 0.1 } };
  const pulls = fewestPulls(small, 1, 60);
  assert.ok(pulls <= 110 - 10.1, `${String(pulls)} pulls: more than a fight that ends at 0.1% of the summed pools needs`);
  assert.ok(pulls > 99);
  // Health below 0.1% of the pools: the fight ends with all of it left, and with part of the shields.
  const tiny = { ...nothing, pools: { overguard: 0, shield: 10_000, health: 4 }, direct: { ...nothing.direct, shield: 100, health: 1 } };
  assert.ok(fewestPulls(tiny, 1, 60) <= (10_000 - (10.004 - 4)) / 100);
});

void test('a proc can tick on the shields first and on the health later: its ticks and its Heat count apart', () => {
  // One pull: its proc takes the 60 shields in 6 ticks, its Heat then takes the 600 health at 10 a second, dead at 66 s.
  const one = { ...nothing, pools: { overguard: 0, shield: 60, health: 600 }, dot: { shield: 60, health: 0 }, heatPerSecond: { shield: 0, health: 10 } };
  assert.ok(fewestPulls(one, 1, 66) <= 1, `${String(fewestPulls(one, 1, 66))} pulls, and one pull does it`);
});

void test('a run is credited with a little more than the pulls it fired, for the step that kills', () => {
  const credited = creditedPulls(100, { fireRate: 10, kills: 10, seconds: 40 });
  assert.ok(credited > 100 && credited < 100.01);
  // The longest step grows with the run: an eighth of its seconds.
  assert.ok(creditedPulls(100, { fireRate: 10, kills: 10, seconds: 4000 }) > credited);
});

void test('Heat ticks longer in a longer fight, so a longer run needs fewer pulls', () => {
  const heat = { ...nothing, pools: { overguard: 0, shield: 0, health: 1000 }, heatPerSecond: { shield: 0, health: 1 } };
  about(fewestPulls(heat, 10, 200), 500);
  about(fewestPulls(heat, 10, 400), 250);
  about(fewestPulls(heat, 10, 1), 10_000 / 6);
});

const RIFLE = ['Galvanized Chamber', 'Galvanized Aptitude', 'Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Primed Cryo Rounds', 'Infected Clip', 'Malignant Force', 'Vile Acceleration', 'Hunter Munitions', 'Hellfire', 'Stormbringer', 'Piercing Hit'];
const SHOTGUN = ['Galvanized Hell', 'Galvanized Savvy', 'Primed Point Blank', "Hell's Chamber", 'Primed Ravage', 'Toxic Barrage', 'Frigid Blast', 'Shotgun Barrage', 'Primed Charged Shell', 'Scattering Inferno'];
const MELEE = ['Primed Pressure Point', 'Condition Overload', 'Blood Rush', 'Weeping Wounds', 'Organ Shatter', 'Primed Fury', 'Virulent Scourge', 'Vicious Frost', 'Volcanic Edge', 'Galvanized Steel'];
const WEAPONS: [string, string[]][] = [['Soma Prime', RIFLE], ['Dread', RIFLE], ['Ignis Wraith', RIFLE], ['Lanka', RIFLE], ['Hek', SHOTGUN], ['Tigris Prime', SHOTGUN], ['Nikana Prime', MELEE]];

/** Every fourth-or-so subset of a mod list, the same ones each time. */
function modSets(mods: string[]): string[][] {
  return Array.from({ length: 12 }, (_, i) => mods.filter((_mod, k) => (i * 7 + k * (i + 3)) % 5 < 3).slice(0, 8));
}

interface Run { label: string; seconds: number; least: (limit: number) => number; givenUp: (limit: number) => boolean }

/** One run of ten kills at the enemy's level with half its health as Overguard on top or not; null when it is not one run, or never kills. */
function runOf(weapon: string, names: string[], { enemy, level, overguard }: { enemy: string; level: number; overguard: boolean }): Run | null {
  const input: Build = { weapon, mods: names.map((name) => ({ name })) };
  const build = resolveBuild(snapshot, input);
  if (!pricedOnce(snapshot, input, build)) return null;
  const plain = scaleTarget(snapshot, {}, snapshot.enemies[enemy], level);
  const scaled = overguard ? { ...plain, overguard: plain.health / 2 } : plain;
  const options = { steadyStatus: true, kills: 10, input };
  const { timeToKill } = hitEnemy(snapshot, build, scaled, options);
  if (timeToKill === null) return null;
  return { label: `${names.join('+')} vs ${enemy}`, seconds: 10 * timeToKill, least: (limit) => fewestRunSeconds(snapshot, build, scaled, { ...options, limit }), givenUp: (limit) => hitEnemy(snapshot, build, scaled, { ...options, giveUpSeconds: limit }).gaveUp === true };
}

const TARGETS = [
  { enemy: 'Bombard', level: 150, overguard: false }, { enemy: 'Bombard', level: 150, overguard: true },
  { enemy: 'Corpus Tech', level: 100, overguard: false }, { enemy: 'Ancient Healer', level: 60, overguard: false },
];

for (const [weapon, mods] of WEAPONS) {
  // The claim itself, at a limit just past, above and far above the run's real time.
  void test(`no run is faster than its proven minimum: ${weapon}`, () => {
    const runs = modSets(mods).flatMap((names) => TARGETS.flatMap((target) => runOf(weapon, names, target) ?? []));
    assert.ok(runs.length > 30);
    for (const { label, seconds, least } of runs) {
      for (const share of [1 + 1e-9, 1.5, 20]) {
        const proven = least(share * seconds);
        assert.ok(proven <= seconds, `${label}: takes ${String(seconds)} s, "proven" ${String(proven)} s`);
      }
    }
  });

  // After every kill the kills left are checked against the seconds left: a run that just fits must never be given up.
  void test(`a run that fits its limit is not given up on the way: ${weapon}`, () => {
    for (const { label, seconds, givenUp } of modSets(mods).flatMap((names) => TARGETS.flatMap((target) => runOf(weapon, names, target) ?? []))) {
      for (const share of [1 + 1e-9, 1.01, 1.5]) assert.ok(!givenUp(share * seconds), `${label}: takes ${String(seconds)} s, given up at a limit of ${String(share)} times that`);
      // Far too slow: given up, before or after a kill.
      assert.ok(givenUp(0.5 * seconds), `${label}: does not fit half of its time`);
    }
  });

  void test(`most runs four times too slow are proven so: ${weapon}`, () => {
    const runs = modSets(mods).flatMap((names) => runOf(weapon, names, TARGETS[0]) ?? []);
    const proven = runs.filter(({ seconds, least }) => least(seconds / 4) >= seconds / 4).length;
    assert.ok(proven > runs.length / 2, `${String(proven)} of ${String(runs.length)}`);
  });
}

// Heat counts for the seconds of the run asked about, not for those of the limit: far more seconds allowed prove no less.
void test('a longer limit does not loosen the minimum of a slow Heat build', () => {
  const build = resolveBuild(snapshot, { weapon: 'Ignis Wraith', mods: ['Hellfire', 'Serration', 'Split Chamber'].map((name) => ({ name })) });
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 150);
  const least = (limit: number): number => fewestRunSeconds(snapshot, build, scaled, { steadyStatus: true, kills: 10, limit });
  const proven = least(16384);
  // Past the seconds one Heat proc ticks for in each kill, where the Heat of a pull grows with the fight.
  assert.ok(proven > 10 * 10 && proven < 5000, `${String(proven)} s`);
  assert.ok(Math.abs(least(1.5 * proven) - proven) < 0.01, `${String(least(1.5 * proven))} and ${String(proven)} s`);
});

// Shields worth as much as the health, and Toxin that walks past them: the kill pays for no shields.
// The bound once charged for them and "proved" 122 s for a run of 10.4 s (Torid, first entry).
const PAST_SHIELDS: [string, string[], { enemy: string; level: number }][] = [
  ['Torid', ['Infected Clip', 'Serration', 'Split Chamber', 'Malignant Force', 'Vital Sense', 'Hunter Munitions', 'Galvanized Aptitude'], { enemy: 'Vapos Elite Crewman', level: 60 }],
  ['Torid', ['Infected Clip', 'Serration', 'Split Chamber', 'Malignant Force', 'Vital Sense', 'Hunter Munitions', 'Galvanized Aptitude'], { enemy: 'Vapos Tech', level: 100 }],
  ['Soma Prime', ['Infected Clip', 'Serration', 'Split Chamber', 'Malignant Force'], { enemy: 'Elite Crewman', level: 100 }],
  ['Dread', ['Infected Clip', 'Serration', 'Split Chamber', 'Point Strike', 'Vital Sense'], { enemy: 'Elite Crewman', level: 150 }],
];

void test('a kill by Toxin that bypasses the shields is not charged for the shields', () => {
  for (const [weapon, mods, target] of PAST_SHIELDS) {
    const run = runOf(weapon, mods, { ...target, overguard: false });
    assert.ok(run, `${weapon} vs ${target.enemy}: no run`);
    for (const share of [1 + 1e-9, 1.5, 20]) {
      const proven = run.least(share * run.seconds);
      assert.ok(proven <= run.seconds, `${run.label}: takes ${String(run.seconds)} s, "proven" ${String(proven)} s`);
    }
    // Still a bound worth having: a run four times faster is refused.
    assert.ok(run.least(run.seconds / 4) >= run.seconds / 4, `${run.label}: nothing proven`);
  }
});

// One shot, then a reload (#420): the kill time once came out before the shots had dealt the damage,
// so more health could die sooner, and the bound refused runs the estimate called faster.
const RELOADER = ['Thermite Rounds', 'High Voltage', 'Stormbringer', 'Magnetic Capacity', 'Radiated Reload'];

void test('a kill that needs another shot after a reload is not timed before it', () => {
  for (let level = 150; level <= 230; level += 2) {
    const run = runOf('Tonkor', RELOADER, { enemy: 'Flossy Sawgaw', level, overguard: false });
    assert.ok(run, `level ${String(level)}: no run`);
    const proven = run.least(1.5 * run.seconds);
    assert.ok(proven <= run.seconds, `level ${String(level)}: takes ${String(run.seconds)} s, "proven" ${String(proven)} s`);
  }
});

void test('a fight that ends with health left is not charged for it (Stug vs Overguard 15 times the health)', () => {
  // The fight ends at 0.1% of the summed pools: 14 of the 893 health here, 0.16% of the pulls, which the 0.1% taken
  // off the weighted cost did not cover: 127.639 s were "proven" for a run of 127.622 s.
  const input: Build = { weapon: 'Stug', mods: [] };
  const build = resolveBuild(snapshot, input);
  const scaled = scaleTarget(snapshot, { overguard: 13372.498711460326 }, snapshot.enemies['Corrupted Heavy Gunner'], 5);
  const options = { steadyStatus: true, kills: 2, input };
  const { timeToKill } = hitEnemy(snapshot, build, scaled, options);
  assert.ok(timeToKill !== null);
  const proven = fewestRunSeconds(snapshot, build, scaled, { ...options, limit: 6 * timeToKill });
  assert.ok(proven <= 2 * timeToKill, `takes ${String(2 * timeToKill)} s, "proven" ${String(proven)} s`);
  assert.ok(proven > 1.9 * timeToKill, 'still a bound worth having');
});

void test('more health never dies sooner, reloads included', () => {
  const input: Build = { weapon: 'Tonkor', mods: RELOADER.map((name) => ({ name })) };
  const build = resolveBuild(snapshot, input);
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies['Flossy Sawgaw'], 187);
  let last = 0;
  for (let share = 0.2; share < 2.5; share += 0.01) {
    const target = { ...scaled, health: share * scaled.health, pools: scaled.pools.map((pool) => (pool.category === 'health' ? { ...pool, amount: share * pool.amount } : pool)) };
    const seconds = hitEnemy(snapshot, build, target, { steadyStatus: true, input }).timeToKill ?? Infinity;
    assert.ok(seconds >= last * (1 - 1e-5), `${share.toFixed(2)} of the health: ${String(seconds)} s, less took ${String(last)} s`);
    last = seconds;
  }
});

void test('nothing is proven for one kill, without a limit, against damage attenuation, or with a bonus for not critting', () => {
  const input: Build = { weapon: 'Soma Prime', mods: [{ name: 'Serration' }] };
  const build = resolveBuild(snapshot, input);
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 150);
  const least = (of: typeof build, options: { kills?: number; limit?: number; attenuation?: 'archon' }): number =>
    fewestRunSeconds(snapshot, of, scaled, { steadyStatus: true, input, kills: 10, limit: 1, ...options });
  assert.equal(least(build, {}), 1);
  assert.equal(least(build, { kills: 1 }), 0);
  assert.equal(least(build, { limit: Infinity }), 0);
  assert.equal(least(build, { attenuation: 'archon' }), 0);
  // Crits under 1x are read as 1x (tests/crit-clamp.test.ts).
  assert.equal(least({ ...build, critMultiplier: 0.5 }, {}), 1);
  assert.equal(least({ ...build, nonCritBonus: 1 }, {}), 0);
});

void test('no window of the magazine cycle fires more than one that starts with a full magazine', () => {
  const triggers = [1, 2, 7, 60].flatMap((magazineSize) => [0.3, 2, 5].flatMap((reloadTime) => [0, 0.8].map((spoolSeconds) => ({ magazineSize, reloadTime, spoolSeconds, fireRate: 3, ammo: resolveBuild(snapshot, { weapon: 'Hek', mods: [] }).ammo }))));
  const steps = Array.from({ length: 20 }, (_, i) => (i + 1) / 20);
  for (const trigger of triggers) {
    const cycle = trigger.magazineSize / trigger.fireRate + trigger.reloadTime + trigger.spoolSeconds;
    for (const phase of steps) for (const share of steps) {
      const seconds = 3 * share * cycle;
      assert.ok(pullsBy({ ...trigger, startPhase: phase * cycle }, seconds) <= pullsBy({ ...trigger, startPhase: 0 }, seconds) + 1e-9, JSON.stringify({ ...trigger, phase, seconds }));
    }
  }
});
