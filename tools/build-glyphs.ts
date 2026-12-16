#!/usr/bin/env node
/**
 * Builds src/web/build-import/glyphs.json: the glyphs of the font on the in-game mod cards, which
 * reading a build from a screenshot (issue #321, src/web/build-read.js) draws names with.
 *
 *   node tools/build-glyphs.ts --labels <labels.json> [--creator <creator-builds dir>]
 *
 * The glyphs are learned from screenshots of the Upgrades screen whose mods are known; nothing
 * of those screenshots is kept but the averaged letters. They stay local (they are not in the
 * repo), so only someone with such screenshots can rebuild the file:
 *
 * - `--labels`: a JSON object { "<image path>": ["<slot 1>", ..., "<slot 8>", "<Exilus>", "<arcane>"] },
 *   the names in slot order (top row, then bottom row, left to right), then the arcane; null for an
 *   empty or unknown one. Paths are relative to the JSON file.
 * - `--creator`: the local creator-builds folder (git-ignored, see its README). Its arsenal frames
 *   are labelled by reading each card against the mods of the builds of that clip only (sources.json,
 *   builds.json) with the glyphs from `--labels`, keeping a card only when one name wins clearly;
 *   the arcane's name the same way against the clip's arcanes.
 *
 * The arcane's name under its emblem is in a bolder cut of the font, so it gets glyphs of its own
 * (`arcanes` in the file; `mods` for the cards).
 *
 * A card's text is used when it cuts into as many characters as its name has letters. PNG and JPEG
 * (converted with ImageMagick's `magick`; MAGICK overrides /usr/bin/magick) are read.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { decodePng, type Rgba } from './png.ts';
import { arcaneArea, cyanMask, findBars, inkOf, layoutOf, nameArea } from '../src/web/build-vision.js';
import { charactersOf, cutGlyph, LINE_H, linesOf, normaliseLine, type Line } from '../src/web/build-glyphs.js';
import { drawerFor, prepare, rankNames, type GlyphModel } from '../src/web/build-read.js';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = join(ROOT, 'src/web/build-import/glyphs.json');
/** A frame's card is labelled only when its best name is this much closer than the next. */
const LABEL_MARGIN = 0.15;
/** ... and at most this far from the card. */
const LABEL_DISTANCE = 1.0;

export type Labels = (string | null)[];
interface Glyph { w: number; data: Float32Array }

// Created on first use: importing this file (the evaluation) must leave nothing behind.
let temporary = '';

/** An image file as RGBA; a JPEG goes through `magick` first. */
export function readImage(path: string): Rgba {
  if (path.toLowerCase().endsWith('.png')) return decodePng(readFileSync(path));
  temporary ||= mkdtempSync(join(tmpdir(), 'wfcalc-glyphs-'));
  const png = join(temporary, 'frame.png');
  execFileSync(process.env.MAGICK ?? '/usr/bin/magick', [path, '-define', 'png:compression-level=1', png]);
  return decodePng(readFileSync(png));
}

/** What a screenshot gives to learn from. */
export interface Texts {
  /** The normalised text lines of each card in slot order (8 slots, then the Exilus); null for an empty slot. */
  cards: (Line[] | null)[];
  /** Every text line around the arcane's emblem (its name, and the emblem and rank diamonds). */
  arcane: Line[];
}

export function textsOf(img: Rgba): Texts {
  const layout = layoutOf(findBars(img, cyanMask(img)));
  const cards = [...layout.slots, layout.exilus].map((bar) => {
    if (!bar) return null;
    const area = inkOf(img, nameArea(bar));
    return linesOf(area).map((line) => normaliseLine(area, line));
  });
  const where = arcaneArea(layout);
  const ink = where ? inkOf(img, where, 'highest') : null;
  return { cards, arcane: ink ? linesOf(ink).map((line) => normaliseLine(ink, line)) : [] };
}

const letterCount = (text: string) => text.replaceAll(' ', '').length;

/**
 * The name split over the card's lines (at a space, for two lines). A line may have fewer
 * characters than letters (touching letters, see `Samples`), never more; the split with the
 * fewest letters short is taken. Null when no split fits.
 */
function textPerLine(name: string, lines: Line[]): string[] | null {
  const counts = lines.map((line) => charactersOf(line).length);
  if (lines.length === 1) return counts[0] <= letterCount(name) ? [name] : null;
  if (lines.length !== 2) return null;
  const words = name.split(' ');
  const splits = words.slice(1).map((_, k) => [words.slice(0, k + 1).join(' '), words.slice(k + 1).join(' ')])
    .filter((parts) => parts.every((part, i) => counts[i] <= letterCount(part)))
    .sort((a, b) => letterCount(a[0]) - counts[0] + letterCount(a[1]) - counts[1] - (letterCount(b[0]) - counts[0] + letterCount(b[1]) - counts[1]));
  return splits.at(0) ?? null;
}

