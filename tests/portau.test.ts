/**
 * Portau (issue #309): scoring, the in-game rules as the real match applies them, and the solver.
 * Positions are written with kinds: 0..12 for A..K (a rank's kind is its slot), 13 for the Joker.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, deckCounts, filledMask, internal, isOver, JOKER, legalActions, newGame, rng, slotPoints, toPosition, type Card, type Game, type Position } from '../src/web/portau-game.js';
import { analyse, greedyAction, npcAction, webBotAction } from '../src/web/portau-solver.js';

/** A board mask from a picture like '_ 2 _ 4 _ _ _ _ 9 _ _ _ K' ('_' empty). */
const mask = (picture: string): number => picture.split(' ').reduce((m, cell, slot) => (cell === '_' ? m : m | (1 << slot)), 0);
const card = (kind: number, suit = 'sun'): Card => ({ suit, kind });
const kinds = (cards: Card[]): number[] => cards.map((c) => c.kind).sort((a, b) => a - b);

/** Every card that is neither on the board nor in a hand, so the deck is empty and play is certain. */
function allOut(board: (number | null)[], hands: [number[], number[]]): number[] {
  const counts = deckCounts({ board, hands, scores: [0, 0], trades: [0, 0], turn: 0 });
  return counts.flatMap((count, kind) => Array<number>(count).fill(kind));
}

/** A real match in a hand-set position: the given hands, board and deck (top card last). */
function rigged({ board, hands, deck = [], scores = [0, 0], trades = [4, 4] }: { board: (number | null)[]; hands: [number[], number[]]; deck?: number[]; scores?: [number, number]; trades?: [number, number] }): Game {
  const game = newGame({ seed: 1 });
  game.board = board.map((kind) => (kind === null ? null : card(kind)));
  game.hands = [hands[0].map((k) => card(k)), hands[1].map((k) => card(k, 'moon'))];
  game.deck = deck.map((k) => card(k, 'core'));
  Object.assign(game, { scores, trades, turn: 0, bottomJokers: 0, out: [], traded: 0, fresh: [], passes: 0 });
  return game;
}
const open = (...filled: number[]): (number | null)[] => Array.from({ length: 13 }, (_, slot) => (filled.includes(slot) ? slot : null));

// ------------------------------------------------------------------------------------- scoring

void test('scores 2 outside the cards, 4 between at unequal distance, 7 in the exact middle (wiki example)', () => {
  const board = mask('_ 2 _ 4 _ _ _ _ 9 _ _ _ K');
  assert.equal(slotPoints(board, 0), 2);
  assert.equal(slotPoints(board, 5), 4);
  assert.equal(slotPoints(board, 10), 7);
});

void test('scores the official rules-page board: A, 5 and 8 down', () => {
  const board = mask('A _ _ _ 5 _ _ 8 _ _ _ _ _');
  assert.deepEqual([2, 3, 5, 6, 8, 12].map((slot) => slotPoints(board, slot - 1)), [4, 7, 4, 4, 2, 2]);
});

// ------------------------------------------------------------------------------------- setup and rules

void test('a new match deals four cards each, one card on its own slot, and 47 left in the deck', () => {
  for (let seed = 1; seed <= 50; seed++) {
    const game = newGame({ seed });
    assert.equal(game.hands[0].length + game.hands[1].length, 8);
    const down = game.board.filter((c): c is Card => c !== null);
    assert.equal(down.length, 1);
    assert.notEqual(down[0].kind, JOKER);
    assert.equal(game.board[down[0].kind], down[0]);
    assert.equal(game.deck.length, 47);
  }
});

void test('a Joker turned up as the opening card goes to the bottom of the deck', () => {
  const seed = Array.from({ length: 500 }, (_, i) => i + 1).find((s) => newGame({ seed: s }).bottomJokers > 0);
  assert.ok(seed, 'some seed opens on a Joker');
  const game = newGame({ seed });
  assert.equal(game.deck[0].kind, JOKER);
});

