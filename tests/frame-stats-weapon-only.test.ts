/**
 * Weapon-only output stays what it was (#268): a conditional Sprint Speed or Energy Max line, such as
 * Sword Alone's "With Melee Equipped", must not show up as an inactive condition, a conditional
 * source or a conditional mod when no frame is involved.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { search } from '../src/engine/search.ts';
import { handleApi } from '../src/api.ts';
import { defined, mod, snapshot as fakeSnapshot, weapon } from './builders.ts';

const snap = loadSnapshot();

void test('Sword Alone on a nikana adds no inactive condition and no conditional source (no frame)', () => {
  for (const stackMode of [undefined, 'none', 'max'] as const) {
    const resolved = resolveBuild(snap, { weapon: 'Nikana Prime', mods: ['Sword Alone'], stackMode });
    assert.deepEqual(resolved.inactiveConditions, [], String(stackMode));
    assert.deepEqual(resolved.conditionalSources, [], String(stackMode));
    assert.equal(resolved.frameStats, null);
  }
});

void test('a made-up conditional Sprint Speed line on a weapon mod leaves every weapon list alone', () => {
  const cond = mod('Cond Sprint', 5, ['On Kill:', '+30% Sprint Speed. Stacks up to 3x', '+10% Energy Max']);
  assert.ok(cond.effects.some((effect) => effect.condition), 'the line is parsed as conditional');
  const plain = mod('Plain', 5, ['+50% Damage']);
  const world = fakeSnapshot([weapon({ impact: 100 })], [cond, plain]);
  const base = resolveBuild(world, { weapon: 'Test Weapon', mods: ['Plain'], quantize: false });
  const withCond = resolveBuild(world, { weapon: 'Test Weapon', mods: ['Plain', 'Cond Sprint'], quantize: false, conditions: { onKill: 3 } });
  assert.deepEqual(withCond.inactiveConditions, base.inactiveConditions);
  assert.deepEqual(withCond.conditionalSources, base.conditionalSources);
  assert.deepEqual(withCond.bonusTotals, base.bonusTotals);
});

void test('a search that must include Sword Alone does not flag it as a conditional mod', () => {
  const result = search(snap, { weapon: 'Nikana Prime', enemy: 'Butcher', level: 30, pool: 6, simulate: false, mustInclude: ['Sword Alone'] } as never, 1);
  const build = defined(result.builds[0], 'a build');
  assert.ok(build.mods.some((entry) => entry.name === 'Sword Alone'));
  assert.deepEqual(build.conditionalMods.filter((name) => name === 'Sword Alone'), []);
});

void test('/api/calc for Sword Alone on a nikana, no frame: no inactive conditions and no frameStats key', async () => {
  const reply = defined(await handleApi('POST', new URL('https://x/api/calc'), { weapon: 'Nikana Prime', enemy: 'Bombard', level: 30, mods: [{ name: 'Sword Alone' }] }, {}), 'reply');
  assert.equal(reply.status, 200);
  const body = reply.body as { inactiveConditions?: unknown[]; frameStats?: unknown };
  assert.equal('frameStats' in body, false);
  assert.deepEqual(body.inactiveConditions ?? [], []);
});
