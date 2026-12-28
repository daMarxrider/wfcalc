/**
 * What a build can have beyond plain mods, each against the leaf ceiling (leaf-ceiling.ts): set bonuses, per-status bonuses,
 * debuffs, a locked fire rate, heads. And everything the ceiling must refuse. A rule of the mirror that goes missing fails here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { BruteForcePlan } from '../src/engine/bruteforce.ts';
import type { BuildMod } from '../src/engine/build.ts';
import { makeLeafCeiling, uncovered } from '../src/engine/leaf-ceiling.ts';
import { checkShape, game, planOf, scaledFor, type Shape } from './leaf-ceiling-check.ts';

const GRINEER = { enemy: 'Bombard', level: 100 };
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

for (const [index, [label, shape]] of Object.entries(SHAPES).entries()) {
  void test(`no number of the ceiling is below the build's own: ${label}`, () => {
    checkShape(shape, index + 1);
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
  ['the base sets zoom', 'Soma Prime', { base: { zoom: 2 } }],
  ['a single kill', 'Soma Prime', { kills: 1 }],
  ['damage attenuation', 'Soma Prime', { attenuation: { cap: 1000, floor: 0.1 } }],
  ['an exalted weapon', 'Artemis Bow', {}],
  ['a weapon whose trait reads the modded stats', 'Gotva Prime', {}],
  ['a weapon whose trait reads the modded stats', 'Coda Motovore', {}],
  ['a weapon whose trait reads the modded stats', 'Venato Prime', {}],
  ['a battery weapon', 'Basmu', {}],
  ['a shell-by-shell reload', 'Corinth', {}],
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
