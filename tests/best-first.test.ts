/**
 * Best first (runShard `block`): the sets of a block are scored in order of their proven fewest run seconds, and the
 * rest of the block is never priced once that minimum is past what the floor allows. The kept builds, their order
 * and their scores must be those of the walk in tree order (`block: 0`) and of the walk without pruning.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, KeptBuilds, makeRunBound, makeScorer, mergeTop, planBruteForce, priceBlock, runShard, scaleTarget, slotOrdersOf, type BlockWalk, type BruteForcePlan, type BruteForceRequest, type ScoredCombination, type ScorerTarget, type ShardResult } from '../src/engine/bruteforce.ts';
import type { Build } from '../src/engine/build.ts';
import { planSet } from '../src/engine/enemy-set.ts';
import { secondsAllowed, SharedFloor } from '../src/engine/pruning.ts';
import { byScore } from '../src/sort.ts';
import type { EnemyData } from '../src/types.ts';
import { mod, snapshot as builtSnapshot, weapon } from './builders.ts';

const snapshot = loadSnapshot();
const KEEP = 10;

/** A plan over exactly these mods, with no Exilus and no shortlist: small enough to walk several times. */
function planOf(weapon: string, mods: string[], request: Partial<BruteForceRequest> = {}): BruteForcePlan {
  const fixed = planBruteForce(snapshot, { weapon, enemy: 'Bombard', level: 150, pool: 8, ...request, maxEvaluations: 1 });
  return { ...fixed, exilus: null, candidates: mods };
}

const RIFLE = ['Galvanized Chamber', 'Galvanized Aptitude', 'Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Primed Cryo Rounds', 'Infected Clip', 'Malignant Force', 'Vile Acceleration', 'Hunter Munitions'];
const SHOTGUN = ['Galvanized Hell', 'Galvanized Savvy', 'Primed Point Blank', "Hell's Chamber", 'Primed Ravage', 'Toxic Barrage', 'Frigid Blast', 'Shotgun Barrage', 'Primed Charged Shell', 'Scattering Inferno'];
const MELEE = ['Primed Pressure Point', 'Condition Overload', 'Blood Rush', 'Weeping Wounds', 'Organ Shatter', 'Primed Fury', 'Virulent Scourge', 'Vicious Frost', 'Volcanic Edge', 'Galvanized Steel'];

interface Case { label: string; weapon: string; mods: string[]; request?: Partial<BruteForceRequest>; keep?: number }

/** Trees where every set has a proven minimum: best first must price fewer runs than the walk in tree order. */
const PROVEN: Case[] = [
  { label: 'a rifle with on-kill mods, time to kill', weapon: 'Soma Prime', mods: RIFLE },
  { label: 'a shotgun that reloads often, kills per minute', weapon: 'Hek', mods: SHOTGUN, request: { objective: 'kpm' } },
  { label: 'a shotgun, damage per second', weapon: 'Hek', mods: SHOTGUN, request: { objective: 'dps' } },
  { label: 'a melee weapon', weapon: 'Nikana Prime', mods: MELEE },
  { label: 'a beam, kills per minute', weapon: 'Ignis Wraith', mods: RIFLE, request: { objective: 'kpm' } },
  { label: 'shields', weapon: 'Soma Prime', mods: RIFLE, request: { enemy: 'Corpus Tech', level: 120 } },
  { label: 'an on-kill arcane, damage per second', weapon: 'Braton Prime', mods: RIFLE, request: { objective: 'dps', base: { arcanes: ['Primary Merciless'] } } },
  { label: 'every build must carry a status', weapon: 'Hek', mods: SHOTGUN, request: { requireStatus: ['viral'] }, keep: 3 },
  { label: 'few Forma', weapon: 'Soma Prime', mods: RIFLE, request: { maxForma: 5 } },
  { label: 'a riven in the build', weapon: 'Soma Prime', mods: RIFLE, request: { base: { riven: { stats: ['multishot', 'toxin'], malus: 'crit-chance', roll: 1.1 } } } },
];

const sum = (parts: ShardResult[], count: 'evaluated' | 'givenUp'): number => parts.reduce((total, part) => total + part[count], 0);

