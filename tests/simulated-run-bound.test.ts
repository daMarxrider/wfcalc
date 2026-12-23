import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { fewestSimulatedRunSeconds, hitEnemy } from '../src/engine/damage.ts';
import { simulatedOnce } from '../src/engine/pruning.ts';
import { fewestPulls, type PullCeiling } from '../src/engine/run-bound.ts';
import { simulateKill, simulationCeiling } from '../src/engine/simulate.ts';

const snapshot = loadSnapshot();

const nothing: PullCeiling = {
  pools: { overguard: 0, shield: 0, health: 0 },
  direct: { overguard: 0, shield: 0, health: 0, bypass: 0 },
  dot: { shield: 0, health: 0 },
  heatPerSecond: { shield: 0, health: 0 },
  heatSeconds: 0,
};
const none = { parts: [], free: { shield: 0, health: 0 }, perSecond: { shield: 0, health: 0 }, bypass: false };
const about = (value: number, expected: number): void => { assert.ok(Math.abs(value / expected - 1) < 2e-3, `${String(value)} is not about ${String(expected)}`); };

void test('each status counts on the layer where its ticks are worth most', () => {
  // One pull: its Electricity takes the 100 shields at once, its Slash then the 100 health. One maximum over both
  // layers' sums would ask for two pulls.
  const parts = [{ shield: 100, health: 0 }, { shield: 0, health: 100 }];
  const pools = { overguard: 0, shield: 100, health: 100 };
  assert.ok(fewestPulls({ ...nothing, pools, dot: { shield: 100, health: 100 }, stepped: { ...none, parts } }, 1, 10) <= 1);
  about(fewestPulls({ ...nothing, pools, dot: { shield: 100, health: 100 } }, 1, 10), 2);
});

void test('damage no pull pays for comes off the kill: a Magnetic break, the merged ticks', () => {
  const plain = { ...nothing, pools: { overguard: 0, shield: 0, health: 1000 }, direct: { ...nothing.direct, health: 10 } };
  about(fewestPulls(plain, 1, 10), 100);
  about(fewestPulls({ ...plain, stepped: { ...none, free: { shield: 0, health: 300 } } }, 1, 10), 70);
  // 5 a second over a kill of 10 s each.
  about(fewestPulls({ ...plain, stepped: { ...none, perSecond: { shield: 0, health: 5 } } }, 2, 20), 2 * 95);
  // All of it paid without a pull: nothing is said.
  assert.equal(fewestPulls({ ...plain, stepped: { ...none, free: { shield: 0, health: 1000 } } }, 1, 10), 0);
});

void test('Toxin ticks that pass the shields make them cost nothing, also when no hit passes them', () => {
  const ticks = { ...nothing, pools: { overguard: 0, shield: 1000, health: 100 }, direct: { ...nothing.direct, shield: 1 }, dot: { shield: 0, health: 10 } };
  about(fewestPulls({ ...ticks, stepped: { ...none, parts: [{ shield: 0, health: 10 }], bypass: true } }, 1, 60), (100 - 1.1) / 10);
  // Without it the shields have to go first: 1 a pull, while its ticks may already take the health.
  assert.ok(fewestPulls({ ...ticks, stepped: { ...none, parts: [{ shield: 0, health: 10 }] } }, 1, 60) > 500);
});

const RIFLE = ['Galvanized Chamber', 'Galvanized Aptitude', 'Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Primed Cryo Rounds', 'Infected Clip', 'Malignant Force', 'Vile Acceleration', 'Hunter Munitions', 'Hellfire', 'Stormbringer', 'Piercing Hit'];
const SHOTGUN = ['Galvanized Hell', 'Galvanized Savvy', 'Primed Point Blank', "Hell's Chamber", 'Primed Ravage', 'Toxic Barrage', 'Frigid Blast', 'Shotgun Barrage', 'Primed Charged Shell', 'Scattering Inferno'];
const MELEE = ['Primed Pressure Point', 'Condition Overload', 'Blood Rush', 'Weeping Wounds', 'Organ Shatter', 'Primed Fury', 'Virulent Scourge', 'Vicious Frost', 'Volcanic Edge', 'Galvanized Steel'];
const PISTOL = ['Hornet Strike', 'Barrel Diffusion', 'Lethal Torrent', 'Primed Pistol Gambit', 'Primed Target Cracker', 'Primed Heated Charge', 'Deep Freeze', 'Convulsion', 'Pathogen Rounds', 'Hemorrhage'];
const WEAPONS: [string, string[], string[]][] = [
  ['Soma Prime', RIFLE, []], ['Dread', RIFLE, []], ['Ignis Wraith', RIFLE, []], ['Lanka', RIFLE, []], ['Hek', SHOTGUN, []], ['Tigris Prime', SHOTGUN, []], ['Nikana Prime', MELEE, []],
  // Merciless earns its stacks kill by kill; Encumber, Cryogenic and Cascadia Empowered add procs and damage per proc.
  ['Braton Prime', RIFLE, ['Primary Merciless']], ['Lex Prime', PISTOL, ['Secondary Encumber']], ['Lex Prime', PISTOL, ['Secondary Cryogenic']], ['Kuva Nukor', PISTOL, ['Cascadia Empowered']],
];