/** A letter's place in a line: its character and columns. */
interface Placed { char: string; x0: number; x1: number }

/**
 * Letters shared out over parts with fewer parts than letters (bold letters touch: "ry", "Cr"):
 * consecutive letters per part so each part's width fits the letters' widths in `reference`
 * (dynamic programming), then a part holding several letters is cut where their widths say.
 * Null when no sharing fits within a third of a part's width (3 pixels for a thin letter).
 */
export function splitMerged(parts: { x0: number; x1: number }[], letters: string[], reference: GlyphModel): Placed[] | null {
  const n = letters.length;
  const k = parts.length;
  const widthOf = (char: string) => (reference.glyphs[char] ?? reference.unknown).w;
  const expected = letters.map(widthOf);
  const actual = parts.map((part) => part.x1 - part.x0 + 1);
  const scale = actual.reduce((a, b) => a + b, 0) / (expected.reduce((a, b) => a + b, 0) + (n - k) * reference.gap);
  const span = (a: number, b: number) => scale * (expected.slice(a, b + 1).reduce((x, y) => x + y, 0) + (b - a) * reference.gap);
  // cost[j][i]: parts 0..j-1 hold letters 0..i-1; from[j][i]: where part j-1's letters start.
  const cost = Array.from({ length: k + 1 }, () => new Array<number>(n + 1).fill(Infinity));
  const from = Array.from({ length: k + 1 }, () => new Array<number>(n + 1).fill(-1));
  cost[0][0] = 0;
  for (let j = 1; j <= k; j++) {
    for (let i = j; i <= n - (k - j); i++) {
      for (let start = j - 1; start < i; start++) {
        const value = cost[j - 1][start] + (actual[j - 1] - span(start, i - 1)) ** 2;
        if (value < cost[j][i]) {
          cost[j][i] = value;
          from[j][i] = start;
        }
      }
    }
  }
  // Back from the last part: which letters each part holds, [start, end).
  const groups: [number, number][] = [];
  for (let j = k, end = n; j >= 1; j--) {
    const start = from[j][end];
    if (start < 0 || Math.abs(actual[j - 1] - span(start, end - 1)) > Math.max(3, actual[j - 1] / 3)) return null;
    groups.unshift([start, end]);
    end = start;
  }
  return groups.flatMap(([start, end], j) => placeInPart(parts[j], letters.slice(start, end), expected.slice(start, end), reference.gap));
}

/** Letters in one part, left to right, each as wide as its share of the expected widths (gaps included). */
function placeInPart(part: { x0: number; x1: number }, letters: string[], expected: number[], gap: number): Placed[] {
  const width = part.x1 - part.x0 + 1;
  const scale = width / (expected.reduce((a, b) => a + b, 0) + (letters.length - 1) * gap);
  let x = part.x0;
  return letters.map((char, i) => {
    const x1 = i === letters.length - 1 ? part.x1 : Math.min(part.x1, x + Math.max(1, Math.round(expected[i] * scale)) - 1);
    const placed = { char, x0: x, x1 };
    x = x1 + 1 + Math.round(gap * scale);
    return placed;
  });
}

/**
 * Glyph samples, letter gaps and word gaps collected from labelled cards. A line whose parts
 * match its letters one to one gives every glyph and gap; with a `reference` model, a line with
 * fewer parts (touching letters) gives glyphs too, cut by splitMerged (no gaps: they are guessed).
 */
export class Samples {
  glyphs = new Map<string, Glyph[]>();
  gaps: number[] = [];
  spaces: number[] = [];
  lines = 0;

  /** Widths to cut touching letters by; set once a first model exists. */
  reference: GlyphModel | null = null;

  add(lines: Line[], name: string): void {
    const texts = textPerLine(name, lines);
    if (!texts) return;
    lines.forEach((line, i) => {
      this.addLine(line, texts[i]);
    });
  }

  private addLine(line: Line, text: string): void {
    const chars = charactersOf(line);
    const letters = Array.from(text.replaceAll(' ', ''));
    if (chars.length === letters.length) {
      this.addExact(line, text, chars);
      return;
    }
    if (!this.reference || chars.length < letters.length * 0.6) return;
    const placed = splitMerged(chars, letters, this.reference);
    if (!placed) return;
    this.lines++;
    for (const { char, x0, x1 } of placed) this.push(char, cutGlyph(line, x0, x1));
  }

