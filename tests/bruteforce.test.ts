/**
 * Brute-force search tests.
 *
 * The claim the brute force makes is stronger than the greedy search's: "no build in the
 * candidate set beats this one". The first test checks exactly that against a naive enumeration
 * of every subset in every slot order; the rest pin the player's inputs (fixed mods, Steel Path)
 * on the real data.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, bruteForceFromCombinations, gpuPlan, makeScorer, planBruteForce, scaleTarget } from '../src/engine/bruteforce.ts';
import { search } from '../src/engine/search.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { parseModEffects } from '../src/mods/parse.ts';
import type { EnemyData, ModData, Snapshot, WeaponData } from '../src/types.ts';
import { lookup } from '../src/lookup.ts';
import { defined } from './builders.ts';
import { bestSetResult } from '../src/web/all-rounder.js';
import type { BruteForceResult } from '../src/engine/bruteforce.ts';

function mod(name: string, topRankStats: string[], overrides: Partial<ModData> = {}): ModData {
  const { effects } = parseModEffects([topRankStats]);
  return {
    id: name, name, category: 'Primary Mod', classes: ['Rifle'], polarity: 'madurai', rarity: 'Rare',
    baseDrain: 4, maxRank: 5, description: topRankStats.join('\n'), effects, cardImage: null, partial: false,
    outOfScopeLines: [], incompatible: [], set: null, upgradeTypes: [], isAugment: false, isRiven: false,
    conclave: false, ...overrides,
  };
}

const testWeapon: WeaponData = {
  id: 'Test Rifle', name: 'Test Rifle', category: 'primary', type: 'Rifle', masteryRank: 0, disposition: 1,
  dispositionMultiplier: 1, polarities: [], exilusPolarity: null, modClasses: ['Rifle'], modes: [], hasRivenSlot: true,
  stats: {
    impact: 20, puncture: 30, slash: 50, heat: 0, cold: 0, electricity: 0, toxin: 0, blast: 0, corrosive: 0, gas: 0,
    magnetic: 0, radiation: 0, viral: 0, true: 0, void: 0, tau: 0,
    critChance: 0.25, critMultiplier: 2, statusChance: 0.2, fireRate: 8, multishot: 1, magazineSize: 40, reloadTime: 2,
  },
};

const target: EnemyData = {
  id: 'Heavy', name: 'Heavy', faction: 'grineer', healthClass: 'Grineer', kind: 'Grineer', baseLevel: 1,
  health: 300, shield: 0, armor: 500,
  pools: [{ type: 'Alloy Armor', category: 'armor', amount: 500 }, { type: 'Cloned Flesh', category: 'health', amount: 300 }],
  toxinBypassesShields: true,
};

/** A shielded Corpus unit: what a Grineer faction mod does nothing against. */
const shielded: EnemyData = {
  id: 'Tech', name: 'Tech', faction: 'corpus', healthClass: 'Corpus', kind: 'Corpus', baseLevel: 1,
  health: 300, shield: 200, armor: 0,
  pools: [{ type: 'Shield', category: 'shield', amount: 200 }, { type: 'Flesh', category: 'health', amount: 300 }],
  toxinBypassesShields: true,
};

/** A primary arcane with one always-on effect line. */
function arcane(name: string, line: string) {
  return { id: name, name, category: 'Primary Arcane', rarity: 'Rare', maxRank: 5, description: line, levels: [], effects: parseModEffects([[line]]).effects, slot: 'primary' };
}

function testSnapshot(mods: ModData[], enemies: EnemyData[] = [target], arcanes: ReturnType<typeof arcane>[] = []): Snapshot {
  const byName = <T extends { name: string }>(items: T[]) => Object.fromEntries(items.map((item) => [item.name, item]));
  return {
    version: 1, generatedAt: '', gameVersion: '',
    weapons: byName([testWeapon]), mods: byName(mods), arcanes: byName(arcanes), warframes: {}, abilities: {},
    enemies: byName(enemies),
    modifiers: { corrosive: { Grineer: 50 }, impact: { Grineer: 50 }, slash: {}, heat: {}, cold: {}, toxin: {}, viral: {}, blast: {}, gas: {}, magnetic: {}, radiation: {}, electricity: {} },
    healthTypes: { 'Alloy Armor': 'armor', 'Cloned Flesh': 'health', Shield: 'shield', Flesh: 'health' },
    incarnons: {}, setBonuses: {}, rivenStats: {},
  } as unknown as Snapshot;
}

const pool = [
  mod('Serration', ['+165% Damage'], { maxRank: 10 }),
  mod('Split Chamber', ['+90% Multishot']),
  mod('Point Strike', ['+150% Critical Chance']),
  mod('Vital Sense', ['+120% Critical Damage']),
  mod('Hellfire', ['+90% Heat'], { polarity: 'naramon' }),
  mod('Cryo Rounds', ['+90% Cold'], { polarity: 'naramon' }),
  mod('Infected Clip', ['+90% Toxin'], { polarity: 'naramon' }),
  mod('Stormbringer', ['+90% Electricity'], { polarity: 'naramon' }),
  mod('Rifle Aptitude', ['+90% Status Chance']),
  mod('Speed Trigger', ['+60% Fire Rate']),
  mod('Amalgam Serration', ['+155% Damage'], { maxRank: 10, incompatible: ['Serration'] }),
];
pool[0].incompatible = ['Amalgam Serration'];

function score(snapshot: Snapshot, names: string[], level: number): number {
  const resolved = resolveBuild(snapshot, { weapon: 'Test Rifle', mods: names });
  const hit = hitEnemy(snapshot, resolved, scaleEnemy(snapshot, target, level));
  return hit.timeToKill === null ? -Infinity : 1 / hit.timeToKill;
}

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
}

