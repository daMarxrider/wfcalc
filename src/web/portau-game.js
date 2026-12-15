/**
 * Portau (Update 45: Tau): the rules, a real match with a shuffled deck, and the public position the
 * solver (portau-solver.js) reads. Rules, card art and sources: issue #309. Where the in-game rules
 * and the warframe.com game differ, the in-game rules apply.
 *
 * Kinds: 0..12 are the ranks A..K (a rank's kind is also its slot), 13 is the Joker. Internally a
 * position adds 14, DEAD: a rank whose slot already holds the real card. Dead cards can never be
 * placed or used to steal, so they are all the same card, which keeps the search small.
 */

export const SUITS = ['sun', 'moon', 'bloom', 'core'];
export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
export const SLOTS = 13;
export const JOKER = 13;
export const DEAD = 14;
export const FULL = (1 << SLOTS) - 1;

/**
 * In-game rules. Trades: the official rules page says 4 per match and the in-game table shows
 * "Remaining draws: 4"; the patch notes say "up to 4 times in one turn". With 4 per match the turn
 * limit never binds, so both are kept. Stealing a Joker scores 0 in game.
 */
export const RULES = Object.freeze({ tradesPerMatch: 4, tradesPerTurn: 4, stealPoints: 0 });

export function kindName(kind) {
  if (kind === JOKER) return 'Joker';
  if (kind === DEAD) return 'dead card';
  return RANKS[kind];
}

/** Points for a card placed on `slot`: 2 outside the cards down, 7 in the exact middle, 4 otherwise. */
export function slotPoints(filled, slot) {
  let left = slot - 1;
  while (left >= 0 && !((filled >> left) & 1)) left--;
  let right = slot + 1;
  while (right < SLOTS && !((filled >> right) & 1)) right++;
  if (left < 0 || right >= SLOTS) return 2;
  return slot - left === right - slot ? 7 : 4;
}

// ------------------------------------------------------------------------------------- the real match

/** A seeded PRNG (mulberry32), so matches and tests can be replayed. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function fullDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (let kind = 0; kind < SLOTS; kind++) deck.push({ suit, kind });
    deck.push({ suit, kind: JOKER });
  }
  return deck;
}

/**
 * A new match; deck[deck.length - 1] is the top of the deck. In-game setup: 4 cards each, then the
 * top card goes on its slot, and a Joker turned up goes to the bottom of the deck instead.
 */
export function newGame({ seed = Date.now(), first = 0, rules = RULES } = {}) {
  const random = rng(seed);
  const deck = fullDeck();
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  const game = {
    rules, deck, board: Array(SLOTS).fill(null), hands: [[], []], scores: [0, 0],
    trades: [rules.tradesPerMatch, rules.tradesPerMatch], out: [], bottomJokers: 0,
    turn: first, traded: 0, fresh: [], passes: 0, log: [],
  };
  for (let i = 0; i < 4; i++) for (const p of [first, 1 - first]) game.hands[p].push(deck.pop());
  let card = deck.pop();
  while (card.kind === JOKER) {
    deck.unshift(card);
    game.bottomJokers++;
    card = deck.pop();
  }
  game.board[card.kind] = card;
  return game;
}

export const filledMask = (board) => board.reduce((mask, card, slot) => (card === null ? mask : mask | (1 << slot)), 0);
export const isOver = (game) => filledMask(game.board) === FULL || game.passes >= 2;

/** 0 or 1 for the player ahead, null for a tie. */
export function leader(scores) {
  if (scores[0] === scores[1]) return null;
  return scores[0] > scores[1] ? 0 : 1;
}

/** Every legal action for the player to move (see turnActions). */
export function legalActions(game) {
  return isOver(game) ? [] : turnActions(internal(toPosition(game)), game.rules);
}

/** Applies an action (as from legalActions or the solver) to a real match; returns its log line. */
export function applyAction(game, action) {
  const apply = APPLY[action.type];
  if (!apply) throw new Error(`unknown action ${action.type}`);
  const line = { player: game.turn, type: action.type, ...apply(game, action) };
  if (line.ends) endTurn(game);
  delete line.ends;
  game.log.push(line);
  return line;
}

