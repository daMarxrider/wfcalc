import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSnapshot } from '../src/data.ts';
import { leafScorer, planBruteForce, runShard, scaleTarget, type BruteForcePlan, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { hitEnemy, pullCeiling } from '../src/engine/damage.ts';
import { pullsBy } from '../src/engine/dot.ts';
import type { ScaledEnemy } from '../src/engine/enemy.ts';
import { elementalOrders, innateElements, modElement, tauRoles } from '../src/engine/element-orders.ts';
import { KEYS_READ, makeGroupBound, uncovered, type GroupBound } from '../src/engine/group-bound.ts';
import { pricedOnce } from '../src/engine/pruning.ts';
import type { PullCeiling } from '../src/engine/run-bound.ts';
import { byCodeUnit } from '../src/sort.ts';

const snapshot = loadSnapshot();

/** A plan over exactly these mods, with no Exilus and no shortlist: small enough to walk whole. */
function planOf(weapon: string, mods: string[], request: Partial<BruteForceRequest> = {}): BruteForcePlan {
  const fixed = planBruteForce(snapshot, { weapon, enemy: 'Bombard', level: 150, pool: 8, ...request, maxEvaluations: 1 });
  return { ...fixed, exilus: null, candidates: mods };
}

const RIFLE = ['Galvanized Chamber', 'Galvanized Aptitude', 'Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Primed Cryo Rounds', 'Infected Clip', 'Malignant Force', 'Vile Acceleration', 'Hunter Munitions'];
const SHOTGUN = ['Galvanized Hell', 'Galvanized Savvy', 'Primed Point Blank', "Hell's Chamber", 'Primed Ravage', 'Toxic Barrage', 'Frigid Blast', 'Shotgun Barrage', 'Primed Charged Shell', 'Scattering Inferno'];
const MELEE = ['Primed Pressure Point', 'Condition Overload', 'Blood Rush', 'Weeping Wounds', 'Organ Shatter', 'Primed Fury', 'Virulent Scourge', 'Vicious Frost', 'Volcanic Edge', 'Galvanized Steel'];
const WEAPONS: [string, string[]][] = [['Soma Prime', RIFLE], ['Hek', SHOTGUN], ['Tigris Prime', SHOTGUN], ['Nikana Prime', MELEE], ['Dread', RIFLE], ['Ignis Wraith', RIFLE]];
/** An armoured target, shields that bypassing Toxin walks past, and Overguard. */
const TARGETS: Partial<BruteForceRequest>[] = [{ enemy: 'Bombard', level: 150 }, { enemy: 'Elite Crewman', level: 100 }, { enemy: 'Corpus Tech', level: 80, eximus: true }];

/** The slot orders a set is scored in, each as the walk resolves it, with its run of kills; null seconds: it never kills. */
function ordersOf(plan: BruteForcePlan, scaled: ScaledEnemy, chosen: number[]): { input: Build; seconds: number | null }[] {
  const weapon = snapshot.weapons[plan.weapon];
  const set = [...plan.fixed, ...chosen.map((i) => ({ name: plan.candidates[i] }))];
  return elementalOrders(set, (name) => modElement(snapshot.mods[name]), innateElements(weapon, plan.base), tauRoles(snapshot, weapon, plan.base)).map((order) => {
    const input: Build = { ...plan.base, weapon: plan.weapon, mods: order };
    const resolved = resolveBuild(snapshot, input);
    assert.ok(pricedOnce(snapshot, input, resolved), 'the ceiling may only cover builds whose first run is their score');
    const hit = hitEnemy(snapshot, resolved, scaled, { attenuation: plan.attenuation, steadyStatus: true, kills: plan.kills, input });
    return { input, seconds: hit.timeToKill === null ? null : hit.timeToKill * plan.kills };
  });
}

/** The longest run the ceiling still calls too slow for the node, to 1e-6 (0: it says nothing). */
function claimOf(bound: GroupBound, node: { chosen: number[]; start: number; free: number }, top: number): number {
  const slow = (seconds: number): boolean => bound.tooSlow(node.chosen, node.start, node.free, seconds);
  if (!slow(1e-7)) return 0;
  if (slow(top)) return top;
  let low = 1e-7;
  let high = top;
  for (let i = 0; i < 40; i++) {
    const middle = Math.sqrt(low * high);
    if (slow(middle)) low = middle;
    else high = middle;
  }
  return low;
}

interface Tree { nodes: number; claims: number; leaves: number }

/** Walks the plan's whole tree as runShard does and calls `check` at every node with the fastest run of any set below it. */
function walkTree(plan: BruteForcePlan, scaled: ScaledEnemy, check: (node: { chosen: number[]; start: number; free: number }, best: number) => boolean): Tree {
  const { mods, clashes, fits, twinsOk } = leafScorer(snapshot, plan);
  const size = Math.min(plan.freeSlots, mods.length);
  const tree: Tree = { nodes: 0, claims: 0, leaves: 0 };
  const walk = (chosen: number[], start: number): number => {
    let best = Infinity;
    let extended = false;
    for (let i = start; chosen.length < size && i < mods.length; i++) {
      if (chosen.some((j) => clashes[i].has(j) || clashes[j].has(i)) || !fits([...chosen, i])) continue;
      extended = true;
      best = Math.min(best, walk([...chosen, i], i + 1));
    }
    const leaf = chosen.length === size || !extended;
    if (leaf && twinsOk(chosen)) {
      tree.leaves++;
      for (const { seconds } of ordersOf(plan, scaled, chosen)) best = Math.min(best, seconds ?? Infinity);
    }
    if (!Number.isFinite(best)) return best;
    tree.nodes++;
    // As the walk asks: a set that is scored has no candidates left, a branch has its free slots.
    if (check(leaf ? { chosen, start: mods.length, free: 0 } : { chosen, start, free: size - chosen.length }, best)) tree.claims++;
    return best;
  };
  walk([], 0);
  return tree;
}

const PARTS: (keyof PullCeiling['direct'] | 'dot.health' | 'dot.shield' | 'heat.health' | 'heat.shield' | 'heatSeconds')[] = ['overguard', 'shield', 'health', 'bypass', 'dot.health', 'dot.shield', 'heat.health', 'heat.shield', 'heatSeconds'];
const partOf = (most: PullCeiling, part: (typeof PARTS)[number]): number => {
  if (part === 'heatSeconds') return most.heatSeconds;
  if (part.startsWith('dot.')) return most.dot[part.slice(4) as 'health'];
  if (part.startsWith('heat.')) return most.heatPerSecond[part.slice(5) as 'health'];
  return most.direct[part as 'health'];
};

/** How many slot orders of the set have a ceiling of their own (#407) that some case of the set's ceiling covers number by number; fails on one that none covers. */
function coveredOrders(plan: BruteForcePlan, scaled: ScaledEnemy, bound: GroupBound, { chosen, allowed }: { chosen: number[]; allowed: number }): number {
  const cases = bound.cases(chosen, plan.candidates.length, 0, allowed);
  assert.ok(cases);
  let compared = 0;
  for (const { input } of ordersOf(plan, scaled, chosen)) {
    const resolved = resolveBuild(snapshot, input);
    const own = pullCeiling({ snapshot, build: resolved, scaled, options: { attenuation: plan.attenuation, steadyStatus: true, kills: plan.kills, input } }, allowed);
    if (!own) continue;
    const pulls = pullsBy({ ...resolved, startPhase: 0 }, allowed);
    const covering = cases.some((one) => one.available >= pulls * (1 - 1e-9) && PARTS.every((part) => partOf(one.most, part) >= partOf(own.most, part) * (1 - 1e-9)));
    assert.ok(covering, `${plan.weapon} vs ${plan.enemy} [${input.mods.map((mod) => (typeof mod === 'string' ? mod : mod.name)).join(' > ')}]: no case covers ${JSON.stringify({ ...own.most, pulls })}; cases ${JSON.stringify(cases)}`);
    compared++;
  }
  return compared;
}

WEAPONS.forEach(([weapon, mods], index) => {
  // Two of the three targets each, ten of the mods: every node of the tree, in a few seconds.
  for (const target of [TARGETS[index % 3], TARGETS[(index + 1) % 3]]) {
    void test(`no node's ceiling says more than its fastest build takes, and a set's ceiling covers that of each of its slot orders (#407): ${weapon} vs ${String(target.enemy)}`, () => {
      const plan = planOf(weapon, mods.slice(0, 10), target);
      const scaled = scaleTarget(snapshot, plan, snapshot.enemies[plan.enemy], plan.level);
      assert.equal(uncovered(snapshot, plan, scaled), null);
      const bound = makeGroupBound(snapshot, plan, scaled);
      const exact = makeGroupBound(snapshot, plan, scaled, { exactKills: true });
      assert.ok(bound && exact);
      let compared = 0;
      const tree = walkTree(plan, scaled, (node, best) => {
        const claim = claimOf(bound, node, 30 * best);
        assert.ok(claim <= best * (1 + 1e-9), `[${node.chosen.map((i) => plan.candidates[i]).join(', ')}] with ${String(node.free)} free: the ceiling says more than ${String(claim)} s, a build below takes ${String(best)} s`);
        // Counting the reloads the ceiling is tighter, never looser.
        assert.ok(claimOf(exact, node, 30 * best) >= claim * (1 - 1e-6));
        if (node.free === 0) compared += coveredOrders(plan, scaled, exact, { chosen: node.chosen, allowed: 1.5 * best });
        return claim > 0;
      });
      assert.ok(tree.claims > tree.nodes / 2, `only ${String(tree.claims)} of ${String(tree.nodes)} nodes got a claim: the test proves little`);
      assert.ok(compared > 30, `only ${String(compared)} slot orders compared`);
    });
  }
});

for (const [weapon, mods] of WEAPONS) {
  for (const objective of ['ttk', 'kpm'] as const) {
    void test(`the walk keeps the same builds, scores and counts with the ceiling: ${weapon}, ${objective}`, () => {
      const plan = planOf(weapon, mods, { objective });
      const without = runShard(snapshot, plan, { limit: 10, groupBound: false });
      for (const groupBound of [true, 'exact'] as const) {
        const withIt = runShard(snapshot, plan, { limit: 10, groupBound });
        assert.deepEqual(withIt.top, without.top);
        assert.deepEqual([withIt.evaluated, withIt.givenUp, withIt.combinations], [without.evaluated, without.givenUp, without.combinations]);
        assert.ok((withIt.skippedSets ?? 0) + (withIt.skippedBranches ?? 0) > 0, `${String(groupBound)}: the ceiling refused nothing, the test proves nothing`);
      }
      // Shards share the leaf count: a refused set has to count as a scored one would.
      const parts = Array.from({ length: 3 }, (_, shard) => runShard(snapshot, plan, { shard, shards: 3, limit: 10 }));
      assert.equal(parts.reduce((sum, part) => sum + part.evaluated, 0), without.evaluated);
      assert.ok(parts.every((part) => part.combinations === without.combinations));
    });
  }
}

void test('the ceiling covers a plain plan and names what it does not cover', () => {
  const why = (weapon: string, request: Partial<BruteForceRequest> = {}): string | null => {
    const plan = planOf(weapon, RIFLE, request);
    return uncovered(snapshot, plan, scaleTarget(snapshot, plan, snapshot.enemies[plan.enemy], plan.level));
  };
  assert.equal(why('Soma Prime'), null);
  assert.equal(why('Soma Prime', { base: { headshot: true } }), null);
  assert.equal(why('Soma Prime', { base: { arcanes: ['Primary Merciless'] } }), 'the base sets arcanes');
  assert.equal(why('Soma Prime', { base: { buffs: ['roar'] } }), 'the base sets buffs');
  assert.equal(why('Soma Prime', { kills: 1 }), 'a single kill');
  assert.equal(why('Artemis Bow'), 'an exalted weapon');
});

void test('a node that holds or can still get a mod the ceiling does not follow is never refused', () => {
  // Berserker Fury raises the attack speed on a kill: the trigger's pulls are no longer the build's own.
  const plan = planOf('Nikana Prime', [...MELEE.slice(0, 4), 'Berserker Fury']);
  const bound = makeGroupBound(snapshot, plan, scaleTarget(snapshot, plan, snapshot.enemies[plan.enemy], plan.level));
  assert.ok(bound);
  assert.ok(bound.cases([0, 1], 5, 0, 1e-3), 'a node without it has a ceiling');
  assert.equal(bound.cases([0, 4], 5, 0, 1e-3), null);
  assert.equal(bound.cases([0, 1], 2, 2, 1e-3), null);
  assert.equal(bound.tooSlow([0, 1], 2, 2, 1e-3), false);
});

void test('every pool key build.ts reads is one the ceiling knows of', () => {
  const source = readFileSync(new URL('../src/engine/build.ts', import.meta.url), 'utf8');
  const read = new Set<string>();
  // bonus('key'), bonus(`prefix:${...}`), byTarget.get('key'): a template counts by its prefix.
  for (const match of source.matchAll(/(?:\bbonus|byTarget\.get)\((['`])([A-Za-z]+:?)/g)) read.add(match[2]);
  assert.ok(read.size > 40, 'the pattern no longer finds the reads in build.ts');
  assert.deepEqual([...read].sort(byCodeUnit), [...KEYS_READ].sort(byCodeUnit));
});

void test('a kill credited with pulls that were not fired stays under the ceiling (Tonkor: the step that kills)', () => {
  // docs/group-bound.md, "The step that kills": this run takes 32.28 s by the estimate, and the pulls fired by then cannot deal its damage.
  const plan = planOf('Tonkor', ['Thermite Rounds', 'Magnetic Capacity', 'High Voltage', 'Stormbringer', 'Radiated Reload'], { enemy: 'Flossy Sawgaw', level: 187 });
  const scaled = scaleTarget(snapshot, plan, snapshot.enemies[plan.enemy], plan.level);
  const chosen = [0, 1, 2, 3, 4];
  const best = Math.min(...ordersOf(plan, scaled, chosen).map((order) => order.seconds ?? Infinity));
  const proven = makeGroupBound(snapshot, plan, scaled);
  assert.ok(proven);
  assert.ok(claimOf(proven, { chosen, start: 5, free: 0 }, 30 * best) <= best);
});

void test('a fight never ends before its pulls have dealt the damage (Tonkor: 2.23 pulls needed, 2 fired)', { todo: 'damage.ts killRoot returns its last try when 16 tries do not find the root (docs/group-bound.md)' }, () => {
  const input: Build = { weapon: 'Tonkor', mods: ['Thermite Rounds', 'High Voltage', 'Stormbringer', 'Magnetic Capacity', 'Radiated Reload'].map((name) => ({ name })) };
  const resolved = resolveBuild(snapshot, input);
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies['Flossy Sawgaw'], 187);
  const hit = hitEnemy(snapshot, resolved, scaled, { steadyStatus: true, kills: 1, input });
  assert.ok(hit.timeToKill !== null);
  // No statuses to speak of here: the pulls fired by the kill, at the settled damage of one pull, have to cover the health.
  assert.ok(pullsBy(resolved, hit.timeToKill) * hit.damagePerShotHealth >= 0.99 * scaled.health, `${String(pullsBy(resolved, hit.timeToKill))} pulls of ${String(hit.damagePerShotHealth)} against ${String(scaled.health)} health`);
});
