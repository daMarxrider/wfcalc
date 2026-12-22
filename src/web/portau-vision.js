/**
 * Reads a Portau match from a photo or screenshot (issue #310), in the browser, no dependencies.
 *
 *   1. Card paper: bright, low-saturation pixels (the cards are cream; the table is red, the slots dark).
 *   2. Connected regions of paper, grouped into rows by height: the opponent's hand on top, the board
 *      in the middle, your hand at the bottom (the in-game layout).
 *   3. A hand that overlaps into one region is cut into its cards; a hand holds 4 cards.
 *      Board cards are tilted, so each is read through its four corners.
 *   4. Each card's corner index is matched against the 56 official cards (portau-glyphs.js;
 *      templates.json from tools/portau-templates.ts). Suits are ignored: only the rank (or Joker) counts.
 * A board card's rank is its slot; a Joker's slot comes from where it sits between the others.
 * Scores, trades and whose turn it is are not read: the advisor asks for them.
 */
import { JOKER, RANKS, SLOTS } from './portau-game.js';

import { artShare, classify, inQuad, redInk, windowInk } from './portau-glyphs.js';

const ASPECT = 409 / 573;
const HAND_SIZE = 4;

let templates = null;
/** Sets the templates: [{ kind, suit, patch }] (tests; the browser loads templates.json). */
export function useTemplates(list) {
  templates = list;
}
async function loadTemplates() {
  templates ??= await (await fetch(new URL('./portau/templates.json', import.meta.url))).json();
  return templates;
}

const pixel = (img, x, y) => {
  const cx = Math.min(img.width - 1, Math.max(0, Math.round(x)));
  const cy = Math.min(img.height - 1, Math.max(0, Math.round(y)));
  const i = (cy * img.width + cx) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
};

// ------------------------------------------------------------------------------------- finding cards

/** Card paper mask at a working scale: bright, low-saturation, warm (cream, not the bluish glow). */
function paperMask(img, scale) {
  const width = Math.max(1, Math.round(img.width * scale));
  const height = Math.max(1, Math.round(img.height * scale));
  const light = new Float32Array(width * height);
  const paperish = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(img, (x + 0.5) / scale, (y + 0.5) / scale);
      const max = Math.max(r, g, b);
      light[y * width + x] = (r + g + b) / 3;
      paperish[y * width + x] = max && (max - Math.min(r, g, b)) / max < 0.34 ? 1 : 0;
    }
  }
  const sorted = Float32Array.from(light).sort();
  const threshold = 0.66 * sorted[Math.floor(sorted.length * 0.995)];
  const mask = Uint8Array.from(paperish, (ok, i) => (ok && light[i] > threshold ? 1 : 0));
  // Close (grow, then shrink): fills the art of the face cards and Jokers into their card.
  return { mask: open3(open3(mask, width, height, 1), width, height, 0), width, height };
}

/** One step of a 3x3 erosion (grow 0) or dilation (grow 1). */
function open3(mask, width, height, grow) {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) out[y * width + x] = touches({ mask, width, height }, x, y, grow) ? grow : 1 - grow;
  }
  return out;
}

/** Whether any pixel in the 3x3 around (x, y) has the value (edges repeat outward). */
function touches({ mask, width, height }, x, y, value) {
  for (let dy = -1; dy <= 1; dy++) {
    const row = Math.min(height - 1, Math.max(0, y + dy)) * width;
    for (let dx = -1; dx <= 1; dx++) if (mask[row + Math.min(width - 1, Math.max(0, x + dx))] === value) return true;
  }
  return false;
}

/** Connected regions (4-neighbour) of the mask, as lists of pixel indices. */
function regions({ mask, width }) {
  const label = new Int32Array(mask.length).fill(-1);
  const found = [];
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] && label[start] < 0) found.push(flood({ mask, width, label }, start, found.length));
  }
  return found;
}