const APPLY = {
  place(game, { kind, slot }) {
    if (game.board[slot]) throw new Error(`slot ${RANKS[slot]} is taken`);
    if (kind !== JOKER && kind !== slot) throw new Error(`a ${kindName(kind)} does not go on ${RANKS[slot]}`);
    const card = takeCard(game, kind);
    const points = slotPoints(filledMask(game.board), slot);
    game.board[slot] = card;
    game.scores[game.turn] += points;
    game.passes = 0;
    if (filledMask(game.board) !== FULL) drawInto(game);
    return { card, slot, points, ends: true };
  },
  steal(game, { slot }) {
    const joker = game.board[slot];
    if (joker?.kind !== JOKER) throw new Error(`no Joker on ${RANKS[slot]}`);
    const card = takeCard(game, slot);
    game.board[slot] = card;
    game.hands[game.turn].push(joker);
    game.scores[game.turn] += game.rules.stealPoints;
    game.passes = 0;
    return { card, slot, points: game.rules.stealPoints, ends: true };
  },
  trade(game, { kind }) {
    const p = game.turn;
    if (game.scores[p] < 1 || game.trades[p] < 1 || game.traded >= game.rules.tradesPerTurn) throw new Error('no trade left');
    const card = takeCard(game, kind, { tradable: true });
    game.out.push(card);
    game.scores[p] -= 1;
    game.trades[p] -= 1;
    game.traded++;
    const drawn = drawInto(game);
    if (drawn) game.fresh.push(drawn);
    return { card, drawn, points: -1, ends: false };
  },
  tradeAll(game) {
    const hand = game.hands[game.turn];
    if (turnActions(internal(toPosition(game)), game.rules).some((a) => a.type === 'place' || a.type === 'steal')) {
      throw new Error('Trade All is only allowed when no card fits');
    }
    game.out.push(...hand.splice(0));
    for (let i = 0; i < 4; i++) drawInto(game);
    game.passes = 0;
    return { points: 0, ends: true };
  },
  pass(game) {
    game.passes++;
    return { points: 0, ends: true };
  },
};

function endTurn(game) {
  game.turn = 1 - game.turn;
  game.traded = 0;
  game.fresh = [];
}

/** Takes a card of `kind` (DEAD: any rank whose slot holds its real card) from the mover's hand. */
function takeCard(game, kind, { tradable = false } = {}) {
  const hand = game.hands[game.turn];
  const dead = (card) => card.kind < SLOTS && game.board[card.kind] !== null && game.board[card.kind].kind !== JOKER;
  const matches = (card) => (kind === DEAD ? dead(card) : card.kind === kind) && !(tradable && game.fresh.includes(card));
  const index = hand.findIndex(matches);
  if (index < 0) throw new Error(`no ${tradable ? 'tradable ' : ''}${kindName(kind)} in hand`);
  return hand.splice(index, 1)[0];
}

function drawInto(game) {
  const card = game.deck.pop();
  if (!card) return null;
  game.bottomJokers = Math.min(game.bottomJokers, game.deck.length);
  game.hands[game.turn].push(card);
  return card;
}

// ------------------------------------------------------------------------------------- positions

/**
 * The public view of a match, all the solver needs:
 *   board: 13 entries, null | the rank on its slot | JOKER
 *   hands: [kinds[], kinds[]], scores, trades (left this match), turn (0 | 1)
 *   out: kinds that left the game (traded, or discarded by Trade All); the deck is everything else
 *   bottomJokers: Jokers known to sit at the bottom of the deck (turned up as the opening card)
 *   traded: trades made this turn; fresh: kinds drawn by trades this turn (cannot be traded again)
 *   unknownOut: cards that left the game unseen (joined mid-match). Players throw away dead cards
 *     (ranks whose slot is filled), so these come off the dead cards first. Any beyond that are
 *     left in: if a discard is a random unseen card, the draw chances stay proportional to the
 *     unseen counts, so leaving it in changes nothing.
 */
export function toPosition(game) {
  const kinds = (cards) => cards.map((card) => card.kind);
  return {
    board: game.board.map((card) => (card === null ? null : card.kind)),
    hands: game.hands.map(kinds), scores: [...game.scores], trades: [...game.trades], turn: game.turn,
    out: kinds(game.out), bottomJokers: game.bottomJokers, traded: game.traded, fresh: kinds(game.fresh),
    passes: game.passes, rules: game.rules,
  };
}

