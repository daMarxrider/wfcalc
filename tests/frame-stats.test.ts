/**
 * Warframe movement stats (#268, part G of #261): sprint speed, Ability Range / Duration /
 * Efficiency and Energy Max, from the real snapshot's frames and mods, with the wiki's own numbers
 * (Sprint Speed, Energy Capacity) as the expected values. Plus the parser targets that feed them, the
 * guarantee that weapon damage ignores them, and the snapshot patch tool.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { ENERGY_AT_RANK_30 } from '../src/engine/frame-energy.ts';
import { frameStatsLine, frameStatsOf, isMovementEffect } from '../src/engine/frame-stats.ts';
import { isOutOfScope, parseModEffects } from '../src/mods/parse.ts';
import { missingMovementEffects } from '../tools/reparse-movement-mods.ts';
import { handleApi } from '../src/api.ts';
import { lookup } from '../src/lookup.ts';
import { close, defined, mod, snapshot as fakeSnapshot, weapon } from './builders.ts';

const snap = loadSnapshot();
const statsOf = (build: Partial<Build>) => defined(frameStatsOf(snap, { mods: [], ...build }), 'frame stats');

// ------------------------------------------------------------------ sprint speed (wiki, Sprint Speed)

void test('sprint speed: the wiki numbers, 1.0 -> 7.5 m/s, 1.4 -> 10.5, 1.4 with Rush -> 13.65', () => {
  close(statsOf({ frame: 'Excalibur' }).metersPerSecond, 7.5);
  close(statsOf({ frame: 'Gauss' }).metersPerSecond, 10.5);
  close(statsOf({ frame: 'Gauss', frameMods: ['Rush'] }).metersPerSecond, 13.65);
  assert.equal(statsOf({ frame: 'Gauss' }).sprintSpeed, 1.4);
});

void test('sprint speed: Rush and Armored Agility add (x1.45), they do not multiply (x1.495)', () => {
  const both = statsOf({ frame: 'Excalibur', frameMods: ['Rush', 'Armored Agility'] }).metersPerSecond;
  close(both, 7.5 * 1.45);
  assert.notEqual(Math.round(both * 1e6), Math.round(7.5 * 1.3 * 1.15 * 1e6));
});

void test('sprint speed: Amalgam Serration on the weapon adds 0.25, next to the frame mods', () => {
  close(statsOf({ frame: 'Excalibur', mods: ['Amalgam Serration'] }).metersPerSecond, 7.5 * 1.25);
  close(statsOf({ frame: 'Excalibur', mods: ['Amalgam Serration'], frameMods: ['Rush'] }).metersPerSecond, 7.5 * 1.55);
});

void test('sprint speed: a mod at rank 0 adds its rank 0 value (Rush +5%, Amalgam Serration +2.5%)', () => {
  close(statsOf({ frame: 'Excalibur', frameMods: [{ name: 'Rush', rank: 0 }] }).metersPerSecond, 7.5 * 1.05);
  close(statsOf({ frame: 'Excalibur', mods: [{ name: 'Amalgam Serration', rank: 0 }] }).metersPerSecond, 7.5 * (1 + 0.25 / 11));
});

void test('sprint speed: the Sprint Boost aura counts (it is a frame mod with the line)', () => {
  close(statsOf({ frame: 'Excalibur', frameMods: ['Sprint Boost'] }).metersPerSecond, 7.5 * 1.15);
});

void test('acceleration: 12 m/s^2, Gauss and Gauss Prime 20 (wiki, Movement Speed)', () => {
  assert.equal(statsOf({ frame: 'Excalibur' }).acceleration, 12);
  assert.equal(statsOf({ frame: 'Gauss' }).acceleration, 20);
  assert.equal(statsOf({ frame: 'Gauss Prime' }).acceleration, 20);
});

/** A snapshot with one made-up Warframe mod whose Sprint Speed is "On Kill", +10% per stack, up to 3 stacks. */
const drift = mod('Test Drift', 5, ['On Kill:', '+10% Sprint Speed. Stacks up to 3x'], { category: 'Warframe', classes: ['Warframe'] });
const withDrift = { ...snap, mods: { ...snap.mods, 'Test Drift': drift } };
const driftSpeed = (extra: Partial<Build>) => defined(resolveBuild(withDrift, { weapon: 'Braton', mods: [], frame: 'Excalibur', frameMods: ['Test Drift'], ...extra }).frameStats, 'frameStats').metersPerSecond;