/**
 * A region with its enclosed holes filled in. The art of a face card or Joker is not paper, so its
 * middle can be hollow, enclosed by the paper border; counted filled, the card is as solid as the
 * card it is (#314: a King on the board in a desktop screenshot was too hollow to count as a card).
 */
function withHoles(pixels, width) {
  const xs = pixels.map((i) => i % width);
  const ys = pixels.map((i) => Math.floor(i / width));
  const [x0, y0] = [Math.min(...xs) - 1, Math.min(...ys) - 1];
  const [w, h] = [Math.max(...xs) - x0 + 2, Math.max(...ys) - y0 + 2];
  // Flood the outside from the box's frame (one pixel beyond the region); what it cannot reach is the region or a hole.
  const outside = new Uint8Array(w * h);
  for (const i of pixels) outside[(Math.floor(i / width) - y0) * w + (i % width) - x0] = 2;
  const queue = [0];
  outside[0] = 1;
  for (let k = 0; k < queue.length; k++) {
    const i = queue[k];
    const x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (j < 0 || j >= outside.length || outside[j]) continue;
      outside[j] = 1;
      queue.push(j);
    }
  }
  const filled = [];
  outside.forEach((v, i) => {
    if (v !== 1) filled.push((y0 + Math.floor(i / w)) * width + x0 + (i % w));
  });
  // A card's art is at most about half of it (filled, a King grows 1.5x); a thin ring such as a
  // player's portrait frame grows about 6x and must stay a ring, or it passes for a card.
  return filled.length <= pixels.length * HOLE_GROWTH ? filled : pixels;
}

const HOLE_GROWTH = 2.5;

/** The pixels connected to `start`, labelled `id`. */
function flood({ mask, width, label }, start, id) {
  const pixels = [start];
  label[start] = id;
  for (let k = 0; k < pixels.length; k++) {
    const i = pixels[k];
    const x = i % width;
    const neighbours = [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width];
    for (const j of neighbours) {
      if (j < 0 || j >= mask.length || !mask[j] || label[j] >= 0) continue;
      label[j] = id;
      pixels.push(j);
    }
  }
  return pixels;
}

/**
 * A region's outline: bounding box, area and its smallest rotated rectangle (in image pixels).
 * The core is trimmed from `solid`, the region with its enclosed holes filled: a face card's or
 * Joker's art leaves its rows no fuller than the slot's tips, which then were not cut off (#314).
 */
function outline(pixels, width, scale, solid = pixels) {
  const toPoints = (list) => list.filter((_, k) => list.length < 6000 || k % Math.ceil(list.length / 6000) === 0)
    .map((i) => [(i % width + 0.5) / scale, (Math.floor(i / width) + 0.5) / scale]);
  const points = toPoints(pixels);
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  // The whole region for a hand (its fanned top is ragged); the trimmed core for a board card.
  return { area: pixels.length / scale ** 2, box, ...fitRect(points), core: fitRect(trimToCore(toPoints(solid))) };
}

/**
 * Keeps the solid core of a region: in its own axes, the longest run of rows (then columns) that
 * are at least 55% as full as the fullest. Cuts off the bright tips of a board slot under a card.
 * The 40 bins along the axis are cheap and fine enough at card size.
 */
function trimToCore(points) {
  let kept = points;
  for (const axis of [1, 0]) {
    const { deg } = fitRect(kept);
    const [c, s] = [Math.cos(deg * Math.PI / 180), Math.sin(deg * Math.PI / 180)];
    const along = kept.map(([x, y]) => (axis ? y * c - x * s : x * c + y * s));
    const [lo, hi] = [Math.min(...along), Math.max(...along)];
    const bins = new Array(BINS).fill(0);
    const bin = (value) => Math.min(BINS - 1, Math.floor((value - lo) / (hi - lo || 1) * BINS));
    for (const value of along) bins[bin(value)]++;
    const [from, to] = fullestRun(bins);
    kept = kept.filter((_, k) => bin(along[k]) >= from && bin(along[k]) <= to);
  }
  return kept.length > points.length * 0.4 ? kept : points;
}

