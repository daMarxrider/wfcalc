/**
 * Portau best-move solver (issue #309).
 *
 * The only hidden information in Portau is the deck order: the board, both hands, the scores, the
 * trades left and every card that left the game are public, so the remaining deck is known as a
 * multiset and each draw is a chance node weighted by what is left (expectiminimax). The value is
 * the chance that player 0 wins, a tie counting half; the player to move maximises their own.
 * Iterative deepening under a time budget; a leaf that is not the end of the match gets the
 * heuristic estimate, and a search that never needed one is exact.
 */
import { DEAD, FULL, JOKER, RULES, SLOTS, internal, slotPoints, turnActions } from './portau-game.js';

class OutOfTime extends Error {}

/**
 * Leaf weights: the score difference, plus what the player to move can take now, minus what the
 * opponent threatens, Jokers in hand and usable trades, over a spread that shrinks as the board fills.
 * Values from a one-time genetic algorithm run (issue #315, tools/portau-ga/README.md): head to head
 * they win 51.8% of 20,000 matches against the earlier hand-set weights (0.6, 0.3, 1.5, 0.5, 1, 1.3).
 */
export const HEURISTIC = Object.freeze({ now: 0.893, threat: 0.59, joker: 2.659, trade: 1.823, base: 2.581, spread: 1.015 });

/** Best points a hand can score on this board right now (0 if nothing fits). */
function bestNow(s, hand) {
  let best = 0;
  for (let slot = 0; slot < SLOTS; slot++) {
    if ((s.filled >> slot) & 1) continue;
    if (hand.includes(slot) || hand.includes(JOKER)) best = Math.max(best, slotPoints(s.filled, slot));
  }
  return best;
}

/** Leaf estimate of P(player 0 wins) at the start of a turn. */
export function heuristic(s, weights = HEURISTIC) {
  let empty = 0;
  for (let slot = 0; slot < SLOTS; slot++) if (!((s.filled >> slot) & 1)) empty++;
  const p = s.turn;
  const o = 1 - p;
  const jokers = (hand) => hand.filter((k) => k === JOKER).length;
  const usableTrades = (q) => Math.min(s.trades[q], s.scores[q]);
  const edge = weights.now * bestNow(s, s.hands[p]) - weights.threat * bestNow(s, s.hands[o])
    + weights.joker * (jokers(s.hands[p]) - jokers(s.hands[o]))
    + weights.trade * (usableTrades(p) - usableTrades(o)) / 4;
  const lead = s.scores[0] - s.scores[1] + (p === 0 ? edge : -edge);
  return 1 / (1 + Math.exp(-lead / (weights.base + weights.spread * Math.sqrt(empty))));
}

function terminalValue(s) {
  if (s.scores[0] === s.scores[1]) return 0.5;
  return s.scores[0] > s.scores[1] ? 1 : 0;
}

// ------------------------------------------------------------------------------------- state steps

function insertSorted(hand, kind) {
  const out = hand.slice();
  let i = out.length;
  while (i > 0 && out[i - 1] > kind) i--;
  out.splice(i, 0, kind);
  return out;
}

function removeOne(hand, kind) {
  const out = hand.slice();
  out.splice(out.indexOf(kind), 1);
  return out;
}

const withHand = (s, p, hand) => ({ ...s, hands: p === 0 ? [hand, s.hands[1]] : [s.hands[0], hand] });
const addScore = (scores, p, points) => (p === 0 ? [scores[0] + points, scores[1]] : [scores[0], scores[1] + points]);

/** Draw outcomes: [kind, probability] pairs. Jokers known to be at the bottom come last. */
function drawOutcomes(s) {
  const drawable = s.size - s.bottom;
  if (drawable <= 0) return s.bottom > 0 ? [[JOKER, 1]] : [];
  const outcomes = [];
  for (let kind = 0; kind <= DEAD; kind++) {
    const left = s.deck[kind] - (kind === JOKER ? s.bottom : 0);
    if (left > 0) outcomes.push([kind, left / drawable]);
  }
  return outcomes;
}

function withDraw(s, p, kind) {
  const deck = s.deck.slice();
  deck[kind]--;
  const fromBottom = s.size - s.bottom <= 0;
  return { ...withHand(s, p, insertSorted(s.hands[p], kind)), deck, size: s.size - 1, bottom: fromBottom ? s.bottom - 1 : s.bottom };
}

/** After a real card lands on `slot`, that rank is dead everywhere: deck, both hands, fresh draws. */
function killRank(s, slot) {
  const deck = s.deck.slice();
  deck[DEAD] += deck[slot];
  deck[slot] = 0;
  const kill = (hand) => (hand.includes(slot) ? hand.map((k) => (k === slot ? DEAD : k)).sort((a, b) => a - b) : hand);
  return { ...s, deck, hands: [kill(s.hands[0]), kill(s.hands[1])], fresh: kill(s.fresh) };
}

const nextTurn = (s) => ({ ...s, turn: 1 - s.turn, traded: 0, fresh: [] });