void test('brute force finds the same optimum as every subset in every slot order', async () => {
  const snapshot = testSnapshot(pool);
  const fixed = ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense'];
  const result = await bruteForce(snapshot, {
    weapon: 'Test Rifle', enemy: 'Heavy', level: 120, capacity: 60, fixed, limit: 3,
    // The enumeration is what is under test here; the simulated re-rank has its own test.
    simulate: false,
  });
  assert.equal(result.exhaustive, true);
  assert.equal(result.workers, 1, 'an in-memory snapshot cannot be reloaded by workers');

  // Naive: every 4-mod subset of the rest, every order of the whole build.
  const rest = pool.map((mod) => mod.name).filter((name) => !fixed.includes(name) && name !== 'Amalgam Serration');
  let best = -Infinity;
  const choose = (start: number, chosen: string[]): void => {
    if (chosen.length === 4) {
      for (const order of permutations(chosen)) best = Math.max(best, score(snapshot, [...fixed, ...order], 120));
      return;
    }
    for (let i = start; i < rest.length; i++) choose(i + 1, [...chosen, rest[i]]);
  };
  choose(0, []);

  const top = result.builds[0];
  assert.ok(top.timeToKill !== null);
  const found = 1 / top.timeToKill;
  assert.ok(Math.abs(found - best) <= 1e-9 * best, `brute force ${String(found)} vs naive ${String(best)}`);
  for (const name of fixed) assert.ok(top.mods.some((mod) => mod.name === name && mod.fixed), `${name} is fixed`);
  // Ranked best first.
  for (let i = 1; i < result.builds.length; i++) {
    assert.ok((result.builds[i - 1].timeToKill ?? Infinity) <= (result.builds[i].timeToKill ?? Infinity));
  }
});

void test('incompatible mods are never combined and a fixed mod excludes its family', async () => {
  const snapshot = testSnapshot(pool);
  const plan = planBruteForce(snapshot, { weapon: 'Test Rifle', enemy: 'Heavy', fixed: ['Serration'] });
  assert.ok(!plan.candidates.includes('Amalgam Serration'));
  const free = await bruteForce(snapshot, { weapon: 'Test Rifle', enemy: 'Heavy', limit: 10 });
  for (const build of free.builds) {
    const names = build.mods.map((mod) => mod.name);
    assert.ok(!(names.includes('Serration') && names.includes('Amalgam Serration')));
  }
});

void test('a mod with a Primed version in the pool is not searched, unless the Primed one is excluded', () => {
  const primed = mod('Primed Point Strike', ['+165% Critical Chance'], { maxRank: 10, incompatible: ['Point Strike'] });
  const snapshot = testSnapshot([...pool, primed]);
  const plan = planBruteForce(snapshot, { weapon: 'Test Rifle', enemy: 'Heavy', allCombinations: true });
  assert.ok(plan.candidates.includes('Primed Point Strike'));
  assert.ok(!plan.candidates.includes('Point Strike'));
  const notOwned = planBruteForce(snapshot, { weapon: 'Test Rifle', enemy: 'Heavy', exclude: ['Primed Point Strike'], allCombinations: true });
  assert.ok(notOwned.candidates.includes('Point Strike'));
});

void test('all combinations ignores the budget: every candidate, exhaustive', () => {
  const snapshot = testSnapshot(pool);
  const tight = planBruteForce(snapshot, { weapon: 'Test Rifle', enemy: 'Heavy', maxEvaluations: 10 });
  assert.equal(tight.exhaustive, false);
  const all = planBruteForce(snapshot, { weapon: 'Test Rifle', enemy: 'Heavy', maxEvaluations: 10, allCombinations: true });
  assert.equal(all.exhaustive, true);
  assert.equal(all.leftOut.length, 0);
});

void test('progress counts pruned branches, so it ends exactly at the planned total', async () => {
  const snapshot = testSnapshot(pool);
  const seen: [number, number][] = [];
  // 30 capacity, no Forma: many branches are pruned, which used to leave the count short.
  await bruteForce(snapshot, { weapon: 'Test Rifle', enemy: 'Heavy', capacity: 30, maxForma: 0, workers: 1, onProgress: (done, total, phase) => { if (!phase) seen.push([done, total]); } });
  const [done, total] = defined(seen.at(-1));
  assert.equal(done, total);
  assert.ok(seen.every(([d], i) => i === 0 || d >= seen[i - 1][0]));
});

void test('aborting the signal stops the worker threads and rejects at once', async () => {
  const stop = new AbortController();
  let aborted = 0;
  const run = bruteForce(loadSnapshot(), { weapon: 'Lex Prime', enemy: 'Heavy Gunner', level: 100, workers: 2, signal: stop.signal, onProgress: () => { aborted ||= performance.now(); stop.abort(new Error('stopped')); } });
  await assert.rejects(run, /stopped/);
  // Timed from the abort, not the start: loading and worker start-up vary with the runner (#77). A full run takes far longer.
  assert.ok(performance.now() - aborted < 2000, `rejected ${String(performance.now() - aborted)} ms after the abort`);
});

void test('capacity prunes: with 30 capacity and no Forma every result fits', async () => {
  const snapshot = testSnapshot(pool);
  const result = await bruteForce(snapshot, { weapon: 'Test Rifle', enemy: 'Heavy', capacity: 30, maxForma: 0, limit: 5 });
  assert.ok(result.builds.length > 0);
  for (const build of result.builds) {
    assert.ok(build.capacityUsed <= 30, `${String(build.capacityUsed)} > 30`);
    assert.equal(build.formaNeeded, 0);
  }
});

void test('bad input is an InputError with a code', () => {
  const snapshot = testSnapshot(pool);
  assert.throws(() => planBruteForce(snapshot, { weapon: 'Nope' }), { code: 'unknown_weapon' });
  assert.throws(() => planBruteForce(snapshot, { weapon: 'Test Rifle', enemy: 'Heavy', fixed: ['Not A Mod'] }), { code: 'unknown_mod' });
  assert.throws(
    () => planBruteForce(snapshot, { weapon: 'Test Rifle', enemy: 'Heavy', fixed: ['Serration', 'Amalgam Serration'] }),
    { code: 'incompatible_mods' },
  );
});

// --------------------------------------------------------------------- all-rounder sets (#139)