for (const { label, weapon, mods, request, keep = KEEP } of PROVEN) {
  void test(`best first keeps the builds of the walk in tree order and prices fewer runs: ${label} (${weapon})`, () => {
    const plan = planOf(weapon, mods, request);
    const full = runShard(snapshot, plan, { limit: keep, prune: false });
    const inTreeOrder = runShard(snapshot, plan, { limit: keep, block: 0 });
    assert.equal(full.top.length, keep);
    assert.deepEqual(inTreeOrder.top, full.top);
    // One block, blocks that end inside the tree, and a block of one set (tree order again, one bound hit more a set).
    for (const block of [undefined, 16, 1]) {
      const bestFirst = runShard(snapshot, plan, { limit: keep, block });
      assert.deepEqual(bestFirst.top, full.top, `block ${String(block)}`);
      assert.equal(bestFirst.evaluated, full.evaluated, `block ${String(block)}`);
      assert.equal(bestFirst.combinations, full.combinations);
    }
    const bestFirst = runShard(snapshot, plan, { limit: keep });
    assert.ok(bestFirst.givenUp > inTreeOrder.givenUp, `${String(bestFirst.givenUp)} orders given up or never priced, ${String(inTreeOrder.givenUp)} in tree order`);
    assert.ok(bestFirst.givenUp < bestFirst.evaluated);
    // Shards on one floor, each with blocks of its own.
    for (const block of [undefined, 5]) {
      const floor = SharedFloor.buffer(4);
      const parts = Array.from({ length: 4 }, (_, shard) => runShard(snapshot, plan, { shard, shards: 4, limit: keep, floor, block }));
      assert.deepEqual(mergeTop(parts, keep), full.top);
      assert.ok(parts.reduce((total, part) => total + part.top.length, 0) >= keep);
      assert.equal(sum(parts, 'evaluated'), full.evaluated);
    }
  });
}

void test('with nothing proven for any build the orders are priced as in tree order: damage attenuation', () => {
  const plan = planOf('Soma Prime', RIFLE, { attenuation: 'archon' });
  const full = runShard(snapshot, plan, { limit: KEEP, prune: false });
  const inTreeOrder = runShard(snapshot, plan, { limit: KEEP, block: 0 });
  assert.ok(inTreeOrder.givenUp > 0);
  // The same runs given up at the same floor, block or not: the tree's order is kept.
  assert.deepEqual(runShard(snapshot, plan, { limit: KEEP }), inTreeOrder);
  assert.deepEqual(runShard(snapshot, plan, { limit: KEEP, block: 16 }).top, full.top);
});

void test('builds with and without a proven minimum in one tree: an arcane that builds up in some fights', () => {
  const plan = planOf('Soma Prime', RIFLE, { base: { arcanes: ['Primary Blight'] } });
  const full = runShard(snapshot, plan, { limit: KEEP, prune: false });
  for (const block of [undefined, 16]) {
    const bestFirst = runShard(snapshot, plan, { limit: KEEP, block });
    assert.deepEqual(bestFirst.top, full.top);
    assert.equal(bestFirst.evaluated, full.evaluated);
  }
});

void test('where the score is not one run of kills on one enemy there is no minimum, and the walk stays in tree order', () => {
  const targetOf = (plan: BruteForcePlan): ScorerTarget => ({
    scaled: scaleTarget(snapshot, plan, snapshot.enemies[plan.enemy], plan.level), objective: plan.objective, attenuation: plan.attenuation,
    mode: plan.simulate ? 'steady' : 'plain', kills: plan.kills, mission: plan.mission ?? undefined,
  });
  const boundOf = (request: Partial<BruteForceRequest>): ReturnType<typeof makeRunBound> => {
    const plan = planOf('Soma Prime', RIFLE.slice(0, 9), request);
    return makeRunBound(snapshot, plan.weapon, plan.base, targetOf(plan));
  };
  assert.ok(boundOf({}));
  for (const request of [{ objective: 'group' }, { objective: 'mission', missionCount: 20 }, { kills: 1 }, { simulate: false }] as const) {
    assert.equal(boundOf(request), null, JSON.stringify(request));
    const plan = planOf('Soma Prime', RIFLE.slice(0, 9), request);
    assert.deepEqual(runShard(snapshot, plan, { limit: 3 }), runShard(snapshot, plan, { limit: 3, block: 0 }));
  }
  const plan = planOf('Soma Prime', RIFLE.slice(0, 9));
  const enemies = [{ enemy: 'Bombard', level: 150, weight: 1, best: { ranking: 1, final: 1 } }, { enemy: 'Corpus Tech', level: 120, weight: 1, best: { ranking: 1, final: 1 } }];
  const set = { ...plan, set: planSet(snapshot, { enemies }) };
  assert.equal(makeRunBound(snapshot, set.weapon, set.base, { ...targetOf(set), set: { targets: [], aggregate: 'mean', noKillBelow: 0 } }), null);
  assert.deepEqual(runShard(snapshot, set, { limit: 3 }), runShard(snapshot, set, { limit: 3, block: 0 }));
});

