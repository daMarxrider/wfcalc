/**
 * What counts as hurting the enemies beside the target (group-share.ts), against the clear the engine prices: a way to spread
 * that is forgotten there would let the group's limits give up builds that fit (docs/performance_research.md, appendix C, section 23).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuild, type Build, type ResolvedBuild } from '../src/engine/build.ts';
import { cappedBuild, GROUP_SIZE, hitEnemy, pullCeiling } from '../src/engine/damage.ts';
import { clearsOfKill, hasExtras, killShare, SPREAD_TYPES } from '../src/engine/group-share.ts';
import { combinations, modularParts } from '../src/engine/modular.ts';
import { lookup } from '../src/lookup.ts';
import { DAMAGE_TYPES, type DamageType } from '../src/types.ts';
import { defined } from './builders.ts';
import { game, planOf, scaledFor } from './leaf-ceiling-check.ts';

const KILLS = 4;
const scaled = scaledFor(planOf('Soma Prime', [], { level: 30, kills: KILLS }));
const GROUP = { targets: GROUP_SIZE, health: 1000 };
const hek = resolveBuild(game, { weapon: 'Hek', mods: [] });
const quiet: { type: DamageType }[] = [{ type: 'slash' }, { type: 'heat' }, { type: 'toxin' }];

/** What the rule says of a build, and how many kills its group's clears really take; null where the engine has no ceiling or it never kills. */
function clearsOf(input: Build): { said: number; real: number } | null {
  const build = resolveBuild(game, input);
  const options = { steadyStatus: true, kills: KILLS, input, targets: GROUP_SIZE };
  const asked = { snapshot: game, build, scaled, options };
  const capped = cappedBuild(asked);
  const hit = hitEnemy(game, build, scaled, options);
  if (!capped || hit.timeToKill === null || hit.groupTimeToKill === null) return null;
  return { said: clearsOfKill(capped, pullCeiling(asked, capped, 1000).hit.dot, { targets: GROUP_SIZE, health: scaled.health }), real: hit.groupTimeToKill / hit.timeToKill };
}

/** The builds the rule says spread nothing: each has to clear in as many kills as there are enemies. Returns how many there were. */
function checkClears(inputs: Build[]): number {
  let whole = 0;
  for (const input of inputs) {
    const clears = clearsOf(input);
    if (!clears || clears.said === 1) continue;
    assert.equal(clears.said, GROUP_SIZE);
    assert.ok(Math.abs(clears.real / GROUP_SIZE - 1) < 1e-12, `${JSON.stringify(input)} clears its group in ${String(clears.real)} kills`);
    whole++;
  }
  return whole;
}

void test('a build that spreads nothing clears a group in as many kills as it has enemies', () => {
  assert.equal(clearsOfKill(hek, quiet, GROUP), 5);
  assert.equal(clearsOfKill(hek, [], { ...GROUP, targets: 2 }), 2);
  // The engine counts whole enemies.
  assert.equal(clearsOfKill(hek, [], { ...GROUP, targets: 2.9 }), 2);
});

void test('without a group, or without health to clear, a clear counts as one kill', () => {
  for (const targets of [undefined, 1, 1.9, 0, Number.NaN]) assert.equal(clearsOfKill(hek, quiet, { ...GROUP, targets }), 1, String(targets));
  for (const health of [0, -1, Number.NaN]) assert.equal(clearsOfKill(hek, quiet, { ...GROUP, health }), 1, String(health));
});

const EXTRAS: [string, Partial<ResolvedBuild>][] = [
  ["a kitgun's zone", { residualZone: { type: 'cold', dps: 40, seconds: 12 } }],
  ['Exodia Force', { exodiaForceShare: 0.5 }],
  ['overspheres', { weapon: game.weapons.Corecracker }],
  ['Secondary Irradiate', { irradiateShare: 0.2 }],
  ['Primary Debilitate', { debilitateChance: 1 }],
];
for (const [what, fields] of EXTRAS) {
  void test(`a clear counts as one kill with ${what}, whatever its procs`, () => {
    assert.equal(clearsOfKill({ ...hek, ...fields }, quiet, GROUP), 1);
    assert.equal(clearsOfKill(hek, quiet, GROUP), 5);
  });
}

void test('the arcanes behind these fields set them', () => {
  const withArcane = (weapon: string, name: string): ResolvedBuild => resolveBuild(game, { weapon, mods: [], arcanes: [name] });
  assert.ok(hasExtras(withArcane('Catchmoon / Gibber / Bashrack', 'Residual Malodor')));
  assert.ok(hasExtras(withArcane('Balla / Kroostra / Vargeet Jai II', 'Exodia Force')));
  assert.ok(hasExtras(withArcane('Lex Prime', 'Secondary Irradiate')));
  assert.ok(withArcane('Soma Prime', 'Primary Debilitate').debilitateChance > 0);
});

