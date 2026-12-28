/**
 * What a build can have beyond plain mods, each against the leaf ceiling (leaf-ceiling.ts): set bonuses, per-status bonuses,
 * debuffs, a locked fire rate, heads. And everything the ceiling must refuse. A rule of the mirror that goes missing fails here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { modsForWeapon } from '../src/data.ts';
import type { BruteForcePlan, BruteForceRequest } from '../src/engine/bruteforce.ts';
import type { BuildMod } from '../src/engine/build.ts';
import { makeLeafCeiling, uncovered } from '../src/engine/leaf-ceiling.ts';
import { checkSet, game, planOf, scaledFor, type Checked } from './leaf-ceiling-check.ts';

/** A seeded generator of numbers in [0, 1) (mulberry32): the same builds on every run. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const GRINEER = { enemy: 'Bombard', level: 100 };
interface Shape { weapon: string; request?: Partial<BruteForceRequest>; /** Mods of every set. */ always: string[]; /** The Exilus mods to draw from. */ exilus?: string[] }

const SHAPES: Record<string, Shape> = {
  'a per-status bonus that multiplies the hit (Seer)': { weapon: 'Seer', request: { ...GRINEER, base: { stackMode: 'max' } }, always: ['Galvanized Shot'] },
  'a per-status bonus, and statuses others add': { weapon: 'Vaykor Hek', request: { ...GRINEER, base: { stackMode: 'max', extraStatusTypes: 4 } }, always: ['Galvanized Savvy'] },
  'a per-status bonus at a given number of statuses': { weapon: 'Kuva Hek', request: { ...GRINEER, base: { stackMode: 'max', conditions: { statusTypes: 10 } } }, always: ['Galvanized Savvy'] },
  'the Gladiator set with combo hits': { weapon: 'Orthos', request: { ...GRINEER, base: { comboHits: 104 } }, always: ['Gladiator Might', 'Gladiator Rush', 'Gladiator Vice'] },
  'the Vigilante set, with its Exilus mod': { weapon: 'Braton', request: GRINEER, always: ['Vigilante Armaments', 'Vigilante Fervor'], exilus: ['Vigilante Supplies'] },
  'the Sacrificial set, whose mods strengthen each other': { weapon: 'War Prime', request: GRINEER, always: ['Sacrificial Pressure', 'Sacrificial Steel'] },
  'a fire rate that is locked': { weapon: 'Latron Prime', request: GRINEER, always: ['Semi-Rifle Cannonade', 'Speed Trigger'] },
  'more stacks of Puncture': { weapon: 'Boltor Prime', request: GRINEER, always: ['Piercing Caliber', 'Point Strike'] },
  'crits on the weak point': { weapon: 'Daikyu Prime', request: { ...GRINEER, base: { headshot: true } }, always: ['Point Strike'] },
  'a bow, whose fire rate counts double': { weapon: 'Dread', request: GRINEER, always: ['Speed Trigger', 'Vital Sense'] },
  'the damage against its faction': { weapon: 'Soma Prime', request: GRINEER, always: ['Primed Bane of Grineer', 'Hunter Munitions'] },
  'debuffs the squad keeps up': { weapon: 'Soma Prime', request: { ...GRINEER, base: { debuffs: { viralStacks: 10, corrosiveStacks: 9, armorStrip: 0.4, armorStripFlat: 200 } } }, always: ['Vital Sense'] },
  'shields': { weapon: 'Hek', request: { enemy: 'Corpus Tech', level: 80 }, always: ['Primed Point Blank'] },
  'Overguard, on the Steel Path': { weapon: 'Hek', request: { ...GRINEER, eximus: true, steelPath: true }, always: ['Primed Point Blank'] },
  'a held weapon': { weapon: 'Amprex', request: GRINEER, always: ['Vile Acceleration'] },
  'an explosion next to the hit': { weapon: 'Ogris', request: { ...GRINEER, base: { aoeDistance: 2 } }, always: ['Serration'] },
};

/** Sets of 2 to 8 mods the ceiling follows: `always`, and others of the weapon, now and then below the top rank. */
function* drawn({ weapon, always, exilus = [] }: Shape, plan: BruteForcePlan, random: () => number): Generator<{ mods: BuildMod[]; exilus: BuildMod | null }> {
  const ceiling = makeLeafCeiling(game, plan, scaledFor(plan));
  assert.ok(ceiling);
  const pool = modsForWeapon(game, game.weapons[weapon]).filter((mod) => mod.effects.length && !always.includes(mod.name) && !exilus.includes(mod.name) && ceiling([[{ name: mod.name }]], null, 100));
  for (let i = 0; i < 40; i++) {
    const names = new Set(always);
    const size = Math.min(8, always.length + Math.floor(random() * 7));
    while (names.size < size) names.add(pool[Math.floor(random() * pool.length)].name);
    const mods = [...names].map((name) => (random() < 0.2 ? { name, rank: Math.floor(random() * (game.mods[name].maxRank + 1)) } : { name }));
    // Any place in the build: an elemental mod's decides what it pairs with.
    mods.sort(() => random() - 0.5);
    yield { mods, exilus: exilus.length ? { name: exilus[Math.floor(random() * exilus.length)] } : null };
  }
}