/** Seven fixed mods, so the one free slot decides between a Grineer-only mod and a neutral one. */
const allRounderFixed = ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Hellfire', 'Rifle Aptitude', 'Speed Trigger'];
const allRounderPool = [
  ...pool.filter((entry) => allRounderFixed.includes(entry.name)),
  mod('Bane of Grineer', ['+30% Damage to Grineer']),
  // (2.65 + 0.78) / 2.65 = x1.294: 0.4% short of the Bane's x1.3 on Grineer, as good everywhere else.
  mod('Heavy Damage', ['+78% Damage']),
];
const setSnapshot = (): Snapshot => testSnapshot(allRounderPool, [target, shielded]);
const freeSlot = (build: { mods: { name: string }[] }): string | undefined => build.mods.find((entry) => !allRounderFixed.includes(entry.name))?.name;

void test('an all-rounder set of one enemy ranks exactly like the single-enemy search', async () => {
  const snapshot = testSnapshot(pool);
  for (const simulate of [false, true]) {
    const request = { weapon: 'Test Rifle', level: 120, fixed: ['Serration', 'Split Chamber'], limit: 5, simulate };
    const single = await bruteForce(snapshot, { ...request, enemy: 'Heavy' });
    const set = await bruteForce(snapshot, { ...request, enemies: ['Heavy'] });
    assert.deepEqual(set.builds.map((build) => build.mods), single.builds.map((build) => build.mods), `simulate ${String(simulate)}`);
    assert.deepEqual(set.builds.map((build) => build.timeToKill), single.builds.map((build) => build.timeToKill));
    assert.equal(defined(set.builds[0].enemies)[0].ratio, 1);
  }
});

void test('a Grineer-only mod wins on Grineer alone, but loses the set to a neutral mod within 1%', async () => {
  const snapshot = setSnapshot();
  const request = { weapon: 'Test Rifle', level: 120, fixed: allRounderFixed, simulate: false, limit: 1, factionMods: true };
  const grineer = await bruteForce(snapshot, { ...request, enemy: 'Heavy' });
  assert.equal(freeSlot(grineer.builds[0]), 'Bane of Grineer');
  const set = await bruteForce(snapshot, { ...request, enemies: ['Heavy', 'Tech'] });
  assert.equal(freeSlot(set.builds[0]), 'Heavy Damage');
  // Weighted far enough towards Grineer, the faction mod is the better trade again.
  const leaning = await bruteForce(snapshot, { ...request, enemies: ['Heavy', 'Tech'], weights: [50, 1] });
  assert.equal(freeSlot(leaning.builds[0]), 'Bane of Grineer');
});

void test('faction mods are searched only when asked (many players do not run them)', async () => {
  const snapshot = setSnapshot();
  const request = { weapon: 'Test Rifle', enemy: 'Heavy', level: 120, fixed: allRounderFixed, simulate: false, limit: 1 };
  const plain = await bruteForce(snapshot, request);
  assert.ok(!plain.candidates.includes('Bane of Grineer'));
  assert.ok(plain.assumptions.some((line) => line.startsWith('Faction mods')));
  const withFaction = await bruteForce(snapshot, { ...request, factionMods: true });
  assert.ok(withFaction.candidates.includes('Bane of Grineer'));
  assert.ok(!withFaction.assumptions.some((line) => line.startsWith('Faction mods')));
});

void test('a build\'s aggregate is the weighted mean (or the worst) of its per-enemy ratios', async () => {
  const snapshot = setSnapshot();
  const request = { weapon: 'Test Rifle', level: 120, fixed: allRounderFixed.slice(0, 5), limit: 5, simulate: false };
  for (const aggregate of ['mean', 'max'] as const) {
    const result = await bruteForce(snapshot, { ...request, enemies: ['Heavy', 'Tech'], weights: [1, 3], aggregate });
    const set = defined(result.set);
    assert.equal(set.aggregate, aggregate);
    assert.deepEqual(set.enemies.map((entry) => entry.weight), [1, 3]);
    for (const build of result.builds) {
      const [heavy, tech] = defined(build.enemies);
      // A ratio is this build's time to kill over the best build's (the best's score is 1 / its time).
      set.enemies.forEach((entry, i) => {
        const onEnemy = [heavy, tech][i];
        assert.ok(onEnemy.ratio >= 1 - 1e-9, `${entry.enemy}: no build beats the best`);
        assert.ok(Math.abs(onEnemy.ratio - defined(onEnemy.timeToKill) * entry.best.final) < 1e-3 * onEnemy.ratio);
      });
      const expected = aggregate === 'mean' ? (heavy.ratio + 3 * tech.ratio) / 4 : Math.max(heavy.ratio, tech.ratio);
      assert.ok(Math.abs(defined(build.aggregateRatio) - expected) < 1e-12, `${aggregate}: ${String(build.aggregateRatio)} vs ${String(expected)}`);
      // The build's own fields are the first enemy's.
      assert.equal(build.timeToKill, heavy.timeToKill);
    }
    for (let i = 1; i < result.builds.length; i++) {
      assert.ok(defined(result.builds[i - 1].aggregateRatio) <= defined(result.builds[i].aggregateRatio) * (1 + 1e-6));
    }
  }
});

void test('the GPU path\'s exact pass on a set: each enemy\'s best from its own search, the same winner as the CPU', async () => {
  const snapshot = setSnapshot();
  const request = { weapon: 'Test Rifle', level: 120, fixed: allRounderFixed.slice(0, 5), simulate: false, factionMods: true, workers: 1 };
  const cpu = await bruteForce(snapshot, { ...request, enemies: ['Heavy', 'Tech'], limit: 1 });
  // What the Find tab does: a single-enemy pass per enemy reports its best, the set pass gets them.
  const enemies = [];
  for (const enemy of ['Heavy', 'Tech']) {
    const single = await bruteForce(snapshot, { ...request, enemy, limit: 1 });
    enemies.push({ enemy, best: defined(single.best) });
  }
  const plan = gpuPlan(snapshot, { ...request, enemies });
  const every: string[][] = [];
  const choose = (start: number, chosen: string[]): void => {
    if (chosen.length === plan.freeSlots) { every.push(chosen); return; }
    for (let i = start; i < plan.candidates.length; i++) choose(i + 1, [...chosen, plan.candidates[i]]);
  };
  choose(0, []);
  const foreign = [...plan.candidates.slice(0, plan.freeSlots - 1), 'Not A Candidate'];
  const gpu = await bruteForceFromCombinations(snapshot, { ...request, enemies, limit: 1 }, [...every, foreign], { combinations: every.length + 1, elapsedMs: 0 });
  assert.deepEqual(gpu.builds[0].mods, cpu.builds[0].mods);
  assert.equal(gpu.builds[0].aggregateRatio, cpu.builds[0].aggregateRatio);
  assert.ok(gpu.notes[0].includes('once per enemy') && gpu.notes[0].includes('1 with mods outside'), gpu.notes[0]);
  // Without the bests the set pass cannot measure the enemies.
  await assert.rejects(bruteForceFromCombinations(snapshot, { ...request, enemies: ['Heavy', 'Tech'] }, every, { combinations: 1, elapsedMs: 0 }), { code: 'invalid_argument' });
});

