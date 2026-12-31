/** Most beams spend half a round per damage tick (#464, wiki Continuous Weapon): their magazines last twice as many ticks as rounds. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { gpuPlan, runShard, scoreCombinations } from '../src/engine/bruteforce.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { sustainedPulls } from '../src/engine/dot.ts';
import { gpuModel } from '../src/engine/gpu-model.ts';
import { uncovered } from '../src/engine/leaf-ceiling.ts';
import { proxyScore } from '../src/web/gpu-search.js';
import { attackFactsFrom } from '../tools/lib/attack-facts.ts';
import { applyReach } from '../tools/patch-weapon-reach.ts';
import { close, defined, mod, snapshot as snapshotOf, weapon as testWeapon } from './builders.ts';
import { planOf, scaledFor } from './leaf-ceiling-check.ts';

const snapshot = loadSnapshot();
const resolve = (weapon: string, extra: Partial<Build> = {}): ReturnType<typeof resolveBuild> => resolveBuild(snapshot, { weapon, mods: [], ...extra });
/** Seconds of fire from one magazine, from the sustained rate: shots / (fire + reload) = rate x fire / (fire + reload). */
const magazineSeconds = (build: ReturnType<typeof resolveBuild>): number => {
  const share = sustainedPulls(build) / build.fireRate;
  return (share * build.reloadTime) / (1 - share);
};

// Weapon, its beam by name, rounds in the magazine: the wiki's weapon data (Module:Weapons/data and its companion part), 2026-12-31.
const HALF: [string, string, number][] = [
  ['Amprex', 'Normal Attack', 100], ['Synapse', 'Normal Attack', 70], ['Coda Synapse', 'Normal Attack', 76],
  ['Convectrix', 'Normal Attack', 70], ['Flux Rifle', 'Normal Attack', 50],
  ['Glaxion', 'Normal Attack', 80], ['Glaxion Vandal', 'Normal Attack', 100], ['Tenet Glaxion', 'Normal Attack', 90],
  ['Phage', 'Normal Attack', 90], ['Phantasma', 'Beam', 11], ['Phantasma Prime', 'Beam', 11],
  ['Quanta', 'Beam', 60], ['Quanta Vandal', 'Beam', 80], ['Tenet Quanta', 'Beam', 100],
  ['Catabolyst', 'Primary', 31], ['Coda Catabolyst', 'Primary', 37], ['Cycron', 'Normal Attack', 40], ['Tenet Cycron', 'Normal Attack', 40],
  ['Gammacor', 'Normal Attack', 60], ['Synoid Gammacor', 'Normal Attack', 80], ['Nukor', 'Normal Attack', 50],
  ['Ocucor', 'Normal Attack', 60], ['Spectra', 'Normal Attack', 60], ['Spectra Vandal', 'Normal Attack', 80],
  ['Cortege', 'Held', 100], ['Larkspur', 'Normal Attack', 100], ['Larkspur Prime', 'Normal Attack', 100],
  ['Artax', 'Normal Attack', 100], ['Tazicor', 'Normal Attack', 40],
];

for (const [weapon, beam, rounds] of HALF) {
  void test(`${weapon} fires two ticks a round, with and without a chosen fire mode`, () => {
    for (const mode of [undefined, beam]) {
      const build = resolve(weapon, { mode });
      assert.equal(build.magazineSize, rounds, 'the magazine itself stays in rounds');
      close(magazineSeconds(build), (2 * rounds) / build.fireRate);
    }
  });
}

void test('Amprex fires its 100 rounds in 16.7 s', () => {
  close(magazineSeconds(resolve('Amprex')), 100 / 0.5 / 12, 1e-3);
});

void test('Convectrix: the alt-fire takes half rounds too', () => {
  const build = resolve('Convectrix', { mode: 'Alt-Fire' });
  close(magazineSeconds(build), (2 * 70) / build.fireRate);
});

