/**
 * Reads a weapon build from a screenshot of the in-game Upgrades screen (issue #321), in the
 * browser, no dependencies.
 *
 *   1. Every mod card has a cyan bar under it with one dot per rank (bright when the rank is
 *      reached). The bars give each card's place and size, the dots its rank.
 *   2. The cards are grouped into the build: the two top rows of four are the eight mod slots, a
 *      card to their right between the rows is the Exilus slot. Rows further down (the mod
 *      inventory under the search bar) are ignored.
 *   3. Each card's name is read from the light text above its bar by matching it against the
 *      names that could be there (build-glyphs.js).
 */

const NONE = 0;
const CYAN = 1;
const BRIGHT = 2;

/** Each pixel as NONE, CYAN (the bar and the dots) or BRIGHT (a dot whose rank is reached). */
export function cyanMask(img) {
  const { width, height, data } = img;
  const mask = new Uint8Array(width * height);
  for (let p = 0; p < width * height; p++) {
    const r = data[p * 4];
    const g = data[p * 4 + 1];
    const b = data[p * 4 + 2];
    if (b < 90 || b < g || g <= r || b - r < 35) continue;
    mask[p] = b > 190 && b - r > 40 ? BRIGHT : CYAN;
  }
  return mask;
}

/** Runs of cyan in each row at least `minLength` long: { y, x0, x1 }. */
function horizontalRuns(mask, width, height, minLength) {
  const runs = [];
  for (let y = 0; y < height; y++) runs.push(...runsInRow(mask, width, y, minLength));
  return runs;
}

function runsInRow(mask, width, y, minLength) {
  const runs = [];
  let start = -1;
  for (let x = 0; x <= width; x++) {
    const cyan = x < width && mask[y * width + x] !== NONE;
    if (cyan && start < 0) start = x;
    if (!cyan && start >= 0) {
      if (x - start >= minLength) runs.push({ y, x0: start, x1: x - 1 });
      start = -1;
    }
  }
  return runs;
}

const overlap = (a, b) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);

/** Runs stacked on top of each other (at most `gap` rows apart) and overlapping make one band. */
function bandsOf(runs, gap) {
  const bands = [];
  for (const run of runs) {
    const band = bands.find((b) => b.yEnd >= run.y - gap && overlap(b, run) > 0);
    if (band) {
      band.yEnd = run.y;
      band.x0 = Math.min(band.x0, run.x0);
      band.x1 = Math.max(band.x1, run.x1);
    } else bands.push({ yStart: run.y, yEnd: run.y, x0: run.x0, x1: run.x1 });
  }
  return bands;
}

/**
 * Horizontal cyan bars: { x0, x1, y, thickness }, y the bar's middle. Thin and long: a card's
 * frame or art with some cyan in it is not a bar.
 */
export function findBars(img, mask = cyanMask(img)) {
  const minLength = Math.max(30, Math.round(img.width * 0.03));
  const gap = Math.max(2, Math.round(img.width / 640));
  return bandsOf(horizontalRuns(mask, img.width, img.height, minLength), gap)
    .filter((b) => b.yEnd - b.yStart < (b.x1 - b.x0) * 0.08)
    .map((b) => ({ x0: b.x0, x1: b.x1, y: (b.yStart + b.yEnd) / 2, thickness: b.yEnd - b.yStart + 1 }));
}

/**
 * Bright pixels per column within a dot's height (a 25th of the bar's length) of the bar's middle,
 * counted only where there are some both above and below it: a dot is bright on both sides, the
 * glow of a Primed card's frame only above. A dot's star has a dark middle, so each column takes
 * the best of its neighbours within `HOLE` pixels.
 */
function brightProfile(mask, width, bar) {
  const span = Math.max(3, Math.round((bar.x1 - bar.x0) / 25));
  const mid = Math.round(bar.y);
  const brightIn = (x, from, to) => {
    let count = 0;
    for (let y = from; y <= to; y++) if (mask[y * width + x] === BRIGHT) count++;
    return count;
  };
  const raw = [];
  for (let x = bar.x0; x <= bar.x1; x++) {
    const above = brightIn(x, mid - span, mid - 1);
    const below = brightIn(x, mid + 1, mid + span);
    raw.push(above && below ? above + below : 0);
  }
  return raw.map((value, i) => ((raw[i - 1] ?? value) + value + (raw[i + 1] ?? value)) / 3);
}

/** Runs of indexes whose value reaches `threshold`: [first, last]. */
function runsAbove(values, threshold) {
  const runs = [];
  let start = -1;
  for (let i = 0; i <= values.length; i++) {
    const above = i < values.length && values[i] >= threshold;
    if (above && start < 0) start = i;
    if (!above && start >= 0) {
      runs.push([start, i - 1]);
      start = -1;
    }
  }
  return runs;
}