void test('a player who can place must: no Trade All while a card fits, and a Joker always fits', () => {
  const game = rigged({ board: open(0), hands: [[0, 0, 0, JOKER], [5]], deck: [7, 7, 7, 7] });
  const types = new Set(legalActions(game).map((a) => a.type));
  assert.ok(!types.has('tradeAll'));
  assert.ok(types.has('place'));
});

void test('with nothing that fits, Trade All discards the hand, draws four and ends the turn for free', () => {
  const game = rigged({ board: open(0, 1), hands: [[0, 0, 0, 1], [5]], deck: [2, 3, 4, 5, 6] });
  game.out = [];
  assert.deepEqual(legalActions(game).map((a) => a.type), ['tradeAll']);
  applyAction(game, { type: 'tradeAll' });
  assert.deepEqual(kinds(game.hands[0]), [3, 4, 5, 6]);
  assert.deepEqual(game.scores, [0, 0]);
  assert.equal(game.turn, 1);
});

void test('a trade costs a point and a trade left, and the card it draws cannot be traded the same turn', () => {
  const game = rigged({ board: open(0), hands: [[0, 3, 4, 5], [9]], deck: [8, 7], scores: [2, 0] });
  applyAction(game, { type: 'trade', kind: 0 });
  assert.deepEqual(game.scores, [1, 0]);
  assert.equal(game.trades[0], 3);
  assert.ok(game.hands[0].some((c) => c.kind === 7));
  assert.ok(!legalActions(game).some((a) => a.type === 'trade' && a.kind === 7));
  assert.throws(() => applyAction(game, { type: 'trade', kind: 7 }), /tradable/);
});

void test('trades stop at four per match and need a point to pay with', () => {
  const broke = rigged({ board: open(0), hands: [[0, 3, 4, 5], [9]], deck: [8], scores: [0, 0] });
  assert.ok(!legalActions(broke).some((a) => a.type === 'trade'));
  const spent = rigged({ board: open(0), hands: [[0, 3, 4, 5], [9]], deck: [8], scores: [9, 0], trades: [0, 4] });
  assert.ok(!legalActions(spent).some((a) => a.type === 'trade'));
});

void test('stealing a Joker swaps the real card in, scores nothing in game and draws no card', () => {
  const board = open(0);
  board[6] = JOKER;
  const game = rigged({ board, hands: [[6, 2, 3, 4], [9]], deck: [8, 8] });
  applyAction(game, { type: 'steal', slot: 6 });
  assert.equal(game.board[6]?.kind, 6);
  assert.deepEqual(kinds(game.hands[0]), [2, 3, 4, JOKER]);
  assert.deepEqual(game.scores, [0, 0]);
  assert.equal(game.deck.length, 2);
});

void test('the deck is every card not seen: four of each rank and four Jokers minus board, hands and cards out', () => {
  const counts = deckCounts({ board: open(0, 5), hands: [[0, JOKER], [5, 5]], scores: [0, 0], trades: [4, 4], turn: 0, out: [0] });
  assert.equal(counts[0], 1);
  assert.equal(counts[5], 1);
  assert.equal(counts[JOKER], 3);
  assert.throws(() => deckCounts({ board: open(0), hands: [[0, 0], [0, 0]], scores: [0, 0], trades: [4, 4], turn: 0 }), /more than four A/);
});

void test('a match played to the end fills all 13 slots, and the scores add up to the points logged', () => {
  const game = newGame({ seed: 42 });
  const random = rng(42);
  while (!isOver(game)) applyAction(game, webBotAction(toPosition(game), random));
  assert.equal(filledMask(game.board), (1 << 13) - 1);
  for (const player of [0, 1] as const) {
    const logged = game.log.filter((line) => line.player === player).reduce((sum, line) => sum + line.points, 0);
    assert.equal(game.scores[player], logged);
  }
});

// ------------------------------------------------------------------------------------- the solver