const BINS = 40;

/** The longest run of bins at least 55% of the fullest bin: [first, last]. */
function fullestRun(bins) {
  const floor = Math.max(...bins) * 0.55;
  let best = [0, BINS - 1];
  let start = -1;
  for (let i = 0; i <= BINS; i++) {
    if (i < BINS && bins[i] >= floor) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      if (i - 1 - start > best[1] - best[0] || best[1] - best[0] === BINS - 1) best = [start, i - 1];
      start = -1;
    }
  }
  return best;
}

/**
 * The smallest rectangle around the points, turned at most 45°: its corners as a quad
 * [top-left, top-right, bottom-right, bottom-left] and its size along its own axes.
 */
function fitRect(points) {
  const extent = (deg) => {
    const [c, s] = [Math.cos(deg * Math.PI / 180), Math.sin(deg * Math.PI / 180)];
    let [u0, u1, v0, v1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const [x, y] of points) {
      const u = x * c + y * s;
      const v = y * c - x * s;
      [u0, u1, v0, v1] = [Math.min(u0, u), Math.max(u1, u), Math.min(v0, v), Math.max(v1, v)];
    }
    return { deg, c, s, u0, u1, v0, v1, area: (u1 - u0) * (v1 - v0) };
  };
  let best = extent(0);
  const smaller = (a, b) => (b.area < a.area ? b : a);
  for (let deg = -45; deg <= 45; deg += 1.5) best = smaller(best, extent(deg));
  for (let deg = best.deg - 1.5; deg <= best.deg + 1.5; deg += 0.25) best = smaller(best, extent(deg));
  const { c, s, u0, u1, v0, v1 } = best;
  const corner = (u, v) => [u * c - v * s, u * s + v * c];
  return { quad: [corner(u0, v0), corner(u1, v0), corner(u1, v1), corner(u0, v1)], size: { w: u1 - u0, h: v1 - v0 }, deg: best.deg };
}

/** Card-sized regions only: big enough, and roughly card-shaped or a row of overlapping cards. */
export function cardRegions(img) {
  return cardShaped(img).map((region) => ({ ...region, colour: colourShare(img, region.quad) }));
}

/** Share of strongly coloured samples inside a quad: a card is mostly white, a portrait is not. */
function colourShare(img, quad) {
  let coloured = 0;
  for (let i = 0; i < 100; i++) {
    const [r, g, b] = pixel(img, ...inQuad(quad, 0.1 + 0.8 * (i % 10) / 9, 0.1 + 0.8 * Math.floor(i / 10) / 9));
    const max = Math.max(r, g, b);
    if (max && (max - Math.min(r, g, b)) / max > 0.5) coloured++;
  }
  return coloured / 100;
}

/**
 * Card-shaped regions, found twice: a first look at 900 pixels measures the cards, then the
 * search runs at the scale where a card is about CARD_PX tall, so near and far photos look alike.
 */
function cardShaped(img) {
  const first = shapedAt(img, Math.min(1, 900 / Math.max(img.width, img.height)));
  // The trimmed core: a board card's region also holds the bright tips of its slot.
  const height = median(first.map((r) => r.core.size.h));
  return height ? shapedAt(img, Math.min(1, CARD_PX / height)) : first;
}

const CARD_PX = 70;

/**
 * Solid enough to be a card: 30% of its upright box (a board card with the diamond tips of its
 * slot), or 45% of its turned rectangle (a tilted card, which fills little of an upright box).
 */
const filled = (r) => r.area > r.box.w * r.box.h * 0.3 || r.area > r.size.w * r.size.h * 0.45;

