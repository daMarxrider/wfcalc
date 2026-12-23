import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, bruteForceFromCombinations, makeScorer, mergeTop, orderSimulated, planBruteForce, runShard, scaleTarget, scoreCombinations, slotOrdersOf, type BruteForcePlan, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { EnemyOrder, planSet, RatioBudget, setScore, type EnemyEntry } from '../src/engine/enemy-set.ts';
import { killsAtAnyStacks, pricedOnce, secondsAllowed, SharedFloor, simulatedOnce } from '../src/engine/pruning.ts';

const snapshot = loadSnapshot();
const KEEP = 10;

/** A plan over exactly these mods, with no Exilus and no shortlist: small enough to walk twice. */
function planOf(weapon: string, mods: string[], request: Partial<BruteForceRequest> = {}): BruteForcePlan {
  const fixed = planBruteForce(snapshot, { weapon, enemy: 'Bombard', level: 150, pool: 8, ...request, maxEvaluations: 1 });
  return { ...fixed, exilus: null, candidates: mods };
}

const RIFLE = ['Galvanized Chamber', 'Galvanized Aptitude', 'Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Primed Cryo Rounds', 'Infected Clip', 'Malignant Force', 'Vile Acceleration', 'Hunter Munitions'];
const SHOTGUN = ['Galvanized Hell', 'Galvanized Savvy', 'Primed Point Blank', "Hell's Chamber", 'Primed Ravage', 'Toxic Barrage', 'Frigid Blast', 'Shotgun Barrage', 'Primed Charged Shell', 'Scattering Inferno'];
const MELEE = ['Primed Pressure Point', 'Condition Overload', 'Blood Rush', 'Weeping Wounds', 'Organ Shatter', 'Primed Fury', 'Virulent Scourge', 'Vicious Frost', 'Volcanic Edge', 'Galvanized Steel'];

const CASES: { label: string; weapon: string; mods: string[]; request?: Partial<BruteForceRequest> }[] = [
  { label: 'a rifle with on-kill mods', weapon: 'Soma Prime', mods: RIFLE },
  { label: 'a shotgun that reloads often', weapon: 'Hek', mods: SHOTGUN },
  { label: 'a melee weapon', weapon: 'Nikana Prime', mods: MELEE },
  { label: 'a charge weapon', weapon: 'Dread', mods: RIFLE },
  { label: 'a beam', weapon: 'Ignis Wraith', mods: RIFLE },
  { label: 'an on-kill arcane', weapon: 'Braton Prime', mods: RIFLE, request: { base: { arcanes: ['Primary Merciless'] } } },
  { label: 'an arcane that builds up on procs', weapon: 'Soma Prime', mods: RIFLE, request: { base: { arcanes: ['Primary Blight'], stackMode: 'max' } } },
];

for (const { label, weapon, mods, request } of CASES) {
  for (const objective of ['ttk', 'kpm', 'dps'] as const) {
    void test(`pruning keeps the same builds with the same scores: ${label} (${weapon}), ${objective}`, () => {
      const plan = planOf(weapon, mods, { ...request, objective });
      const pruned = runShard(snapshot, plan, { limit: KEEP });
      const full = runShard(snapshot, plan, { limit: KEEP, prune: false });
      assert.deepEqual(pruned.top, full.top);
      assert.equal(pruned.evaluated, full.evaluated);
      assert.ok(pruned.givenUp > 0, 'nothing was given up: the test proves nothing');
      assert.equal(full.givenUp, 0);
      // Eight shards on one floor: together they keep the same builds, and enough of them that the re-rank
      // knows builds were left out (bruteForceOnce `complete`), though one shard alone keeps fewer.
      const floor = SharedFloor.buffer(8);
      const parts = Array.from({ length: 8 }, (_, shard) => runShard(snapshot, plan, { shard, shards: 8, limit: KEEP, floor }));
      assert.deepEqual(mergeTop(parts, KEEP), full.top);
      assert.ok(parts.reduce((sum, part) => sum + part.top.length, 0) >= KEEP);
      assert.equal(parts.reduce((sum, part) => sum + part.evaluated, 0), full.evaluated);
    });
  }
}

void test('pruning keeps the same builds when every build must carry a status', () => {
  const plan = planOf('Hek', SHOTGUN, { requireStatus: ['viral'] });
  const pruned = runShard(snapshot, plan, { limit: 3 });
  assert.deepEqual(pruned.top, runShard(snapshot, plan, { limit: 3, prune: false }).top);
  assert.ok(pruned.givenUp > 0);
});