void test('solver: avoids handing the opponent a 7 in an endgame where the greedy play loses', () => {
  // Slots 4..7 open between the 3 and the 8. Both plays score 4 now. Playing the 4 leaves the 6
  // as a 7 for the opponent and loses 21-22; playing the 5 wins 21-19 whatever they answer.
  const board = open(0, 1, 2, 7, 8, 9, 10, 11, 12);
  const hands: [number[], number[]] = [[3, 4], [5, 6]];
  const position: Position = { board, hands, scores: [10, 8], trades: [0, 0], turn: 0, out: allOut(board, hands) };
  const result = analyse(position, { timeMs: 2000 });
  assert.ok(result.exact);
  assert.deepEqual(result.actions.map((a) => [a.type === 'place' ? a.slot : -1, a.win]), [[4, 1], [3, 0]]);
  const greedy = greedyAction(position);
  assert.ok(greedy.type === 'place' && greedy.slot === 3, 'greedy takes the first 4 and walks into the trap');
});

void test('solver: a Joker in hand is worth keeping when a real card scores the same 7', () => {
  const board = open(0, 4, 12);
  const hands: [number[], number[]] = [[2, JOKER], [9]];
  const position: Position = { board, hands, scores: [0, 0], trades: [0, 0], turn: 0, out: allOut(board, hands) };
  const best = analyse(position, { timeMs: 500 }).actions[0];
  assert.deepEqual(best.type === 'place' ? [best.kind, best.slot] : best, [2, 2]);
});

void test('solver: beats the warframe.com House bot clearly over seeded matches', () => {
  const random = rng(5);
  let wins = 0;
  const games = 16;
  for (let seed = 1; seed <= games; seed++) {
    const solver = (seed % 2) as 0 | 1;
    const game = newGame({ seed });
    while (!isOver(game)) {
      const position = toPosition(game);
      applyAction(game, game.turn === solver ? analyse(position, { timeMs: 40 }).actions[0] : webBotAction(position, random));
    }
    if (game.scores[solver] > game.scores[1 - solver]) wins++;
  }
  assert.ok(wins >= 12, `won ${String(wins)} of ${String(games)}`);
});

// ------------------------------------------------------------------------------------- opponent model (#316)

const npcPosition = (hand: number[], { scores = [3, 0], trades = [4, 4] }: { scores?: [number, number]; trades?: [number, number] } = {}): Position => (
  { board: open(0, 2, 5), hands: [hand, [12]], scores, trades, turn: 0, out: [] }
);

void test('NPC model: plays the highest-scoring card and never trades before playing', () => {
  // The 2 scores 7 between the A and the 3; the K only 2 at the edge.
  assert.deepEqual(npcAction(internal(npcPosition([12, 1, 0]))), { type: 'place', kind: 1, slot: 1 });
});

void test('NPC model: with nothing to play it trades while it has a trade and a point, then Trade All', () => {
  // A, 3 and 6 are all on the board already: nothing in hand fits.
  assert.equal(npcAction(internal(npcPosition([0, 2, 5]))).type, 'trade');
  assert.equal(npcAction(internal(npcPosition([0, 2, 5], { trades: [0, 4] }))).type, 'tradeAll');
  assert.equal(npcAction(internal(npcPosition([0, 2, 5], { scores: [0, 0] }))).type, 'tradeAll');
});

void test('solver: an exact search never rates a match worse against the fixed NPC than against the best opponent', () => {
  let compared = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const game = newGame({ seed });
    // Play greedily to two empty slots and no trades left, where the search reaches the end of the match.
    while (!isOver(game) && filledMask(game.board).toString(2).replace(/0/g, '').length < 11) applyAction(game, greedyAction(toPosition(game)));
    if (isOver(game)) continue;
    const position = { ...toPosition(game), trades: [0, 0] as [number, number] };
    const best = analyse(position, { timeMs: 2000 });
    const npc = analyse(position, { timeMs: 2000, opponent: 'npc' });
    if (!best.exact || !npc.exact) continue;
    compared++;
    assert.ok(npc.actions[0].win >= best.actions[0].win - 1e-9, `seed ${String(seed)}: ${String(npc.actions[0].win)} < ${String(best.actions[0].win)}`);
  }
  assert.ok(compared >= 6, `only ${String(compared)} exact positions`);
});
