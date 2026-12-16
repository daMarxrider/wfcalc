/**
 * Reading a mod card's name (issue #321) by drawing every name that could be on the card with the
 * game's glyphs and comparing it with the card's text, so a name is never misspelt and a blurred
 * or touching letter costs only a little.
 *
 * The text of a card (inkOf in build-vision.js) is cut into lines and resized so its capitals are
 * CAP pixels high. A glyph template is the ink of one character at that size, learned from
 * screenshots with known names (tools/build-glyphs.ts, glyphs.json).
 */

/** Pixels from the top of a capital to the baseline in a normalised line. */
export const CAP = 20;
/** Rows of a normalised line: a little above the capitals and room for descenders (g, p, y). */
export const LINE_H = 30;
/** Row of the capitals' top and of the baseline in a normalised line. */
export const CAP_TOP = 3;
export const BASELINE = CAP_TOP + CAP;
const INK = 0.5;

/** Connected regions of ink (8-neighbours): { x0, y0, x1, y1, size }. */
export function componentsOf({ width, height, ink }) {
  const seen = new Uint8Array(width * height);
  const parts = [];
  for (let start = 0; start < width * height; start++) {
    if (seen[start] || ink[start] < INK) continue;
    const part = { x0: width, y0: height, x1: -1, y1: -1, size: 0 };
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const p = stack.pop();
      const x = p % width;
      const y = (p - x) / width;
      part.x0 = Math.min(part.x0, x);
      part.x1 = Math.max(part.x1, x);
      part.y0 = Math.min(part.y0, y);
      part.y1 = Math.max(part.y1, y);
      part.size++;
      for (const q of neighbours(x, y, width, height)) {
        if (!seen[q] && ink[q] >= INK) {
          seen[q] = 1;
          stack.push(q);
        }
      }
    }
    parts.push(part);
  }
  return parts;
}

function neighbours(x, y, width, height) {
  const list = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx;
      const ny = y + dy;
      if ((dx || dy) && nx >= 0 && ny >= 0 && nx < width && ny < height) list.push(ny * width + nx);
    }
  }
  return list;
}

const heightOf = (part) => part.y1 - part.y0 + 1;

/**
 * The text lines of a card's name: { top, baseline, x0, x1, parts } each, top first. A line is a
 * row of regions standing on about the same bottom edge, away from the area's left and right edges
 * (the frame of a Primed card). Each row is judged by its own letters, so an emblem or rank
 * diamonds nearby (around the arcane's name) do not change what counts as a letter: its letters are
 * the regions about as high as its tallest, leaving out what is far taller than most of them. A
 * line's top is where its capitals start, its baseline the most common bottom of its letters.
 */
export function linesOf(area) {
  const parts = componentsOf(area).filter((p) => p.x0 > area.width * 0.04 && p.x1 < area.width * 0.96 && p.size > 2
    && heightOf(p) >= 3 && heightOf(p) < area.height * 0.6);
  const rows = [];
  for (const part of [...parts].sort((a, b) => a.y1 - b.y1)) {
    const row = rows.find((r) => Math.abs(r.bottom - part.y1) <= Math.max(2, heightOf(part) * 0.15));
    if (row) row.parts.push(part);
    else rows.push({ bottom: part.y1, parts: [part] });
  }
  const lines = rows.map((row) => lineOf(row.parts, parts)).filter(Boolean).sort((a, b) => b.letters - a.letters);
  // Descenders (g, y, p) can stand on a bottom of their own: such a row inside a longer line is not a line.
  const kept = [];
  for (const line of lines) {
    if (!kept.some((other) => overlapShare(line, other) > 0.5)) kept.push(line);
  }
  return kept.sort((a, b) => a.top - b.top).map(({ top, baseline, x0, x1, parts: inLine }) => ({ top, baseline, x0, x1, parts: inLine }));
}

/**
 * The line a row of regions makes, or null when it has fewer than two letters. Its letters are
 * gathered with the letters of other rows in its band (a descender like the y of "Primary" stands
 * lower), so the name has no hole where the frame could be mistaken for its end.
 */
function lineOf(row, parts) {
  const heights = row.map(heightOf).sort((a, b) => a - b);
  const usual = heights[Math.floor(heights.length / 2)];
  const cap = Math.max(...heights.filter((h) => h <= usual * 1.8));
  const isLetter = (p) => heightOf(p) >= cap * 0.45 && heightOf(p) <= cap * 1.15;
  const onRow = row.filter(isLetter);
  if (onRow.length < 2) return null;
  const bottoms = onRow.map((l) => l.y1).sort((a, b) => a - b);
  const baseline = bottoms[Math.floor(bottoms.length / 2)];
  const top = Math.min(...onRow.map((l) => l.y0));
  const height = baseline - top + 1;
  // Letters, dots and descenders lie inside the band from a little above the capitals to below the
  // baseline; a piece of the card's frame next to the name reaches out of it.
  const inBand = (p) => p.y0 >= top - height * 0.2 && p.y1 <= baseline + height * 0.4;
  const letters = mainCluster(parts.filter((p) => inBand(p) && isLetter(p)), cap);
  if (letters.length < 2) return null;
  const x0 = Math.min(...letters.map((l) => l.x0));
  const x1 = Math.max(...letters.map((l) => l.x1));
  const margin = height * 0.3;
  const inLine = parts.filter((p) => inBand(p) && p.x1 >= x0 - margin && p.x0 <= x1 + margin);
  return { top, baseline, x0: Math.min(...inLine.map((p) => p.x0)), x1: Math.max(...inLine.map((p) => p.x1)), parts: inLine.sort((a, b) => a.x0 - b.x0), letters: letters.length };
}