void test('a conditional Sprint Speed line follows the stack mode, the counted stacks and the stack cap', () => {
  assert.equal(drift.effects[0].maxStacks, 3);
  close(statsOf({ frame: 'Excalibur' }).metersPerSecond, 7.5);
  close(driftSpeed({}), 7.5);
  close(driftSpeed({ conditions: { onKill: 2 } }), 7.5 * 1.2);
  close(driftSpeed({ conditions: { onKill: 9 } }), 7.5 * 1.3);
  close(driftSpeed({ stackMode: 'max' }), 7.5 * 1.3);
  close(driftSpeed({ stackMode: 'none', conditions: { onKill: 2 } }), 7.5);
});

void test('frameStatsOf by itself counts a conditional line as off, and caps what the stack rule hands it', () => {
  const build = { frame: 'Excalibur', frameMods: ['Test Drift'], mods: [] };
  close(defined(frameStatsOf(withDrift, build)).metersPerSecond, 7.5);
  close(defined(frameStatsOf(withDrift, build, () => 2)).metersPerSecond, 7.5 * 1.2);
  close(defined(frameStatsOf(withDrift, build, () => 9)).metersPerSecond, 7.5 * 1.3);
});

void test('a stack count set for one source (sourceStacks) reaches the frame stats', () => {
  close(driftSpeed({ sourceStacks: { 'Test Drift': 1 } }), 7.5 * 1.1);
  close(driftSpeed({ conditions: { onKill: 3 }, sourceStacks: { 'Test Drift': 0 } }), 7.5);
});

void test('PvP-only (Conclave) mods do not move a PvE frame: Hastened Steps and Sword Alone count for nothing', () => {
  assert.equal(defined(snap.mods['Hastened Steps']).conclave, true);
  assert.equal(defined(snap.mods['Sword Alone']).conclave, true);
  close(statsOf({ frame: 'Excalibur', frameMods: ['Hastened Steps'] }).metersPerSecond, 7.5);
  close(statsOf({ frame: 'Excalibur', mods: ['Sword Alone'] }).metersPerSecond, 7.5);
});

void test('Archwing and Necramech mods do not count on a Warframe (Auxiliary Power, Necramech Flow)', () => {
  assert.equal(statsOf({ frame: 'Excalibur', frameMods: ['Auxiliary Power', 'Necramech Flow'] }).energyMax, 150);
  assert.equal(statsOf({ frame: 'Excalibur', frameMods: ['Flow', 'Auxiliary Power'] }).energyMax, 300);
});

void test("only Sprint Speed comes from the weapon's mods: a weapon mod's Energy Max or Ability Range is ignored", () => {
  const odd = mod('Odd Rifle Mod', 5, ['+100% Energy Max', '+50% Ability Range', '+20% Sprint Speed']);
  const oddSnap = { ...snap, mods: { ...snap.mods, 'Odd Rifle Mod': odd } };
  const stats = defined(frameStatsOf(oddSnap, { frame: 'Excalibur', mods: ['Odd Rifle Mod'] }));
  assert.equal(stats.energyMax, 150);
  assert.equal(stats.abilityRange, 1);
  close(stats.metersPerSecond, 7.5 * 1.2);
});

// ------------------------------------------------------------------ ability stats

void test('ability stats: Stretch 1.45, Overextended 1.9, Fleeting Expertise efficiency 1.6 and duration 0.4, none 1', () => {
  const stretch = statsOf({ frame: 'Excalibur', frameMods: ['Stretch'] });
  assert.equal(stretch.abilityRange, 1.45);
  assert.equal(stretch.abilityDuration, 1);
  assert.equal(statsOf({ frame: 'Excalibur', frameMods: ['Overextended'] }).abilityRange, 1.9);
  const fleeting = statsOf({ frame: 'Excalibur', frameMods: ['Fleeting Expertise'] });
  close(fleeting.abilityEfficiency, 1.6);
  close(fleeting.abilityDuration, 0.4);
  const none = statsOf({ frame: 'Excalibur' });
  assert.deepEqual([none.abilityRange, none.abilityDuration, none.abilityEfficiency], [1, 1, 1]);
});

void test('ability stats come from their own targets, not from Ability Strength', () => {
  // Overextended is +90% range and -60% strength; Transient Fortitude is +55% strength and -27.5% duration.
  const over = statsOf({ frame: 'Excalibur', frameMods: ['Overextended'] });
  assert.equal(over.abilityDuration, 1);
  assert.equal(over.abilityEfficiency, 1);
  close(statsOf({ frame: 'Excalibur', frameMods: ['Transient Fortitude'] }).abilityDuration, 1 - 0.275);
  assert.equal(statsOf({ frame: 'Excalibur', frameMods: ['Intensify'] }).abilityRange, 1);
});