void test('arcanes with an all-rounder: each enemy\'s best chooses its own, the set keeps the arcane set that does best overall', async () => {
  // Grineer Arcane is best on the Grineer unit, Plain Arcane on the Corpus one: both get a set search.
  const snapshot = testSnapshot(allRounderPool, [target, shielded], [arcane('Grineer Arcane', '+60% Damage to Grineer'), arcane('Plain Arcane', '+40% Damage')]);
  const request = { weapon: 'Test Rifle', level: 120, fixed: allRounderFixed.slice(0, 5), simulate: false, limit: 1 };
  const chosen = await bruteForce(snapshot, { ...request, enemies: ['Heavy', 'Tech'], chooseArcane: true });
  // By hand: each enemy's best with its own arcanes, then one set search per arcane set with those bests.
  const enemies: { enemy: string; best: NonNullable<BruteForceResult['best']>; arcane: string }[] = [];
  for (const enemy of ['Heavy', 'Tech']) {
    const single = await bruteForce(snapshot, { ...request, enemy, chooseArcane: true });
    enemies.push({ enemy, best: defined(single.best), arcane: single.builds[0].arcanes.map((entry) => entry.name).join() });
  }
  assert.deepEqual(enemies.map((entry) => entry.arcane), ['Grineer Arcane', 'Plain Arcane']);
  const byArcane = await Promise.all(['Grineer Arcane', 'Plain Arcane'].map((name) => bruteForce(snapshot, {
    ...request, enemies: enemies.map(({ enemy, best }) => ({ enemy, best })), base: { arcanes: [{ name, rank: 5 }] },
  })));
  const ratio = (result: { builds: { aggregateRatio?: number }[] }): number => defined(result.builds[0].aggregateRatio);
  const expected = ratio(byArcane[0]) <= ratio(byArcane[1]) ? byArcane[0] : byArcane[1];
  assert.deepEqual(chosen.builds[0].arcanes, expected.builds[0].arcanes);
  assert.deepEqual(chosen.builds[0].mods, expected.builds[0].mods);
  assert.ok(Math.abs(ratio(chosen) - ratio(expected)) < 1e-12);
  assert.ok(chosen.notes.some((note) => note.startsWith('Arcanes chosen with the mods') && note.includes('2 arcane sets')), chosen.notes.join('\n'));
});

void test('bestSetResult re-measures every arcane set\'s run by the highest best on each enemy before it picks', () => {
  const run = (arcane: string, bests: number[], ratios: number[]) => ({
    combinations: 1, evaluated: 1, notes: [],
    set: { aggregate: 'mean', enemies: bests.map((final, i) => ({ enemy: `E${String(i)}`, weight: 1, best: { ranking: final, final } })) },
    builds: [{ arcanes: [{ name: arcane }], aggregateRatio: (ratios[0] + ratios[1]) / 2, enemies: ratios.map((value) => ({ ratio: value })) }],
  });
  // A: 1.10 mean against its own bests; B: 1.15, but B's run raised the best on E0 by 20%.
  const a = run('A', [1, 1], [1.0, 1.2]);
  const b = run('B', [1.2, 1], [1.1, 1.2]);
  const picked = bestSetResult([a, b] as unknown as BruteForceResult[], 5);
  // Against the shared bests A is 1.2 and 1.2 (mean 1.2), B stays 1.15: B wins.
  assert.equal(picked.builds[0].arcanes[0].name, 'B');
  assert.ok(Math.abs(defined(picked.builds[0].aggregateRatio) - 1.15) < 1e-12);
  assert.equal(picked.set?.enemies[0].best.final, 1.2);
  assert.equal(picked.combinations, 2);
});

void test('a bad all-rounder set is an InputError with a code', async () => {
  const snapshot = setSnapshot();
  const request = { weapon: 'Test Rifle', simulate: false };
  await assert.rejects(bruteForce(snapshot, { ...request, enemies: ['Heavy', 'Nobody'] }), { code: 'unknown_enemy' });
  await assert.rejects(bruteForce(snapshot, { ...request, enemies: ['Heavy', 'Tech'], weights: [1] }), { code: 'invalid_argument' });
  await assert.rejects(bruteForce(snapshot, { ...request, enemies: ['Heavy', 'Tech'], weights: [1, 0] }), { code: 'invalid_argument' });
  await assert.rejects(bruteForce(snapshot, { ...request, enemies: ['Heavy', 'Heavy'] }), { code: 'invalid_argument' });
});

// ------------------------------------------------------------------------------- real data

const snapshot = loadSnapshot();

void test('real weapon: fixed mods and their ranks are kept in every build', async () => {
  const result = await bruteForce(snapshot, {
    weapon: 'Soma Prime', enemy: 'Bombard', level: 150, fixed: [{ name: 'Serration', rank: 8 }, { name: 'Hunter Munitions' }],
    maxEvaluations: 20_000, limit: 3, workers: 2, kills: 1,
  });
  assert.ok(result.builds.length > 0);
  for (const build of result.builds) {
    assert.ok(build.mods.some((mod) => mod.name === 'Serration' && mod.rank === 8 && mod.fixed));
    assert.ok(build.mods.some((mod) => mod.name === 'Hunter Munitions' && mod.fixed));
    assert.ok(build.mods.length <= 8);
    assert.ok(build.capacityUsed <= build.capacity);
  }
});