// Twins of one mod under other names tie to the last digit but for the tie-break, so the cut falls among them.
void test('builds that tie at the cut are kept or dropped as in the full walk', () => {
  const twin = { ...snapshot.mods.Serration, name: 'Serration Twin' };
  const other = { ...snapshot.mods.Serration, name: 'Serration Third' };
  const tied = { ...snapshot, mods: { ...snapshot.mods, [twin.name]: twin, [other.name]: other } };
  const plan = { ...planOf('Soma Prime', [...RIFLE.slice(0, 8), twin.name, other.name]) };
  for (const limit of [1, 2, 3, 4, 5, 6]) {
    assert.deepEqual(runShard(tied, plan, { limit }).top, runShard(tied, plan, { limit, prune: false }).top);
  }
});

void test('a score that is not one run of kills is never pruned: group, one kill', () => {
  const givenUp = (request: Partial<BruteForceRequest>, weapon = 'Soma Prime'): number => runShard(snapshot, planOf(weapon, RIFLE.slice(0, 9), request), { limit: 1 }).givenUp;
  assert.equal(givenUp({ objective: 'group' }), 0);
  assert.equal(givenUp({ kills: 1 }), 0);
});

void test('a build whose arcane builds up in the fight prices its run twice, so its first run proves nothing', () => {
  const once = (base: Partial<Build>): boolean => {
    const input: Build = { weapon: 'Soma Prime', mods: [{ name: 'Infected Clip' }], ...base };
    return pricedOnce(snapshot, input, resolveBuild(snapshot, input));
  };
  assert.equal(once({}), true);
  assert.equal(once({ arcanes: ['Primary Blight'], stackMode: 'max' }), false);
  assert.equal(once({ arcanes: ['Primary Merciless'], conditions: { onKill: 5 } }), true);
});

void test('dps: a build that may not kill reports the rate it hits at, so giving its run up proves nothing', () => {
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 100);
  const kills = (base: Partial<Build>): boolean => {
    const input: Build = { weapon: 'Soma Prime', mods: [{ name: 'Point Strike' }], ...base };
    return killsAtAnyStacks(snapshot, input, resolveBuild(snapshot, input), scaled);
  };
  // -150% Damage leaves nothing, until Merciless adds +30% a stack.
  const riven = { stats: ['crit-chance', 'zoom'], malus: 'damage', values: { 'crit-chance': 10, zoom: 10, damage: -150 }, rank: 8 };
  const stacks = { arcanes: ['Primary Merciless'], conditions: { onKill: 12 } };
  assert.equal(kills({}), true);
  assert.equal(kills(stacks), true);
  assert.equal(kills({ riven }), false);
  assert.equal(kills({ ...stacks, riven }), false);
});

// The claim behind the cut: a run given up really takes longer than it was allowed, and any other run
// is priced exactly as without the limit. Tried at limits on both sides of each build's true time.
void test('a run is given up only when its full time is past the limit', () => {
  const mods = [RIFLE.slice(0, 8), RIFLE.slice(3, 11), RIFLE.slice(2, 6), ['Galvanized Chamber', 'Serration'], []];
  let gaveUp = 0;
  for (const weapon of ['Soma Prime', 'Dread', 'Braton Prime']) {
    for (const names of mods) {
      const input: Build = { weapon, mods: names.map((name) => ({ name })) };
      const resolved = resolveBuild(snapshot, input);
      const scaled = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 100);
      const options = { steadyStatus: true, kills: 10, input };
      const whole = hitEnemy(snapshot, resolved, scaled, options);
      assert.ok(whole.timeToKill !== null);
      const seconds = whole.timeToKill * 10;
      for (const share of [0.01, 0.2, 0.7, 0.999, 1.001, 3]) {
        const cut = hitEnemy(snapshot, resolved, scaled, { ...options, giveUpSeconds: share * seconds });
        if (cut.gaveUp) {
          gaveUp++;
          assert.ok(share < 1, `${weapon} ${names.join('+')}: given up at ${String(share)} of its time`);
        } else {
          assert.deepEqual(cut, whole);
        }
      }
    }
  }
  assert.ok(gaveUp > 0);
});

