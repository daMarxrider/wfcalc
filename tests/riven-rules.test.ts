/**
 * Which stats a riven can roll (#351, docs/formulas.md section 9): what is never negative, and the
 * physical damage types a weapon has too little of. Only the picker and the search follow the rules;
 * a riven the player types in keeps its stats.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { enumerateRivens, rivenGpuModel, rivenPicker, type RolledRiven } from '../src/engine/riven-picker.ts';
import { bruteForce } from '../src/engine/bruteforce.ts';
import type { RivenSearchResult } from '../src/engine/riven-search.ts';
import { rivenEffects } from '../src/engine/riven.ts';
import type { WeaponData } from '../src/types.ts';
import { snapshot, weapon } from './builders.ts';

const real = loadSnapshot();
const PHYSICAL = ['impact', 'puncture', 'slash'];

const positivesOf = (rivens: RolledRiven[]): Set<string> => new Set(rivens.flatMap((riven) => riven.stats));
const negativesOf = (rivens: RolledRiven[]): Set<string> => new Set(rivens.flatMap((riven) => riven.malus ?? []));

/** The physical stats among a weapon's rivens; a type must be there both as a positive and as the negative, or as neither. */
function physicalOf(weapons: WeaponData[], name = weapons[0].name): string[] {
  const snap = snapshot(weapons, []);
  snap.rivenStats.rifle = { Damage: 1.65, Multishot: 0.9, 'Impact Damage': 1.8, 'Puncture Damage': 1.8, 'Slash Damage': 1.8 };
  const rivens = enumerateRivens(snap, name);
  const positives = PHYSICAL.filter((type) => positivesOf(rivens).has(type));
  assert.deepEqual(PHYSICAL.filter((type) => negativesOf(rivens).has(type)), positives);
  return positives;
}

void test('riven rules: Melee Damage is never the negative stat, a gun\'s Damage can be', () => {
  const melee = enumerateRivens(real, 'Nikana Prime');
  assert.ok(positivesOf(melee).has('damage'));
  assert.ok(!negativesOf(melee).has('damage'));
  assert.ok(negativesOf(enumerateRivens(real, 'Soma Prime')).has('damage'));
});

void test('riven rules: Orokin, Scaldra and Techrot damage are spliced: never negative, never beside another spliced stat', () => {
  const rivens = enumerateRivens(real, 'Soma Prime');
  for (const id of ['faction-orokin', 'faction-scaldra', 'faction-techrot']) {
    assert.ok(positivesOf(rivens).has(id), id);
    assert.ok(!negativesOf(rivens).has(id), id);
    assert.ok(!rivens.some((riven) => riven.stats.includes(id) && riven.stats.includes('viral')), id);
  }
  assert.ok(negativesOf(rivens).has('faction-grineer'));
  assert.ok(rivens.some((riven) => riven.stats.includes('faction-grineer') && riven.stats.includes('viral')));
});

void test('riven rules: a physical type rolls from 25% of the damage up', () => {
  assert.deepEqual(physicalOf([weapon({ impact: 24.9, puncture: 75.1 })]), ['puncture']);
  assert.deepEqual(physicalOf([weapon({ impact: 25, puncture: 75 })]), ['impact', 'puncture']);
  assert.deepEqual(physicalOf([weapon({ impact: 25.1, puncture: 74.9 })]), ['impact', 'puncture']);
  // The share is of all damage, elements too.
  assert.deepEqual(physicalOf([weapon({ impact: 24, slash: 26, heat: 50 })]), ['slash']);
  assert.deepEqual(physicalOf([weapon({ heat: 100 })]), []);
});

void test('riven rules: one attack or one variant with enough of a type is enough', () => {
  const plain = weapon({ impact: 100 });
  const slashing = weapon({ slash: 100 });
  assert.deepEqual(physicalOf([plain]), ['impact']);
  assert.deepEqual(physicalOf([{ ...plain, modes: [{ name: 'Alt-Fire', stats: slashing.stats, trigger: null }] }]), ['impact', 'slash']);
  assert.deepEqual(physicalOf([{ ...plain, incarnonForm: slashing.stats }]), ['impact', 'slash']);
  const named = (name: string, from: WeaponData): WeaponData => ({ ...from, id: name, name });
  assert.deepEqual(physicalOf([named('Sobek', plain), named('Kuva Sobek', slashing)]), ['impact', 'slash']);
  assert.deepEqual(physicalOf([named('Sobek', plain), named('Mk1-Sobek', slashing)]), ['impact', 'slash']);
  assert.deepEqual(physicalOf([named('Sobek', plain), named('Dual Sobek', slashing)]), ['impact']);
});