/** How much of line a's height and width lies inside line b's, the smaller of the two shares. */
function overlapShare(a, b) {
  const rows = Math.min(a.baseline, b.baseline) - Math.max(a.top, b.top) + 1;
  const columns = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + 1;
  if (rows <= 0 || columns <= 0) return 0;
  return Math.min(rows / (a.baseline - a.top + 1), columns / (a.x1 - a.x0 + 1));
}

/**
 * The letters of a line that belong to the name: split where the gap is wider than a capital is
 * high (the name never has such a gap, the card's frame is further out), the group with the most.
 */
function mainCluster(letters, capital) {
  const sorted = [...letters].sort((a, b) => a.x0 - b.x0);
  const groups = [];
  for (const letter of sorted) {
    const group = groups.at(-1);
    if (group && letter.x0 - Math.max(...group.map((l) => l.x1)) < capital * 1.2) group.push(letter);
    else groups.push([letter]);
  }
  return groups.reduce((best, group) => (group.length > best.length ? group : best), []);
}

/**
 * A line resized so its capitals are CAP high: { width, height: LINE_H, ink }. `scale` is the
 * factor from the area to the normalised line. Bilinear sampling.
 */
export function normaliseLine(area, line) {
  const scale = CAP / Math.max(1, line.baseline - line.top + 1);
  const width = Math.max(1, Math.round((line.x1 - line.x0 + 1) * scale));
  const ink = new Float32Array(width * LINE_H);
  for (let y = 0; y < LINE_H; y++) {
    for (let x = 0; x < width; x++) {
      const sx = line.x0 + (x + 0.5) / scale - 0.5;
      const sy = line.top + (y - CAP_TOP + 0.5) / scale - 0.5;
      ink[y * width + x] = sample(area, sx, sy);
    }
  }
  return { width, height: LINE_H, ink, scale };
}

function sample({ width, height, ink }, x, y) {
  if (x < -0.5 || y < -0.5 || x > width - 0.5 || y > height - 0.5) return 0;
  const cx = Math.min(width - 1, Math.max(0, x));
  const cy = Math.min(height - 1, Math.max(0, y));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const fx = cx - x0;
  const fy = cy - y0;
  const top = ink[y0 * width + x0] * (1 - fx) + ink[y0 * width + x1] * fx;
  const bottom = ink[y1 * width + x0] * (1 - fx) + ink[y1 * width + x1] * fx;
  return top * (1 - fy) + bottom * fy;
}

/** Ink parts of a normalised line merged into characters: parts that share most of their columns (an i and its dot) are one. */
export function charactersOf(line) {
  const parts = componentsOf(line).filter((p) => p.size > 1).sort((a, b) => a.x0 - b.x0);
  const chars = [];
  for (const part of parts) {
    const last = chars.at(-1);
    const shared = last ? Math.min(last.x1, part.x1) - Math.max(last.x0, part.x0) + 1 : 0;
    if (last && shared >= Math.min(last.x1 - last.x0 + 1, part.x1 - part.x0 + 1) * 0.5) {
      last.x0 = Math.min(last.x0, part.x0);
      last.x1 = Math.max(last.x1, part.x1);
      last.y0 = Math.min(last.y0, part.y0);
      last.y1 = Math.max(last.y1, part.y1);
    } else chars.push({ ...part });
  }
  return chars;
}

/** Columns x0..x1 of a normalised line as a glyph: { w, data } (LINE_H rows). */
export function cutGlyph(line, x0, x1) {
  const w = x1 - x0 + 1;
  const data = new Float32Array(w * LINE_H);
  for (let y = 0; y < LINE_H; y++) for (let x = 0; x < w; x++) data[y * w + x] = line.ink[y * line.width + x0 + x];
  return { w, data };
}

/** A model from its JSON (glyphs.json's `mods` or `arcanes`): ink stored as 0..255. */
export function glyphModel(json) {
  const glyph = ({ w, data }) => ({ w, data: Float32Array.from(data, (v) => v / 255) });
  return {
    gap: json.gap,
    space: json.space,
    unknown: glyph(json.unknown),
    glyphs: Object.fromEntries(Object.entries(json.glyphs).map(([char, g]) => [char, glyph(g)])),
  };
}

/**
 * A name drawn with the glyphs: { width, ink } of a normalised line. A character without a
 * template is drawn as a grey box of the usual glyph width, so an unknown letter costs the same in
 * every name that has it.
 */
