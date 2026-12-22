/**
 * Reading a Portau card's corner index (rank and the small pip below it) by template matching
 * (issue #310). The index sits in the top-left corner of every card, stays visible when the card
 * is half covered in a hand, and shows upright on a card turned upside down.
 *
 * A card is sampled through its outline into a window of "ink" (how far each pixel is from the
 * card's own paper colour, so lighting and white balance drop out). Each of the 56 official
 * cards gives a patch: its index, cut to the ink. A card is read by sliding every patch over the
 * window at a few scales and taking the best normalised correlation, so an outline a few pixels
 * off or a slightly different size does not matter.
 */

/** The window, in shares of the card's size from its top-left corner; reaches past the edge. */
const WINDOW = { u0: -0.08, u1: 0.34, v0: -0.06, v1: 0.38 };
/** Cells, about square on a card (409 x 573). */
export const WINDOW_W = 63;
export const WINDOW_H = 88;
const INK = 0.32;
const SCALES = [0.6, 0.7, 0.8, 0.9, 1, 1.12, 1.25];

const pixel = (img, x, y) => {
  const cx = Math.min(img.width - 1, Math.max(0, Math.round(x)));
  const cy = Math.min(img.height - 1, Math.max(0, Math.round(y)));
  const i = (cy * img.width + cx) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
};

/** The point at (u, v) in [0, 1]² of a quad [top-left, top-right, bottom-right, bottom-left]. */
export function inQuad(quad, u, v) {
  const [a, b, c, d] = quad;
  const top = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
  const bottom = [d[0] + (c[0] - d[0]) * u, d[1] + (c[1] - d[1]) * u];
  return [top[0] + (bottom[0] - top[0]) * v, top[1] + (bottom[1] - top[1]) * v];
}

/** The card's paper: the mean of the brighter half of samples from its middle. */
function paperColour(img, quad) {
  const samples = Array.from({ length: 12 * 16 }, (_, i) => pixel(img, ...inQuad(quad, 0.1 + 0.8 * (i % 12) / 11, 0.1 + 0.8 * Math.floor(i / 12) / 15)))
    .filter((s) => s[3] >= 128)
    .sort((a, b) => b[0] + b[1] + b[2] - (a[0] + a[1] + a[2]));
  const bright = samples.slice(0, Math.max(1, Math.floor(samples.length / 2)));
  return [0, 1, 2].map((c) => bright.reduce((sum, s) => sum + s[c], 0) / bright.length);
}

/** Ink of the card's corner window: WINDOW_W x WINDOW_H values 0..1 (outside the image and transparent count as paper). */
export function windowInk(img, quad) {
  const paper = paperColour(img, quad);
  const ink = new Float32Array(WINDOW_W * WINDOW_H);
  for (let y = 0; y < WINDOW_H; y++) {
    for (let x = 0; x < WINDOW_W; x++) {
      const u = WINDOW.u0 + (WINDOW.u1 - WINDOW.u0) * (x + 0.5) / WINDOW_W;
      const v = WINDOW.v0 + (WINDOW.v1 - WINDOW.v0) * (y + 0.5) / WINDOW_H;
      const [px, py] = inQuad(quad, u, v);
      const outside = px < 0 || py < 0 || px >= img.width || py >= img.height;
      const [r, g, b, alpha] = pixel(img, px, py);
      ink[y * WINDOW_W + x] = outside || alpha < 128 ? 0 : Math.min(1, Math.hypot(r - paper[0], g - paper[1], b - paper[2]) / 160);
    }
  }
  return ink;
}

/**
 * Share of the card's middle (the inner 60%) that is ink: a number card is mostly white around its
 * one big rank and suit symbol; a Joker or a face card is covered in artwork.
 */
export function artShare(img, quad) {
  const paper = paperColour(img, quad);
  let inked = 0;
  for (let i = 0; i < 400; i++) {
    const [r, g, b] = pixel(img, ...inQuad(quad, 0.2 + 0.6 * (i % 20) / 19, 0.2 + 0.6 * Math.floor(i / 20) / 19));
    if (Math.hypot(r - paper[0], g - paper[1], b - paper[2]) > 80) inked++;
  }
  return inked / 400;
}

