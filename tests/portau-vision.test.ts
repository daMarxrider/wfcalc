/**
 * Portau photo reader (issue #310) on real phone photos of the game on a monitor: cropped to the
 * screen, metadata stripped, 256 colours. The reader is not perfect; these pin what it gets right
 * today and an accuracy floor, so a change that makes it worse fails. One clean desktop screenshot
 * (#314) is pinned too: what a player on PC pastes.
 */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodePng } from '../tools/png.ts';
import { JOKER } from '../src/web/portau-game.js';
import { placeBoard, readImage, useTemplates, type Reading } from '../src/web/portau-vision.js';
import type { Template } from '../src/web/portau-glyphs.js';

const J = JOKER;
const UNKNOWN = -1; // not readable by a person either: a card back being drawn, an art card with its index hidden

interface Truth { theirs: number[]; yours: number[]; board: Record<number, number> }

/** What is in each photo, read by eye (kinds: 0..12 for A..K, 13 for the Joker). */
const PHOTOS: Record<string, Truth> = {
  straight: { theirs: [0, 5, 2, 1], yours: [9, 8, 12, 7], board: { 0: 0, 3: 3, 6: J, 7: 7, 9: 9, 12: 12 } },
  tilted: { theirs: [0, 2, 1, 1], yours: [9, 12, 2, 11], board: { 0: 0, 3: 3, 5: 5, 6: J, 7: 7, 8: 8, 9: 9, 12: 12 } },
  drawing: { theirs: [0, 2, 1, 1], yours: [UNKNOWN, 2, 11, 8], board: { 3: 3, 5: 5, 6: J, 7: 7, 8: 8, 9: 9, 12: 12 } },
  steep: { theirs: [2, 1, 0, UNKNOWN], yours: [11, 8, 9, 11], board: { 0: 0, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: J, 7: 7, 8: 8, 9: 9, 12: 12 } },
};

const photo = (name: string) => decodePng(readFileSync(new URL(`./fixtures/portau/photo-${name}.png`, import.meta.url)));
const reads = new Map<string, Reading>();
const readOf = (name: string): Reading => {
  const read = reads.get(name);
  if (!read) throw new Error(`no reading for ${name}`);
  return read;
};

before(() => {
  useTemplates(JSON.parse(readFileSync(new URL('../src/web/portau/templates.json', import.meta.url), 'utf8')) as Template[]);
  for (const name of Object.keys(PHOTOS)) reads.set(name, readImage(photo(name)));
});

/** Known cards in the photo and how many of them were read right. */
function tally(truth: Truth, read: Reading): { right: number; known: number } {
  const pairs: [number, number | null][] = [
    ...truth.theirs.map((kind, i): [number, number | null] => [kind, read.hands[1][i] ?? null]),
    ...truth.yours.map((kind, i): [number, number | null] => [kind, read.hands[0][i] ?? null]),
    ...Object.entries(truth.board).map(([slot, kind]): [number, number | null] => [kind, read.board[Number(slot)]]),
  ].filter(([kind]) => kind !== UNKNOWN);
  return { right: pairs.filter(([kind, got]) => kind === got).length, known: pairs.length };
}

void test("reads the opponent's whole hand in every photo, straight, tilted and steep", () => {
  for (const [name, truth] of Object.entries(PHOTOS)) {
    const read = readOf(name);
    truth.theirs.forEach((kind, i) => {
      if (kind !== UNKNOWN) assert.equal(read.hands[1][i], kind, `${name}: their card ${String(i + 1)}`);
    });
  }
});

void test('reads every card of a tilted photo: both hands and the board', () => {
  const truth = PHOTOS.tilted;
  const read = readOf('tilted');
  assert.deepEqual(read.hands, [truth.yours, truth.theirs]);
  const board = Array<number | null>(13).fill(null);
  for (const [slot, kind] of Object.entries(truth.board)) board[Number(slot)] = kind;
  assert.deepEqual(read.board, board);
});

void test('reads every card of a desktop screenshot, as pasted on PC (#314)', () => {
  // A fresh match: Q J K 8 against 2 4 9 5, only the 4 down. Scaled to 1600 px like a paste.
  const read = readImage(decodePng(readFileSync(new URL('./fixtures/portau/screenshot-fresh.png', import.meta.url))));
  assert.deepEqual(read.hands, [[11, 10, 12, 7], [1, 3, 8, 4]]);
  const board = Array<number | null>(13).fill(null);
  board[3] = 3;
  assert.deepEqual(read.board, board);
  assert.deepEqual(read.notes, []);
});

void test('finds a King on the board in a desktop screenshot: its art leaves the card hollow (#314)', () => {
  // Q J 8 4 against 2 4 5 Joker; the 4, the 9 and the King down. The King used to go missing.
  const read = readImage(decodePng(readFileSync(new URL('./fixtures/portau/screenshot-king.png', import.meta.url))));
  assert.deepEqual(read.hands, [[11, 10, 7, 3], [1, 3, 4, JOKER]]);
  assert.deepEqual(read.board.map((kind, slot) => (kind === null ? null : slot)).filter((slot) => slot !== null), [3, 8, 12]);
  assert.equal(read.board[12], 12);
});