/** The remaining deck as counts per kind (0..13): 4 of each rank and 4 Jokers, minus every card seen. */
export function deckCounts(position) {
  const counts = Array(JOKER + 1).fill(4);
  const seen = [...position.board.filter((kind) => kind !== null), ...position.hands[0], ...position.hands[1], ...(position.out ?? [])];
  for (const kind of seen) {
    if (!(kind >= 0 && kind <= JOKER)) throw new Error(`unknown card kind ${kind}`);
    counts[kind]--;
    if (counts[kind] < 0) throw new Error(`more than four ${kindName(kind)} cards seen`);
  }
  return counts;
}

const canon = (kind, filled, jokers) => (kind < SLOTS && (filled >> kind) & 1 && !((jokers >> kind) & 1) ? DEAD : kind);

/** Search state: bitmasks, canonical kinds (dead ranks merged into DEAD), deck counts per kind 0..14. */
export function internal(position) {
  let filled = 0;
  let jokers = 0;
  position.board.forEach((kind, slot) => {
    if (kind === null || kind === undefined) return;
    if (kind !== JOKER && kind !== slot) throw new Error(`a ${kindName(kind)} cannot sit on slot ${RANKS[slot]}`);
    filled |= 1 << slot;
    if (kind === JOKER) jokers |= 1 << slot;
  });
  const counts = deckCounts(position);
  const deck = Array(DEAD + 1).fill(0);
  counts.forEach((count, kind) => {
    deck[canon(kind, filled, jokers)] += count;
  });
  const unseenOut = Math.min(position.unknownOut ?? 0, deck[DEAD]);
  deck[DEAD] -= unseenOut;
  const hand = (kinds) => kinds.map((kind) => canon(kind, filled, jokers)).sort((a, b) => a - b);
  return {
    filled, jokers, deck, size: counts.reduce((sum, count) => sum + count, 0) - unseenOut,
    bottom: Math.min(position.bottomJokers ?? 0, counts[JOKER]),
    hands: [hand(position.hands[0]), hand(position.hands[1])],
    scores: [...position.scores], trades: [...position.trades], turn: position.turn, passes: position.passes ?? 0,
    traded: position.traded ?? 0, fresh: hand(position.fresh ?? []),
  };
}

/**
 * Legal actions in a search state: { type: 'place', kind, slot } | { type: 'steal', slot }
 * | { type: 'trade', kind } | { type: 'tradeAll' } | { type: 'pass' }.
 * A player who can place or steal must; Trade All (or a pass, with the deck empty) is for when
 * nothing fits. Trades come before the placement and need a point to pay with.
 */
export function turnActions(s, rules) {
  const kinds = [...new Set(s.hands[s.turn])];
  const plays = kinds.flatMap((kind) => playsFor(s, kind));
  const trades = canTrade(s, rules) ? kinds.filter((kind) => tradable(s, kind)).map((kind) => ({ type: 'trade', kind })) : [];
  if (plays.length) return [...plays, ...trades];
  return [...trades, s.size > 0 ? { type: 'tradeAll' } : { type: 'pass' }];
}

function playsFor(s, kind) {
  const empty = (slot) => !((s.filled >> slot) & 1);
  if (kind === JOKER) return [...Array(SLOTS).keys()].filter(empty).map((slot) => ({ type: 'place', kind, slot }));
  if (kind >= SLOTS) return [];
  if (empty(kind)) return [{ type: 'place', kind, slot: kind }];
  return (s.jokers >> kind) & 1 ? [{ type: 'steal', slot: kind }] : [];
}

const canTrade = (s, rules) => s.scores[s.turn] >= 1 && s.trades[s.turn] >= 1 && s.traded < rules.tradesPerTurn && s.size > 0;
const count = (hand, kind) => hand.filter((k) => k === kind).length;
const tradable = (s, kind) => count(s.hands[s.turn], kind) > count(s.fresh, kind);

/** Plain-language label for an action. */
export function describe(action) {
  if (action.type === 'place') return action.kind === JOKER ? `Joker on ${RANKS[action.slot]}` : `Play ${RANKS[action.slot]}`;
  if (action.type === 'steal') return `Steal the Joker on ${RANKS[action.slot]}`;
  if (action.type === 'trade') return `Trade a ${kindName(action.kind)} (1 point)`;
  if (action.type === 'tradeAll') return 'Trade All & end turn';
  return 'Pass';
}