void test('real weapon: the brute force is never worse than the greedy search it is seeded from', async () => {
  const request = { weapon: 'Soma Prime', enemy: 'Bombard', level: 150, objective: 'dps' as const };
  const greedy = search(snapshot, { ...request, limit: 1 });
  const brute = await bruteForce(snapshot, { ...request, maxEvaluations: 20_000, limit: 1 });
  assert.ok(brute.builds[0].totalDps >= greedy.builds[0].totalDps * (1 - 1e-9),
    `brute ${String(brute.builds[0].totalDps)} < greedy ${String(greedy.builds[0].totalDps)}`);
});

void test('the shortlist keeps mods that only pay off together (#220: Boltor Prime slash build)', () => {
  // The quick search started from Hunter Munitions finds a 24.6 s slash build; started empty it
  // stops at 51.7 s, and in that company Continuous Misery, Critical Delay and Rifle Elementalist
  // ranked 30th-41st of 45, so the brute force (26 candidates) reported 48.8 s.
  const request = { weapon: 'Boltor Prime', enemy: 'Corrupted Heavy Gunner', level: 150, objective: 'ttk' as const, simulate: false };
  const slash = search(snapshot, { ...request, mustInclude: ['Hunter Munitions'], limit: 1 }).builds[0];
  const plan = planBruteForce(snapshot, request);
  assert.ok(!plan.exhaustive);
  const missing = slash.mods.map((mod) => mod.name).filter((name) => !plan.candidates.includes(name));
  assert.deepEqual(missing, [], `left out of the shortlist: ${missing.join(', ')}`);
  assert.ok(defined(slash.timeToKill) < 30, `slash build ${String(slash.timeToKill)}s`);
});