function shapedAt(img, scale) {
  const mask = paperMask(img, scale);
  // The area and the core count enclosed holes (a face card's art); the outline stays on the paper itself.
  const measure = (pixels) => {
    const solid = withHoles(pixels, mask.width);
    return { ...outline(pixels, mask.width, scale, solid), area: solid.length / scale ** 2 };
  };
  const big = regions(mask).map((pixels) => ({ pixels, region: measure(pixels) }))
    .filter(({ region }) => region.area > (12 / scale) ** 2 * 4);
  // The typical card height from the trimmed cores (a board card's region also holds its slot's
  // tips). A region may pass on its core or its full height: trimming cuts a card with a big red
  // symbol short, and a far card is short in full.
  const height = median(big.map(({ region }) => region.core.size.h));
  const cardTall = (h) => h > height * 0.55 && h < height * 2.5;
  const shaped = (r) => (cardTall(r.core.size.h) || cardTall(r.box.h))
    && r.size.w > r.size.h * 0.4 && r.core.size.h > r.core.size.w * 0.25;
  return big.flatMap(({ pixels, region }) => {
    if (shaped(region) && filled(region)) return [region];
    // Too sparse: a board card next to the table's bright edge is joined to it by thin glow lines
    // and slot outlines. Cut the thin lines and keep a part that is a whole card on its own.
    return withoutThinLines(pixels, mask).map(measure)
      .filter((part) => shaped(part) && filled(part) && cardTall(part.size.h) && cardShapedRect(part.size));
  });
}

/**
 * Roughly a card's proportions (0.71): a slanted card in a photo fills a squarer rectangle (up to
 * 1.03 seen), while the pieces of cut glow lines are bars (below 0.45 or above 2.5).
 */
const cardShapedRect = ({ w, h }) => w / h > 0.55 && w / h < 1.15;

/** The parts of one region left after an opening (shrink, then grow) cuts its lines thinner than 5 pixels. */
function withoutThinLines(pixels, { width, height }) {
  let mask = new Uint8Array(width * height);
  for (const i of pixels) mask[i] = 1;
  for (let i = 0; i < 2; i++) mask = open3(mask, width, height, 0);
  for (let i = 0; i < 2; i++) mask = open3(mask, width, height, 1);
  return regions({ mask, width });
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
};

/** Rows of regions by their vertical centre, top to bottom. */
export function rows(found) {
  // Turn the centres by the photo's tilt (the cards' typical angle), so a row runs level.
  const tilt = median(found.map((r) => r.deg)) * Math.PI / 180;
  const level = found.map((r) => {
    const [x, y] = [r.box.x + r.box.w / 2, r.box.y + r.box.h / 2];
    return { region: r, x: x * Math.cos(tilt) + y * Math.sin(tilt), y: y * Math.cos(tilt) - x * Math.sin(tilt) };
  });
  // Neighbours less than half a card apart in height share a row (a slanted row chains through).
  const gap = median(found.map((r) => r.size.h)) * 0.5;
  const group = level.map((_, i) => i);
  const root = (i) => {
    let at = i;
    while (group[at] !== at) at = group[at];
    return at;
  };
  for (let i = 0; i < level.length; i++) {
    for (let j = i + 1; j < level.length; j++) if (Math.abs(level[i].y - level[j].y) < gap) group[root(i)] = root(j);
  }
  const byRow = new Map();
  level.forEach((item, i) => byRow.set(root(i), [...(byRow.get(root(i)) ?? []), item]));
  const mean = (items) => items.reduce((sum, item) => sum + item.y, 0) / items.length;
  return [...byRow.values()].sort((a, b) => mean(a) - mean(b)).map((items) => items.sort((a, b) => a.x - b.x).map((item) => ({ ...item.region, along: item.x })));
}

// ------------------------------------------------------------------------------------- reading

/**
 * A hand's cards lie close together: split the row where the gap is wider than 2.5 cards and keep
 * the biggest group (drops the avatar frame or score text that can sit level with a hand).
 */
