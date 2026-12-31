/** The mods the searches choose from (#445): every mod whose effect the engine counts, in the fights the request asks for. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot, modsForWeapon } from '../src/data.ts';
import { DAMAGE_TARGETS, LEFT_OUT_TARGETS, search, searchableMods } from '../src/engine/search.ts';
import { gpuPlan, planBruteForce, runShard, scoreCombinations } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { gpuModel } from '../src/engine/gpu-model.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { proxyScore } from '../src/web/gpu-search.js';
import type { ModData, WeaponData } from '../src/types.ts';
import { defined } from './builders.ts';
import { planOf } from './leaf-ceiling-check.ts';

const snapshot = loadSnapshot();
const target = scaleEnemy(snapshot, defined(snapshot.enemies['Heavy Gunner']), 150, {});
/** Every way of playing that a mod can ask for. */
const everything: Partial<Build> = { hit: 'head', stackMode: 'max', conditions: { aiming: true, mercyOpen: true, sliding: true, airborne: true, statusTypes: 3 } };

const candidates = (weapon: string, base?: Partial<Build>, exilus = false): string[] =>
  searchableMods(snapshot, snapshot.weapons[weapon], undefined, { factionMods: true, exilus, base }).map((mod) => mod.name);

/** Whether the mod changes the weapon's damage per second. */
function changesDamage(weapon: WeaponData, mod: ModData, base: Partial<Build>): boolean {
  const dps = (mods: string[]): number => hitEnemy(snapshot, resolveBuild(snapshot, { ...base, weapon: weapon.name, mods: mods.map((name) => ({ name })) }), target, {}).totalDps;
  const without = dps([]);
  return Math.abs(dps([mod.name]) - without) > 1e-6 * without;
}

/** One weapon of each kind: mods fit and count by type, by exalted family and by whether it throws. */
function weaponKinds(): WeaponData[] {
  const throws = (weapon: WeaponData): boolean => weapon.modes.some((mode) => mode.trigger === 'Thrown');
  const kindOf = (weapon: WeaponData): string => [weapon.type, weapon.exalted?.family, throws(weapon)].join();
  return [...new Map(Object.values(snapshot.weapons).map((weapon) => [kindOf(weapon), weapon])).values()];
}

/** The mods of a weapon that change its damage though no search tries them. */
function unsearched(weapon: WeaponData, throwing: boolean): ModData[] {
  const base = { ...everything, conditions: { ...everything.conditions, throwing } };
  const searched = new Set([...candidates(weapon.name, base), ...candidates(weapon.name, base, true)]);
  // Never searched: Conclave mods, and a trigger lock on a weapon with another trigger.
  return modsForWeapon(snapshot, weapon).filter((mod) => !mod.conclave && !searched.has(mod.name)
    && !mod.effects.some((effect) => effect.target === 'requiresSemiTrigger') && changesDamage(weapon, mod, base));
}

void test('a mod that changes the damage in the engine is searched, or its effect is listed as left out', () => {
  const found = weaponKinds().flatMap((weapon) => [false, true].flatMap((throwing) => unsearched(weapon, throwing)));
  const reasons = (mod: ModData): string[] => mod.effects.map((effect) => String(effect.target)).filter((name) => name in LEFT_OUT_TARGETS);
  assert.deepEqual([...new Set(found.filter((mod) => !reasons(mod).length).map((mod) => mod.name))], []);
  // Every entry of the list is still needed, and none is searched after all.
  assert.deepEqual(new Set(found.flatMap(reasons)), new Set(Object.keys(LEFT_OUT_TARGETS)));
  assert.deepEqual(Object.keys(LEFT_OUT_TARGETS).filter((name) => DAMAGE_TARGETS.has(name)), []);
});

void test('Impact proc mods are candidates on every weapon class that has one', () => {
  for (const [weapon, mod] of [['Soma Prime', 'Internal Bleeding'], ['Lex Prime', 'Hemorrhage'], ['Hek', 'Magnetic Welt']]) {
    assert.ok(candidates(weapon).includes(mod), `${mod} on ${weapon}`);
    assert.ok(planBruteForce(snapshot, { weapon, allCombinations: true, simulate: false }).candidates.includes(mod), `${mod} in the brute force on ${weapon}`);
  }
});

void test('weak point mods are candidates with head hits only, where they do something', () => {
  for (const [weapon, acuity, mercy] of [['Vectis Prime', 'Primary Acuity', 'Exploitation'], ['Lex Prime', 'Pistol Acuity', 'Final Mercy']]) {
    assert.ok(candidates(weapon, { hit: 'head' }).includes(acuity), `${acuity}, head hits`);
    assert.ok(!candidates(weapon, { hit: 'body' }).includes(acuity), `${acuity}, body hits`);
    assert.ok(!candidates(weapon, { hit: 'head' }).includes(mercy), `${mercy}, no mercy kill open`);
    assert.ok(!candidates(weapon, { hit: 'head', stackMode: 'max' }).includes(mercy), `${mercy}, max stacks but no mercy kill open`);
    assert.ok(candidates(weapon, { hit: 'head', conditions: { mercyOpen: true } }).includes(mercy), `${mercy}, mercy kill open`);
    assert.ok(!candidates(weapon, { hit: 'body', conditions: { mercyOpen: true } }).includes(mercy), `${mercy}, body hits`);
  }
  // Its line also adds an element, which body hits get too.
  assert.ok(candidates('Vectis Prime', { hit: 'body' }).includes('Focus Fire'));
});