void test('reads a board card beside the bright table edge and the Jokers in a fanned hand (#314)', () => {
  // Q Joker 7 Joker against 8 A K Q; the A and the J down. The A sticks out over the table's glowing
  // edge, the Jokers sit at a slant in the fan, the J lies slanted on its slot: the A went missing,
  // the J was read as a Joker on slot 7 and both Jokers in hand as numbers. The same 4K screenshot
  // shrunk two ways: smoothly (Lanczos), and by averaging each block of pixels, which keeps the J's
  // slot tips joined to it.
  const board = Array<number | null>(13).fill(null);
  board[0] = 0;
  board[10] = 10;
  for (const name of ['screenshot-edge', 'screenshot-edge-area']) {
    const read = readImage(decodePng(readFileSync(new URL(`./fixtures/portau/${name}.png`, import.meta.url))));
    assert.deepEqual(read.hands, [[11, J, 6, J], [7, 0, 12, 11]], name);
    assert.deepEqual(read.board, board, name);
    assert.deepEqual(read.notes, [], name);
  }
});

/** A board from slot -> kind pairs; every other slot empty. */
const boardOf = (cards: Record<number, number>): (number | null)[] => {
  const board = Array<number | null>(13).fill(null);
  for (const [slot, kind] of Object.entries(cards)) board[Number(slot)] = kind;
  return board;
};
const screenshot = (name: string) => readImage(decodePng(readFileSync(new URL(`./fixtures/portau/screenshot-${name}.png`, import.meta.url))));

void test('a number card above the glow strip in the middle of the table is not a Joker', () => {
  // 4K screenshots shrunk to 1600 px. The glow strip joined the 8 on slot 8 and made it 1.7 times
  // as tall as the other cards; the strip then counted as a Joker's artwork. 5 2 Q 8 against 4 A 7 8.
  const eight = screenshot('glow-eight');
  assert.deepEqual(eight.board, boardOf({ 0: 0, 1: J, 2: 2, 3: 3, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10, 11: 11 }));
  assert.deepEqual(eight.hands, [[4, 1, 11, 7], [3, 0, 6, 7]]);
  // The same strip beside a real Joker on slot 7: the Joker stays, the 8 is an 8. (The board only:
  // the mouse pointer covers the index of the 10 in hand.)
  assert.deepEqual(screenshot('glow-joker').board, boardOf({ 0: 0, 3: 3, 4: 4, 5: 5, 6: J, 7: 7, 10: 10, 11: 11, 12: 12 }));
});

void test('with no two board reads agreeing, the surest read places the others by the slot spacing', () => {
  // A, 8 and Q down, the A read as a K and the Q as a 9: each went to the slot of its misread.
  const three = screenshot('three-misread');
  assert.deepEqual(three.board, boardOf({ 0: 0, 7: 7, 11: 11 }));
  assert.deepEqual(three.hands, [[4, 9, 5, 3], [2, 8, 11, 10]]);
  // A tilted A (being dragged) and a 7: the spacing comes from the 7, the upright one.
  assert.deepEqual(screenshot('tilted-ace').board, boardOf({ 0: 0, 6: 6 }));
});

void test('finds the A on slot A in the photos that show it, next to the glowing table edge', () => {
  for (const name of ['straight', 'tilted', 'steep']) assert.equal(readOf(name).board[0], 0, name);
});

void test('a lone board card read as a number but covered in artwork is left for the player to set', () => {
  // With one board card there is no line from position to slot: its slot is its own read, and a
  // misread J (as 7) was then called a Joker on slot 7 by its artwork.
  const notes: string[] = [];
  const board = placeBoard([{ kind: 6, score: 0.6, margin: 0.1, scores: new Map([[6, 0.6]]), along: 900, width: 80, art: 0.5 }], notes);
  assert.deepEqual(board, Array<number | null>(13).fill(null));
  assert.deepEqual(notes, ['a board card read as 7 has the artwork of a face card or Joker: set it by hand']);
});

void test('tells a Joker on the board from a number card by its artwork', () => {
  for (const name of Object.keys(PHOTOS)) assert.equal(readOf(name).board[6], JOKER, `${name}: slot 7`);
});

void test('a card being drawn (its back shown) is flagged for the player to check', () => {
  assert.ok(readOf('drawing').notes.some((note) => note.startsWith('your card 1')));
});

void test('reads at least 95% of the known cards across the photos', () => {
  const total = [...Object.entries(PHOTOS)].map(([name, truth]) => tally(truth, readOf(name)))
    .reduce((sum, t) => ({ right: sum.right + t.right, known: sum.known + t.known }), { right: 0, known: 0 });
  // 55 of 61 when this was written; all 62 since #314 (the A beside the table edge, the far K).
  assert.ok(total.right / total.known >= 0.95, `${String(total.right)} of ${String(total.known)}`);
});

void test('refuses a photo without a game table and says how to take a better one', () => {
  assert.throws(() => readImage(photo('win-screen')), /rows of cards instead of 3.*whole table in view/);
});