function tightest(row) {
  if (!row.length) return row;
  const width = median(row.map((r) => r.size.h * ASPECT));
  const groups = [[row[0]]];
  for (let i = 1; i < row.length; i++) {
    const gap = row[i].box.x - (row[i - 1].box.x + row[i - 1].box.w);
    if (gap > width * 2.5) groups.push([]);
    groups.at(-1).push(row[i]);
  }
  const span = (group) => group.reduce((sum, r) => sum + r.box.w, 0);
  return groups.reduce((best, group) => (span(group) > span(best) ? group : best), groups[0]);
}

/**
 * Separate cards in a hand are evenly spaced; where one was not found (a glow across it), the gap
 * is about two spacings wide: put a card there, shifted from its left neighbour.
 */
function withGapsFilled(row) {
  if (!row.length) return row;
  const width = median(row.map((r) => r.size.h * ASPECT));
  if (row.length >= HAND_SIZE || row.some((r) => r.size.w > width * 1.4)) return row;
  const centre = (r) => r.box.x + r.box.w / 2;
  const steps = row.slice(1).map((r, i) => centre(r) - centre(row[i]));
  const step = Math.min(...steps);
  const out = [row[0]];
  for (let i = 1; i < row.length; i++) {
    const missing = Math.round(steps[i - 1] / step) - 1;
    for (let k = 1; k <= missing && out.length + row.length - i < HAND_SIZE; k++) out.push(shifted(row[i - 1], step * k));
    out.push(row[i]);
  }
  return out;
}

const shifted = (region, dx) => ({
  ...region, box: { ...region.box, x: region.box.x + dx }, quad: region.quad.map(([x, y]) => [x + dx, y]),
});

/** Cuts a hand row into cards: [{ quad, visible }] left to right; a hand holds four. */
export function handCards(found) {
  // The player portraits sit level with the hands; they are colourful, cards are mostly white.
  const row = withGapsFilled(tightest(found.filter((r) => r.colour <= 0.5)));
  const widths = row.map((r) => r.size.w / (r.size.h * ASPECT));
  const counts = row.map(() => 1);
  for (let extra = HAND_SIZE - row.length; extra > 0; extra--) {
    const widest = widths.map((w, i) => w - counts[i]).reduce((best, w, i, all) => (w > all[best] ? i : best), 0);
    counts[widest]++;
  }
  return row.flatMap((region, i) => splitRegion(region, counts[i]));
}

/** `n` overlapping cards in one region, each covering the next one's left part. */
function splitRegion(region, n) {
  if (n === 1) return [{ quad: region.quad }];
  const [tl, tr, br, bl] = region.quad;
  const cardShare = Math.min(1, (region.size.h * ASPECT) / region.size.w);
  const step = n > 1 ? (1 - cardShare) / (n - 1) : 0;
  return Array.from({ length: n }, (_, i) => {
    const from = i * step;
    const to = from + cardShare;
    const at = (u) => [inQuad([tl, tr, br, bl], u, 0), inQuad([tl, tr, br, bl], u, 1)];
    const [top0, bottom0] = at(from);
    const [top1, bottom1] = at(to);
    return { quad: [top0, top1, bottom1, bottom0], visible: i === n - 1 ? 1 : Math.min(1, step / cardShare), x: region.box.x };
  });
}

function readCard(img, quad, list) {
  const red = redInk(img, quad);
  const sameColour = list.filter((t) => t.kind === JOKER || RED_SUITS.has(t.suit) === red);
  return classify(windowInk(img, quad), sameColour);
}

/**
 * A card in hand. Your hand is fanned, so its outer cards are turned a few degrees while their
 * slice of the hand is upright; an unsure read is tried turned both ways and the best match kept
 * (#314: a Joker at the right end of the hand matched 0.56 upright, 0.73 turned 4 degrees).
 */
const readHandCard = (img, quad, list) => bestTurned((q) => readCard(img, q, list), quad, FAN_TURNS);

const FAN_TURNS = [-4, 4];