void test('Gaze and Vermisplicer kitguns fire two ticks a round, Rattleguts one shot', () => {
  for (const [name, perRound] of [['Gaze / Brash / Splat', 2], ['Vermisplicer / Brash / Splat', 2], ['Gaze / Gibber / Splat', 2], ['Rattleguts / Gibber / Splat', 1]] as const) {
    const build = resolve(name);
    close(magazineSeconds(build), (perRound * build.magazineSize) / build.fireRate);
  }
});

void test('a whole round a tick where the wiki says so, and for flamethrowers until they are checked in game (#486)', () => {
  for (const weapon of ['Enkaus', 'Atomos', 'Kuva Nukor', 'Verglas', 'Verglas Prime', 'Lizzie', 'Ignis', 'Ignis Wraith', 'Embolist']) {
    const build = resolve(weapon);
    assert.equal(build.ammo.cost, 1, weapon);
    close(magazineSeconds(build), build.magazineSize / build.fireRate);
  }
  // An Incarnon beam has its own charges.
  assert.equal(resolve('Torid', { incarnon: ['form'] }).ammo.cost, 1);
  // Only the beam: Phantasma's bomb takes its own rounds, in its magazine.
  assert.equal(resolve('Phantasma', { mode: 'Plasma Bomb Impact' }).ammo.cost, 1);
});

void test('Ammo Efficiency and Energized Munitions multiply with the half round', () => {
  const riven = { stats: ['crit-chance', 'ammo-efficiency'], values: { 'crit-chance': 100, 'ammo-efficiency': 40 } };
  close(resolve('Amprex', { riven }).ammo.cost, 0.5 * 0.6);
  close(resolve('Amprex', { riven, buffs: ['energized-munitions'] }).ammo.cost, 0.5 * 0.6 * 0.25);
});

void test('the note on free shots speaks of Ammo Efficiency only, not of the half round', () => {
  const target = defined(scaledFor(planOf('Amprex', [])));
  const notes = (extra: Partial<Build>): string[] => hitEnemy(snapshot, resolve('Amprex', extra), target, {}).warnings.filter((line) => line.startsWith('Ammo:'));
  assert.deepEqual(notes({}), []);
  assert.match(notes({ buffs: ['energized-munitions'] }).join(), /^Ammo: 75\.0% of shots cost no ammo/);
});

void test('Primary Plated Round: 10 s of the 16.7 s magazine get 15 x sqrt(5 x 100 rounds) %', () => {
  const total = (arcanes: string[]): number => resolve('Amprex', { arcanes, stackMode: 'max' }).shotDamage;
  const share = (10 * 12) / 200;
  close(total(['Primary Plated Round']) / total([]), 1 + 0.15 * Math.sqrt(500) * share, 1e-2);
});

void test('a reload buff is up for its seconds of the longer magazine cycle', () => {
  // The same rifle with rounds of 1 and of 0.5: 10 rounds at 2/s and a 1 s reload are a cycle of 6 s, then 11 s.
  const bonus = (ammoCost: number): number => {
    const snap = snapshotOf([testWeapon({ magazineSize: 10, fireRate: 2, reloadTime: 1, impact: 100 }, {
      trigger: 'Held', modes: [{ name: 'Beam', trigger: 'Hit-Scan', stats: testWeapon({ magazineSize: 10, fireRate: 2, reloadTime: 1, impact: 100 }).stats, ammoCost }],
    })], [mod('Reload Test', 0, ['On Reload: +100% Damage for 3s'])]);
    const of = (mods: string[]): number => resolveBuild(snap, { weapon: 'Test Weapon', mods, stackMode: 'max' }).shotDamage;
    return of(['Reload Test']) / of([]) - 1;
  };
  close(bonus(1), 3 / 6, 1e-2);
  close(bonus(0.5), 3 / 11, 1e-2);
});