void test('ability stats add up across mods and scale with rank', () => {
  close(statsOf({ frame: 'Excalibur', frameMods: ['Stretch', 'Augur Reach'] }).abilityRange, 1 + 0.45 + 0.3);
  close(statsOf({ frame: 'Excalibur', frameMods: [{ name: 'Stretch', rank: 0 }] }).abilityRange, 1 + 0.45 / 6);
});

// ------------------------------------------------------------------ energy max (wiki, Energy Capacity)

void test('energy max: Primed Flow on Excalibur is the rank 30 value 150 x 2.85, not the rank 0 value 100', () => {
  close(statsOf({ frame: 'Excalibur', frameMods: ['Primed Flow'] }).energyMax, 150 * 2.85);
  close(statsOf({ frame: 'Excalibur', frameMods: ['Flow'] }).energyMax, 300);
  close(statsOf({ frame: 'Excalibur' }).energyMax, 150);
});

void test("energy max: the wiki's worked example, Volt Prime 300 x (1 + 1.85) = 855", () => {
  close(statsOf({ frame: 'Volt Prime', frameMods: ['Primed Flow'] }).energyMax, 855);
});

void test('energy max: the rank 30 gain differs by frame (+50 Excalibur, +100 Baruuk, +70 Dante), so it is looked up', () => {
  assert.equal(statsOf({ frame: 'Excalibur' }).energyMax, 150);
  assert.equal(statsOf({ frame: 'Baruuk' }).energyMax, 300);
  assert.equal(statsOf({ frame: 'Dante' }).energyMax, 270);
});

void test('energy max: a mod at rank 0 adds its rank 0 share (Primed Flow rank 0 is +17%)', () => {
  close(statsOf({ frame: 'Excalibur', frameMods: [{ name: 'Primed Flow', rank: 0 }] }).energyMax, 150 * (1 + 1.85 / 11));
});

void test('energy max: a frame the wiki table lacks falls back to its rank 0 value, with a warning', () => {
  const stats = statsOf({ frame: 'Bonewidow' });
  assert.equal(stats.energyMax, defined(snap.warframes.Bonewidow).energy);
  assert.match(stats.warnings.join(' '), /Bonewidow.*rank 0/);
  assert.deepEqual(statsOf({ frame: 'Excalibur' }).warnings, []);
});

void test('the rank 30 table agrees with the snapshot: never below the rank 0 value, and only 4 snapshot frames are missing', () => {
  for (const [name, rank30] of Object.entries(ENERGY_AT_RANK_30)) {
    const frame = lookup(snap.warframes, name);
    if (frame) assert.ok(rank30 >= frame.energy, `${name}: rank 30 ${String(rank30)} is below rank 0 ${String(frame.energy)}`);
  }
  const missing = Object.keys(snap.warframes).filter((name) => !(name in ENERGY_AT_RANK_30)).sort((a, b) => a.localeCompare(b));
  assert.deepEqual(missing, ['Bonewidow', 'Brysko', 'Helminth', 'Voidrig']);
});

// ------------------------------------------------------------------ no frame, unknown frame, arcanes

void test('an unknown frame name gives no stats and a warning; an empty one gives neither', () => {
  const warned = resolveBuild(snap, { weapon: 'Braton', mods: ['Serration'], frame: 'Not A Frame' });
  assert.equal(warned.frameStats, null);
  assert.ok(warned.warnings.includes('frame stats: unknown frame "Not A Frame"'));
  assert.equal(resolveBuild(snap, { weapon: 'Braton', mods: ['Serration'], frame: ' ' }).warnings.some((w) => w.startsWith('frame stats')), false);
});

void test('no frame (or an empty one from the UI) gives no stats; resolveBuild carries them when a frame is named', () => {
  assert.equal(frameStatsOf(snap, { mods: [] }), null);
  assert.equal(frameStatsOf(snap, { mods: [], frame: '  ' }), null);
  assert.equal(frameStatsOf(snap, { mods: [], frame: 'Not A Frame' }), null);
  assert.equal(resolveBuild(snap, { weapon: 'Braton', mods: ['Serration'] }).frameStats, null);
  const resolved = resolveBuild(snap, { weapon: 'Braton', mods: ['Serration'], frame: 'Gauss', frameMods: ['Rush'] });
  close(defined(resolved.frameStats).metersPerSecond, 13.65);
});

