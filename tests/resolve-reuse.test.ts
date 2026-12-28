/**
 * What a search prepares or keeps for all its builds instead of working it out again: the element orders of a set, the
 * mod rules of the weapon, the build without its on-kill stacks. A reuse must never answer for another build.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { makeScorer, scaleTarget } from '../src/engine/bruteforce.ts';
import { combinationOf, resolveBuild, type Build } from '../src/engine/build.ts';
import { elementalOrders } from '../src/engine/element-orders.ts';
import { killsAtAnyStacks } from '../src/engine/pruning.ts';
import { byCodeUnit } from '../src/sort.ts';
import { BASE_ELEMENTS, ELEMENT_COMBINATIONS, type BaseElement, type ModData, type Snapshot, type WeaponData } from '../src/types.ts';

const plain = loadSnapshot();
const STACKING = 'Galvanized Chamber';
const APTITUDE = 'Galvanized Aptitude';
const named = (names: string[]): { name: string }[] => names.map((name) => ({ name }));

/** The snapshot, with a count of how often the on-kill mod's effects are read: every resolved build reads them. */
function countedSnapshot(): { snapshot: Snapshot; reads: () => number } {
  let reads = 0;
  const { effects, ...rest } = plain.mods[STACKING];
  const mod = Object.defineProperty({ ...rest }, 'effects', { enumerable: true, get: () => { reads++; return effects; } }) as ModData;
  return { snapshot: { ...plain, mods: { ...plain.mods, [STACKING]: mod } }, reads: () => reads };
}

const riven = { stats: ['toxin', 'crit-chance'], malus: 'zoom', roll: 1 };
const base: Build = { weapon: 'Soma Prime', mods: named(['Serration', STACKING, 'Hellfire', APTITUDE, 'Cryo Rounds', 'Vital Sense']) };
/** Builds that differ in one thing only, each priced differently from the first. */
const VARIANTS: Record<string, Build> = {
  'the first build': { ...base, riven, rivenSlot: 0 },
  'the riven in another slot': { ...base, riven, rivenSlot: 6 },
  'an arcane': { ...base, riven, rivenSlot: 0, arcanes: ['Primary Merciless'] },
  'another arcane rank': { ...base, riven, rivenSlot: 0, arcanes: [{ name: 'Primary Merciless', rank: 1 }] },
  'a pinned stack count': { ...base, riven, rivenSlot: 0, sourceStacks: { [STACKING]: 3 } },
  'more stacks to start with': { ...base, riven, rivenSlot: 0, conditions: { onKill: 2 } },
  'another slot order': { ...base, riven, rivenSlot: 0, mods: named(['Serration', STACKING, 'Cryo Rounds', APTITUDE, 'Hellfire', 'Vital Sense']) },
};

/** A scorer on a set of enemies, each with a best score of 1. */
function setScorer(snapshot: Snapshot, build: Build, enemies: string[]) {
  const targets = enemies.map((name) => ({ scaled: scaleTarget(snapshot, {}, snapshot.enemies[name], 150), weight: 1, best: 1 }));
  return makeScorer(snapshot, build.weapon, { ...build, mods: undefined }, { scaled: targets[0].scaled, objective: 'ttk', attenuation: undefined, mode: 'steady', kills: 10, set: { targets, aggregate: 'mean', noKillBelow: 0 } });
}

void test('a scorer that has priced other builds scores a build as a new one does', () => {
  const enemies = ['Bombard', 'Corpus Tech', 'Charger'];
  const ownScores = Object.values(VARIANTS).map((build) => setScorer(plain, build, enemies)(build.mods as { name: string }[], null));
  assert.equal(new Set(ownScores).size, ownScores.length, 'two of the builds score the same: the test proves less than it says');
  for (const [what, build] of Object.entries(VARIANTS)) {
    const used = setScorer(plain, build, enemies);
    const lists = Object.values(VARIANTS).map(({ mods }) => named(mods.map((mod) => (typeof mod === 'string' ? mod : mod.name))));
    lists.push(named(['Serration', STACKING]), named([STACKING, 'Hellfire', 'Serration']));
    for (const mods of [...lists, ...lists]) {
      const score = used(mods, null);
      assert.ok(Number.isFinite(score));
      assert.equal(score, setScorer(plain, build, enemies)(mods, null), what);
    }
  }
});