// The claim the stop rests on, on every slot order of a tree: its run takes longer than the proven minimum allows a
// score of. Asked with the limits the walk uses: none yet, and the seconds a floor allows.
for (const objective of ['ttk', 'kpm', 'dps'] as const) {
  void test(`no build scores what its proven fewest seconds rule out: ${objective}`, () => {
    let proven = 0;
    let tight = 0;
    for (const [weapon, mods, enemy] of [['Soma Prime', RIFLE, 'Bombard'], ['Hek', SHOTGUN, 'Corpus Tech'], ['Nikana Prime', MELEE, 'Bombard']] as const) {
      const plan = planOf(weapon, mods.slice(0, 9), { objective, enemy });
      const target: ScorerTarget = { scaled: scaleTarget(snapshot, plan, snapshot.enemies[plan.enemy], plan.level), objective, attenuation: plan.attenuation, mode: 'steady', kills: plan.kills };
      const score = makeScorer(snapshot, plan.weapon, plan.base, target);
      const bound = makeRunBound(snapshot, plan.weapon, plan.base, target);
      assert.ok(bound);
      const orders = setsOf(mods.slice(0, 9), plan.freeSlots).flatMap((names) => slotOrdersOf(snapshot, plan)(names.map((name) => ({ name }))));
      assert.ok(orders.length >= 9);
      for (const order of orders) {
        const real = score(order, null);
        assert.ok(real > 0);
        const allowed = bound.secondsAllowed(real);
        for (const limit of [16384, 4 * allowed, allowed]) {
          const fewest = bound.fewestSeconds(order, null, limit);
          assert.ok(fewest !== null && fewest < allowed, `${weapon} ${order.map((mod) => mod.name).join(' + ')}: scores ${String(real)}, which allows ${String(allowed)} s; "proven" ${String(fewest)} s at limit ${String(limit)}`);
          if (fewest > 0) proven++;
          if (fewest > allowed / 2) tight++;
        }
      }
    }
    // Minimums of zero would pass too.
    assert.ok(tight > 20, `${String(tight)} of ${String(proven)} minimums are over half the real time`);
  });
}

void test('a build that never scores has no minimum: a status it must carry and lacks', () => {
  const plan = planOf('Hek', SHOTGUN, { requireStatus: ['viral'] });
  const target: ScorerTarget = { scaled: scaleTarget(snapshot, plan, snapshot.enemies[plan.enemy], plan.level), objective: 'ttk', attenuation: plan.attenuation, mode: 'steady', kills: plan.kills, requireStatus: ['viral'] };
  const bound = makeRunBound(snapshot, plan.weapon, plan.base, target);
  assert.ok(bound);
  assert.equal(bound.fewestSeconds([{ name: 'Primed Point Blank' }, { name: 'Toxic Barrage' }], null, 100), null);
  assert.ok((bound.fewestSeconds([{ name: 'Primed Point Blank' }, { name: 'Toxic Barrage' }, { name: 'Frigid Blast' }], null, 100) ?? 0) > 0);
  assert.equal(bound.fewestSeconds([{ name: 'No Such Mod' }], null, 100), null);
});

void test('a build that prices its run twice has no minimum: its first run is not its score', () => {
  const fewest = (base: Partial<Build>): number | null => {
    const target: ScorerTarget = { scaled: scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 100), objective: 'ttk', attenuation: undefined, mode: 'steady', kills: 10 };
    return makeRunBound(snapshot, 'Soma Prime', base, target)?.fewestSeconds([{ name: 'Infected Clip' }], null, 1e6) ?? null;
  };
  assert.ok((fewest({}) ?? 0) > 0);
  assert.equal(fewest({ arcanes: ['Primary Blight'], stackMode: 'max' }), 0);
});

