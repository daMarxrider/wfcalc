/** tools/build-glyphs.ts: touching letters of a training line are shared out by their widths (issue #321). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { splitMerged } from '../tools/build-glyphs.ts';
import type { GlyphModel } from '../src/web/build-glyphs.js';

const glyph = (w: number) => ({ w, data: new Float32Array(0) });
const reference: GlyphModel = { gap: 2, space: 8, unknown: glyph(8), glyphs: { a: glyph(8), r: glyph(5), y: glyph(8), i: glyph(2), m: glyph(14) } };

void test('a part holding two letters is cut where their widths say, the others keep one letter each', () => {
  // "airy" with "ry" touching: a | i | ry
  const placed = splitMerged([{ x0: 0, x1: 7 }, { x0: 10, x1: 11 }, { x0: 14, x1: 28 }], ['a', 'i', 'r', 'y'], reference);
  assert.ok(placed);
  assert.deepEqual(placed.map((p) => p.char), ['a', 'i', 'r', 'y']);
  assert.deepEqual(placed.slice(0, 2).map((p) => [p.x0, p.x1]), [[0, 7], [10, 11]]);
  const [r, y] = placed.slice(2);
  assert.ok(r.x0 === 14 && y.x1 === 28 && r.x1 < y.x0, JSON.stringify(placed));
  assert.ok(Math.abs((r.x1 - r.x0 + 1) - 5) <= 1 && Math.abs((y.x1 - y.x0 + 1) - 8) <= 1, JSON.stringify(placed));
});

void test('parts that do not fit the letters at all give nothing', () => {
  // Two parts of the same width for three letters of the same width: one part would hold twice the other.
  assert.equal(splitMerged([{ x0: 0, x1: 29 }, { x0: 40, x1: 69 }], ['i', 'i', 'i'], reference), null);
});
