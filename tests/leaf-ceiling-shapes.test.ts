/**
 * What a build can have beyond plain mods, each against the leaf ceiling (leaf-ceiling.ts): set bonuses, per-status bonuses,
 * debuffs, a locked fire rate, heads. And everything the ceiling must refuse. A rule of the mirror that goes missing fails here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { BruteForcePlan } from '../src/engine/bruteforce.ts';
import { resolveBuild, type BuildMod } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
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
  // The exact minimum has no answer while the fire rate moves: how close these ceilings are is tested below.
  'a fire rate that kills raise, at its cap': { weapon: 'Nikana Prime', request: { ...GRINEER, base: { stackMode: 'max' } }, always: ['Berserker Fury'], tight: 0 },
  'a fire rate that kills raise during the run': { weapon: 'Nikana Prime', request: GRINEER, always: ['Berserker Fury'], tight: 0 },
  'a fire rate that kills raise, at one stack': { weapon: 'Nikana Prime', request: { ...GRINEER, base: { conditions: { onKill: 1 } } }, always: ['Berserker Fury'], tight: 0 },
  'weak-point damage on a body hit': { weapon: 'Hek', request: GRINEER, always: ['Overkill', 'Primed Point Blank'] },
  'a multishot that is locked': { weapon: 'Vasto Prime', request: { ...GRINEER, base: { incarnon: ['form'], riven: { stats: ['crit-damage', 'damage'], malus: 'multishot' } } }, always: ['Pistol Acuity', 'Hornet Strike'] },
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
    ['Soma Prime', 'Serration', ['Comet Rounds', 'Internal Bleeding', 'Sensate Rounds', 'Spring-Loaded Chamber']],
    ['Tiberon Prime', 'Serration', ['Measured Burst']],
    ['Grakata', 'Serration', ['Brain Storm']],
    ['Viper', 'Hornet Strike', ['Skull Shots']],
    ['Arbucep', 'Rubedo-Lined Barrel', ['Deadly Efficiency']],
    ['Hek', 'Primed Point Blank', ['Repeater Clip', 'Kill Switch']],
    ['Lex Prime', 'Hornet Strike', ['Pressurized Magazine', 'Secondary Wind']],
    ['Nikana Prime', 'Primed Pressure Point', ['Necrophagic Vigor']],
  ] as const) {
    const plan = { ...soma, weapon };
    const ceiling = makeLeafCeiling(game, plan, scaledFor(plan));
    assert.ok(ceiling);
    assert.ok(ceiling([[{ name: known }]], null, 100), weapon);
    for (const name of mods) assert.equal(ceiling([[{ name: known }, { name }]], null, 100), null, name);
  }
});

void test('a fire rate that stacks move is followed only without a reload', () => {
  // Gorgon Frenzy is Berserker Fury on a gun: its pulls pass through reloads, which the proof does not cover.
  for (const [weapon, name, followed] of [['Nikana Prime', 'Berserker Fury', true], ['Gorgon', 'Gorgon Frenzy', false]] as const) {
    const plan = { ...soma, weapon };
    assert.equal(Boolean(makeLeafCeiling(game, plan, scaledFor(plan))?.([[{ name }]], null, 100)), followed, name);
  }
});

void test('the ceiling of a fire rate that stacks move is close below the run', () => {
  const plan = planOf('Nikana Prime', [], { ...GRINEER, base: { stackMode: 'max' } });
  const scaled = scaledFor(plan);
  const mods = ['Berserker Fury', 'Primed Pressure Point', 'Organ Shatter', 'True Steel'].map((name) => ({ name }));
  const input = { ...plan.base, weapon: plan.weapon, mods };
  const run = (hitEnemy(game, resolveBuild(game, input), scaled, { steadyStatus: true, kills: plan.kills, input }).timeToKill ?? 0) * plan.kills;
  const least = makeLeafCeiling(game, plan, scaled)?.([mods], null, 16384)?.[0] ?? 0;
  assert.ok(least > 0.5 * run && least < run, `at least ${String(least)} s, the run takes ${String(run)} s`);
});

void test('weak-point mods are followed on a body hit and refused on a head hit', () => {
  for (const [weapon, name] of [['Soma Prime', 'Primary Acuity'], ['Lex Prime', 'Crack Shot'], ['Hek', 'Overkill'], ['Vulkar', 'Target Acquired'], ['Torid', 'Focus Fire']] as const) {
    for (const headshot of [false, true]) {
      const plan = { ...soma, weapon, base: { headshot } };
      assert.equal(Boolean(makeLeafCeiling(game, plan, scaledFor(plan))?.([[{ name }]], null, 100)), !headshot, `${name}, headshot ${String(headshot)}`);
    }
  }
});

void test('under a multishot lock the ceiling neither gains nor loses by multishot', () => {
  const plan = { ...soma, weapon: 'Lex Prime' };
  const ceiling = makeLeafCeiling(game, plan, scaledFor(plan));
  const secondsOf = (names: string[]): number => ceiling?.([names.map((name) => ({ name }))], null, 16384)?.[0] ?? 0;
  assert.ok(secondsOf(['Pistol Acuity']) > 0);
  assert.equal(secondsOf(['Pistol Acuity', 'Barrel Diffusion']), secondsOf(['Pistol Acuity']));
  assert.ok(secondsOf(['Barrel Diffusion']) < secondsOf(['Pistol Acuity']));
});