/** Every fourth-or-so subset of a mod list, the same ones each time. */
function modSets(mods: string[], count: number): string[][] {
  return Array.from({ length: count }, (_, i) => mods.filter((_mod, k) => (i * 7 + k * (i + 3)) % 5 < 3).slice(0, 8));
}

interface Run { label: string; seconds: number; least: (limit: number) => number; gaveUp: (allowed: number) => boolean }

/** One simulated run of kills; null when it is not one run, or never kills. `overguard`: that share of the health as Overguard on top. */
function runOf(weapon: string, names: string[], arcanes: string[], { enemy, level, overguard, kills }: { enemy: string; level: number; overguard: number; kills: number }): Run | null {
  const input: Build = { weapon, mods: names.map((name) => ({ name })), arcanes };
  const build = resolveBuild(snapshot, input);
  if (!simulatedOnce(build)) return null;
  const plain = scaleTarget(snapshot, {}, snapshot.enemies[enemy], level);
  const scaled = { ...plain, overguard: plain.health * overguard };
  const options = { simulate: true, kills, input };
  const { timeToKill } = hitEnemy(snapshot, build, scaled, options);
  if (timeToKill === null) return null;
  return {
    label: `${weapon} ${names.join('+')} vs ${enemy} ${String(level)}`, seconds: kills * timeToKill,
    least: (limit) => fewestSimulatedRunSeconds(snapshot, build, scaled, { ...options, limit }),
    gaveUp: (allowed) => hitEnemy(snapshot, build, scaled, { ...options, giveUpSeconds: allowed }).gaveUp === true,
  };
}

// Armour, Overguard, shields that Toxin passes and shields it does not, a boss that never freezes; short and long runs.
const TARGETS = [
  { enemy: 'Bombard', level: 60, overguard: 0, kills: 10 }, { enemy: 'Bombard', level: 40, overguard: 2, kills: 3 },
  { enemy: 'Corpus Tech', level: 60, overguard: 0, kills: 10 }, { enemy: 'Ancient Healer', level: 30, overguard: 0, kills: 20 },
  { enemy: 'Nullifier Crewman', level: 40, overguard: 0.5, kills: 5 }, { enemy: 'Captain Vor', level: 20, overguard: 0, kills: 2 },
  // Long fights, where every status reaches its cap and the minimum comes close to the run.
  { enemy: 'Corrupted Bombard', level: 150, overguard: 0, kills: 3 }, { enemy: 'Corrupted Heavy Gunner', level: 170, overguard: 0, kills: 2 }, { enemy: 'Corpus Tech', level: 150, overguard: 0, kills: 3 },
];

for (const [weapon, mods, arcanes] of WEAPONS) {
  const label = arcanes.length ? `${weapon} with ${arcanes.join(', ')}` : weapon;
  void test(`no simulated run is faster than its proven minimum, and none is given up at the seconds it takes: ${label}`, () => {
    const runs = modSets(mods, 5).flatMap((names) => TARGETS.flatMap((target) => runOf(weapon, names, arcanes, target) ?? []));
    assert.ok(runs.length >= 20, `only ${String(runs.length)} runs`);
    for (const run of runs) {
      for (const share of [1 + 1e-9, 1.5, 20]) {
        const proven = run.least(share * run.seconds);
        assert.ok(proven <= run.seconds, `${run.label}: takes ${String(run.seconds)} s, "proven" ${String(proven)} s`);
      }
      assert.ok(!run.gaveUp(run.seconds * (1 + 1e-9)), `${run.label}: given up at the ${String(run.seconds)} s it takes`);
    }
  });
}