void test('a Warframe arcane that states Sprint Speed counts, a weapon arcane does not', () => {
  const arcane = (slot: 'warframe' | 'primary') => ({
    id: 'Test Arcane', name: 'Test Arcane', category: 'Arcane', rarity: null, maxRank: 5, description: '', levels: [], slot,
    effects: [{ target: 'sprintSpeed', op: 'add' as const, value: 0.2, raw: '+20% Sprint Speed' }],
  });
  const withArcane = (slot: 'warframe' | 'primary') => ({ ...snap, arcanes: { ...snap.arcanes, 'Test Arcane': arcane(slot) } });
  const build = { mods: [], frame: 'Excalibur', warframeArcanes: ['Test Arcane'] };
  close(defined(frameStatsOf(withArcane('warframe'), build)).metersPerSecond, 7.5 * 1.2);
  close(defined(frameStatsOf(withArcane('primary'), build)).metersPerSecond, 7.5);
});

void test('the report line rounds the stored 0.94999999 Rhino stat for display', () => {
  assert.equal(frameStatsLine(statsOf({ frame: 'Rhino' })), 'Rhino: sprint 9.26 m/s (stat 0.95), range x1, duration x1, efficiency x1, energy 150'.replace('9.26', '7.12'));
});

void test('the report line names the frame, sprint speed, the three ability multipliers and energy', () => {
  const stats = statsOf({ frame: 'Gauss', frameMods: ['Rush', 'Stretch', 'Primed Flow'] });
  assert.equal(frameStatsLine(stats), 'Gauss: sprint 13.65 m/s (stat 1.4), range x1.45, duration x1, efficiency x1, energy 641.25');
});

// ------------------------------------------------------------------ the parser

void test('parser: Rush is sprintSpeed 0.3 and no longer out of scope; Flow is energyMax 1.0', () => {
  const rush = parseModEffects([['+30% Sprint Speed']]);
  assert.deepEqual(rush.effects.map(({ target, op, value }) => ({ target, op, value })), [{ target: 'sprintSpeed', op: 'add', value: 0.3 }]);
  assert.deepEqual(rush.outOfScope, []);
  const flow = parseModEffects([['+100% Energy Max']]);
  assert.deepEqual(flow.effects.map(({ target, value }) => ({ target, value })), [{ target: 'energyMax', value: 1 }]);
  assert.deepEqual(flow.unmatched, []);
  assert.ok(isOutOfScope('+10% Mobility'), 'unrelated movement lines stay out of scope');
});

void test('parser: a timed or triggered Sprint Speed line is no standing bonus (Runtime, Hysterical Assault)', () => {
  for (const line of ['+75% Sprint Speed for 15s after Hacking', '+50% Sprint Speed for 5s.', '+30% Sprint Speed after Hacking']) {
    const parsed = parseModEffects([[line]]);
    assert.deepEqual(parsed.effects, [], line);
    assert.deepEqual(parsed.outOfScope, [line]);
  }
});

void test('parser: the aura wording "Squad receives +15% Sprint Speed" and the fractional +27.5% still hit the right target', () => {
  assert.equal(parseModEffects([['Squad receives +15% Sprint Speed']]).effects[0].target, 'sprintSpeed');
  assert.deepEqual(parseModEffects([['+27.5% Flight Speed']]).effects, [], 'Archwing flight speed is not a sprint speed');
});

void test('the shipped snapshot has the movement effects on the five sprint mods and the Flow family', () => {
  const effect = (name: string, target: string) => defined(snap.mods[name], name).effects.find((e) => e.target === target)?.value;
  assert.equal(effect('Rush', 'sprintSpeed'), 0.3);
  assert.equal(effect('Armored Agility', 'sprintSpeed'), 0.15);
  assert.equal(effect('Speed Drift', 'sprintSpeed'), 0.12);
  assert.equal(effect('Sprint Boost', 'sprintSpeed'), 0.15);
  assert.equal(effect('Amalgam Serration', 'sprintSpeed'), 0.25);
  assert.equal(effect('Amalgam Serration', 'baseDamage'), 1.55);
  assert.equal(effect('Flow', 'energyMax'), 1);
  assert.equal(effect('Primed Flow', 'energyMax'), 1.85);
  assert.deepEqual(defined(snap.mods.Rush).outOfScopeLines, []);
  assert.equal(defined(snap.mods.Flow).partial, false);
});

// ------------------------------------------------------------------ weapon damage ignores them