void test('whether a build kills at any stacks: one that starts without stacks is not resolved for it, one that starts with some is', () => {
  const costOf = (input: Build): number => {
    const { snapshot, reads } = countedSnapshot();
    const resolved = resolveBuild(snapshot, input);
    const scaled = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 150);
    const before = reads();
    assert.equal(killsAtAnyStacks(snapshot, input, resolved, scaled), true);
    return reads() - before;
  };
  assert.ok(costOf(base) < costOf({ ...base, conditions: { onKill: 2 } }));
});

void test('two base elements combine as the table says, in either order', () => {
  for (const [combined, [one, other]] of Object.entries(ELEMENT_COMBINATIONS)) {
    assert.equal(combinationOf(one, other), combined);
    assert.equal(combinationOf(other, one), combined);
  }
  assert.throws(() => combinationOf('heat', 'heat'), /no combination/);
});

/** Every order of some of the base elements, the empty one included. */
const permutations = (left: readonly BaseElement[]): BaseElement[][] => [[], ...left.flatMap((first) => permutations(left.filter((element) => element !== first)).map((rest) => [first, ...rest]))];

/** What a hierarchy of elements pairs up into, by the wiki's rule. */
function pairsOf(hierarchy: BaseElement[]): string {
  const pairs: string[] = [];
  for (let i = 0; i < hierarchy.length; i += 2) {
    const pair = hierarchy.slice(i, i + 2);
    const [combined] = Object.entries(ELEMENT_COMBINATIONS).find(([, both]) => pair.length === 2 && pair.every((element) => both.includes(element))) ?? [pair[0]];
    pairs.push(combined);
  }
  return pairs.toSorted(byCodeUnit).join();
}

void test('the slot orders of a set are its own pairings, whatever sets and innate elements were asked for before', () => {
  const lists = permutations(BASE_ELEMENTS);
  const innates = BASE_ELEMENTS.map((_, i) => BASE_ELEMENTS.filter((_element, j) => j !== i)).concat([[], ['toxin'], ['heat']]);
  // Twice: the second time every answer is a kept one.
  for (const elements of [...lists, ...lists]) {
    for (const innate of innates) {
      const mods = named(['plain', ...elements]);
      const orders = elementalOrders(mods, (name) => (name === 'plain' ? null : name as BaseElement), innate);
      const pairings = orders.map((order) => {
        const chosen = order.map((mod) => mod.name).filter((name) => name !== 'plain') as BaseElement[];
        assert.deepEqual(chosen.toSorted(byCodeUnit), elements.toSorted(byCodeUnit));
        return pairsOf([...chosen, ...innate.filter((element) => !chosen.includes(element))]);
      });
      const possible = permutations(elements).filter((order) => order.length === elements.length).map((order) => pairsOf([...order, ...innate.filter((element) => !order.includes(element))]));
      assert.deepEqual(pairings.toSorted(byCodeUnit), elements.length < 2 ? [possible[0]] : [...new Set(possible)].toSorted(byCodeUnit));
      // The mods as given come first.
      assert.equal(pairings[0], pairsOf([...elements, ...innate.filter((element) => !elements.includes(element))]));
      // A caller's change to its orders does not reach the next one.
      if (elements.length > 1) orders[0].length = 0;
    }
  }
});

void test('what fits the weapon is worked out once for a build, not once for each of its mods', () => {
  const classReads = (mods: string[]): number => {
    let reads = 0;
    const { modClasses, ...rest } = plain.weapons['Soma Prime'];
    const weapon = Object.defineProperty({ ...rest }, 'modClasses', { enumerable: true, get: () => { reads++; return modClasses; } }) as WeaponData;
    resolveBuild({ ...plain, weapons: { ...plain.weapons, 'Soma Prime': weapon } }, { weapon: 'Soma Prime', mods: named(mods) });
    return reads;
  };
  assert.equal(classReads(['Serration', 'Split Chamber', 'Vital Sense', 'Point Strike']), classReads(['Serration']));
});