void test('most simulated runs four times too slow are proven so before a step', () => {
  let runs = 0;
  let proven = 0;
  for (const [weapon, mods, arcanes] of WEAPONS) {
    const own = modSets(mods, 5).flatMap((names) => runOf(weapon, names, arcanes, TARGETS[0]) ?? []);
    const dropped = own.filter(({ seconds, least }) => least(seconds / 4) >= seconds / 4).length;
    // A melee weapon never reloads and these earn no stacks: its ceiling is close.
    if (weapon === 'Nikana Prime') assert.equal(dropped, own.length);
    runs += own.length;
    proven += dropped;
  }
  assert.ok(proven > 0.6 * runs, `${String(proven)} of ${String(runs)}`);
});

void test('a Magnetic proc at the break of a large Overguard kills without a pull of its own', () => {
  // Five times the health as Overguard: 10 Magnetic stacks at the break deal 30% of it as Electricity, more than the health.
  const input: Build = { weapon: 'Soma Prime', mods: ['Serration', 'Split Chamber', 'Stormbringer', 'Primed Cryo Rounds', 'Vile Acceleration'].map((name) => ({ name })) };
  const build = resolveBuild(snapshot, input);
  const plain = scaleTarget(snapshot, {}, snapshot.enemies['Corrupted Heavy Gunner'], 120);
  for (const overguard of [1, 5, 20]) {
    const scaled = { ...plain, overguard: plain.health * overguard };
    const options = { simulate: true, kills: 3, input };
    const hit = hitEnemy(snapshot, build, scaled, options);
    assert.ok(hit.timeToKill !== null && (hit.simulation?.damageBySource.electricity ?? 0) > 0);
    const seconds = 3 * hit.timeToKill;
    const proven = fewestSimulatedRunSeconds(snapshot, build, scaled, { ...options, limit: 2 * seconds });
    assert.ok(proven <= seconds, `Overguard x${String(overguard)}: takes ${String(seconds)} s, "proven" ${String(proven)} s`);
    assert.ok(proven > 0.5 * seconds, `Overguard x${String(overguard)}: only ${String(proven)} of ${String(seconds)} s proven`);
  }
});

void test('nothing is claimed where a build changes inside a fight or more of a status could deal less', () => {
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 60);
  const least = (input: Build): number => fewestSimulatedRunSeconds(snapshot, resolveBuild(snapshot, input), scaled, { simulate: true, kills: 10, input, limit: 1e-3 });
  const mods = ['Serration', 'Split Chamber', 'Infected Clip'].map((name) => ({ name }));
  assert.equal(least({ weapon: 'Soma Prime', mods }), 1e-3);
  // Blight builds up on the Toxin procs of the fight.
  assert.equal(least({ weapon: 'Soma Prime', mods, arcanes: ['Primary Blight'], stackMode: 'max' }), 0);
  // Peacemaker ramps its fire rate and its damage with the shots fired.
  assert.equal(least({ weapon: 'Regulators Prime', mods: [{ name: 'Hornet Strike' }] }), 0);
  // One kill is not a run.
  const input: Build = { weapon: 'Soma Prime', mods };
  assert.equal(fewestSimulatedRunSeconds(snapshot, resolveBuild(snapshot, input), scaled, { simulate: true, kills: 1, input, limit: 1e-3 }), 0);
});

void test('the ceiling is close to the simulation\'s own steps where statuses add little', () => {
  // Mostly direct damage on plain health: the fight takes little more than the pulls the ceiling asks for.
  const input: Build = { weapon: 'Lex Prime', mods: [{ name: 'Hornet Strike' }] };
  const build = resolveBuild(snapshot, input);
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies.Charger, 30);
  const options = { factionMultiplier: 1, debuffs: {} };
  const ceiling = simulationCeiling(snapshot, build, scaled, { ...options, seconds: 60 });
  assert.ok(ceiling);
  const fight = simulateKill(snapshot, build, scaled, options);
  assert.ok(fight.timeToKill !== null);
  const fewest = fewestPulls(ceiling.most, 1, fight.timeToKill);
  assert.ok(fewest <= fight.shots, `${String(fewest)} pulls "at least", ${String(fight.shots)} fired`);
  assert.ok(fewest > 0.8 * fight.shots, `${String(fewest)} of ${String(fight.shots)} pulls: the ceiling is far above the step`);
});