const SERRATION = ['+155% Damage'];
const withSprint = mod('Sprint Serration', 10, [...SERRATION, '+25% Sprint Speed']);
const plain = mod('Plain Serration', 10, SERRATION);
const aura = mod('Sprint Aura', 5, ['Squad receives +15% Sprint Speed'], { category: 'Aura', classes: ['Aura'] });
const snapOf = (...mods: ReturnType<typeof mod>[]) => fakeSnapshot([weapon({ impact: 100 })], mods);
/** The resolved build without the fields that name the mod (they differ by design). */
const damageOf = (mods: ReturnType<typeof mod>[], name: string, extra: Partial<Build> = {}) => {
  const resolved = resolveBuild(snapOf(...mods), { weapon: 'Test Weapon', mods: [name], quantize: false, ...extra });
  return Object.fromEntries(Object.entries(resolved).filter(([key]) => key !== 'frameStats' && key !== 'from')) as Omit<typeof resolved, 'frameStats' | 'from'>;
};

void test('a weapon mod with a Sprint Speed line parses it, and the weapon maths does not see it', () => {
  assert.deepEqual(withSprint.effects.map((effect) => effect.target), ['baseDamage', 'sprintSpeed']);
  const a = damageOf([withSprint], 'Sprint Serration');
  const b = damageOf([plain], 'Plain Serration');
  assert.deepEqual(a, b);
  assert.equal('sprintSpeed' in a.bonusTotals, false);
  assert.ok(a.shotDamage > 0);
});

void test('a Sprint Speed aura and an Energy Max frame mod change nothing on the weapon', () => {
  const flow = mod('Test Flow', 5, ['+100% Energy Max'], { category: 'Warframe', classes: ['Warframe'] });
  const base = damageOf([plain, aura, flow], 'Plain Serration');
  const modded = damageOf([plain, aura, flow], 'Plain Serration', { frameMods: ['Sprint Aura', 'Test Flow'] });
  assert.deepEqual(modded, base);
  assert.equal(isMovementEffect({ target: 'sprintSpeed' }) && isMovementEffect({ target: 'energyMax' }), true);
  assert.equal(isMovementEffect({ target: 'abilityRange' }), false);
});

void test('the real snapshot: a rifle build with Amalgam Serration does not carry sprintSpeed into its totals', () => {
  const resolved = resolveBuild(snap, { weapon: 'Braton', mods: ['Amalgam Serration'] });
  assert.equal('sprintSpeed' in resolved.bonusTotals, false);
  close(defined(resolved.bonusTotals.baseDamage), 1.55);
});

// ------------------------------------------------------------------ API and the snapshot tool

void test('/api/calc returns frameStats when a frame is named and omits the key otherwise; Sprint Boost is not a weapon aura', async () => {
  const body = { weapon: 'Braton', enemy: 'Bombard', level: 30, mods: [{ name: 'Serration' }], frame: 'Gauss', frameMods: [{ name: 'Rush' }] };
  const reply = defined(await handleApi('POST', new URL('https://x/api/calc'), body, {}), 'reply');
  assert.equal(reply.status, 200);
  const stats = (reply.body as { frameStats?: { metersPerSecond: number; frame: string } }).frameStats;
  close(defined(stats).metersPerSecond, 13.65);
  assert.equal(stats?.frame, 'Gauss');
  const without = defined(await handleApi('POST', new URL('https://x/api/calc'), { ...body, frame: undefined, frameMods: undefined }, {}), 'reply');
  assert.equal('frameStats' in (without.body as object), false);
  const listed = defined(await handleApi('GET', new URL('https://x/api/frame-mods'), null, {}), 'reply').body as { name: string }[];
  assert.equal(listed.some((entry) => entry.name === 'Sprint Boost'), false, 'Sprint Boost buffs no weapon, so it is not offered as a weapon aura');
  assert.ok(listed.some((entry) => entry.name === 'Elemental Focus'), 'a real weapon aura is still offered');
});

void test('snapshot tool: finds the missing lines, is idempotent, and skips timed Parazon text', () => {
  const rush = defined(snap.mods.Rush);
  assert.deepEqual(missingMovementEffects(rush.description, []).map((effect) => [effect.target, effect.value]), [['sprintSpeed', 0.3]]);
  assert.deepEqual(missingMovementEffects(rush.description, rush.effects), []);
  assert.deepEqual(missingMovementEffects('+75% Sprint Speed for 15s after Hacking', []), []);
  assert.deepEqual(missingMovementEffects('+100% Energy Max', []).map((effect) => effect.target), ['energyMax']);
});

void test('snapshot tool: the shipped snapshot needs nothing more from it', () => {
  const stale = Object.values(snap.mods).filter((m) => missingMovementEffects(m.description, m.effects).length > 0).map((m) => m.name);
  assert.deepEqual(stale, []);
});
