/**
 * Reading a build from an Upgrades screenshot (issue #321) on screens drawn here: the real
 * screenshots the reader was tuned on stay local (build-read-local.test.ts), so these pin the
 * geometry (bars, dots, slots, the Exilus, the inventory left out) and the name matching with the
 * committed glyphs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findBars, layoutOf, otsu, readDots, type Bar } from '../src/web/build-vision.js';
import { glyphModel, LINE_H, renderName, type GlyphModelJson } from '../src/web/build-glyphs.js';
import { readBuild, rankFrom, type GlyphModels, type ModChoice } from '../src/web/build-read.js';
import type { Image } from '../src/web/portau-vision.js';

const json = JSON.parse(readFileSync(new URL('../src/web/build-import/glyphs.json', import.meta.url), 'utf8')) as { mods: GlyphModelJson; arcanes: GlyphModelJson };
const models: GlyphModels = { mods: glyphModel(json.mods), arcanes: glyphModel(json.arcanes) };

/** A dark screen to draw cards on. */
function screen(width: number, height: number): Image {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([22, 20, 26, 255], i * 4);
  return { width, height, data };
}

interface Point { x: number; y: number }

function paint(img: Image, { x, y }: Point, rgb: number[], alpha = 1): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const i = (Math.round(y) * img.width + Math.round(x)) * 4;
  for (let c = 0; c < 3; c++) img.data[i + c] = Math.round(img.data[i + c] * (1 - alpha) + rgb[c] * alpha);
}

/** Text drawn with the card glyphs, capitals `cap` pixels high, centred on `at` (x) at its baseline (y). */
function text(img: Image, words: string, at: Point, cap: number): void {
  const drawn = renderName(words, models.mods);
  const scale = cap / 20;
  const width = drawn.width * scale;
  for (let y = 0; y < LINE_H * scale; y++) {
    for (let x = 0; x < width; x++) {
      const ink = drawn.ink[Math.min(LINE_H - 1, Math.floor(y / scale)) * drawn.width + Math.min(drawn.width - 1, Math.floor(x / scale))];
      if (ink > 0) paint(img, { x: at.x - width / 2 + x, y: at.y - 23 * scale + y }, [238, 232, 214], ink);
    }
  }
}

interface Slot { name: string | string[]; dots: number }

/** A mod card: its name (one or two lines) above a cyan bar of `length` centred on `at`, with its lit rank dots. */
function card(img: Image, at: Point, length: number, slot: Slot): void {
  for (let x = at.x - length / 2; x <= at.x + length / 2; x++) for (let t = -2; t <= 1; t++) paint(img, { x, y: at.y + t }, [50, 130, 200]);
  const spacing = length / 13;
  for (let d = 0; d < slot.dots; d++) {
    const dx = at.x + (d - (slot.dots - 1) / 2) * spacing;
    for (let y = -5; y <= 5; y++) for (let x = -4; x <= 4; x++) if (x * x + y * y <= 20) paint(img, { x: dx + x, y: at.y + y }, [150, 225, 255]);
  }
  const lines = typeof slot.name === 'string' ? [slot.name] : slot.name;
  const cap = Math.round(length * 0.11);
  // As in the game: one line stands about a quarter of the bar's length above it; two lines sit lower, both inside the name's area.
  const lastBaseline = at.y - length * (lines.length > 1 ? 0.2 : 0.26);
  lines.forEach((line, i) => {
    text(img, line, { x: at.x, y: lastBaseline - (lines.length - 1 - i) * cap * 1.3 }, cap);
  });
}

const LENGTH = 200;
const COLUMNS = [400, 730, 1060, 1390];
const TOP = 300;
const BOTTOM = 480;

/** An Upgrades screen: 8 slots (null = empty), the Exilus, and the mod inventory further down. */
function upgrades(slots: (Slot | null)[], exilus: Slot | null, inventory = true): Image {
  const img = screen(2000, 900);
  slots.forEach((slot, i) => {
    if (slot) card(img, { x: COLUMNS[i % 4], y: i < 4 ? TOP : BOTTOM }, LENGTH, slot);
  });
  if (exilus) card(img, { x: 1720, y: (TOP + BOTTOM) / 2 }, LENGTH, exilus);
  for (let i = 0; inventory && i < 7; i++) card(img, { x: 150 + i * 260, y: 780 }, LENGTH * 0.9, { name: 'Serration', dots: 10 });
  return img;
}