/**
 * An unsure read tried again with the quad turned by each of `turns` degrees: the best turned read
 * that is sure and matches better, else the upright read (a turned read that is unsure too would
 * only trade one guess for another, as a K on the board read as a 6 at a slightly better score did).
 */
function bestTurned(read, quad, turns, upright = read(quad)) {
  if (upright.margin >= UNSURE) return upright;
  return turns.map((deg) => read(turned(quad, deg)))
    .filter((card) => card.margin >= UNSURE && card.score > upright.score)
    .reduce((best, card) => (card.score > best.score ? card : best), upright);
}

/** The quad turned `deg` degrees (clockwise on screen) about its centre. */
function turned(quad, deg) {
  const [cx, cy] = [quad.reduce((sum, p) => sum + p[0], 0) / 4, quad.reduce((sum, p) => sum + p[1], 0) / 4];
  const [c, s] = [Math.cos(deg * Math.PI / 180), Math.sin(deg * Math.PI / 180)];
  return quad.map(([x, y]) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c]);
}

/** A board card's index. The glow of its slot tints the paper, so its ink colour is not trusted. */
const readBoardInk = (img, quad, list) => classify(windowInk(img, quad), list);

/**
 * A board card lies slanted on its slot, so its fitted outline can be turned off its print: an
 * unsure read is tried again turned (#314: a J read as a 7 upright, as a J at 0.77 turned 8 degrees).
 * Only where the read counts: with no line from position to slot yet, every unsure card (the line
 * is fitted from the reads); with a line, the cards on J, Q and K, whose kind the read decides (on a
 * number slot the line and the artwork decide).
 */
function rereadBoard(img, cards, list) {
  const line = slotLine(cards);
  return cards.map((card) => {
    if (card.margin >= UNSURE || (line && slotOf(card, line) !== null && slotOf(card, line) < FIRST_FACE)) return card;
    return { ...card, ...bestTurned((q) => readBoardInk(img, q, list), card.quad, BOARD_TURNS, card) };
  });
}

const BOARD_TURNS = [-8, 8];

/**
 * A board card's outline cut to the row's card height when it is much taller. The glow strip in
 * the middle of the table can join the card above it, and the strip is full enough to survive the
 * core trim: in a 4K screenshot an 8 measured 156 pixels tall against 92, and the strip then read
 * as a Joker's artwork. Of the top and the bottom window, the one with less ink is the paper.
 */
function cardWindow(img, core, rowHeight) {
  if (!rowHeight || core.size.h <= rowHeight * TALL) return core.quad;
  const [tl, tr, br, bl] = core.quad;
  const k = rowHeight / core.size.h;
  const towards = (from, to) => [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k];
  const top = [tl, tr, towards(tr, br), towards(tl, bl)];
  const bottom = [towards(bl, tl), towards(br, tr), br, bl];
  return artShare(img, top) <= artShare(img, bottom) ? top : bottom;
}

const TALL = 1.3;

const RED_SUITS = new Set(['sun', 'moon']);

/**
 * Slots of the board cards. The slots are evenly spaced, so a line from position to slot is fitted
 * through the cards read as ranks (robustly: the pair that most others agree with). Each card is
 * then on its slot, and is either that rank or a Joker: whichever of the two matched better.
 */
export function placeBoard(read, notes) {
  const board = Array(SLOTS).fill(null);
  const line = slotLine(read);
  for (const card of read) {
    const slot = slotOf(card, line);
    if (slot === null) notes.push('could not tell which slot a board card is on: set it by hand');
    else if (!line && slot < FIRST_FACE && card.art > JOKER_ART) {
      // Placed by its own read alone, but covered in artwork: a misread face card or Joker, so
      // neither its slot nor its kind is known (#314: a lone J was read as a Joker on slot 7).
      notes.push(`a board card read as ${RANKS[slot]} has the artwork of a face card or Joker: set it by hand`);
    } else if (board[slot] !== null) notes.push(`two cards read on slot ${RANKS[slot]}`);
    else board[slot] = boardKind(card, slot, notes);
  }
  return board;
}