void test('dps: a build that may not kill has no minimum, as its run is never given up', () => {
  // -150% Damage leaves nothing, until Merciless adds +30% a stack: the run's ceiling, at full stacks, deals damage.
  const riven = { stats: ['crit-chance', 'zoom'], malus: 'damage', values: { 'crit-chance': 10, zoom: 10, damage: -150 }, rank: 8 };
  const base = { riven, arcanes: ['Primary Merciless'], conditions: { onKill: 12 } };
  const fewest = (objective: 'ttk' | 'dps', build: Partial<Build>): number | null => {
    const target: ScorerTarget = { scaled: scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 100), objective, attenuation: undefined, mode: 'steady', kills: 10 };
    return makeRunBound(snapshot, 'Soma Prime', build, target)?.fewestSeconds([{ name: 'Point Strike' }], null, 1e6) ?? null;
  };
  assert.ok((fewest('ttk', base) ?? 0) > 0, 'no minimum on time to kill either: the test proves nothing');
  assert.equal(fewest('dps', base), 0);
  assert.ok((fewest('dps', { arcanes: ['Primary Merciless'], conditions: { onKill: 12 } }) ?? 0) > 0);
});

// Twins of one mod under other names tie to the last digit but for the tie-break, so the cut falls among them.
void test('builds that tie at the cut are kept or dropped as in tree order', () => {
  const twin = { ...snapshot.mods.Serration, name: 'Serration Twin' };
  const other = { ...snapshot.mods.Serration, name: 'Serration Third' };
  const tied = { ...snapshot, mods: { ...snapshot.mods, [twin.name]: twin, [other.name]: other } };
  const plan = planOf('Soma Prime', [...RIFLE.slice(0, 8), twin.name, other.name]);
  for (const limit of [1, 2, 3, 4, 5, 6]) {
    const full = runShard(tied, plan, { limit, prune: false }).top;
    assert.deepEqual(runShard(tied, plan, { limit }).top, full);
    assert.deepEqual(runShard(tied, plan, { limit, block: 3 }).top, full);
  }
  const [first, second, third] = runShard(tied, plan, { limit: 3 }).top;
  assert.ok(first.score === second.score && second.score === third.score, 'the three twins no longer tie: the test proves nothing');
});

// No status chance and a target every type damages alike: the slot orders of a set differ in name only.
void test('slot orders of one set that tie: the first is kept, as in tree order', () => {
  const dummy: EnemyData = {
    id: 'Dummy', name: 'Dummy', faction: 'grineer', healthClass: 'Grineer', kind: 'Grineer', baseLevel: 1,
    health: 100_000, shield: 0, armor: 0, pools: [{ type: 'Neutral Flesh', category: 'health', amount: 100_000 }], toxinBypassesShields: true,
  };
  const free = { polarity: null as never };
  const mods = [
    mod('Serration', 10, ['+165% Damage'], free), mod('Split Chamber', 5, ['+90% Multishot'], free),
    mod('Hellfire', 5, ['+90% Heat'], free), mod('Cryo Rounds', 5, ['+90% Cold'], free), mod('Infected Clip', 5, ['+90% Toxin'], free), mod('Stormbringer', 5, ['+90% Electricity'], free),
  ];
  const world = builtSnapshot([weapon({ impact: 100, critChance: 0.2, critMultiplier: 2, statusChance: 0 }, { modClasses: ['Rifle'] })], mods, [dummy]);
  const fixed = planBruteForce(world, { weapon: 'Test Weapon', enemy: 'Dummy', level: 1, capacity: 1000, pool: 6, maxEvaluations: 1 });
  // Five of six mods: every set holds three elements or four, so several pairings.
  const plan = { ...fixed, exilus: null, candidates: mods.map((entry) => entry.name), freeSlots: 5 };
  const full = runShard(world, plan, { limit: 30, prune: false });
  const score = makeScorer(world, plan.weapon, plan.base, { scaled: scaleTarget(world, plan, dummy, 1), objective: 'ttk', attenuation: plan.attenuation, mode: 'steady', kills: plan.kills });
  const tied = full.top.filter((build) => {
    const scores = slotOrdersOf(world, plan)(build.mods).map((order) => score(order, null));
    return scores.length > 1 && new Set(scores).size === 1;
  });
  assert.ok(tied.length > 0, 'no kept set has slot orders that tie: the test proves nothing');
  for (const block of [undefined, 4]) assert.deepEqual(runShard(world, plan, { limit: 30, block }).top, full.top);
  assert.deepEqual(runShard(world, plan, { limit: 30, block: 0 }).top, full.top);
});