void test('real weapon: Steel Path makes the same target take longer to kill', async () => {
  const request = { weapon: 'Soma Prime', enemy: 'Bombard', level: 200, kills: 1, fixed: ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Hammer Shot', 'Primed Bane of Grineer'] };
  const normal = await bruteForce(snapshot, { ...request, limit: 1 });
  const steel = await bruteForce(snapshot, { ...request, steelPath: true, limit: 1 });
  assert.equal(steel.steelPath, true);
  assert.ok(Math.abs(steel.health - normal.health * 2.5) < 1e-6 * steel.health);
  assert.ok((steel.builds[0].timeToKill ?? 0) > (normal.builds[0].timeToKill ?? Infinity));
});

void test('an arch-gun takes a Primary and a Secondary arcane at once (wiki: Archgun Arcane Adapter)', () => {
  const scaled = scaleEnemy(snapshot, snapshot.enemies.Bombard, 100);
  const one = resolveBuild(snapshot, { weapon: 'Fluctus', mods: [], arcanes: ['Primary Merciless'], conditions: { onKill: 12 } });
  const two = resolveBuild(snapshot, {
    weapon: 'Fluctus', mods: [], arcanes: ['Primary Merciless', 'Secondary Merciless'], conditions: { onKill: 12 },
  });
  assert.deepEqual(two.warnings.filter((warning) => /arcane/i.test(warning)), []);
  assert.ok(hitEnemy(snapshot, two, scaled).totalDps > hitEnemy(snapshot, one, scaled).totalDps * 1.5);
  // Two of the same type still collide on an arch-gun.
  const doubled = resolveBuild(snapshot, { weapon: 'Fluctus', mods: [], arcanes: ['Primary Merciless', 'Primary Deadhead'] });
  assert.ok(doubled.warnings.some((warning) => warning.includes('one primary arcane')));
});

void test('every other weapon holds a single arcane', () => {
  const resolved = resolveBuild(snapshot, { weapon: 'Soma Prime', mods: [], arcanes: ['Primary Merciless', 'Primary Deadhead'] });
  assert.ok(resolved.warnings.some((warning) => warning.includes('a weapon holds one arcane')));
});

void test('brute force keeps the player arcanes and buffs on every build', async () => {
  const result = await bruteForce(snapshot, {
    weapon: 'Fluctus', enemy: 'Bombard', level: 150, maxEvaluations: 5_000, limit: 2,
    base: { arcanes: [{ name: 'Primary Merciless' }, { name: 'Secondary Merciless' }], buffs: ['roar'], abilityStrength: 180 },
  });
  assert.ok(result.assumptions.some((line) => line.includes('Primary Merciless') && line.includes('Secondary Merciless')));
  assert.ok(result.assumptions.some((line) => line.includes('roar') && line.includes('180%')));
});

void test('the simulated re-rank reports the fight: stacks at the kill and damage by source', async () => {
  const result = await bruteForce(snapshot, {
    weapon: 'Soma Prime', enemy: 'Heavy Gunner', level: 150, maxEvaluations: 5_000, limit: 2,
  });
  const top = result.builds[0];
  assert.ok(top.statusAtKill && top.damageBySource);
  assert.ok((top.damageBySource.direct ?? 0) > 0);
  assert.ok(result.notes.some((note) => note.includes('simulated')));
});

void test('Primary Compression matches the wiki table: Kuva Bramma +664%, +956.16% with Primed Firestorm', () => {
  const base = { weapon: 'Kuva Bramma', arcanes: ['Primary Compression'] };
  const plain = resolveBuild(snapshot, { ...base, mods: [], quantize: false });
  const none = resolveBuild(snapshot, { weapon: 'Kuva Bramma', mods: [], quantize: false });
  // Not aiming: the arcane does nothing.
  assert.equal(plain.damage.projectileTotal, none.damage.projectileTotal);
  const aiming = resolveBuild(snapshot, { ...base, mods: [], conditions: { aiming: 1 }, quantize: false });
  assert.ok(Math.abs(aiming.damage.projectileTotal / none.damage.projectileTotal - 7.64) < 1e-9);
  // "all" stacks do not aim for the player: aiming effects still need the switch.
  assert.equal(resolveBuild(snapshot, { ...base, mods: [], stackMode: 'max', quantize: false }).damage.projectileTotal, none.damage.projectileTotal);
  const firestorm = resolveBuild(snapshot, { ...base, mods: ['Primed Firestorm'], stackMode: 'max', conditions: { aiming: 1 }, quantize: false });
  assert.ok(Math.abs(firestorm.damage.projectileTotal / none.damage.projectileTotal - 10.5616) < 1e-9);
});

void test('sniper zoom buffs and the Shot Combo Counter follow the wiki table and formula', () => {
  const unscoped = resolveBuild(snapshot, { weapon: 'Lanka', mods: [], quantize: false });
  const zoomed = resolveBuild(snapshot, { weapon: 'Lanka', mods: [], zoom: 3, quantize: false });
  // Lanka at 8x: +50% Critical Chance on its base.
  assert.ok(Math.abs(zoomed.critChance - unscoped.critChance * 1.5) < 1e-9);
  // Minimum combo 2: 1.5x at 2 hits, +0.5x every 3x more (6, 18, ...).
  for (const [hits, multiplier] of [[1, 1], [2, 1.5], [5, 1.5], [6, 2], [17, 2], [18, 2.5]] as const) {
    assert.equal(resolveBuild(snapshot, { weapon: 'Lanka', mods: [], sniperCombo: hits }).sniperComboMultiplier, multiplier);
  }
});

void test('a beam ramps up from 20%: the simulated kill is slower than the steady state for a non-status beam', () => {
  // No reload: the steady rate counts one that this short fight never gets to.
  const resolved = { ...resolveBuild(snapshot, { weapon: 'Amprex', mods: ['Serration'] }), reloadTime: 0 };
  const scaled = scaleEnemy(snapshot, snapshot.enemies.Bombard, 30);
  const steady = hitEnemy(snapshot, resolved, scaled);
  const simulated = hitEnemy(snapshot, resolved, scaled, { simulate: true });
  assert.ok((simulated.timeToKill ?? 0) > (steady.timeToKill ?? Infinity));
});

void test('a riven with its card values: exact stats, a slot and its drain in the brute force', async () => {
  const riven = { stats: ['crit-chance', 'multishot', 'faction-grineer'], malus: 'zoom', values: { 'crit-chance': 142.3, multishot: 110.2, 'faction-grineer': 1.24, zoom: 40.1 }, drain: 18, polarity: 'madurai' };
  const plain = resolveBuild(snapshot, { weapon: 'Soma Prime', mods: [] });
  const withRiven = resolveBuild(snapshot, { weapon: 'Soma Prime', mods: [], riven });
  assert.ok(Math.abs(withRiven.critChance - plain.critChance * 2.423) < 1e-9);
  assert.ok(Math.abs(withRiven.multishot - plain.multishot * 2.102) < 1e-9);
  assert.ok(Math.abs((withRiven.factionBonus.grineer ?? 0) - 0.24) < 1e-9);

  const result = await bruteForce(snapshot, {
    weapon: 'Soma Prime', enemy: 'Bombard', level: 150, capacity: 60, maxEvaluations: 5_000, limit: 2, base: { riven },
  });
  for (const build of result.builds) {
    // Seven searched mods plus the riven, which takes a madurai slot at half drain (Soma has two).
    const rivenRow = build.mods.find((mod) => mod.name === 'Riven');
    assert.ok(rivenRow?.fixed);
    assert.equal(rivenRow.drain, 9);
    assert.equal(build.mods.length, 8);
    assert.ok(build.capacityUsed <= build.capacity);
    assert.ok(build.riven.some((line) => line.includes('142.3')));
  }
});

void test('a fixed Exilus mod the wiki list misses (Galvanized Acceleration) goes in the Exilus slot', () => {
  const plan = planBruteForce(snapshot, { weapon: 'Kuva Kohm', enemy: 'Bombard', fixed: ['Galvanized Acceleration'] });
  assert.equal(plan.exilus?.name, 'Galvanized Acceleration');
  assert.ok(!plan.fixed.some((mod) => mod.name === 'Galvanized Acceleration'));
});

void test('Vigilante: each piece, Supplies in the Exilus slot too, raises a crit 5% of the time by one tier', () => {
  const base = { weapon: 'Soma Prime', quantize: false };
  for (const crit of [[], ['Point Strike', 'Vital Sense', 'Critical Delay']]) {
    const without = resolveBuild(snapshot, { ...base, mods: [...crit, 'Vigilante Armaments'] });
    const withSet = resolveBuild(snapshot, { ...base, mods: [...crit, 'Vigilante Armaments', 'Vigilante Supplies'] });
    const { critChance: cc, critMultiplier: cd } = without;
    const tiers = (v: number) => (cc >= 1 ? 1 + (cc + v) * (cd - 1) : 1 - cc + cc * (cd + v * (cd - 1)));
    assert.ok(Math.abs(withSet.averageShotDamage / without.averageShotDamage - tiers(0.1) / tiers(0.05)) < 1e-9);
  }
});

void test('brute force fills the Exilus slot with the set piece that adds damage (Vigilante Supplies)', () => {
  const plan = planBruteForce(snapshot, { weapon: 'Soma Prime', enemy: 'Bombard', maxEvaluations: 5_000 });
  assert.equal(plan.exilus?.name, 'Vigilante Supplies');
  assert.ok(plan.assumptions.some((line) => line.startsWith('Exilus: Vigilante Supplies')));
});

void test('brute force leaves aiming-only mods (Bladed Rounds) out unless aiming is on', () => {
  const request = { weapon: 'Soma Prime', enemy: 'Bombard', maxEvaluations: 5_000 };
  const searched = (plan: ReturnType<typeof planBruteForce>) => [...plan.candidates, ...plan.leftOut];
  assert.ok(!searched(planBruteForce(snapshot, request)).includes('Bladed Rounds'));
  assert.ok(!searched(planBruteForce(snapshot, { ...request, base: { stackMode: 'max' } })).includes('Bladed Rounds'));
  assert.ok(searched(planBruteForce(snapshot, { ...request, base: { stackMode: 'max', conditions: { aiming: 1 } } })).includes('Bladed Rounds'));
});

void test('brute force uses the Incarnon evolutions picked on the Build tab', async () => {
  const request = { weapon: 'Soma Prime', enemy: 'Bombard', pool: 10, simulate: false, limit: 1, workers: 1 };
  const plain = await bruteForce(snapshot, request);
  const evolved = await bruteForce(snapshot, { ...request, base: { incarnon: ['EVO4:Fatal Affliction'] } });
  assert.ok(evolved.assumptions.some((line) => line.includes('EVO4:Fatal Affliction')));
  // The Incarnon form profile plus the perk change what the best build does.
  assert.notEqual(evolved.builds[0].timeToKill, plain.builds[0].timeToKill);
  assert.ok(evolved.builds[0].warnings.every((warning) => !warning.includes('unknown Incarnon option')));
});

void test('every Incarnon evolution has its wiki icon and a real name', () => {
  for (const [weapon, options] of Object.entries(snapshot.incarnons)) {
    for (const option of options) {
      assert.ok(option.image && /^[A-Za-z0-9._'()-]+\.(png|jpe?g|webp)$/i.test(option.image), `${weapon} ${option.name}: icon ${String(option.image)}`);
      // A name the parser took from a bullet ("+100%") instead of the perk's cell.
      assert.ok(/^[A-Za-z]/.test(option.name), `${weapon} ${option.tier}: name "${option.name}"`);
    }
  }
});

void test('equally fast builds: the one without a drawback wins (Serration over Heavy Caliber)', () => {
  // Both add +165% damage, so they kill in the same time; Heavy Caliber also costs accuracy.
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 150);
  const score = makeScorer(snapshot, 'Braton Prime', { arcanes: ['Primary Deadhead'] }, { scaled, objective: 'ttk', attenuation: undefined });
  const serration = score([{ name: 'Serration' }], null);
  const heavyCaliber = score([{ name: 'Heavy Caliber' }], null);
  assert.ok(serration > heavyCaliber);
  // The tie-break is a nudge, never a real difference in kill time.
  assert.ok((serration - heavyCaliber) / serration < 1e-6);
});

void test('a drawback twin (Heavy Caliber = Serration - accuracy) is only used next to its clean mod', async () => {
  const request = { weapon: 'Braton Prime', enemy: 'Bombard', level: 150, capacity: 60, maxForma: 0, pool: 14, simulate: false, limit: 5, workers: 1 };
  const result = await bruteForce(snapshot, request);
  for (const build of result.builds) {
    const names = build.mods.map((mod) => mod.name);
    if (names.includes('Heavy Caliber')) assert.ok(names.includes('Serration'), names.join(', '));
  }
  // Without Serration (not owned), Heavy Caliber is free to take its place.
  const withoutSerration = await bruteForce(snapshot, { ...request, exclude: ['Serration'] });
  assert.ok(withoutSerration.builds[0].mods.some((mod) => mod.name === 'Heavy Caliber'));
  // The quick search follows the same rule.
  const quick = search(snapshot, { weapon: 'Braton Prime', enemy: 'Bombard', level: 150, capacity: 60, maxForma: 0, limit: 3 });
  for (const build of quick.builds) {
    const names = build.mods.map((mod) => mod.name);
    if (names.includes('Heavy Caliber')) assert.ok(names.includes('Serration'), names.join(', '));
  }
});

void test('the ranking estimate follows the simulated build-up: Acceltra Prime kills in 0.31 s, not 0.47 s', async () => {
  const snapshot = loadSnapshot();
  const base = { arcanes: ['Primary Compression'], conditions: { aiming: 1 } };
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 150);
  // Stacks at their cap from the first shot ranked this Thermite build at 0.09 s; the fight takes 0.47 s.
  const mods = ['Primed Cryo Rounds', 'Infected Clip', 'Thermite Rounds', 'Critical Delay', 'Serration', 'Split Chamber', 'Vile Acceleration', 'Vital Sense', 'Vigilante Supplies'];
  const resolved = resolveBuild(snapshot, { ...base, weapon: 'Acceltra Prime', mods: mods.map((name) => ({ name })) });
  const estimate = defined(hitEnemy(snapshot, resolved, scaled, { steadyStatus: true }).timeToKill);
  const simulated = defined(hitEnemy(snapshot, resolved, scaled, { simulate: true }).timeToKill);
  assert.ok(Math.abs(estimate / simulated - 1) < 0.1, `estimate ${String(estimate)} vs simulated ${String(simulated)}`);

  // A shortlist of 18 is enough: stacks at their cap from the first shot already chose the 0.47 s build there.
  const result = await bruteForce(snapshot, { weapon: 'Acceltra Prime', enemy: 'Bombard', level: 150, base, limit: 1, pool: 18 });
  assert.ok(defined(result.builds[0].timeToKill) < 0.32, `best ${String(result.builds[0].timeToKill)}`);
});

void test('the ranking estimate sees Cold freeze inside each magazine: Soma Prime Gas + Cold within 0.5% of the simulation (#68)', () => {
  const snapshot = loadSnapshot();
  const base = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 150);
  // Ten times the pools: a long fight, so the gap is the settled rate, not a reload cliff. The mean Cold
  // stacks over the cycle stay at 8, but they reach 10 in every magazine and the target freezes 36% of the shots.
  const scaled = { ...base, health: base.health * 10, shield: base.shield * 10, overguard: base.overguard * 10 };
  const mods = ['Serration', 'Split Chamber', 'Vital Sense', 'Point Strike', 'Hellfire', 'Infected Clip', 'Primed Cryo Rounds', 'Vile Acceleration'];
  const resolved = resolveBuild(snapshot, { weapon: 'Soma Prime', mods: mods.map((name) => ({ name })) });
  const estimate = defined(hitEnemy(snapshot, resolved, scaled, { steadyStatus: true }).timeToKill);
  const simulated = defined(hitEnemy(snapshot, resolved, scaled, { simulate: true }).timeToKill);
  assert.ok(Math.abs(estimate / simulated - 1) < 0.005, `estimate ${String(estimate)} vs simulated ${String(simulated)}`);
});