for (const [index, [label, shape]] of Object.entries(SHAPES).entries()) {
  void test(`no number of the ceiling is below the build's own: ${label}`, () => {
    const plan = planOf(shape.weapon, [], shape.request);
    const checked: Checked = { orders: 0, proven: 0, tight: 0, loose: true };
    for (const { mods, exilus } of drawn(shape, plan, seeded(index + 1))) {
      checkSet(plan, [], checked, { given: [mods, mods.toReversed()], exilus });
    }
    assert.ok(checked.proven > 40 && checked.tight > 0.2 * checked.proven, JSON.stringify(checked));
  });
}

void test('one ceiling asked about the same mod at two ranks, and with and without the rest of its set', () => {
  const plan = planOf('War Prime', [], GRINEER);
  const secondsIn = (names: BuildMod[], ceiling = makeLeafCeiling(game, plan, scaledFor(plan))): number => ceiling?.([names], null, 16384)?.[0] ?? 0;
  const sets: BuildMod[][] = [[{ name: 'Sacrificial Steel' }], [{ name: 'Sacrificial Steel', rank: 0 }], [{ name: 'Sacrificial Steel' }, { name: 'Sacrificial Pressure' }], [{ name: 'Sacrificial Pressure' }]];
  const alone = sets.map((set) => secondsIn(set));
  assert.equal(new Set(alone).size, 4);
  const shared = makeLeafCeiling(game, plan, scaledFor(plan));
  assert.ok(shared);
  assert.deepEqual([...sets, ...sets.toReversed()].map((set) => secondsIn(set, shared)), [...alone, ...alone.toReversed()]);
});

const soma = planOf('Soma Prime', [], GRINEER);
/** The snapshot with a Braton that has something no weapon the ceiling could otherwise cover has. */
const madeUp = { ...game, weapons: { ...game.weapons, 'Test Tau Rifle': { ...game.weapons.Braton, name: 'Test Tau Rifle', stats: { ...game.weapons.Braton.stats, tau: 10 } } } } as typeof game;

for (const [why, weapon, over] of [
  [null, 'Soma Prime', {}],
  [null, 'Soma Prime', { base: { headshot: true, debuffs: { viralStacks: 3 }, conditions: { statusTypes: 2 } } }],
  ['unknown weapon', 'No Such Weapon', {}],
  ['the base sets arcanes', 'Soma Prime', { base: { arcanes: ['Primary Merciless'] } }],
  ['the base sets buffs', 'Soma Prime', { base: { buffs: ['roar'] } }],
  ['a single kill', 'Soma Prime', { kills: 1 }],
  ['damage attenuation', 'Soma Prime', { attenuation: { cap: 1000, floor: 0.1 } }],
  ['an exalted weapon', 'Artemis Bow', {}],
  ['a weapon whose trait reads the modded stats', 'Gotva Prime', {}],
  ['a weapon whose trait reads the modded stats', 'Coda Motovore', {}],
  ['a weapon whose trait reads the modded stats', 'Venato Prime', {}],
  ['a battery weapon', 'Basmu', {}],
  ['an Incarnon form', 'Boar', { base: { mode: 'Incarnon Form' } }],
  ['a shell-by-shell reload', 'Corinth', {}],
  ['a conditional effect outside the mods', 'Acceltra', {}],
  ['a thrown attack', 'Cerata', { base: { mode: 'Throw' } }],
  ['Tau damage', 'Test Tau Rifle', {}],
  ["the weapon's own fireRateLock", 'Akaten', {}],
] as [string | null, string, Partial<BruteForcePlan>][]) {
  const label = why === null ? 'covered' : `not covered: ${why}`;
  void test(`${label} (${[weapon, ...Object.keys(over.base ?? {})].join(', ')})`, () => {
    assert.equal(uncovered(madeUp, { ...soma, weapon, ...over }, scaledFor(soma)), why);
  });
}

void test('a mod the ceiling does not follow leaves its set without an answer', () => {
  for (const [weapon, known, mods] of [
    ['Soma Prime', 'Serration', ['Comet Rounds', 'Internal Bleeding', 'Primary Acuity', 'Sensate Rounds', 'Spring-Loaded Chamber']],
    ['Tiberon Prime', 'Serration', ['Measured Burst']],
    ['Grakata', 'Serration', ['Brain Storm']],
    ['Viper', 'Hornet Strike', ['Skull Shots']],
    ['Arbucep', 'Rubedo-Lined Barrel', ['Deadly Efficiency']],
    ['Hek', 'Primed Point Blank', ['Repeater Clip', 'Kill Switch']],
    ['Lex Prime', 'Hornet Strike', ['Pressurized Magazine', 'Secondary Wind']],
    ['Nikana Prime', 'Primed Pressure Point', ['Berserker Fury', 'Necrophagic Vigor']],
  ] as const) {
    const plan = { ...soma, weapon };
    const ceiling = makeLeafCeiling(game, plan, scaledFor(plan));
    assert.ok(ceiling);
    assert.ok(ceiling([[{ name: known }]], null, 100), weapon);
    for (const name of mods) assert.equal(ceiling([[{ name: known }, { name }]], null, 100), null, name);
  }
});