/** A card's slot from the line (with no line, its own rank; a Joker then has none); null if off the board. */
function slotOf(card, line) {
  // `|| 0`: a card just left of slot A's centre rounds to -0, which would land on the board as its kind.
  const slot = line ? Math.round(slotAt(line, card.along)) || 0 : card.kind;
  return slot >= 0 && slot < SLOTS ? slot : null;
}

/** The slot's rank or a Joker. On a face slot the index decides, so an unsure read there is noted. */
function boardKind(card, slot, notes) {
  const kind = isJoker(card, slot) ? JOKER : slot;
  if (card.margin < UNSURE && slot >= FIRST_FACE) notes.push(`the card on slot ${RANKS[slot]} (read as ${kind === JOKER ? 'Joker' : RANKS[slot]})`);
  return kind;
}

/**
 * On a number slot (A to 10) a card covered in artwork is a Joker: number cards are mostly white
 * (photos: up to 0.31 of the middle inked, Jokers from 0.41). On J, Q and K, artwork tells nothing,
 * so the index decides.
 */
function isJoker(card, slot) {
  if (slot < FIRST_FACE) return card.art > JOKER_ART;
  return (card.scores.get(JOKER) ?? -2) > (card.scores.get(slot) ?? -2);
}

const FIRST_FACE = 10;
const JOKER_ART = 0.36;

/**
 * slot = a + b * position, from the pair of rank reads that the most other reads agree with (on a
 * tie, the better matched ones). In photos, slots sit 1.31 to 1.37 card widths apart: a line much
 * off that comes from misreads. With 4 or more agreeing reads the line is refitted through all of
 * them, bent for perspective (see perspectiveFit).
 */
function slotLine(read) {
  const anchors = read.filter((c) => c.kind !== JOKER);
  const width = median(read.map((c) => c.width));
  let best = null;
  for (const p of anchors) {
    for (const q of anchors) {
      if (q.kind <= p.kind || q.along <= p.along) continue;
      const b = (q.kind - p.kind) / (q.along - p.along);
      if (1 / b < width * 1.1 || 1 / b > width * 1.65) continue;
      const a = p.kind - b * p.along;
      const agreeing = anchors.filter((c) => Math.abs(a + b * c.along - c.kind) < 0.35);
      const support = agreeing.length + agreeing.reduce((sum, c) => sum + c.score, 0) / 100;
      if (!best || support > best.support) best = { a, b, support, agreeing };
    }
  }
  if (!best || best.support < 2) return anchoredLine(read, anchors);
  const { agreeing, ...line } = best;
  return (agreeing.length >= 4 && perspectiveFit(agreeing, line)) || line;
}

/**
 * With two or more board cards but no pair of reads that agree (early in a match, a misread or two
 * among three cards), the surest read alone fixes the line, the slots a typical spacing apart. A
 * 4K screenshot: A, 8 and Q down, the A read as a K and the Q as a 9, so each landed on the slot
 * of its own misread; anchored on the 8, they land on A and Q.
 */
function anchoredLine(read, anchors) {
  if (read.length < 2) return null;
  // A card read as a number but covered in artwork is a misread face card or Joker: no anchor.
  const plausible = anchors.filter((c) => c.kind >= FIRST_FACE || c.art <= JOKER_ART);
  const surest = plausible.reduce((best, c) => (!best || c.margin > best.margin ? c : best), null);
  if (!surest || surest.margin < UNSURE || !surest.width) return null;
  // The surest card's own width: a tilted card's outline is wider, and with two cards the median is one of them.
  const b = 1 / (surest.width * SLOT_SPACING);
  return { a: surest.kind - b * surest.along, b, support: 1 };
}

/** Slots in card widths: 1.31 to 1.37 in photos, 1.34 to 1.39 in 4K screenshots. */
const SLOT_SPACING = 1.35;