void test('Blast is 0.3 x the modded base damage, no +1, in the estimate and the simulation: Soma Prime Heat + Cold within 0.5% (#73)', () => {
  const snapshot = loadSnapshot();
  const base = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 150);
  const scaled = { ...base, health: base.health * 10, shield: base.shield * 10, overguard: base.overguard * 10 };
  // Heavy Caliber instead of Infected Clip: Hellfire + Primed Cryo Rounds make Blast.
  const mods = ['Serration', 'Split Chamber', 'Vital Sense', 'Point Strike', 'Hellfire', 'Heavy Caliber', 'Primed Cryo Rounds', 'Vile Acceleration'];
  const resolved = resolveBuild(snapshot, { weapon: 'Soma Prime', mods: mods.map((name) => ({ name })) });
  const estimate = defined(hitEnemy(snapshot, resolved, scaled, { steadyStatus: true, kills: 1 }).timeToKill);
  const simulated = defined(hitEnemy(snapshot, resolved, scaled, { simulate: true, kills: 1 }).timeToKill);
  assert.ok(Math.abs(estimate / simulated - 1) < 0.005, `estimate ${String(estimate)} vs simulated ${String(simulated)}`);
});

void test('a run of kills shares the reloads: no reload cliff between the estimate and the simulation (#74)', () => {
  const snapshot = loadSnapshot();
  const base = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 150);
  const mods = ['Serration', 'Split Chamber', 'Vital Sense', 'Point Strike', 'Hellfire', 'Infected Clip', 'Primed Cryo Rounds', 'Vile Acceleration'];
  const resolved = resolveBuild(snapshot, { weapon: 'Soma Prime', mods: mods.map((name) => ({ name })) });
  // Pools x0.90-1.10: a single kill lands at the end of a magazine somewhere in here and jumps by a whole 3 s reload.
  const worst = (kills: number): number => {
    let top = 0;
    for (let k = 0.9; k <= 1.1001; k += 0.02) {
      const scaled = { ...base, health: base.health * k, shield: base.shield * k, overguard: base.overguard * k };
      const estimate = defined(hitEnemy(snapshot, resolved, scaled, { steadyStatus: true, kills }).timeToKill);
      const simulated = defined(hitEnemy(snapshot, resolved, scaled, { simulate: true, kills }).timeToKill);
      top = Math.max(top, Math.abs(estimate / simulated - 1));
    }
    return top;
  };
  const single = worst(1);
  const run = worst(10);
  // The single kill used to miss the cliff by more than 5% (it asserted > 0.05). Since #352 the steps
  // run to the kill and the kill is bracketed, so the estimate pays the same reload: 0.27% at worst.
  assert.ok(single < 0.01, `one kill: worst ${String(single)}`);
  assert.ok(run < 0.03, `ten kills: worst ${String(run)}`);
});

