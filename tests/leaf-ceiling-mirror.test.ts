/** The lists the leaf ceiling mirrors build.ts by (leaf-ceiling-mirror.ts): a change in build.ts that the ceiling has to follow fails here. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { KEYS_READ } from '../src/engine/leaf-ceiling-mirror.ts';
import { pullsBy } from '../src/engine/dot.ts';
import { byCodeUnit } from '../src/sort.ts';

void test('every pool key build.ts reads is one the ceiling knows of', () => {
  const source = readFileSync(new URL('../src/engine/build.ts', import.meta.url), 'utf8');
  const read = new Set<string>();
  // bonus('key'), byTarget.get('key'), and a pool named once for all types, `prefix:${...}`: a template counts by its prefix.
  for (const match of source.matchAll(/(?:\bbonus\(|byTarget\.get\(|\bpool: )(['`])([A-Za-z]+:?)/g)) read.add(match[2]);
  assert.ok(read.size > 40, 'the pattern no longer finds the reads in build.ts');
  assert.deepEqual([...read].sort(byCodeUnit), [...KEYS_READ].sort(byCodeUnit));
});

void test('build.ts tells a riven from a mod only where the proof says it does', () => {
  // docs/performance_research.md, appendix C 13: each of these places is outside the covered searches or the same
  // for both. A new one has to be read against that section before this count is changed.
  const places = (file: string): string[] => [...readFileSync(new URL(`../src/engine/${file}`, import.meta.url), 'utf8').matchAll(/kind [!=]== '(riven|mod)'/g)].map((match) => match[0]);
  assert.deepEqual(places('build.ts'), ["kind === 'riven'", "kind === 'mod'", "kind === 'riven'", "kind !== 'mod'", "kind !== 'riven'"]);
  assert.deepEqual(places('arcanes.ts'), ["kind === 'mod'", "kind === 'mod'"]);
});

void test('the pulls fired by any time only grow with the fire rate and the magazine and only fall with the reload', () => {
  // docs/performance_research.md, appendix C 8: the ceiling takes each at its best and has to get the most pulls for it.
  let state = 12345;
  const random = (): number => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  for (let i = 0; i < 4000; i++) {
    const firing = { fireRate: 0.05 + 20 * random() * random(), magazineSize: 1 + Math.floor(200 * random() * random()), reloadTime: 6 * random(), ammo: { perShot: 1, efficiency: 0, multipliers: [], buffs: [], cost: random() < 0.2 ? 0.25 + 0.75 * random() : 1 }, spoolSeconds: 0, startPhase: 0 };
    const better = { ...firing, fireRate: firing.fireRate * (1 + random()), magazineSize: firing.magazineSize + Math.floor(3 * random()), reloadTime: firing.reloadTime * random() };
    for (const seconds of [0.01, 0.3, 1, 2.5, 7, 19, 60, 333].map((each) => each * (0.5 + random()))) {
      assert.ok(pullsBy(better, seconds) >= pullsBy(firing, seconds) * (1 - 1e-12), `${JSON.stringify(better)} fires fewer pulls in ${String(seconds)} s than ${JSON.stringify(firing)}`);
    }
  }
});