/** The slot at a position along the board row: straight, or bent for perspective. */
function slotAt(line, along) {
  if (!line.bent) return line.a + line.b * along;
  const x = (along - line.bent.x0) / line.bent.unit;
  return (line.bent.a + line.bent.b * x) / (1 + line.bent.c * x);
}

/**
 * In a slanted photo the far slots sit closer together (#314: 89 pixels apart at one end of the
 * row, 78 at the other), so a straight line drifts by up to half a slot at the far end. Fits
 * slot = (a + b x) / (1 + c x), how a camera maps a straight row, through the agreeing reads by
 * least squares; null if that fits them no better than the straight line or bends back on itself.
 */
function perspectiveFit(cards, line) {
  const x0 = median(cards.map((c) => c.along));
  const unit = Math.max(1, Math.max(...cards.map((c) => Math.abs(c.along - x0))));
  // slot * (1 + c x) = a + b x, linear in a, b and c: slot = a + b x - c x slot.
  const rows = cards.map((card) => {
    const x = (card.along - x0) / unit;
    return [[1, x, -x * card.kind], card.kind];
  });
  const solved = solve3(rows);
  if (!solved) return null;
  const bent = { a: solved[0], b: solved[1], c: solved[2], x0, unit };
  const fitted = { ...line, bent };
  // Only a gentle bend: the denominator stays well away from 0 across the whole board.
  const span = (SLOTS / Math.abs(line.b)) / unit;
  if (Math.abs(bent.c) * span > 0.5) return null;
  const error = (l) => cards.reduce((sum, c) => sum + (slotAt(l, c.along) - c.kind) ** 2, 0);
  return error(fitted) < error(line) ? fitted : null;
}

/** Least squares for 3 unknowns from rows [[coefficients], value]: the normal equations, by Cramer's rule. */
function solve3(rows) {
  const m = [0, 1, 2].map((i) => [0, 1, 2].map((j) => rows.reduce((sum, [r]) => sum + r[i] * r[j], 0)));
  const v = [0, 1, 2].map((i) => rows.reduce((sum, [r, value]) => sum + r[i] * value, 0));
  const det = (a) => a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0])
    + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
  const d = det(m);
  if (Math.abs(d) < 1e-9) return null;
  return [0, 1, 2].map((k) => det(m.map((row, i) => row.map((cell, j) => (j === k ? v[i] : cell)))) / d);
}

const UNSURE = 0.04;

/**
 * Reads a match from an image (ImageData or { width, height, data }).
 * Returns { board, hands: [yours, theirs], notes } in kinds (see portau-game.js).
 */
export function readImage(img, list = templates) {
  const notes = [];
  const found = rows(cardRegions(img));
  if (found.length !== 3) {
    throw new Error(`found ${found.length} rows of cards instead of 3 (their hand, the board, your hand). Take the photo with the whole table in view, not too slanted.`);
  }
  const [theirs, boardRow, yours] = found;
  const hand = (row, who) => handCards(row).map(({ quad }, index) => {
    const card = readHandCard(img, quad, list);
    if (card.margin < UNSURE) notes.push(`${who} card ${index + 1} (read as ${card.kind === JOKER ? 'Joker' : RANKS[card.kind]})`);
    return card.kind;
  });
  const rowHeight = median(boardRow.map((region) => region.core.size.h));
  const boardCards = boardRow.map((region) => {
    const quad = cardWindow(img, region.core, rowHeight);
    return { ...readBoardInk(img, quad, list), quad, along: region.along, width: region.core.size.w, art: artShare(img, quad) };
  });
  return { board: placeBoard(rereadBoard(img, boardCards, list), notes), hands: [hand(yours, 'your'), hand(theirs, "their")], notes };
}

/** readImage after the templates are loaded (browser). */
export async function readPhoto(img) {
  return readImage(img, await loadTemplates());
}