function stateKey(s) {
  const lead = s.scores[0] - s.scores[1];
  const purse = `${Math.min(s.scores[0], s.trades[0])}.${Math.min(s.scores[1], s.trades[1])}.${s.trades[0]}.${s.trades[1]}`;
  return `${s.filled},${s.jokers},${s.hands[0].join('')}|${s.hands[1].join('')},${lead},${purse},${s.deck.join('.')},${s.bottom},${s.turn},${s.passes},${s.traded},${s.fresh.join('')}`;
}

export function immediatePoints(s, action, rules) {
  if (action.type === 'place') return slotPoints(s.filled, action.slot);
  if (action.type === 'steal') return rules.stealPoints;
  if (action.type === 'trade') return -1;
  return 0;
}

// ------------------------------------------------------------------------------------- the search

/** One fixed-depth expectiminimax pass; throws OutOfTime past the deadline. */
class Search {
  constructor({ rules, deadline, tradePlies, weights, npc }) {
    // npc: the player (0 or 1) who follows npcAction instead of choosing, or null.
    Object.assign(this, { rules, deadline, tradePlies, weights, npc, memo: new Map(), nodes: 0, estimated: false });
  }

  /** Value for player 0 at a point in s.turn's turn where they choose, `depth` turns left. */
  turn(s, depth, ply) {
    if (s.filled === FULL || s.passes >= 2) return terminalValue(s);
    if (depth <= 0) {
      this.estimated = true;
      return heuristic(s, this.weights);
    }
    if ((++this.nodes & 1023) === 0 && Date.now() > this.deadline) throw new OutOfTime();
    const trades = ply < this.tradePlies;
    const key = `${stateKey(s)}${trades ? 't' : ''}`;
    const hit = this.memo.get(key);
    if (hit && hit.depth >= depth) return hit.value;
    const best = s.turn === this.npc ? this.act(s, npcAction(s, this.rules), depth, ply) : this.choose(s, depth, ply, trades);
    this.memo.set(key, { depth, value: best });
    return best;
  }

  /** The mover's best value over their actions (player 0 maximises, player 1 minimises). */
  choose(s, depth, ply, trades) {
    const maximise = s.turn === 0;
    let best = maximise ? -1 : 2;
    for (const action of turnActions(s, this.rules)) {
      if (action.type === 'trade' && !trades) continue;
      const value = this.act(s, action, depth, ply);
      if (maximise ? value > best : value < best) best = value;
    }
    return best;
  }

  /** Value for player 0 after s.turn takes `action`. */
  act(s, action, depth, ply) {
    if (action.type === 'place') return this.place(s, action, depth, ply);
    if (action.type === 'steal') return this.steal(s, action, depth, ply);
    if (action.type === 'trade') return this.trade(s, action, depth, ply);
    if (action.type === 'tradeAll') return this.tradeAll(s, depth, ply);
    return this.turn({ ...nextTurn(s), passes: s.passes + 1 }, depth - 1, ply + 1);
  }

  place(s, { kind, slot }, depth, ply) {
    const p = s.turn;
    let t = { ...withHand(s, p, removeOne(s.hands[p], kind)), scores: addScore(s.scores, p, slotPoints(s.filled, slot)), passes: 0, filled: s.filled | (1 << slot) };
    t = kind === JOKER ? { ...t, jokers: t.jokers | (1 << slot) } : killRank(t, slot);
    if (t.filled === FULL) return terminalValue(t);
    // The draw only matters to a deeper search; a leaf is valued on the hand of three.
    if (depth <= 1 || t.size === 0) return this.turn(nextTurn(t), depth - 1, ply + 1);
    return this.expect(t, (kind2) => this.turn(nextTurn(withDraw(t, p, kind2)), depth - 1, ply + 1));
  }

  steal(s, { slot }, depth, ply) {
    const p = s.turn;
    const hand = insertSorted(removeOne(s.hands[p], slot), JOKER);
    const t = { ...withHand(s, p, hand), scores: addScore(s.scores, p, this.rules.stealPoints), passes: 0, jokers: s.jokers & ~(1 << slot) };
    return this.turn(nextTurn(killRank(t, slot)), depth - 1, ply + 1);
  }

  trade(s, { kind }, depth, ply) {
    const p = s.turn;
    const trades = p === 0 ? [s.trades[0] - 1, s.trades[1]] : [s.trades[0], s.trades[1] - 1];
    const t = { ...withHand(s, p, removeOne(s.hands[p], kind)), scores: addScore(s.scores, p, -1), trades, traded: s.traded + 1 };
    return this.expect(t, (drawn) => this.turn({ ...withDraw(t, p, drawn), fresh: insertSorted(t.fresh, drawn) }, depth, ply));
  }

  tradeAll(s, depth, ply) {
    const t = { ...withHand(s, s.turn, []), passes: 0 };
    if (depth <= 1) return this.turn(nextTurn(t), 0, ply + 1);
    return this.expectHand(t, Math.min(4, t.size), (u) => this.turn(nextTurn(u), depth - 1, ply + 1));
  }

  expect(s, then) {
    let value = 0;
    for (const [kind, probability] of drawOutcomes(s)) value += probability * then(kind);
    return value;
  }

