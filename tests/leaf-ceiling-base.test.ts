/**
 * What a search's base can hold besides the weapon (leaf-ceiling-base.ts): arcanes, buffs, shards, Incarnon perks and forms, each
 * against real runs, and what the ceiling has to refuse. Stacks that move in a run are followed at both ends.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { KeptBuilds, priceBlock, runShard, type BruteForcePlan } from '../src/engine/bruteforce.ts';
import type { Build } from '../src/engine/build.ts';
import { baseEnds } from '../src/engine/leaf-ceiling-base.ts';
import { makeLeafCeiling, uncovered } from '../src/engine/leaf-ceiling.ts';
import { checkShape, game, planOf, scaledFor, type Shape } from './leaf-ceiling-check.ts';

const shapeOf = (weapon: string, base: Partial<Build>, always: string[], rest: Partial<Shape> = {}): Shape => ({ weapon, request: { enemy: 'Bombard', level: 100, base }, always, ...rest });
const TECH = { enemy: 'Corpus Tech', level: 80 };
const violet = { color: 'violet', bonus: 'primaryElectricity', tauforged: true } as const;
const emerald = (bonus: string): NonNullable<Build['shards']>[number] => ({ color: 'emerald', bonus, tauforged: true });

const SHAPES: Record<string, Shape> = {
  'stacks a run earns, from none (Primary Merciless)': shapeOf('Soma Prime', { arcanes: ['Primary Merciless'] }, ['Vital Sense'], { tight: 0 }),
  'the same from the cap': shapeOf('Lex Prime', { arcanes: ['Secondary Merciless'], stackMode: 'max' }, ['Hornet Strike']),
  'an arcane below its top rank': shapeOf('Hek', { arcanes: [{ name: 'Primary Dexterity', rank: 2 }], stackMode: 'max' }, ['Primed Point Blank']),
  'stacks that build up in the fight (Primary Frostbite)': shapeOf('Soma Prime', { arcanes: ['Primary Frostbite'], stackMode: 'max' }, ['Primed Cryo Rounds'], { tight: 0 }),
  'buffs': shapeOf('Hek', { buffs: ['roar', 'vex-armor', 'nourish'] }, ['Primed Point Blank']),
  "a Violet shard's Electricity, which pairs as the weapon's own": shapeOf('Soma Prime', { shards: [violet, violet] }, ['Infected Clip']),
  'Emerald shards: Toxin ticks and the Corrosive cap': shapeOf('Hek', { shards: [emerald('toxinStatusDamage'), emerald('toxinStatusDamage'), emerald('corrosionStacks'), emerald('corrosionStacks')] }, ['Toxic Barrage']),
  'the same, Corrosive': shapeOf('Hek', { shards: [emerald('corrosionStacks'), emerald('corrosionStacks'), emerald('corrosionStacks')] }, ['Toxic Barrage', 'Charged Shell']),
  'flat base damage of Incarnon perks': shapeOf('Soma', { incarnon: ['Fortress Salvo', 'Zeroed In'] }, ['Vital Sense'], { tight: 0.05 }),
  'the same on shields that Toxin passes': shapeOf('Torid', { incarnon: ['Plentiful Mayhem', "Survivor's Edge"] }, ['Infected Clip'], { request: { ...TECH, base: { incarnon: ['Plentiful Mayhem', "Survivor's Edge"] } } }),
  'an Incarnon form': shapeOf('Boltor', { incarnon: ['Crimson Overture', 'Elemental Balance', 'form'] }, ['Point Strike']),
  'the charges of a form, which magazine mods leave alone': shapeOf('Torid', { incarnon: ['Plentiful Mayhem', 'Extended Volley', 'form'] }, ['Tainted Mag']),
  'a form on shields, with an arcane and shards': shapeOf('Latron', {}, ['Point Strike'], { tight: 0, request: { ...TECH, base: { incarnon: ['Riddled Target', 'Critical Parallel', 'form'], arcanes: ['Primary Merciless'], shards: [violet] } } }),
  'a form with fewer shots than one (its own trigger, not the held one of the weapon)': shapeOf('Gammacor', { incarnon: ['form'], riven: { stats: ['toxin', 'crit-damage'], malus: 'multishot', roll: 1.1 } }, ['Hornet Strike'], { tight: 0 }),
  'the charges of a form with a magazine malus': shapeOf('Miter', { incarnon: ['form'], riven: { stats: ['toxin', 'crit-damage'], malus: 'magazine', roll: 1.1 } }, ['Serration'], { tight: 0 }),
  'a final multiplier (Eclipse)': shapeOf('Hek', { buffs: ['eclipse'] }, ['Primed Point Blank']),
  'the same with Condition Overload, which it leaves alone': shapeOf('Nikana Prime', { buffs: ['eclipse'] }, ['Condition Overload', 'Pressure Point'], { tight: 0 }),
  'a final multiplier of an arcane (Melee Careen on a frozen enemy)': shapeOf('Nikana Prime', { arcanes: ['Melee Careen'], stackMode: 'max' }, ['Pressure Point'], { tight: 0 }),
  'an aura': shapeOf('Hek', { frameMods: ['Shotgun Amp'] }, ['Primed Point Blank']),
};

for (const [index, [label, shape]] of Object.entries(SHAPES).entries()) {
  void test(`no number of the ceiling is below the build's own: ${label}`, () => {
    checkShape(shape, index + 101);
  });
}

const soma = planOf('Soma Prime', [], { enemy: 'Bombard', level: 100 });

void test('both ends of the base: earned stacks at none and at their cap, pinned ones where they are', () => {
  const damage = (base: Partial<Build>): number[] => {
    const { ends, why } = baseEnds(game, { weapon: 'Soma Prime', mods: [], ...base });
    assert.ok(ends, String(why));
    return [ends.least, ends.most].map((end) => end.bonusTotals.baseDamage || 0);
  };
  const [none, cap] = damage({ arcanes: ['Primary Merciless'] });
  assert.equal(none, 0);
  assert.ok(cap > 3, String(cap));
  assert.deepEqual(damage({ arcanes: ['Primary Merciless'], stackMode: 'max' }), [none, cap]);
  assert.deepEqual(damage({ arcanes: ['Primary Merciless'], stackMode: 'none' }), [0, 0]);
  const [low, high] = damage({ arcanes: ['Primary Merciless'], sourceStacks: { 'Primary Merciless': 5 } });
  assert.ok(low === high && low > 0 && low < cap, `${String(low)} to ${String(high)}`);
});

for (const [why, weapon, base] of [
  ['Primary Compression, which reads the modded blast radius', 'Soma Prime', { arcanes: ['Primary Compression'] }],
  ['procs from an arcane', 'Soma Prime', { arcanes: ['Primary Debilitate'] }],
  ['a timed, ammo or reload buff', 'Soma Prime', { arcanes: ['Primary Plated Round'], stackMode: 'max' }],
  ['stacks that move reloadSpeed', 'Hek', { arcanes: ['Shotgun Vendetta'], stackMode: 'max' }],
  ["the weapon's own enervateResets", 'Lex Prime', { arcanes: ['Secondary Enervate'] }],
  ['an arcane that converts damage', 'Mote Amp', { arcanes: ['Virtuos Forge'] }],
  ['a damage rule that is not followed', 'Lex Prime', { arcanes: ['Cascadia Empowered'] }],
  ['an element bonus outside the mods', 'Soma Prime', { buffs: ['shock-trooper'] }],
  ['an Incarnon perk that reads the crit chance', 'Braton', { incarnon: ['Prelude of Might'] }],
  ['a per-status effect outside the mods', 'Soma', { incarnon: ['Fatal Affliction'] }],
  ['stacks of Dual Viciss', 'Dual Viciss', { stackMode: 'max' }],
  ['a spectral Incarnon form', 'Ceramic Dagger', { incarnon: ['form'] }],
  ['a per-status effect outside the mods', 'Dual Toxocyst', { incarnon: [game.incarnons['Dual Toxocyst'][0].name, 'form'] }],
] as [string, string, Partial<Build>][]) {
  void test(`not covered: ${why}`, () => {
    const plan: BruteForcePlan = { ...soma, weapon, base };
    assert.equal(uncovered(game, plan, scaledFor(soma)), why);
    assert.equal(makeLeafCeiling(game, plan, scaledFor(soma)), null);
  });
}

void test('stacks the player pinned do not move, whatever their source', () => {
  const plan: BruteForcePlan = { ...soma, weapon: 'Dual Viciss', base: { stackMode: 'max', sourceStacks: { 'Dual Viciss': 1 } } };
  assert.equal(uncovered(game, plan, scaledFor(soma)), null);
});

void test('the ceiling still gives an order up where the exact minimum says nothing, as for a build priced twice', () => {
  const priced: string[] = [];
  const least: Record<string, number> = { fast: 1, slow: 100 };
  const { unpriced } = priceBlock({
    ordersOf: ([set]) => [[{ name: ['slow', 'fast'][set] }]],
    scoreOf: ([{ name }]) => { priced.push(name); return 1 / (2 * least[name]); },
    exilus: null, keepAbove: -Infinity, kept: new KeptBuilds({ limit: 1, shard: 0 }),
    bound: { fewestSeconds: () => 0, secondsAllowed: (floor) => (floor > 0 ? 1 / floor : Infinity), ceiling: (orders) => orders.map(([{ name }]) => least[name]) },
  }, [[0], [1]], () => undefined);
  assert.deepEqual(priced, ['fast']);
  assert.equal(unpriced, 1);
});

void test('a walk with an arcane that is priced twice keeps the builds it keeps without the ceiling', () => {
  const mods = ['Serration', 'Split Chamber', 'Primed Cryo Rounds', 'Infected Clip', 'Vital Sense', 'Point Strike', 'Hellfire', 'Stormbringer', 'Malignant Force', 'Speed Trigger', 'Rime Rounds'];
  for (const arcane of ['Primary Frostbite', 'Primary Merciless']) {
    const plan = planOf('Soma Prime', mods, { enemy: 'Bombard', level: 100, base: { arcanes: [arcane], stackMode: 'max' } });
    const options = { limit: 5 };
    const kept = runShard(game, plan, options);
    const all = runShard(game, plan, { ...options, prune: false });
    assert.deepEqual(kept.top, all.top, arcane);
    assert.equal(kept.evaluated, all.evaluated);
  }
});