  private addExact(line: Line, text: string, chars: { x0: number; x1: number }[]): void {
    this.lines++;
    let index = 0;
    for (let k = 0; k < text.length; k++) {
      if (text[k] === ' ') continue;
      const char = chars[index];
      this.push(text[k], cutGlyph(line, char.x0, char.x1));
      if (index > 0) (text[k - 1] === ' ' ? this.spaces : this.gaps).push(char.x0 - chars[index - 1].x1 - 1);
      index++;
    }
  }

  private push(char: string, glyph: Glyph): void {
    const list = this.glyphs.get(char) ?? [];
    list.push(glyph);
    this.glyphs.set(char, list);
  }
}

const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** The average of a letter's samples, each stretched to their median width. */
function averageGlyph(samples: Glyph[]): Glyph {
  const w = median(samples.map((g) => g.w));
  const data = new Float32Array(w * LINE_H);
  for (const g of samples) {
    for (let y = 0; y < LINE_H; y++) {
      for (let x = 0; x < w; x++) data[y * w + x] += g.data[y * g.w + Math.min(g.w - 1, Math.floor((x + 0.5) * g.w / w))] / samples.length;
    }
  }
  return { w, data };
}

/** The model build-read.js draws with: averaged glyphs, the gaps, and a grey box for a letter never seen. */
export function modelFrom(samples: Samples): GlyphModel {
  const glyphs: Record<string, Glyph> = {};
  for (const [char, list] of samples.glyphs) glyphs[char] = averageGlyph(list);
  const w = Math.round(median(Object.values(glyphs).map((g) => g.w)));
  const unknown = { w, data: new Float32Array(w * LINE_H).map((_, i) => (Math.floor(i / w) >= 3 && Math.floor(i / w) < 23 ? 0.35 : 0)) };
  return { gap: samples.gaps.length ? median(samples.gaps) : 3, space: samples.spaces.length ? median(samples.spaces) : 9, glyphs, unknown };
}

/** Labels from the --labels file: [image path, names]. */
export function manualLabels(file: string): [string, Labels][] {
  const labels = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Labels>;
  return Object.entries(labels).map(([path, names]) => [resolve(dirname(file), path), names]);
}

/** An arsenal frame of the creator-builds folder with the names its clip's builds could show. */
export interface Frame { path: string; clip: string; names: string[]; arcanes: string[] }

export function creatorFrames(dir: string): Frame[] {
  const builds = JSON.parse(readFileSync(join(dir, 'builds.json'), 'utf8')) as { id: string; mods: string[]; exilus?: string; arcanes?: string[] }[];
  const sources = JSON.parse(readFileSync(join(dir, 'sources.json'), 'utf8')) as { clip: string; builds: string[] }[];
  return sources.flatMap((source) => {
    const own = builds.filter((b) => source.builds.includes(b.id));
    const names = [...new Set(own.flatMap((b) => [...b.mods, ...(b.exilus ? [b.exilus] : [])]))];
    const arcanes = [...new Set(own.flatMap((b) => b.arcanes ?? []))];
    const folder = join(dir, 'frames', source.clip);
    let files: string[] = [];
    try {
      files = readdirSync(folder).filter((name) => name.startsWith('best-'));
    } catch {
      console.warn(`no frames for ${source.clip}`);
    }
    return files.map((name) => ({ path: join(folder, name), clip: source.clip, names, arcanes }));
  });
}

/** The name that wins clearly among `names` for some lines, or null. */
function clearWinner(lines: Line[], names: string[], model: GlyphModel): string | null {
  if (!lines.length || !names.length) return null;
  const ranked = rankNames(lines.map(prepare), names, drawerFor(model), Infinity);
  const best = ranked.at(0);
  const next = ranked.at(1);
  return best && best.distance < LABEL_DISTANCE && (!next || next.distance - best.distance > LABEL_MARGIN) ? best.name : null;
}

/**
 * The arcane line and its name: of all lines around the emblem (the emblem and the rank diamonds
 * read as lines too), the one that matches an arcane best. With one name given (a labelled
 * screenshot) only the line is chosen; among several the name must win clearly.
 */
function arcaneLine(lines: Line[], arcanes: string[], model: GlyphModel): { line: Line; name: string } | null {
  const draw = drawerFor(model);
  const scored = lines.map((line) => ({ line, best: rankNames([prepare(line)], arcanes, draw, Infinity) }))
    .filter(({ best }) => best.length)
    .sort((a, b) => a.best[0].distance - b.best[0].distance);
  const top = scored.at(0);
  if (!top) return null;
  const name = arcanes.length === 1 ? arcanes[0] : clearWinner([top.line], arcanes, model);
  return name ? { line: top.line, name } : null;
}