const RIFLE = ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Speed Trigger', 'Hellfire', 'Infected Clip', 'Vile Acceleration', 'Fast Hands', 'Magazine Warp'];
const SHOTGUN = ['Primed Point Blank', "Hell's Chamber", 'Blunderbuss', 'Primed Ravage', 'Shotgun Spazz', 'Toxic Barrage', 'Scattering Inferno', 'Ammo Stock', 'Tactical Pump', 'Accelerated Blast'];
const PISTOL = ['Hornet Strike', 'Barrel Diffusion', 'Lethal Torrent', 'Primed Pistol Gambit', 'Primed Target Cracker', 'Heated Charge', 'Pathogen Rounds', 'Quickdraw', 'Slip Magazine', 'Gunslinger'];
const WALKS: [string, string[], Partial<Build>][] = [
  ['Amprex', RIFLE, {}],
  ['Amprex', RIFLE, { buffs: ['energized-munitions'] }],
  ['Phantasma Prime', SHOTGUN, {}],
  ['Synoid Gammacor', PISTOL, {}],
];

for (const [weapon, mods, base] of WALKS) {
  const label = [weapon, ...(base.buffs ?? [])].join(' with ');
  for (const objective of ['ttk', 'group'] as const) {
    void test(`giving builds up early keeps the best ones at half a round a tick: ${label}, ${objective}`, (t) => {
      const plan = planOf(weapon, mods, { objective, kills: 10, base });
      const pruned = runShard(snapshot, plan, { limit: 20 });
      t.diagnostic(`${String(pruned.givenUp)} of ${String(pruned.evaluated)} given up`);
      assert.deepEqual(pruned.top, runShard(snapshot, plan, { limit: 20, prune: false }).top);
      assert.ok(pruned.givenUp > 0, 'nothing was given up');
    });
  }

  void test(`the GPU model scores half rounds like the exact ranking: ${label}`, () => {
    const set = mods.slice(0, 4);
    const request = { weapon, enemy: 'Bombard', level: 150, pool: 80, limit: 1, workers: 1, simulate: false, base };
    const model = gpuModel(snapshot, request, 1);
    const combo = set.map((name) => model.candidates.indexOf(name)).sort((a, b) => a - b);
    assert.ok(!combo.includes(-1), `not all of ${set.join(', ')} are candidates`);
    const ratio = proxyScore(model, combo) / scoreCombinations(snapshot, gpuPlan(snapshot, request), [set], 1).top[0].score;
    assert.ok(Math.abs(ratio - 1) < 0.01, `proxy/exact ${String(ratio)}`);
  });
}

void test('a beam keeps the limit per slot order (leaf-ceiling.ts), which does not follow other ammo multipliers', () => {
  const why = (base: Partial<Build>): string | null => {
    const plan = planOf('Amprex', RIFLE, { kills: 10, base });
    return uncovered(snapshot, plan, scaledFor(plan));
  };
  assert.equal(why({}), null);
  assert.notEqual(why({ buffs: ['energized-munitions'] }), null);
});

void test('attack facts: a beam\'s half rounds are read, a cost of 0 or 1 and the unchecked flamethrowers are not', () => {
  const beam = (AmmoCost: number): object => ({ Attacks: [{ AttackIndex: 1, AttackName: 'Beam', AmmoCost }] });
  const facts = attackFactsFrom([{ Half: beam(0.5), Whole: beam(1), Free: beam(0), Ignis: beam(0.5), Embolist: beam(0.5) }]);
  assert.deepEqual(facts.get('Half')?.get('Beam'), { ammoCost: 0.5 });
  for (const weapon of ['Whole', 'Free', 'Ignis', 'Embolist']) assert.equal(facts.get(weapon), undefined, weapon);
  assert.deepEqual(facts.get('Artax')?.get('Normal Attack'), { ammoCost: 0.5 });
});

void test('applyReach writes half rounds only: a cost above 1 is build-data\'s, for exalted weapons it is energy', () => {
  const snap = snapshotOf([testWeapon({}, { modes: ['Beam', 'Wave'].map((name) => ({ name, trigger: null, stats: testWeapon().stats })) })], []);
  const facts = attackFactsFrom([{ 'Test Weapon': { Attacks: [{ AttackName: 'Beam', AmmoCost: 0.5 }, { AttackName: 'Wave', AmmoCost: 15 }] } }]);
  assert.equal(applyReach(snap, facts).length, 1);
  assert.deepEqual(snap.weapons['Test Weapon'].modes.map((mode) => mode.ammoCost), [0.5, undefined]);
  assert.deepEqual(applyReach(snap, facts), []);
});