const centre = (dot) => (dot.x0 + dot.x1) / 2;
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** Dots closer than half the usual spacing are one dot split by its dark middle. */
function joinSplitDots(dots) {
  if (dots.length < 3) return dots;
  const spacing = median(dots.slice(1).map((dot, i) => centre(dot) - centre(dots[i])));
  const joined = [{ ...dots[0] }];
  for (const dot of dots.slice(1)) {
    const last = joined.at(-1);
    if (centre(dot) - centre(last) < spacing * 0.5) last.x1 = dot.x1;
    else joined.push({ ...dot });
  }
  return joined;
}

/**
 * The bright dots on a bar, one per rank reached: peaks in the bright-pixel profile above halfway
 * between the bar's own glow (its median) and the brightest dot.
 * { rank, dots: [{ x0, x1 }], offCentre }: the dots of a maxed mod sit centred on the bar, so
 * `offCentre` (how far the middle of the dots is from the bar's, in dot spacings) near 0.5 says a
 * dot at one end was not seen.
 */
export function readDots(img, bar, mask = cyanMask(img)) {
  const profile = brightProfile(mask, img.width, bar);
  const sorted = [...profile].sort((a, b) => a - b);
  const base = sorted[Math.floor(sorted.length / 2)];
  const peak = sorted.at(-1) ?? 0;
  if (peak - base < 1) return { rank: 0, dots: [], offCentre: 0 };
  const runs = runsAbove(profile, base + (peak - base) / 2).map(([a, b]) => ({ x0: bar.x0 + a, x1: bar.x0 + b }));
  const dots = joinSplitDots(runs);
  const spacing = dots.length > 1 ? (centre(dots.at(-1)) - centre(dots[0])) / (dots.length - 1) : 0;
  const offCentre = spacing ? Math.abs((centre(dots[0]) + centre(dots.at(-1))) / 2 - (bar.x0 + bar.x1) / 2) / spacing : 0;
  return { rank: dots.length, dots, offCentre };
}

const lengthOf = (bar) => bar.x1 - bar.x0;
const middleOf = (bar) => (bar.x0 + bar.x1) / 2;

/** Bars of about the most common length: a mod card's bar. Shorter bits of cyan elsewhere drop out. */
function cardBars(bars) {
  if (!bars.length) return [];
  const typical = median(bars.map(lengthOf));
  return bars.filter((bar) => Math.abs(lengthOf(bar) - typical) < typical * 0.15);
}

/** Bars grouped into rows (bars whose middles are less than a fifth of a bar's length apart in height), top first. */
function rowsOf(bars) {
  const rows = [];
  for (const bar of [...bars].sort((a, b) => a.y - b.y)) {
    const row = rows.find((r) => Math.abs(r.y - bar.y) < lengthOf(bar) * 0.2);
    if (row) row.bars.push(bar);
    else rows.push({ y: bar.y, bars: [bar] });
  }
  for (const row of rows) row.bars.sort((a, b) => a.x0 - b.x0);
  return rows;
}

/**
 * The equipped cards: `slots` (8 entries, top row then bottom row, left to right, null for an
 * empty slot) and `exilus` (or null). The first row with two or more cards is the top row of
 * slots, the next row the bottom one; the Exilus card sits right of them, between the two rows.
 * Slot columns come from the cards of both rows, so an empty slot keeps the others in place.
 * Rows of the mod inventory (six or more cards) and everything under them are left out.
 */
export function layoutOf(bars) {
  const all = rowsOf(cardBars(bars));
  // The mod inventory under the search bar shows six or more cards a row; from its first row down
  // nothing is equipped (an empty build shows only the inventory).
  const inventory = all.findIndex((row) => row.bars.length >= 6);
  const rows = inventory < 0 ? all : all.slice(0, inventory);
  const topIndex = rows.findIndex((row) => row.bars.length >= 2);
  if (topIndex < 0) return { slots: Array(8).fill(null), exilus: null, columns: [], top: 0, length: 0 };
  const top = rows[topIndex];
  const length = median(top.bars.map(lengthOf));
  const bottom = rows.slice(topIndex + 1).find((row) => row.y - top.y > length * 0.4 && row.bars.length >= 2 && row.y - top.y < length * 1.4);
  const lower = bottom?.y ?? top.y + length * 0.9;
  // Any bar, not only one of the usual length: the Exilus bar can come out shorter (a compressed video frame).
  const exilus = bars.filter((bar) => lengthOf(bar) > length * 0.6 && lengthOf(bar) < length * 1.4)
    .find((bar) => bar.y > top.y + length * 0.15 && bar.y < lower - length * 0.15 && bar.x0 > Math.max(...top.bars.map((b) => b.x0))) ?? null;
  const seen = [];
  for (const bar of [...top.bars, ...(bottom?.bars ?? [])].sort((a, b) => a.x0 - b.x0)) {
    if (!seen.some((x) => Math.abs(x - middleOf(bar)) < length * 0.5)) seen.push(middleOf(bar));
  }
  const columns = slotColumns(seen, length, exilus);
  const inColumn = (row, x) => row?.bars.find((bar) => Math.abs(middleOf(bar) - x) < length * 0.5) ?? null;
  return { slots: [...columns.map((x) => inColumn(top, x)), ...columns.map((x) => inColumn(bottom, x))], exilus, columns, top: top.y, length };
}