void test('a bar (keepAbove) keeps the same builds best first, and nothing below it is priced', () => {
  const plan = planOf('Hek', SHOTGUN);
  const full = runShard(snapshot, plan, { limit: KEEP, prune: false });
  const bar = full.top[4].score;
  for (const block of [undefined, 16]) {
    const above = runShard(snapshot, plan, { limit: KEEP, keepAbove: bar, block });
    assert.deepEqual(above.top, full.top.slice(0, 5));
    assert.deepEqual(above.top, runShard(snapshot, plan, { limit: KEEP, keepAbove: bar, block: 0 }).top);
  }
  // A bar no build reaches: every order is ruled out by its minimum alone.
  const none = runShard(snapshot, plan, { limit: KEEP, keepAbove: full.top[0].score * 1000 });
  assert.deepEqual(none.top, []);
  assert.equal(none.givenUp, none.evaluated);
});

void test('progress never goes back and ends at the tree, whatever the block', () => {
  const plan = planOf('Soma Prime', RIFLE);
  const seen = (block?: number): number[] => {
    const done: number[] = [];
    runShard(snapshot, plan, { limit: KEEP, block, onProgress: (value) => done.push(value) });
    return done;
  };
  const inTreeOrder = seen(0);
  for (const block of [undefined, 16]) {
    const done = seen(block);
    assert.ok(done.every((value, i) => i === 0 || value >= done[i - 1]), done.join(' '));
    assert.equal(done.at(-1), inTreeOrder.at(-1));
  }
  // Each block reports when it is done.
  assert.ok(new Set(seen(16)).size > 4);
});

void test('verifyPruning passes on whole searches that walk best first', async () => {
  const requests: BruteForceRequest[] = [
    { weapon: 'Hek', enemy: 'Bombard', level: 100, pool: 13, limit: 2, rerank: 5, workers: 2, objective: 'kpm' },
    { weapon: 'Soma Prime', enemy: 'Corpus Tech', level: 100, pool: 11, limit: 3, rerank: 5, workers: 1, objective: 'dps' },
    { weapon: 'Hek', enemy: 'Bombard', level: 100, pool: 12, limit: 2, rerank: 5, workers: 1, requireStatus: ['viral'], maxForma: 3 },
  ];
  for (const request of requests) {
    const result = await bruteForce(snapshot, { ...request, verifyPruning: true });
    assert.equal(result.builds.length, request.limit);
    assert.ok((result.givenUp ?? 0) > 0 && (result.givenUp ?? 0) < result.evaluated, JSON.stringify(request));
  }
});

/** A slot order of a made-up set: its score (null: it never scores), the seconds of its run and the minimum "proven" for them. */
interface MadeUpOrder { mods: { name: string }[]; score: number | null; seconds: number; fewest: number }

const KILLS = 10;
const allowedAt = (floor: number): number => secondsAllowed('ttk', KILLS, floor);

/** A seeded generator of numbers in [0, 1) (mulberry32): the same trees on every run. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Sets with one to three slot orders. Scores come from a coarse grid, so sets tie with each other and orders tie
 * inside a set. A minimum is the run's exact seconds, a hair under them, any share of them, or 0 (nothing proven):
 * exact ones put the stop right at the cut, uneven ones let a slower order of a set be priced before a faster one.
 */
function madeUpSets(random: () => number, count: number): MadeUpOrder[][] {
  const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)];
  return Array.from({ length: count }, (_, set) => {
    const names = ['a', 'b', 'c'].map((letter) => ({ name: `set ${String(set).padStart(3, '0')} ${letter}` }));
    return Array.from({ length: 1 + Math.floor(random() * 3) }, (__, order): MadeUpOrder => {
      const score = random() < 0.05 ? null : (1 + Math.floor(random() * 24)) / 8;
      const seconds = KILLS / (score ?? 1);
      return { mods: [...names.slice(order), ...names.slice(0, order)], score, seconds, fewest: seconds * pick([1, 1, 1 - 1e-12, 0.99, random(), random(), 0]) };
    });
  });
}