export interface Models { mods: GlyphModel; arcanes: GlyphModel }
interface Learning { mods: Samples; arcanes: Samples }
interface FrameSource { img: () => Rgba; names: string[]; arcanes: string[] }

/** Samples from screenshots whose names are known; the arcane's line is the one its name fits best. */
function learnLabelled(labelled: [Rgba, Labels][], learning: Learning): void {
  for (const [img, names] of labelled) {
    const texts = textsOf(img);
    for (const [i, lines] of texts.cards.entries()) {
      const name = names[i];
      if (lines && name) learning.mods.add(lines, name);
    }
    const arcane = names[9];
    learning.arcanes.reference = modelFrom(learning.mods);
    const found = arcane ? arcaneLine(texts.arcane, [arcane], learning.arcanes.reference) : null;
    if (arcane && found) learning.arcanes.add([found.line], arcane);
  }
}

/** Samples from creator frames, named with the `start` models against each clip's names only. */
function learnFrames(frames: FrameSource[], learning: Learning, start: Models): { cards: number; arcanes: number } {
  const counts = { cards: 0, arcanes: 0 };
  for (const frame of frames) {
    const texts = textsOf(frame.img());
    for (const lines of texts.cards) {
      const name = lines ? clearWinner(lines.slice(0, 2), frame.names, start.mods) : null;
      if (!lines || !name) continue;
      learning.mods.add(lines, name);
      counts.cards++;
    }
    const found = arcaneLine(texts.arcane, frame.arcanes, start.arcanes);
    if (!found) continue;
    learning.arcanes.add([found.line], found.name);
    counts.arcanes++;
  }
  return counts;
}

/** The models from what was learned; the arcane glyphs fall back on the card glyphs until there are any. */
const modelsOf = (learning: Learning): Models => ({
  mods: modelFrom(learning.mods),
  arcanes: modelFrom(learning.arcanes.lines ? learning.arcanes : learning.mods),
});

/**
 * Learns both glyph sets: from the labelled screenshots, then (with those as a start) from the
 * creator frames, each card and arcane only against its clip's names. `log` gets progress lines.
 */
export function trainModels(labelled: [Rgba, Labels][], frames: FrameSource[], log: (line: string) => void = () => undefined): Models {
  const learning = { mods: new Samples(), arcanes: new Samples() };
  learnLabelled(labelled, learning);
  log(`labelled screenshots: ${String(learning.mods.lines)} card lines, ${String(learning.arcanes.lines)} arcane lines`);
  if (!frames.length) return modelsOf(learning);
  const start = modelsOf(learning);
  learning.mods.reference = start.mods;
  learning.arcanes.reference = start.mods;
  const counts = learnFrames(frames, learning, start);
  log(`creator frames: ${String(counts.cards)} cards and ${String(counts.arcanes)} arcanes labelled; ${String(learning.mods.lines)} card lines, ${String(learning.arcanes.lines)} arcane lines used`);
  return modelsOf(learning);
}

const byChar = ([a]: [string, unknown], [b]: [string, unknown]) => a.localeCompare(b);
const quantised = (data: Float32Array) => Array.from(data, (v) => Math.round(Math.min(1, Math.max(0, v)) * 255));
const modelJson = (model: GlyphModel) => ({
  gap: model.gap,
  space: model.space,
  unknown: { w: model.unknown.w, data: quantised(model.unknown.data) },
  glyphs: Object.fromEntries(Object.entries(model.glyphs).sort(byChar).map(([char, g]) => [char, { w: g.w, data: quantised(g.data) }])),
});

if (import.meta.main) {
  const { values } = parseArgs({ options: { labels: { type: 'string' }, creator: { type: 'string' } } });
  if (!values.labels) throw new Error('usage: node tools/build-glyphs.ts --labels <labels.json> [--creator <creator-builds dir>]');
  try {
    const labelled = manualLabels(values.labels).map(([path, names]): [Rgba, Labels] => [readImage(path), names]);
    const frames = values.creator ? creatorFrames(resolve(values.creator)).map((frame) => ({ ...frame, img: () => readImage(frame.path) })) : [];
    const models = trainModels(labelled, frames, console.log);
    writeFileSync(OUT, `${JSON.stringify({ mods: modelJson(models.mods), arcanes: modelJson(models.arcanes) })}\n`);
    for (const [kind, model] of [['mods', models.mods], ['arcanes', models.arcanes]] as const) console.log(`${kind}: ${String(Object.keys(model.glyphs).length)} glyphs (${Object.keys(model.glyphs).sort((a, b) => a.localeCompare(b)).join('')})`);
    console.log(`wrote ${OUT}`);
  } finally {
    if (temporary) rmSync(temporary, { recursive: true, force: true });
  }
}