void test('a simulated run is given up only when its full time is past the limit', () => {
  let gaveUp = 0;
  for (const [weapon, names, arcanes] of [['Soma Prime', RIFLE.slice(0, 8), []], ['Dread', RIFLE.slice(3, 11), []], ['Hek', SHOTGUN.slice(0, 8), []], ['Braton Prime', RIFLE.slice(0, 8), ['Primary Merciless']]] as const) {
    const input: Build = { weapon, mods: names.map((name) => ({ name })), arcanes: [...arcanes] };
    const resolved = resolveBuild(snapshot, input);
    assert.ok(simulatedOnce(resolved));
    const scaled = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 100);
    const options = { simulate: true, kills: 10, input };
    const whole = hitEnemy(snapshot, resolved, scaled, options);
    assert.ok(whole.timeToKill !== null);
    for (const share of [0.01, 0.5, 0.8, 1.001, 3]) {
      const cut = hitEnemy(snapshot, resolved, scaled, { ...options, giveUpSeconds: share * whole.timeToKill * 10 });
      if (cut.gaveUp) {
        gaveUp++;
        assert.ok(share < 1, `${weapon}: given up at ${String(share)} of its time`);
        assert.equal(cut.timeToKill, null);
        assert.equal(cut.killsPerMinute, 0);
      } else {
        assert.deepEqual(cut, whole);
      }
    }
  }
  assert.ok(gaveUp >= 8, `only ${String(gaveUp)} runs were given up`);
});

/** Three base elements pair in more than one way, so these builds have several slot orders. */
const RIFLE_ORDERS = [
  ['Galvanized Chamber', 'Serration', 'Split Chamber', 'Vital Sense', 'Point Strike', 'Primed Cryo Rounds', 'Infected Clip', 'Hellfire'],
  ['Galvanized Chamber', 'Galvanized Aptitude', 'Serration', 'Split Chamber', 'Malignant Force', 'Primed Cryo Rounds', 'Stormbringer', 'Hellfire'],
];
const SHOTGUN_ORDERS = [
  ['Galvanized Hell', 'Primed Point Blank', "Hell's Chamber", 'Primed Ravage', 'Toxic Barrage', 'Frigid Blast', 'Primed Charged Shell', 'Scattering Inferno'],
  ['Galvanized Savvy', 'Primed Point Blank', "Hell's Chamber", 'Shotgun Barrage', 'Toxic Barrage', 'Frigid Blast', 'Scattering Inferno'],
];
const MELEE_ORDERS = [
  ['Primed Pressure Point', 'Condition Overload', 'Blood Rush', 'Organ Shatter', 'Primed Fury', 'Virulent Scourge', 'Vicious Frost', 'Volcanic Edge'],
  ['Primed Pressure Point', 'Weeping Wounds', 'Galvanized Steel', 'Primed Fury', 'Virulent Scourge', 'Vicious Frost', 'Volcanic Edge'],
];
const ORDERS = new Map([[RIFLE, RIFLE_ORDERS], [SHOTGUN, SHOTGUN_ORDERS], [MELEE, MELEE_ORDERS]]);

for (const { label, weapon, mods, request } of CASES) {
  for (const objective of ['ttk', 'kpm', 'dps'] as const) {
    void test(`giving slower slot orders up keeps the best order and its score: ${label} (${weapon}), ${objective}`, () => {
      const plan = planOf(weapon, mods, { ...request, objective, level: 80 });
      const top = (ORDERS.get(mods) ?? []).map((names) => ({ mods: names.map((name) => ({ name })), score: 0 }));
      const scaled = scaleTarget(snapshot, plan, snapshot.enemies[plan.enemy], plan.level);
      const score = makeScorer(snapshot, plan.weapon, plan.base, { scaled, objective, attenuation: plan.attenuation, mode: 'simulate', kills: plan.kills });
      const ordersOf = slotOrdersOf(snapshot, plan);
      // Every order simulated to its end; the first of the best ones wins.
      const whole = top.map((build) => ordersOf(build.mods).map((order) => ({ mods: order, score: score(order, null) })).sort((a, b) => b.score - a.score)[0]);
      assert.ok(top.length > 0 && top.every((build) => ordersOf(build.mods).length > 1), 'a build has no second order: the test proves nothing');
      assert.deepEqual(orderSimulated(snapshot, plan, top), whole);
    });
  }
}