void test('Power Throw is a candidate for the thrown glaive only', () => {
  assert.ok(!candidates('Cerata').includes('Power Throw'));
  assert.ok(candidates('Cerata', { conditions: { throwing: true } }).includes('Power Throw'));
  const thrown = defined(snapshot.weapons.Cerata.modes.find((mode) => mode.trigger === 'Thrown')).name;
  assert.ok(candidates('Cerata', { mode: thrown }).includes('Power Throw'));
});

void test('Vectis Prime with Point Strike and Vital Sense, head hits: the quick search takes Primary Acuity over multishot', () => {
  const [build] = search(snapshot, { weapon: 'Vectis Prime', objective: 'dps', enemy: 'Heavy Gunner', level: 150, limit: 1, mustInclude: ['Point Strike', 'Vital Sense'], base: { hit: 'head' } }).builds;
  assert.ok(build.mods.some((mod) => mod.name === 'Primary Acuity'), build.mods.map((mod) => mod.name).join(', '));
});

const RIFLE = ['Serration', 'Galvanized Chamber', 'Point Strike', 'Vital Sense', 'Vile Acceleration', 'Hellfire', 'Stormbringer', 'Infected Clip'];
const WALKS: [string, string[], object][] = [
  ['Fulmin', [...RIFLE, 'Hunter Munitions', 'Internal Bleeding'], {}],
  ['Soma Prime', [...RIFLE, 'Primary Acuity', 'Exploitation'], { base: { hit: 'head', conditions: { mercyOpen: true } } }],
  ['Lex Prime', ['Hornet Strike', 'Galvanized Diffusion', 'Lethal Torrent', 'Primed Pistol Gambit', 'Primed Target Cracker', 'Heated Charge', 'Convulsion', 'Pathogen Rounds', 'Pistol Acuity', 'Hemorrhage'], { base: { hit: 'head' } }],
  ['Hek', ['Primed Point Blank', 'Galvanized Hell', 'Blunderbuss', 'Primed Ravage', 'Scattering Inferno', 'Toxic Barrage', 'Primed Charged Shell', 'Accelerated Blast', 'Vicious Spread', 'Magnetic Welt'], { enemy: 'Corpus Tech' }],
  ['Cerata', ['Primed Pressure Point', 'Organ Shatter', 'True Steel', 'Primed Fury', 'Molten Impact', 'Shocking Touch', 'Primed Fever Strike', 'North Wind', 'Galvanized Steel', 'Power Throw'], { base: { conditions: { throwing: true, consecutiveThrow: 3 } } }],
];

for (const [weapon, mods, request] of WALKS) {
  for (const objective of ['ttk', 'group'] as const) {
    void test(`giving builds up early keeps the best ones with the new candidates: ${weapon}, ${objective}`, (t) => {
      const plan = planOf(weapon, mods, { objective, kills: 10, ...request });
      const pruned = runShard(snapshot, plan, { limit: 20 });
      const full = runShard(snapshot, plan, { limit: 20, prune: false });
      t.diagnostic(`${String(pruned.givenUp)} of ${String(pruned.evaluated)} given up`);
      assert.deepEqual(pruned.top, full.top);
      assert.ok(pruned.givenUp > 0, 'nothing was given up');
      assert.ok(full.top.some((build) => build.mods.some((mod) => mods.slice(8).includes(mod.name))), 'the premise: a new candidate is in a kept build');
    });
  }
}

// Fixed mods reach the GPU model in its base; a candidate has a vector of its own.
for (const [weapon, mods, base] of [
  ['Fulmin', ['Serration', 'Internal Bleeding'], {}],
  ['Hek', ['Primed Point Blank', 'Magnetic Welt'], {}],
  ['Soma Prime', ['Serration', 'Split Chamber', 'Primary Acuity'], { hit: 'head' }],
  ['Lex Prime', ['Hornet Strike', 'Final Mercy'], { hit: 'head', conditions: { mercyOpen: true } }],
  ['Cerata', ['Primed Pressure Point', 'Power Throw'], { conditions: { throwing: true, consecutiveThrow: 3 } }],
] as [string, string[], Partial<Build>][]) {
  void test(`the GPU model scores the new candidates like the exact ranking: ${weapon} with ${mods.join(', ')}`, () => {
    const request = { weapon, enemy: 'Corpus Tech', level: 150, pool: 60, limit: 1, workers: 1, simulate: true, base };
    const model = gpuModel(snapshot, request, 5);
    const combo = mods.map((name) => model.candidates.indexOf(name)).sort((a, b) => a - b);
    assert.ok(!combo.includes(-1), `not all of ${mods.join(', ')} are candidates`);
    const ratio = proxyScore(model, combo) / scoreCombinations(snapshot, gpuPlan(snapshot, request), [mods], 1).top[0].score;
    assert.ok(Math.abs(ratio - 1) < 0.01, `proxy/exact ${String(ratio)}`);
  });
}
