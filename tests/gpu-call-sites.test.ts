/**
 * The shader's compiler copies a function into every place that calls it. A second call of anything that holds the
 * fight makes the program almost twice as large: slower for every search, also for one that never reaches that call.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { rivenShaderSource, shaderSource } from '../src/web/gpu-search.js';

/** From the outside in, each one calls the next. */
const FIGHT = ['bestScore', 'scoreOrder', 'scoreAmmo', 'scoreState', 'progress', 'layerDps'];

for (const [name, source] of [['search', shaderSource], ['riven picker', rivenShaderSource]] as const) {
  for (const unroll of [true, false]) for (const single of [true, false]) {
    void test(`the ${name} shader calls each part of the fight in one place (unroll ${String(unroll)}, single ${String(single)})`, () => {
      const code = source(unroll, single).replaceAll(/\/\/.*/g, '');
      for (const part of FIGHT) {
        assert.equal(code.split(`fn ${part}(`).length - 1, 1, `${part} is defined once`);
        assert.equal([...code.matchAll(new RegExp(`(?<!fn )\\b${part}\\(`, 'g'))].length, 1, `calls of ${part}`);
      }
    });
  }
}