/**
 * Whether the index ink is red (Suns, Moons) rather than blue (Blooms, Cores), from how the
 * inked pixels of the index corner differ from the paper: red ink keeps red and loses blue.
 */
export function redInk(img, quad) {
  const paper = paperColour(img, quad);
  let lean = 0;
  for (let i = 0; i < 400; i++) {
    const [r, g, b] = pixel(img, ...inQuad(quad, 0.02 + 0.15 * (i % 20) / 19, 0.02 + 0.2 * Math.floor(i / 20) / 19));
    if (Math.hypot(r - paper[0], g - paper[1], b - paper[2]) > 80) lean += (r - paper[0]) - (b - paper[2]);
  }
  return lean > 0;
}

// ------------------------------------------------------------------------------------- patches

/** Connected blobs of ink (4-neighbour) with their boxes. */
function blobs(ink) {
  const seen = new Uint8Array(ink.length);
  const found = [];
  for (let start = 0; start < ink.length; start++) {
    if (ink[start] <= INK || seen[start]) continue;
    const pixels = grow(ink, seen, start);
    const xs = pixels.map((i) => i % WINDOW_W);
    const ys = pixels.map((i) => Math.floor(i / WINDOW_W));
    found.push({ x0: Math.min(...xs), x1: Math.max(...xs) + 1, y0: Math.min(...ys), y1: Math.max(...ys) + 1, n: pixels.length });
  }
  return found;
}

/** The inked cells connected to `start`, marked in `seen`. */
function grow(ink, seen, start) {
  const pixels = [start];
  seen[start] = 1;
  for (let k = 0; k < pixels.length; k++) {
    const i = pixels[k];
    const x = i % WINDOW_W;
    const next = [x > 0 ? i - 1 : -1, x < WINDOW_W - 1 ? i + 1 : -1, i - WINDOW_W, i + WINDOW_W];
    for (const j of next) {
      if (j < 0 || j >= ink.length || seen[j] || ink[j] <= INK) continue;
      seen[j] = 1;
      pixels.push(j);
    }
  }
  return pixels;
}

const union = (a, b) => ({ x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), y0: Math.min(a.y0, b.y0), y1: Math.max(a.y1, b.y1) });
const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/**
 * The index on a clean card (an official image): the glyph nearest the top-left, the glyphs on its
 * line (the 1 and 0 of a 10), and the blob just below (the pip, or the O of JOKER).
 */
function indexBox(ink) {
  // Not specks, and not the long thin border line of the official images.
  const found = blobs(ink).filter((b) => b.n >= 4 && b.y1 - b.y0 >= 4 && b.y1 - b.y0 < WINDOW_H * 0.5 && b.x1 - b.x0 < WINDOW_W * 0.5);
  const anchor = found.reduce((best, b) => (b.x0 + b.y0 < best.x0 + best.y0 ? b : best));
  const height = anchor.y1 - anchor.y0;
  let box = anchor;
  for (const b of found) {
    if (overlap(b.y0, b.y1, anchor.y0, anchor.y1) > height * 0.5 && b.x0 >= anchor.x0 && b.x0 - box.x1 < height * 0.5) box = union(box, b);
  }
  const under = found.filter((b) => b.y0 >= box.y1 - 1 && b.y0 - box.y1 < height * 0.9 && overlap(b.x0, b.x1, box.x0, box.x1) > 0);
  if (under.length) box = union(box, under.reduce((top, b) => (b.y0 < top.y0 ? b : top)));
  return box;
}

/** A matching patch from a clean card's window: its index plus one cell of paper around it. */
export function patchFrom(ink) {
  const box = indexBox(ink);
  const [x0, y0] = [Math.max(0, box.x0 - 1), Math.max(0, box.y0 - 1)];
  const [w, h] = [Math.min(WINDOW_W, box.x1 + 1) - x0, Math.min(WINDOW_H, box.y1 + 1) - y0];
  const data = Array.from({ length: w * h }, (_, i) => ink[(y0 + Math.floor(i / w)) * WINDOW_W + x0 + (i % w)]);
  return { w, h, x: x0, y: y0, data: normalise(data) };
}