/** Slot columns are evenly spaced, about this many bar lengths apart (1.58 to 1.73 on the screens seen). */
const COLUMN_SPACING = 1.65;

/**
 * The middles of the four slot columns. A column whose two slots are both empty shows no card, so
 * the columns are laid out by their spacing (measured from the gaps between the columns seen): from
 * the Exilus card, which sits one column right of the fourth, or else from the leftmost column seen.
 */
function slotColumns(seen, length, exilus) {
  let spacing = length * COLUMN_SPACING;
  const gaps = seen.slice(1).map((x, i) => x - seen[i]);
  if (gaps.length) spacing = gaps.reduce((sum, gap) => sum + gap / Math.max(1, Math.round(gap / spacing)), 0) / gaps.length;
  const fromLeft = [0, 1, 2, 3].map((k) => seen[0] + k * spacing);
  if (!exilus) return fromLeft;
  const fromExilus = [3, 2, 1, 0].map((k) => middleOf(exilus) - (k + 1) * spacing);
  const fits = seen.every((x) => fromExilus.some((column) => Math.abs(column - x) < spacing * 0.3));
  return fits ? fromExilus : fromLeft;
}

/** Where a card's name is, from its bar: { x0, y0, x1, y1 }, the text area of the card (one or two lines). */
export function nameArea(bar) {
  const length = lengthOf(bar);
  return { x0: bar.x0 - length * 0.32, x1: bar.x1 + length * 0.32, y0: bar.y - length * 0.5, y1: bar.y - length * 0.17 };
}

/**
 * How much each pixel of an area looks like name text, 0..1. A card's name is light cream or
 * white, so its lowest colour channel is high, while gold or coloured card art has a low one
 * (`channel` 'lowest'). The arcane's name is in the theme's colour (white, orange) on a dark
 * background, so there the highest channel counts ('highest'). Measured against the area's own
 * brightest text, so a dark video frame reads like a screenshot. { width, height, ink }.
 */
export function inkOf(img, area, channel = 'lowest') {
  const pick = channel === 'lowest' ? Math.min : Math.max;
  const x0 = Math.max(0, Math.round(area.x0));
  const y0 = Math.max(0, Math.round(area.y0));
  const width = Math.min(img.width, Math.round(area.x1)) - x0;
  const height = Math.min(img.height, Math.round(area.y1)) - y0;
  if (width <= 0 || height <= 0) return { width: 0, height: 0, ink: new Float32Array(0) };
  const level = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = ((y0 + y) * img.width + x0 + x) * 4;
      level[y * width + x] = pick(img.data[i], img.data[i + 1], img.data[i + 2]);
    }
  }
  // A card's art is never as light as its name: start from the brightest text. Around the arcane's
  // name the emblem above is brighter than the text, so there the split between dark background
  // and anything light counts.
  const from = channel === 'lowest' ? percentile(level, 0.985) - 100 : otsu(level) - 30;
  const ink = level.map((v) => Math.min(1, Math.max(0, (v - from) / 60)));
  return { width, height, ink };
}

const percentile = (values, share) => Float32Array.from(values).sort()[Math.floor(values.length * share)];

/** The level (0..255) that best splits values into a dark and a light group (Otsu's method). */
export function otsu(values) {
  const histogram = new Array(256).fill(0);
  for (const v of values) histogram[Math.min(255, Math.max(0, Math.round(v)))]++;
  const total = values.length;
  const sumAll = histogram.reduce((sum, count, level) => sum + count * level, 0);
  let below = 0;
  let sumBelow = 0;
  let best = 0;
  let split = 128;
  for (let level = 0; level < 256; level++) {
    below += histogram[level];
    sumBelow += histogram[level] * level;
    const above = total - below;
    if (!below || !above) continue;
    const between = below * above * (sumBelow / below - (sumAll - sumBelow) / above) ** 2;
    if (between > best) {
      best = between;
      split = level;
    }
  }
  return split;
}

/**
 * Where the arcane's name is: under its emblem, above the Exilus card, from about a bar's length
 * to half of one above the top row. Without an Exilus card it is one column right of the fourth
 * slot column, but a column whose two slots are empty is not seen, so the area then reaches from
 * past the rightmost column seen to two columns further. The area is generous; the name is the
 * line in it that reads as an arcane.
 */
export function arcaneArea(layout) {
  const { columns, length } = layout;
  if (!columns.length) return null;
  const y0 = layout.top - length * 1.15;
  const y1 = layout.top - length * 0.4;
  if (layout.exilus) {
    const x = middleOf(layout.exilus);
    return { x0: x - length * 0.95, x1: x + length * 0.95, y0, y1 };
  }
  const gaps = columns.slice(1).map((x, i) => x - columns[i]);
  const spacing = gaps.length ? Math.min(...gaps) : length * 1.65;
  const last = columns.at(-1);
  return { x0: last + spacing * 0.4, x1: last + spacing * 2.6, y0, y1 };
}
