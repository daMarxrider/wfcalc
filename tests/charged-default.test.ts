/** A charged weapon with no fire mode chosen fires its charged shot, with that shot's crit and status (#455). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { arsenalAttack, baseSum, statsForMode } from '../src/engine/attacks.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { gpuPlan, runShard, scoreCombinations } from '../src/engine/bruteforce.ts';
import { gpuModel } from '../src/engine/gpu-model.ts';
import { byCodeUnit } from '../src/sort.ts';
import { proxyScore } from '../src/web/gpu-search.js';
import type { WeaponData, WeaponMode, WeaponStats } from '../src/types.ts';
import { planOf } from './leaf-ceiling-check.ts';

const snapshot = loadSnapshot();
const near = (actual: number, expected: number, label: string): void => { assert.ok(Math.abs(actual - expected) < 1e-3, `${label}: ${String(actual)}, expected ${String(expected)}`); };

// Critical chance and multiplier, status chance of the charged shot: wiki weapon data (Module:Weapons/data, 2026-12-31).
const CHARGED: Record<string, [number, number, number]> = {
  Nataruk: [0.5, 2.2, 0.5],
  Lanka: [0.25, 2, 0.25],
  Epitaph: [0.48, 2.6, 0.04],
  'Epitaph Prime': [0.5, 3, 0.14],
  Cinta: [0.36, 3, 0.32],
  Velocitus: [0.6, 3.6, 0.25],
  Ballistica: [0.15, 1.5, 0.1],
  'Rakta Ballistica': [0.2, 1.5, 0.1],
  Corvas: [0.4, 3, 0.13],
  'Corvas Prime': [0.56, 3, 0.3],
  Drakgoon: [0.075, 2, 0.069],
  'Kuva Drakgoon': [0.21, 2.5, 0.09],
};

for (const [weapon, [critChance, critMultiplier, statusChance]] of Object.entries(CHARGED)) {
  void test(`${weapon} with no fire mode chosen has the crit and status of its charged shot`, () => {
    const { stats } = statsForMode(snapshot.weapons[weapon]);
    near(stats.critChance, critChance, 'critical chance');
    near(stats.critMultiplier, critMultiplier, 'critical multiplier');
    near(stats.statusChance, statusChance, 'status chance');
  });
}

const KEYS = ['critChance', 'critMultiplier', 'statusChance'] as const;
type Hit = Pick<WeaponStats, typeof KEYS[number]>;
/** Same crit and status; DE shows some multipliers with two decimals where the wiki rounds (Sweeper 1.75, wiki 1.8). */
const sameHit = (a: Hit, b: Hit): boolean => KEYS.every((key) => Math.abs(a[key] - b[key]) <= (key === 'critMultiplier' ? 0.051 : 0.006));

/** The attacks with the default's damage, alone or with their explosion, and its pellets. */
function standsFor(weapon: WeaponData): WeaponMode[] {
  const total = baseSum(weapon.stats);
  return weapon.modes.filter((mode) => mode.stats.multishot === weapon.stats.multishot
    && [mode.stats, statsForMode(weapon, mode.name).stats].some((stats) => Math.abs(baseSum(stats) - total) <= 0.01 * total));
}

/** Guns whose default matches no attack for another reason than #455. */
const ELSEWHERE: Record<string, string> = {
  Kohm: 'status per pellet for 9 pellets, the wiki has 12 (#463)',
  'Kuva Kohm': 'status per pellet for 9 pellets, the wiki has 12 (#463)',
  Sonicor: 'the export has the explosion\'s damage and crit with the projectile\'s 0% status',
};

void test('every gun\'s default has the crit and status of an attack that deals its damage', () => {
  const guns = Object.values(snapshot.weapons).filter((weapon) => !weapon.category.includes('melee') && standsFor(weapon).length > 0);
  const wrong = guns.filter((weapon) => !standsFor(weapon).some((mode) => sameHit(statsForMode(weapon).stats, mode.stats)));
  assert.deepEqual(wrong.map((weapon) => weapon.name).sort(byCodeUnit), Object.keys(ELSEWHERE).sort(byCodeUnit));
  assert.ok(guns.length > 250, `only ${String(guns.length)} guns compared`);
});