void test('riven rules: real weapons, with the wiki\'s own example (no Slash on the Simulor)', () => {
  const physical = (name: string): string[] => PHYSICAL.filter((type) => positivesOf(enumerateRivens(real, name)).has(type));
  assert.deepEqual(physical('Simulor'), []);
  assert.deepEqual(physical('Hek'), ['puncture']); // 15 / 65 / 20%
  assert.deepEqual(physical('Soma Prime'), ['puncture', 'slash']); // 10 / 40 / 50%
  assert.deepEqual(physical('Lex Prime'), ['impact', 'puncture']); // 10 / 80 / 10%, the Incarnon form 33% impact
  assert.deepEqual(physical('Tiberon'), ['impact', 'puncture', 'slash']); // 25 / 50 / 25%
});

void test('riven rules: the GPU model scores exactly the rivens the CPU enumerates', () => {
  const model = rivenGpuModel(real, { weapon: 'Hek', enemy: 'Bombard', level: 100, mods: [{ name: 'Primed Point Blank' }], kills: 10 });
  assert.deepEqual(model.rivenSpecs.map(({ stats, malus }) => ({ stats, malus })), enumerateRivens(real, 'Hek').map(({ stats, malus }) => ({ stats, malus })));
});

void test('riven rules: a riven the player types in keeps a stat the rules leave out', () => {
  const effectsOf = (name: string, riven: { stats: string[]; malus?: string; values: Record<string, number> }) => rivenEffects(real, real.weapons[name], riven);
  const slash = effectsOf('Hek', { stats: ['multishot', 'slash'], malus: 'impact', values: { multishot: 140, slash: 280, impact: 100 } });
  assert.deepEqual(slash.warnings, []);
  assert.deepEqual(slash.effects.map((effect) => [effect.element, effect.value]), [[undefined, 1.4], ['slash', 2.8], ['impact', -1]]);
  const melee = effectsOf('Nikana Prime', { stats: ['crit-damage', 'fire-rate'], malus: 'damage', values: { 'crit-damage': 100, 'fire-rate': 50, damage: 80 } });
  assert.deepEqual(melee.warnings, []);
  assert.ok(melee.effects.some((effect) => effect.target === 'baseDamage' && Math.abs(effect.value + 0.8) < 1e-9));
  const orokin = effectsOf('Hek', { stats: ['multishot', 'heat'], malus: 'faction-orokin', values: { multishot: 140, heat: 100, 'faction-orokin': 0.7 } });
  assert.deepEqual(orokin.warnings, []);
  assert.ok(orokin.effects.some((effect) => effect.faction === 'orokin' && Math.abs(effect.value + 0.3) < 1e-9));
});

void test('riven rules: the picker and the search say which physical stats they left out', async () => {
  const only = { rivenExclude: ['damage', 'crit-chance', 'crit-damage', 'status-chance', 'status-duration', 'fire-rate', 'reload', 'magazine', 'heat', 'cold', 'electricity'] };
  const left = 'Rivens with impact, slash damage left out: under 25%';
  const picked = await rivenPicker(real, { weapon: 'Hek', enemy: 'Bombard', level: 100, mods: [{ name: 'Primed Point Blank' }], kills: 1, workers: 1, stats: ['multishot', 'toxin'], ...only });
  assert.ok(picked.assumptions.some((line) => line.startsWith(left)));
  const searched = await bruteForce(real, { weapon: 'Hek', enemy: 'Bombard', level: 100, kills: 1, pool: 2, limit: 1, simulate: false, workers: 1, riven: 'search', rivenRuns: 1, ...only }) as RivenSearchResult;
  assert.ok(searched.assumptions.some((line) => line.startsWith(left)));
});