const FULL: Slot[] = [
  { name: 'Vital Sense', dots: 5 }, { name: 'Primed Cryo Rounds', dots: 10 }, { name: 'Malignant Force', dots: 3 }, { name: 'Galvanized Chamber', dots: 10 },
  { name: 'Serration', dots: 10 }, { name: ['Primed Bane of', 'Grineer'], dots: 10 }, { name: 'Vigilante Fervor', dots: 5 }, { name: 'Critical Delay', dots: 5 },
];
const EXILUS: Slot = { name: 'Vigilante Supplies', dots: 5 };
const RIFLE_MODS: ModChoice[] = ([
  ['Vital Sense', 5], ['Primed Cryo Rounds', 10], ['Cryo Rounds', 5], ['Malignant Force', 3], ['Galvanized Chamber', 10], ['Galvanized Aptitude', 10],
  ['Serration', 10], ['Amalgam Serration', 10], ['Primed Bane of Grineer', 10], ['Primed Bane of Corpus', 10], ['Bane of Grineer', 5],
  ['Vigilante Fervor', 5], ['Vigilante Armaments', 5], ['Critical Delay', 5], ['Point Strike', 5], ['Split Chamber', 5],
] as [string, number][]).map(([name, maxRank]) => ({ name, maxRank }));
const EXILUS_MODS: ModChoice[] = ([['Vigilante Supplies', 5], ['Vigilante Offense', 5], ['Terminal Velocity', 5], ['Hush', 5]] as [string, number][])
  .map(([name, maxRank]) => ({ name, maxRank, isExilus: true }));
const EMPTY: (Slot | null)[] = Array.from({ length: 8 }, () => null);

const middle = (bar: Bar | null) => (bar ? Math.round((bar.x0 + bar.x1) / 2) : null);

void test('the slots come top row then bottom row, the Exilus between them on the right, the inventory left out', () => {
  const layout = layoutOf(findBars(upgrades(FULL, EXILUS)));
  assert.deepEqual(layout.slots.map(middle), [...COLUMNS, ...COLUMNS]);
  assert.deepEqual(layout.slots.map((bar) => bar?.y && Math.round(bar.y)), [TOP, TOP, TOP, TOP, BOTTOM, BOTTOM, BOTTOM, BOTTOM]);
  assert.equal(middle(layout.exilus), 1720);
});

void test('an empty slot keeps the others in their columns', () => {
  const slots = FULL.map((slot, i) => (i === 1 || i === 5 || i === 6 ? null : slot));
  const layout = layoutOf(findBars(upgrades(slots, null)));
  assert.deepEqual(layout.slots.map(middle), [400, null, 1060, 1390, 400, null, null, 1390]);
  assert.equal(layout.exilus, null);
});

void test('a screen with only the inventory (an empty build) has no slots', () => {
  const layout = layoutOf(findBars(upgrades(EMPTY, null)));
  assert.deepEqual(layout.slots, EMPTY);
});

void test('the dots under a card count its rank', () => {
  const img = upgrades(FULL, EXILUS, false);
  const layout = layoutOf(findBars(img));
  assert.deepEqual(layout.slots.map((bar) => bar && readDots(img, bar).rank), FULL.map((slot) => slot.dots));
});

void test('one dot short of the maximum with the dots off centre is the maximum; never above it', () => {
  assert.equal(rankFrom({ rank: 4, dots: [], offCentre: 0.5 }, 5), 5);
  assert.equal(rankFrom({ rank: 4, dots: [], offCentre: 0.05 }, 5), 4);
  assert.equal(rankFrom({ rank: 11, dots: [], offCentre: 0 }, 10), 10);
  assert.equal(rankFrom({ rank: 3, dots: [], offCentre: 0 }, undefined), 3);
});

void test('the whole build is read: names among close ones, a two-line name, ranks, the Exilus from Exilus mods only', () => {
  const read = readBuild(upgrades(FULL, EXILUS), { mods: [...RIFLE_MODS, ...EXILUS_MODS], models });
  assert.equal(read.found, true);
  assert.deepEqual(read.slots.map((slot) => slot && [slot.name, slot.rank]), [
    ['Vital Sense', 5], ['Primed Cryo Rounds', 10], ['Malignant Force', 3], ['Galvanized Chamber', 10],
    ['Serration', 10], ['Primed Bane of Grineer', 10], ['Vigilante Fervor', 5], ['Critical Delay', 5],
  ]);
  assert.deepEqual(read.exilus && [read.exilus.name, read.exilus.rank], ['Vigilante Supplies', 5]);
  assert.deepEqual(read.slots.filter((slot) => !slot?.sure).map((slot) => `${String(slot?.name)} (or ${String(slot?.alternatives.join(', '))})`), [], 'clean text reads as sure');
});

void test('a mod is never read twice: the surer card keeps it', () => {
  // Slots 1 and 5 both show Serration: only one card may take it, the other gets its next best.
  const twice = FULL.map((slot, i) => (i === 0 ? { name: 'Serration', dots: 10 } : slot));
  const read = readBuild(upgrades(twice, null), { mods: RIFLE_MODS, models });
  const names = read.slots.map((slot) => slot?.name).filter(Boolean);
  assert.equal(new Set(names).size, names.length);
});

void test('no cards at all: not an Upgrades screen', () => {
  const read = readBuild(screen(1200, 700), { mods: RIFLE_MODS, models });
  assert.equal(read.found, false);
});

void test('Otsu splits dark from light', () => {
  const values = [...new Array<number>(50).fill(20), ...new Array<number>(10).fill(200)];
  const split = otsu(values);
  assert.ok(split >= 20 && split < 200, String(split));
});