void test('a default that fires the charged shot has the crit and status of that shot by name', () => {
  const charged = Object.values(snapshot.weapons).flatMap((weapon) => {
    const attack = weapon.category.includes('melee') ? null : arsenalAttack(weapon);
    return attack ? [{ weapon, attack }] : [];
  });
  const wrong = charged.filter(({ weapon, attack }) => !sameHit(statsForMode(weapon).stats, statsForMode(weapon, attack.name).stats));
  assert.deepEqual(wrong.map(({ weapon }) => weapon.name), []);
  assert.ok(charged.length > 30, `only ${String(charged.length)} charged guns`);
});

void test('Nataruk with +150% critical chance and +120% critical damage averages x5.8, not x2.5', () => {
  const { averageShotDamage, shotDamage } = resolveBuild(snapshot, { weapon: 'Nataruk', mods: ['Point Strike', 'Vital Sense'] });
  assert.ok(Math.abs(averageShotDamage / shotDamage - 5.8) < 0.05, String(averageShotDamage / shotDamage));
});

void test('Nataruk forces an Impact proc with the quick shot only, so not with no mode chosen', () => {
  const procs = (mode?: string): string[] => resolveBuild(snapshot, { weapon: 'Nataruk', mods: [], mode }).forcedProcs.map((proc) => proc.type);
  assert.deepEqual(procs(), []);
  assert.deepEqual(procs('Quick Shot'), ['impact']);
});

const BOW = ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Hellfire', 'Infected Clip', 'Stormbringer', 'Cryo Rounds', 'Speed Trigger', 'Malignant Force'];
const PISTOL = ['Hornet Strike', 'Barrel Diffusion', 'Lethal Torrent', 'Primed Pistol Gambit', 'Primed Target Cracker', 'Heated Charge', 'Convulsion', 'Pathogen Rounds', 'Deep Freeze', 'Frostbite'];
const ARCHGUN = ['Primed Rubedo-Lined Barrel', 'Primed Dual Rounds', 'Parallax Scope', 'Hollowed Bullets', 'Automatic Trigger', 'Primed Combustion Rounds', 'Electrified Barrel', 'Venomous Clip', 'Polar Magazine', 'Hypothermic Shell'];

for (const [weapon, mods] of [['Nataruk', BOW], ['Epitaph Prime', PISTOL], ['Velocitus', ARCHGUN]] as const) {
  for (const objective of ['ttk', 'group'] as const) {
    void test(`giving builds up early keeps the best ones with no mode chosen: ${weapon}, ${objective}`, (t) => {
      const plan = planOf(weapon, [...mods], { objective, kills: 10 });
      const pruned = runShard(snapshot, plan, { limit: 20 });
      t.diagnostic(`${String(pruned.givenUp)} of ${String(pruned.evaluated)} given up`);
      assert.deepEqual(pruned.top, runShard(snapshot, plan, { limit: 20, prune: false }).top);
      assert.ok(pruned.givenUp > 0, 'nothing was given up');
    });
  }

  void test(`the GPU model scores the default like the exact ranking: ${weapon}`, () => {
    const request = { weapon, enemy: 'Bombard', level: 150, pool: 60, limit: 1, workers: 1, simulate: false };
    const model = gpuModel(snapshot, request, 1);
    const set = mods.slice(0, 4);
    const combo = set.map((name) => model.candidates.indexOf(name)).sort((a, b) => a - b);
    assert.ok(!combo.includes(-1), `not all of ${set.join(', ')} are candidates`);
    const ratio = proxyScore(model, combo) / scoreCombinations(snapshot, gpuPlan(snapshot, request), [set], 1).top[0].score;
    assert.ok(Math.abs(ratio - 1) < 0.001, `proxy/exact ${String(ratio)}`);
  });
}