void test('the seconds allowed grow as the floor falls, and there is no limit without a floor or a run', () => {
  assert.ok(Math.abs(secondsAllowed('ttk', 10, 0.5) / 20 - 1) < 1.01e-4);
  assert.ok(Math.abs(secondsAllowed('kpm', 10, 60) / 10 - 1) < 1e-8);
  assert.equal(secondsAllowed('ttk', 10, 0), Infinity);
  assert.equal(secondsAllowed('ttk', 10, -Infinity), Infinity);
  assert.equal(secondsAllowed('ttk', 1, 0.5), Infinity);
  assert.ok(Math.abs(secondsAllowed('dps', 10, 500, 1000) / 20 - 1) < 1e-8);
  assert.equal(secondsAllowed('dps', 10, 500), Infinity); // unknown target
  for (const objective of ['group', 'mission'] as const) assert.equal(secondsAllowed(objective, 10, 0.5, 1000), Infinity);
});

void test('the shared floor is the lowest published score, and there is none until every shard has published', () => {
  const buffer = SharedFloor.buffer(2);
  const [first, second] = [0, 1].map((shard) => new SharedFloor(buffer, shard, 5));
  assert.equal(first.rank, 3);
  first.publish(0.8);
  assert.equal(first.value(), 0);
  second.publish(0.3);
  assert.equal(first.value(), 0.3);
  second.publish(0.9);
  assert.equal(second.value(), 0.8);
});

void test('verifyPruning passes on a simulated search across threads, and the result says how many builds were given up', async () => {
  const result = await bruteForce(snapshot, { weapon: 'Hek', enemy: 'Bombard', level: 100, pool: 14, limit: 2, rerank: 5, workers: 2, verifyPruning: true });
  assert.ok(result.builds.length === 2);
  assert.ok((result.givenUp ?? 0) > 0 && (result.givenUp ?? 0) < result.evaluated);
});

/** The enemies of the set tests, each with its share in the mean. */
const SET: readonly EnemyEntry[] = [{ enemy: 'Bombard', level: 150, weight: 1 }, { enemy: 'Corpus Tech', level: 120, weight: 3 }, { enemy: 'Ancient Healer', level: 150, weight: 0.5 }];

/** A plan over exactly these mods on the set, each enemy measured by the best build of the same tree. */
function setPlanOf(weapon: string, mods: string[], request: Partial<BruteForceRequest> = {}, entries = SET): BruteForcePlan {
  // One plan, made without the status build-up, serves every enemy: planning takes seconds, these trees do not need it.
  const plan = { ...planOf(weapon, mods, { ...request, simulate: false }), simulate: request.simulate !== false };
  const enemies = entries.map((entry): EnemyEntry => {
    const [best] = runShard(snapshot, { ...plan, enemy: entry.enemy, level: entry.level ?? plan.level }, { limit: 1 }).top;
    return { ...entry, best: { ranking: best.score, final: best.score } };
  });
  return { ...plan, set: planSet(snapshot, { ...request, enemies }) };
}

const SET_CASES: { label: string; weapon: string; mods: string[]; request: Partial<BruteForceRequest>; keep?: number }[] = [
  ...(['mean', 'max'] as const).flatMap((aggregate) => [
    ...(['ttk', 'kpm', 'dps', 'group'] as const).map((objective) => ({ label: objective, weapon: 'Soma Prime', mods: RIFLE, request: { objective, aggregate } })),
    { label: 'mission', weapon: 'Soma Prime', mods: RIFLE.slice(0, 10), request: { objective: 'mission' as const, aggregate, missionCount: 20 } },
    { label: 'a shotgun', weapon: 'Hek', mods: SHOTGUN, request: { aggregate } },
    { label: 'a melee weapon', weapon: 'Nikana Prime', mods: MELEE, request: { aggregate } },
  ]),
  { label: 'every build must carry a status', weapon: 'Hek', mods: SHOTGUN, request: { requireStatus: ['viral'] }, keep: 3 },
  { label: 'few Forma', weapon: 'Soma Prime', mods: RIFLE, request: { maxForma: 5 } },
  { label: 'an on-kill arcane, dps', weapon: 'Braton Prime', mods: RIFLE, request: { objective: 'dps', base: { arcanes: ['Primary Merciless'] } } },
  { label: 'an arcane that builds up on procs', weapon: 'Soma Prime', mods: RIFLE, request: { base: { arcanes: ['Primary Blight'], stackMode: 'max' } } },
  { label: 'one kill, where only whole enemies are skipped', weapon: 'Soma Prime', mods: RIFLE, request: { kills: 1 } },
  { label: 'no status build-up', weapon: 'Soma Prime', mods: RIFLE, request: { simulate: false } },
];