  /** Expectation over `n` cards drawn one after another into the mover's hand (Trade All). */
  expectHand(s, n, then) {
    if (n === 0) return then(s);
    return this.expect(s, (kind) => this.expectHand(withDraw(s, s.turn, kind), n - 1, then));
  }
}

/**
 * Ranks every legal action for the player to move in `position` (see toPosition in portau-game.js).
 *   timeMs      search budget; iterative deepening, the deepest finished depth is reported
 *   maxDepth    turns to look ahead at most
 *   tradePlies  trades are searched in this many turns from the root (default 2: ours and the reply)
 *   opponent    'best': the opponent always makes its best move (default); 'npc': it follows
 *               npcAction, the in-game NPC that always plays when it can (issue #316)
 * Returns { actions: [{ ...action, win, points }], depth, exact, nodes }, best first. `win` is the
 * chance the player to move wins (a tie counts half); `exact` means no line needed an estimate.
 */
export function analyse(position, { timeMs = 1500, maxDepth = 40, tradePlies = 2, weights = HEURISTIC, opponent = 'best' } = {}) {
  const rules = position.rules ?? RULES;
  const root = internal(position);
  const actions = turnActions(root, rules);
  const points = (action) => immediatePoints(root, action, rules);
  const deadline = Date.now() + timeMs;
  let result = { actions: actions.map((action) => ({ ...action, win: NaN, points: points(action) })).sort((a, b) => b.points - a.points), depth: 0, exact: false, nodes: 0 };
  for (let depth = 1; depth <= maxDepth && Date.now() <= deadline; depth++) {
    const search = new Search({ rules, deadline, tradePlies, weights, npc: opponent === 'npc' ? 1 - root.turn : null });
    try {
      const ranked = actions.map((action) => {
        const value = search.act(root, action, depth, 0);
        return { ...action, win: root.turn === 0 ? value : 1 - value, points: points(action) };
      });
      ranked.sort((a, b) => b.win - a.win || b.points - a.points);
      result = { actions: ranked, depth, exact: !search.estimated, nodes: result.nodes + search.nodes };
    } catch (error) {
      if (!(error instanceof OutOfTime)) throw error;
      break;
    }
    if (result.exact) break;
  }
  return result;
}

/** The solver's pick for the player to move. */
export const bestAction = (position, options) => analyse(position, options).actions[0];

/**
 * The warframe.com House bot, as read from its source (portau-minigame-*.js, 2026-12): play the
 * first 7 in hand order, else the first 4; with only 2s, trade first 30% of the time, with only a
 * steal 60%; nothing fits: trade once, then Trade All. Never looks at the opponent's hand, trades at
 * most once a turn. Kept as a benchmark opponent; `random` is a () => [0, 1) source.
 */
export function webBotAction(position, random = Math.random) {
  const rules = position.rules ?? RULES;
  const s = internal(position);
  const actions = turnActions(s, rules);
  const plays = actions.filter((action) => action.type === 'place');
  const steals = actions.filter((action) => action.type === 'steal');
  const trade = position.traded === 0 ? botTrade(s, actions) : null;
  const first = (points) => plays.find((action) => slotPoints(s.filled, action.slot) === points);
  const pick = first(7) ?? first(4);
  if (pick) return pick;
  if (plays.length) return trade && random() < 0.3 ? trade : plays[0];
  if (steals.length) return trade && random() < 0.6 ? trade : steals[0];
  return trade ?? actions.find((action) => action.type === 'tradeAll' || action.type === 'pass');
}

/**
 * The in-game NPC as an opponent model (issue #316): it always plays when it can, the play that
 * scores most (a steal scores 0, so it steals only when no card fits); it never trades before
 * playing. When nothing fits it trades a card while it has a trade and a point, else Trade All (a
 * pass once the deck is empty). Works on a search state (internal()).
 */
export function npcAction(s, rules = RULES) {
  const actions = turnActions(s, rules);
  const plays = actions.filter((action) => action.type === 'place' || action.type === 'steal');
  if (plays.length) return plays.reduce((best, action) => (immediatePoints(s, action, rules) > immediatePoints(s, best, rules) ? action : best));
  return botTrade(s, actions) ?? actions.find((action) => action.type === 'tradeAll' || action.type === 'pass');
}

/** The bot's trade: a card that cannot be played, else the one worth least where it stands. */
function botTrade(s, actions) {
  const trades = actions.filter((action) => action.type === 'trade');
  if (!trades.length) return null;
  const worth = ({ kind }) => {
    if (kind === JOKER) return 10;
    if (kind >= SLOTS) return 0;
    if ((s.filled >> kind) & 1) return (s.jokers >> kind) & 1 ? 1 : 0;
    return slotPoints(s.filled, kind);
  };
  return trades.reduce((best, action) => (worth(action) < worth(best) ? action : best));
}

/** A simple opponent for tests and the easy level: the highest-scoring play, never trades. */
export function greedyAction(position) {
  const rules = position.rules ?? RULES;
  const s = internal(position);
  const actions = turnActions(s, rules).filter((action) => action.type !== 'trade');
  return actions.reduce((best, action) => (immediatePoints(s, action, rules) > immediatePoints(s, best, rules) ? action : best));
}