export function renderName(text, model) {
  const pieces = [];
  let width = 0;
  for (const [i, char] of [...text].entries()) {
    if (char === ' ') {
      width += model.space;
      continue;
    }
    if (i > 0 && text[i - 1] !== ' ') width += model.gap;
    const glyph = model.glyphs[char] ?? model.unknown;
    pieces.push({ x: width, glyph });
    width += glyph.w;
  }
  const ink = new Float32Array(Math.max(1, width) * LINE_H);
  for (const { x, glyph } of pieces) {
    for (let y = 0; y < LINE_H; y++) {
      for (let gx = 0; gx < glyph.w; gx++) {
        const i = y * width + x + gx;
        ink[i] = Math.max(ink[i], glyph.data[y * glyph.w + gx]);
      }
    }
  }
  return { width: Math.max(1, width), ink };
}

/** A normalised line blurred with a [1 2 3 2 1] kernel both ways, so a stroke a pixel or two off still overlaps. */
export function blurred({ width, ink }) {
  const kernel = [1, 2, 3, 2, 1];
  const pass = (source, step, limit, at) => {
    const out = new Float32Array(source.length);
    for (let i = 0; i < source.length; i++) {
      const pos = at(i);
      let sum = 0;
      let weight = 0;
      for (let k = -2; k <= 2; k++) {
        if (pos + k < 0 || pos + k >= limit) continue;
        sum += source[i + k * step] * kernel[k + 2];
        weight += kernel[k + 2];
      }
      out[i] = sum / weight;
    }
    return out;
  };
  const across = pass(ink, 1, width, (i) => i % width);
  return { width, ink: pass(across, width, LINE_H, (i) => Math.floor(i / width)) };
}

/**
 * How well a drawn name fits a normalised line (both blurred), -1..1: the correlation of the two
 * after the drawn one is stretched to the line's width, less a penalty for a width that differs
 * (the line and the drawing have the same capital height, so the same name has about the same
 * width).
 */
export function fit(line, drawn) {
  const n = line.width * LINE_H;
  let sa = 0;
  let sb = 0;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let y = 0; y < LINE_H; y++) {
    for (let x = 0; x < line.width; x++) {
      const a = line.ink[y * line.width + x];
      const b = drawn.ink[y * drawn.width + Math.min(drawn.width - 1, Math.floor((x + 0.5) * drawn.width / line.width))];
      sa += a;
      sb += b;
      sab += a * b;
      saa += a * a;
      sbb += b * b;
    }
  }
  const cov = sab - sa * sb / n;
  const correlation = cov / Math.sqrt(Math.max(1e-9, (saa - sa * sa / n) * (sbb - sb * sb / n)));
  return correlation - Math.abs(Math.log(drawn.width / line.width)) * 1.5;
}

/** A blurred line's ink scaled to mean 0 and spread 1, so faint and bold text compare alike. */
export function standardised({ width, ink }) {
  let sum = 0;
  let squares = 0;
  for (const v of ink) {
    sum += v;
    squares += v * v;
  }
  const mean = sum / ink.length;
  const spread = Math.sqrt(Math.max(1e-9, squares / ink.length - mean * mean));
  return { width, ink: ink.map((v) => (v - mean) / spread) };
}

/**
 * How far a drawn name is from a line (both standardised), letting the columns of the drawing
 * stretch or shrink a little against the line's (dynamic time warping in a band of 12% of the
 * width), so a letter spaced a pixel wider than its template does not shift all that follow.
 * The mean squared difference per column and row along the best path: 0 for the same picture.
 */
export function distance(line, drawn) {
  const n = line.width;
  const m = drawn.width;
  const band = Math.ceil(Math.max(n, m) * 0.12) + 3;
  let previous = new Float64Array(m).fill(Infinity);
  let current = new Float64Array(m);
  for (let i = 0; i < n; i++) {
    current.fill(Infinity);
    const centre = Math.round(i * m / n);
    for (let j = Math.max(0, centre - band); j < Math.min(m, centre + band + 1); j++) {
      current[j] = columnCost(line, drawn, i, j) + (i === 0 && j === 0 ? 0 : bestStep(previous, current, i, j));
    }
    [previous, current] = [current, previous];
  }
  return previous[m - 1] / (Math.max(n, m) * LINE_H);
}

/** Squared difference of column i of the line and column j of the drawing. */
function columnCost(line, drawn, i, j) {
  let cost = 0;
  for (let y = 0; y < LINE_H; y++) {
    const d = line.ink[y * line.width + i] - drawn.ink[y * drawn.width + j];
    cost += d * d;
  }
  return cost;
}

/** A step that stretches one side (repeats a column) costs extra, so the path keeps to the diagonal. */
const STRETCH = 0.4 * LINE_H;

/** The cheapest way to reach (i, j): diagonally, or by stretching the line or the drawing. */
function bestStep(previous, current, i, j) {
  const diagonal = i > 0 && j > 0 ? previous[j - 1] : Infinity;
  const down = i > 0 ? previous[j] + STRETCH : Infinity;
  const across = j > 0 ? current[j - 1] + STRETCH : Infinity;
  return Math.min(diagonal, down, across);
}