for (const { label, weapon, mods, request, keep = KEEP } of SET_CASES) {
  void test(`a set is pruned to the same builds with the same scores: ${label} (${weapon}), ${request.aggregate ?? 'mean'}`, () => {
    const plan = setPlanOf(weapon, mods, request);
    const pruned = runShard(snapshot, plan, { limit: keep });
    const full = runShard(snapshot, plan, { limit: keep, prune: false });
    assert.equal(full.top.length, keep);
    assert.deepEqual(pruned.top, full.top);
    assert.equal(pruned.evaluated, full.evaluated);
    assert.ok(pruned.givenUp > 0, 'nothing was given up: the test proves nothing');
    assert.equal(full.givenUp, 0);
    const floor = SharedFloor.buffer(4);
    const parts = Array.from({ length: 4 }, (_, shard) => runShard(snapshot, plan, { shard, shards: 4, limit: keep, floor }));
    assert.deepEqual(mergeTop(parts, keep), full.top);
    assert.ok(parts.reduce((sum, part) => sum + part.top.length, 0) >= keep);
  });
}

void test('a set whose builds tie at the cut is kept or dropped as in the full walk', () => {
  const twin = { ...snapshot.mods.Serration, name: 'Serration Twin' };
  const other = { ...snapshot.mods.Serration, name: 'Serration Third' };
  const tied = { ...snapshot, mods: { ...snapshot.mods, [twin.name]: twin, [other.name]: other } };
  for (const aggregate of ['mean', 'max'] as const) {
    const plan = { ...setPlanOf('Soma Prime', RIFLE.slice(0, 8), { aggregate }), candidates: [...RIFLE.slice(0, 8), twin.name, other.name] };
    for (const limit of [1, 2, 3, 4, 5, 6]) {
      assert.deepEqual(runShard(tied, plan, { limit }).top, runShard(tied, plan, { limit, prune: false }).top);
    }
  }
});

void test('a set of one enemy keeps what the search on that enemy keeps', () => {
  const single = runShard(snapshot, planOf('Hek', SHOTGUN), { limit: KEEP });
  const set = runShard(snapshot, setPlanOf('Hek', SHOTGUN, {}, [{ enemy: 'Bombard', level: 150 }]), { limit: KEEP });
  assert.deepEqual(set.top.map((build) => build.mods), single.top.map((build) => build.mods));
  assert.ok(set.givenUp > 0);
});

// The two checks before a given-up run counts as below the floor, asked where the score is made: a floor far out of
// reach gives an ordinary build up, and leaves the exact score to a build whose first run proves nothing.
void test('a build whose first run proves nothing is priced in full under any floor', () => {
  // Weak enough to die while Merciless still holds stacks, without which the riven's build deals nothing.
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 20);
  const scoresOf = (objective: 'ttk' | 'dps', base: Partial<Build>): [number, number] => {
    const score = makeScorer(snapshot, 'Soma Prime', base, { scaled, objective, attenuation: undefined, mode: 'steady', kills: 10 });
    const mods = [{ name: 'Point Strike' }, { name: 'Infected Clip' }];
    const free = score(mods, null);
    assert.ok(free > 0);
    return [free, score(mods, null, { score: free * 1000, givenUp: 0 })];
  };
  const riven = { stats: ['crit-chance', 'zoom'], malus: 'damage', values: { 'crit-chance': 10, zoom: 10, damage: -150 }, rank: 8 };
  for (const objective of ['ttk', 'dps'] as const) assert.equal(scoresOf(objective, {})[1], -Infinity);
  const [stacks, stacksFloored] = scoresOf('dps', { arcanes: ['Primary Merciless'], conditions: { onKill: 12 }, riven });
  assert.equal(stacksFloored, stacks);
  const [builtUp, builtUpFloored] = scoresOf('ttk', { arcanes: ['Primary Blight'], stackMode: 'max' });
  assert.equal(builtUpFloored, builtUp);
});

/** Repeatable numbers in [0, 1). */
function randoms(seed: number): () => number {
  let state = seed;
  return () => { state = (state * 48_271) % 2_147_483_647; return state / 2_147_483_647; };
}