/** Zero mean, unit length (so a dot product is the normalised correlation). */
function normalise(values) {
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const centred = values.map((v) => v - mean);
  const length = Math.sqrt(centred.reduce((sum, v) => sum + v * v, 0)) || 1;
  return centred.map((v) => Math.round(v / length * 10000) / 10000);
}

// ------------------------------------------------------------------------------------- matching

/** Normalised correlation of the patch with the window at (x, y), patch cells `scale` window cells wide. */
function score(ink, patch, { x: x0, y: y0, scale }) {
  const { w, h, data } = patch;
  // Window columns once per placement, not once per pixel.
  const columns = new Int32Array(w);
  for (let px = 0; px < w; px++) columns[px] = Math.min(WINDOW_W - 1, Math.round(x0 + px * scale));
  let sum = 0;
  let sumSq = 0;
  let dot = 0;
  for (let py = 0; py < h; py++) {
    const row = Math.min(WINDOW_H - 1, Math.round(y0 + py * scale)) * WINDOW_W;
    const at = py * w;
    for (let px = 0; px < w; px++) {
      const value = ink[row + columns[px]];
      sum += value;
      sumSq += value * value;
      dot += value * data[at + px];
    }
  }
  // A floor, so an almost blank stretch of paper cannot win by dividing by almost nothing.
  const spread = Math.sqrt(Math.max(1, sumSq - sum * sum / (w * h)));
  return dot / spread;
}

/**
 * Best correlation of one patch near where the index belongs: a coarse search every `step` cells,
 * then the cells around the best.
 */
function bestPlacement(ink, patch, step) {
  // Thin strokes give a sharp peak that the coarse grid can step over: refine around the few best
  // coarse placements, each at its own and the neighbouring scales (#314: a Joker in hand scored
  // 0.51 with only the best one refined, 0.81 at its peak).
  const coarse = coarsePlacements(patch, step).map((at) => ({ ...at, value: score(ink, patch, at) }))
    .sort((a, b) => b.value - a.value).slice(0, REFINED);
  let best = coarse[0];
  const near = Math.floor(step / 2) + 1;
  const neighbours = (at) => {
    const k = SCALES.indexOf(at.scale);
    return SCALES.slice(Math.max(0, k - 1), k + 2).map((scale) => ({ ...at, scale }));
  };
  // Neighbouring starts overlap: each placement is scored once.
  const seen = new Set();
  for (const start of coarse.flatMap(neighbours)) {
    for (let dy = -near; dy <= near; dy++) {
      for (let dx = -near; dx <= near; dx++) {
        const at = { x: Math.max(0, start.x + dx), y: Math.max(0, start.y + dy), scale: start.scale };
        const key = `${String(at.x)},${String(at.y)},${String(at.scale)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const value = score(ink, patch, at);
        if (value > best.value) best = { ...at, value };
      }
    }
  }
  return best.value;
}

const REFINED = 4;

/** Every `step` cells around the patch's place on the official card (more room down and right: outlines start early), at each scale. */
function coarsePlacements(patch, step) {
  const out = [];
  for (const scale of SCALES) {
    const [xMax, yMax] = [WINDOW_W - patch.w * scale, WINDOW_H - patch.h * scale];
    for (let y = Math.max(0, patch.y - 12); y <= Math.min(yMax, patch.y + 26); y += step) {
      for (let x = Math.max(0, patch.x - 12); x <= Math.min(xMax, patch.x + 22); x += step) out.push({ x, y, scale });
    }
  }
  return out;
}

/**
 * The card's kind from its window: { kind, score, margin, scores } (margin: lead over the best
 * other kind; scores: the best correlation of every kind).
 */
export function classify(ink, templates) {
  const best = new Map();
  for (const { kind, patch } of templates) {
    const value = bestPlacement(ink, patch, 3);
    if (value > (best.get(kind) ?? -2)) best.set(kind, value);
  }
  const ranked = [...best.entries()].sort((a, b) => b[1] - a[1]);
  return { kind: ranked[0][0], score: ranked[0][1], margin: ranked[0][1] - (ranked[1]?.[1] ?? -1), scores: best };
}