void test('a run of kills is the mean time per kill, and one kill alone is unchanged', () => {
  const snapshot = loadSnapshot();
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 150);
  const resolved = resolveBuild(snapshot, { weapon: 'Soma Prime', mods: ['Serration', 'Split Chamber', 'Vital Sense', 'Point Strike'].map((name) => ({ name })) });
  for (const mode of ['steadyStatus', 'simulate'] as const) {
    const once = defined(hitEnemy(snapshot, resolved, scaled, { [mode]: true }).timeToKill);
    assert.equal(hitEnemy(snapshot, resolved, scaled, { [mode]: true, kills: 1 }).timeToKill, once);
    const run = hitEnemy(snapshot, resolved, scaled, { [mode]: true, kills: 10 });
    // Between the cheapest kill (a fresh magazine) and one that pays a whole reload on top of it.
    assert.ok(defined(run.timeToKill) > once * 0.5 && defined(run.timeToKill) < once + resolved.reloadTime, `${mode}: ${String(run.timeToKill)} vs single ${String(once)}`);
    assert.ok(Math.abs(run.killsPerMinute - 60 / defined(run.timeToKill)) < 1e-6, `${mode}: ${String(run.killsPerMinute)} kills/min`);
  }
});

void test('the Exilus slot takes a Forma, and pinned mods are fitted around the Exilus drain', async () => {
  const snapshot = loadSnapshot();
  // Vigilante Supplies (Naramon) on Acceltra Prime's Madurai Exilus slot: 5 drain with a Forma, not 9.
  const fixed = ['Primed Firestorm', 'Primed Cryo Rounds', 'Critical Delay', 'Serration', 'Split Chamber', 'Vile Acceleration', 'Vital Sense', 'Vigilante Supplies'];
  const result = await bruteForce(snapshot, { weapon: 'Acceltra Prime', enemy: 'Bombard', level: 150, fixed, limit: 1,
    base: { arcanes: ['Primary Compression'], conditions: { aiming: 1 } } });
  assert.ok(result.builds[0].capacityUsed <= 60);
  // 5 Forma on the seven halved slots (two innate) + 1 on the Exilus; Split Chamber drains 10 + 5 since #209.
  assert.equal(result.builds[0].formaNeeded, 6);
});

void test('blast radius mods are searched: they feed Primary Compression', () => {
  const snapshot = loadSnapshot();
  const plan = planBruteForce(snapshot, { weapon: 'Acceltra Prime', enemy: 'Bombard', level: 150, base: { arcanes: ['Primary Compression'], conditions: { aiming: 1 } } });
  // Ranked with the rest (whether it makes the shortlist depends on the budget).
  assert.ok([...plan.candidates, ...plan.leftOut].includes('Primed Firestorm'));
});

void test('real weapon: arcanes brute forced with the mods fill both arch-gun slots and keep a given one', async () => {
  // One kill at a time: this tests the arcane slots, not the run of kills (which costs ten simulated fights a build).
  const request = { weapon: 'Fluctus', enemy: 'Bombard', level: 150, maxEvaluations: 5_000, limit: 1, workers: 2, chooseArcane: true, kills: 1 };
  const slots = (arcanes: { name: string }[]) => arcanes.map((arcane) => lookup(snapshot.arcanes, arcane.name)?.slot).sort();
  const result = await bruteForce(snapshot, request);
  assert.deepEqual(slots(result.builds[0].arcanes), ['primary', 'secondary'], JSON.stringify(result.builds[0].arcanes));
  assert.match(result.notes[0], /^Arcanes chosen with the mods/);
  // Never worse than the brute force with no arcane at all.
  const plain = await bruteForce(snapshot, { ...request, chooseArcane: false });
  assert.ok((result.builds[0].timeToKill ?? Infinity) <= (plain.builds[0].timeToKill ?? Infinity));

  const kept = await bruteForce(snapshot, { ...request, base: { arcanes: [{ name: 'Primary Deadhead', rank: 5 }] } });
  assert.equal(kept.builds[0].arcanes[0].name, 'Primary Deadhead');
  assert.deepEqual(slots(kept.builds[0].arcanes), ['primary', 'secondary']);
});