// The claim behind the skipped enemies: whatever the order, the budget never refuses a build that reaches the
// floor, and it does run out for one clearly below it.
void test('the budget of a set refuses exactly the builds below the floor', () => {
  const random = randoms(7);
  let below = 0;
  for (let round = 0; round < 4000; round++) {
    const aggregate = round % 2 ? 'mean' : 'max';
    const targets = Array.from({ length: 1 + Math.floor(random() * 5) }, () => ({ best: 10 ** (4 * random() - 2), weight: 0.1 + 3 * random() }));
    const values = targets.map(({ best }) => best * (0.05 + 1.1 * random()));
    const score = setScore(values, targets, aggregate);
    for (const share of [0.5, 0.999, 1, 1.001, 2]) {
      const budget = new RatioBudget(targets, aggregate, score * share);
      const order = targets.map((_, i) => i).sort(() => random() - 0.5);
      const enough = order.every((i) => {
        const least = budget.least(i);
        if (least === null || least > values[i]) return false;
        budget.spend(i, values[i]);
        return true;
      });
      assert.equal(enough, share <= 1, `${aggregate} of ${String(targets.length)}, floor at ${String(share)} of the score`);
      if (!enough) below++;
    }
  }
  assert.ok(below > 0);
  assert.equal(new RatioBudget([{ best: 1, weight: 1 }], 'mean', 0).least(0), 0);
});

void test('the enemy whose ratio grows fastest per millisecond is priced first', () => {
  const order = new EnemyOrder(3);
  assert.deepEqual([...order.next()], [0, 1, 2]);
  order.learn(0, 2, 10);
  order.learn(1, 1, 1);
  order.learn(2, 9, 20);
  assert.deepEqual([...order.next()], [1, 2, 0]);
  for (let i = 0; i < 300; i++) order.learn(1, 0.1, 10);
  assert.deepEqual([...order.next()], [2, 0, 1]);
});

/** Every set of `size` of the mods, in list order. */
function setsOf(mods: string[], size: number): string[][] {
  if (size === 0) return [[]];
  return mods.flatMap((name, i) => setsOf(mods.slice(i + 1), size - 1).map((rest) => [name, ...rest]));
}

for (const [label, plan] of [['one enemy', () => planOf('Hek', SHOTGUN)], ['a set', () => setPlanOf('Hek', SHOTGUN)]] as const) {
  void test(`the exact pass over a list keeps the same builds with and without pruning: ${label}`, () => {
    const on = plan();
    const list = setsOf(on.candidates, on.freeSlots);
    const full = scoreCombinations(snapshot, on, list, KEEP, { prune: false });
    const pruned = scoreCombinations(snapshot, on, list, KEEP);
    assert.deepEqual(pruned.top, full.top);
    assert.equal(pruned.evaluated, full.evaluated);
    assert.ok(pruned.givenUp > 0);
    assert.equal(full.givenUp, 0);
    const floor = SharedFloor.buffer(3);
    const parts = [0, 1, 2].map((shard) => scoreCombinations(snapshot, on, list.filter((_, i) => i % 3 === shard), KEEP, { shard, floor }));
    assert.deepEqual(mergeTop(parts, KEEP), full.top);
    assert.ok(parts.reduce((sum, part) => sum + part.top.length, 0) >= KEEP);
  });
}

// Without the status build-up a build prices in microseconds, and a set still skips enemies.
void test('verifyPruning passes on an all-rounder search and on its exact pass across threads', async () => {
  const enemies = [{ enemy: 'Bombard', best: { ranking: 1, final: 1 } }, { enemy: 'Corpus Tech', best: { ranking: 2, final: 2 } }];
  const request = { weapon: 'Hek', level: 100, pool: 14, limit: 2, simulate: false, workers: 2, verifyPruning: true, enemies };
  const walked = await bruteForce(snapshot, request);
  assert.equal(walked.workers, 2);
  assert.ok((walked.givenUp ?? 0) > 0);
  const { candidates, freeSlots } = planBruteForce(snapshot, request);
  // Over 1,500 builds go to two threads.
  const list = setsOf(candidates, freeSlots).slice(0, 2500);
  const exact = await bruteForceFromCombinations(snapshot, request, list, { combinations: list.length, elapsedMs: 0 });
  assert.equal(exact.workers, 2);
  assert.ok((exact.givenUp ?? 0) > 0);
});