/** A block's walk over made-up sets (a set is named by its index). The scorer gives a run up, some of the time, when it is longer than the floor allows: never otherwise. */
function madeUpWalk(sets: MadeUpOrder[][], random: () => number, { kept, keepAbove, asked }: { kept: KeptBuilds; keepAbove: number; asked?: { exact: number; withoutCeiling: number } }): BlockWalk {
  const byMods = new Map(sets.flat().map((order) => [order.mods, order]));
  const orderOf = (mods: { name: string }[]): MadeUpOrder => {
    const order = byMods.get(mods);
    assert.ok(order, 'priced a list that is no slot order of a set');
    return order;
  };
  return {
    ordersOf: ([set]) => sets[set].map((order) => order.mods),
    exilus: null,
    kept,
    keepAbove,
    scoreOf: (mods, _exilus, floor) => {
      const { score, seconds } = orderOf(mods);
      if (score === null) return -Infinity;
      if (floor && seconds > allowedAt(floor.score) && random() < 0.7) {
        floor.givenUp++;
        return -Infinity;
      }
      return score;
    },
    bound: {
      secondsAllowed: allowedAt,
      fewestSeconds: (mods, _exilus, limit) => {
        if (asked) asked.exact++;
        return orderOf(mods).score === null ? null : Math.min(limit, orderOf(mods).fewest);
      },
      // With `asked`: a ceiling that says nothing of some sets and some orders, and can be above the exact minimum's answer.
      ceiling: asked && ((orders, _exilus, limit) => {
        const ceilings = random() < 0.1 ? null : orders.map((mods) => Math.min(limit, orderOf(mods).seconds * [1, 1 - 1e-12, 0.95, 0.9, random(), 0][Math.floor(random() * 6)]));
        asked.withoutCeiling += orders.filter((_, i) => !ceilings?.[i]).length;
        return ceilings;
      }),
    },
  };
}

/** What scoring every order keeps: each set by its best order, the first of equals. */
function keptInFull(sets: MadeUpOrder[][], keep: number, keepAbove: number): ScoredCombination[] {
  const best = sets.flatMap((orders) => {
    const scoring = orders.filter((order) => order.score !== null);
    const top = Math.max(...scoring.map((order) => order.score ?? 0));
    const first = scoring.find((order) => order.score === top);
    return first && top >= keepAbove ? [{ mods: first.mods, score: top }] : [];
  });
  return best.toSorted(byScore).slice(0, keep);
}

// The block's rule itself, away from the engine: here a minimum can be exact, which real ones are not.
void test('pricing blocks best first keeps what scoring every order keeps: made-up scores and minimums, ties, a bar, shards', () => {
  const random = seeded(20261223);
  let unpriced = 0;
  let orders = 0;
  let withCeiling = 0;
  const asked = { exact: 0, withoutCeiling: 0 };
  for (let round = 0; round < 400; round++) {
    const sets = madeUpSets(random, 3 + Math.floor(random() * 60));
    const keep = 1 + Math.floor(random() * 12);
    const keepAbove = random() < 0.3 ? (1 + Math.floor(random() * 24)) / 8 : -Infinity;
    const shards = 1 + Math.floor(random() * 3);
    const block = 1 + Math.floor(random() * sets.length);
    // Every other round has a cheap ceiling in front of the minimums (RunBounds.ceiling).
    const ceiling = round % 2 === 1 ? asked : undefined;
    const floor = SharedFloor.buffer(shards);
    const kept = Array.from({ length: shards }, (_, shard) => new KeptBuilds({ shard, limit: keep, floor: shards > 1 ? floor : undefined }));
    // Blocks of consecutive sets, dealt to the shards in turn.
    for (let start = 0, turn = 0; start < sets.length; start += block, turn++) {
      const indices = sets.slice(start, start + block).map((_, i) => [start + i]);
      const counts = priceBlock(madeUpWalk(sets, random, { kept: kept[turn % shards], keepAbove, asked: ceiling }), indices, () => undefined);
      assert.equal(counts.orders, indices.reduce((total, [set]) => total + sets[set].length, 0));
      unpriced += counts.unpriced;
      orders += counts.orders;
      if (ceiling) withCeiling += counts.orders;
    }
    const label = `round ${String(round)}: ${String(sets.length)} sets, keep ${String(keep)}, bar ${String(keepAbove)}, ${String(shards)} shards, blocks of ${String(block)}`;
    assert.deepEqual(mergeTop(kept.map((shard) => ({ top: shard.top })), keep), keptInFull(sets, keep, keepAbove), label);
  }
  assert.ok(unpriced > orders / 10, `${String(unpriced)} of ${String(orders)} orders were never priced: the stop hardly acted`);
  // An order with a ceiling is priced by it: its exact minimum is never worked out (#522).
  assert.equal(asked.exact, asked.withoutCeiling);
  assert.ok(asked.exact > 0 && asked.exact < withCeiling / 2, `${String(asked.exact)} of ${String(withCeiling)} orders had no ceiling`);
});

/** Every set of `size` of the mods, in list order. */
function setsOf(mods: string[], size: number): string[][] {
  if (size === 0) return [[]];
  return mods.flatMap((name, i) => setsOf(mods.slice(i + 1), size - 1).map((rest) => [name, ...rest]));
}