void test('the arcanes that add every status show it in the procs, so they need no condition of their own', () => {
  for (const [weapon, name] of [['Lex Prime', 'Secondary Encumber'], ['Nikana Prime', 'Melee Scourge']]) {
    const build = resolveBuild(game, { weapon, mods: [], arcanes: [name] });
    const { dot } = hitEnemy(game, build, scaled, { steadyStatus: true, kills: KILLS, targets: GROUP_SIZE });
    for (const type of SPREAD_TYPES) assert.ok(dot.some((entry) => entry.type === type), `${name}: ${type}`);
    assert.equal(clearsOfKill(build, dot, GROUP), 1);
  }
});

void test("a kill's share of a clear is rounded up, and one kill's is the clear itself, to the bit", () => {
  assert.equal(killShare(0.1 + 0.2, 1), 0.1 + 0.2);
  for (const seconds of [1e-3, 0.7, 12.3, 16384]) {
    for (const clears of [2, 3, 5]) {
      const back = killShare(seconds, clears) * clears;
      assert.ok(back > seconds * (1 + 5e-10) && back < seconds * (1 + 2e-9), `${String(seconds)} s of ${String(clears)} kills`);
    }
  }
  assert.equal(killShare(Infinity, 5), Infinity);
});

void test('the damage types listed are the ones whose status shortens the clear', () => {
  for (const type of DAMAGE_TYPES) {
    const proc = { type, chance: 1, requiresCrit: false, source: 'test' };
    const build: ResolvedBuild = { ...hek, forcedProcs: [proc] };
    const hit = hitEnemy(game, build, scaled, { steadyStatus: true, kills: KILLS, targets: GROUP_SIZE });
    const clears = defined(hit.groupTimeToKill) / defined(hit.timeToKill);
    assert.equal(clears < GROUP_SIZE * (1 - 1e-6), SPREAD_TYPES.includes(type), `${type}: ${String(clears)} kills`);
  }
});

void test('no weapon spreads in a way that is not listed', (t) => {
  const inputs = Object.values(game.weapons).flatMap((weapon) => [undefined, ...weapon.modes.map((mode) => mode.name)].map((mode): Build => ({ weapon: weapon.name, mods: [], mode })));
  const whole = checkClears(inputs);
  t.diagnostic(`${String(whole)} of ${String(inputs.length)} spread nothing`);
  assert.ok(whole > 0.5 * inputs.length);
});

void test('no arcane spreads in a way that is not listed', (t) => {
  // None of these weapons spreads by itself, so whatever shortens a clear is the arcane's.
  const weapons = ['Soma Prime', 'Hek', 'Lex Prime', 'Nikana Prime', 'Rattleguts / Tremor / Splat', 'Rattleguts / Haymaker / Splat', 'Balla / Kroostra / Vargeet Jai II'];
  for (const weapon of weapons) assert.equal(clearsOf({ weapon, mods: [] })?.said, GROUP_SIZE, weapon);
  const inputs = weapons.flatMap((weapon) => Object.keys(game.arcanes).map((name): Build => ({ weapon, mods: [], arcanes: [name], stackMode: 'max' }))).filter((input) => {
    try { resolveBuild(game, input); return true; } catch { return false; }
  });
  const whole = checkClears(inputs);
  t.diagnostic(`${String(whole)} of ${String(inputs.length)} spread nothing`);
  assert.ok(whole > 100);
});

/** The share of a weapon's damage below which rounding to 1/32 of it leaves nothing, twice over: rounding noise cannot decide past it. */
const ROUNDED_AWAY = 1 / 32;

void test('no weapon deals so little Electricity, Gas or Blast that rounding could take it away at some on-kill stacks only', () => {
  const parts = modularParts(defined(game.modular));
  const names = [...Object.keys(game.weapons), ...(['zaw', 'kitgun-primary', 'kitgun-secondary'] as const).flatMap((kind) => combinations(parts[kind]).map((combination) => combination.join(' / ')))];
  for (const name of names) {
    const weapon = defined(lookup(game.weapons, name), name);
    for (const stats of [weapon.stats, ...weapon.modes.map((mode) => mode.stats)]) {
      const total = DAMAGE_TYPES.reduce((sum, type) => sum + (stats[type] ?? 0), 0);
      for (const type of SPREAD_TYPES) {
        const share = (stats[type] ?? 0) / total;
        assert.ok(!(share > 0 && share < ROUNDED_AWAY), `${name}: ${String(share)} of its damage is ${type}`);
      }
    }
  }
});
