/**
 * Portau play view: the in-game table against the solver at full strength. The advisor is not shown
 * here, but each of your positions is analysed too and kept in the debug log (portau-ui.js).
 */
import { applyAction, filledMask, isOver, JOKER, legalActions, newGame, RANKS, slotPoints, toPosition } from './portau-game.js';
import { analyseAsync, byId, cardImage, debug, slotButton } from './portau-ui.js';

const SOLVER_MS = 1200;
const ADVISE_MS = 1500;
const PAUSE_MS = 650;
const ME = 0;
const SOLVER = 1;

export const play = { game: null, selected: null, busy: false };

export function startMatch() {
  play.game = newGame({ seed: Math.floor(Math.random() * 2 ** 31), first: Math.random() < 0.5 ? ME : SOLVER });
  play.selected = null;
  debug.length = 0;
  byId('pt-log').replaceChildren();
  renderPlay();
  void nextTurn();
}

/** The solver's turn, or (on yours) a hidden analysis for the debug log. */
async function nextTurn() {
  const { game } = play;
  if (isOver(game)) return renderPlay();
  const position = toPosition(game);
  if (game.turn === ME) {
    analyseAsync(position, { timeMs: ADVISE_MS }).then((analysis) => debug.push({ who: 'you', position, analysis })).catch(() => {});
    return renderPlay();
  }
  play.busy = true;
  renderPlay();
  const [analysis] = await Promise.all([analyseAsync(position, { timeMs: SOLVER_MS }), new Promise((done) => setTimeout(done, PAUSE_MS))]);
  if (play.game !== game) return undefined;
  debug.push({ who: 'solver', position, analysis });
  log(applyAction(game, analysis.actions[0]));
  play.busy = false;
  return nextTurn();
}

function log(line) {
  const item = document.createElement('li');
  const who = line.player === ME ? 'You' : 'Solver';
  const text = {
    place: () => `${who}: ${placed(line)}, +${line.points}`,
    steal: () => `${who}: took the Joker back from ${RANKS[line.slot]}`,
    trade: () => `${who}: traded a ${line.card.kind === JOKER ? 'Joker' : RANKS[line.card.kind]}, −1`,
    tradeAll: () => `${who}: traded the whole hand`,
    pass: () => `${who}: passed`,
  }[line.type]();
  item.textContent = text;
  byId('pt-log').prepend(item);
}

const placed = (line) => (line.card.kind === JOKER ? 'Joker on ' : '') + RANKS[line.slot];

export function renderPlay() {
  const { game } = play;
  if (!game) return;
  const mine = game.turn === ME && !play.busy && !isOver(game);
  const actions = mine ? legalActions(game) : [];
  renderPlayBoard(game, mine);
  renderPlayHands(game, mine);
  for (const p of [ME, SOLVER]) {
    byId(`pt-score-${p}`).textContent = String(game.scores[p]);
    byId(`pt-trades-${p}`).textContent = `${game.trades[p]} trades left`;
  }
  const selected = play.selected;
  byId('pt-trade').disabled = !(selected && actions.some((a) => a.type === 'trade' && a.kind === selected.kind) && !game.fresh.includes(selected));
  byId('pt-trade-all').hidden = !actions.some((a) => a.type === 'tradeAll' || a.type === 'pass');
  byId('pt-status').textContent = playStatus(game, mine);
}

function playStatus(game, mine) {
  if (isOver(game)) {
    const [you, solver] = game.scores;
    if (you === solver) return `A tie, ${you} all.`;
    return you > solver ? `You win, ${you} to ${solver}.` : `The solver wins, ${solver} to ${you}.`;
  }
  if (!mine) return 'The solver is thinking…';
  return play.selected ? 'Now pick a slot (bright: 7 points, dim: 4).' : 'Your turn: pick a card.';
}

function renderPlayBoard(game, mine) {
  const filled = filledMask(game.board);
  const card = play.selected;
  byId('pt-board').replaceChildren(...game.board.map((onSlot, slot) => {
    const button = slotButton(slot, filled, onSlot ? cardImage(onSlot.kind, onSlot.suit) : null);
    const target = mine && card && fits(card.kind, onSlot, slot);
    button.classList.toggle('target', Boolean(target));
    if (target && !onSlot) button.classList.add(`p${slotPoints(filled, slot)}`);
    button.disabled = !target;
    button.addEventListener('click', () => playOn(slot));
    return button;
  }));
}

/** Can a card of `kind` go on `slot` now: a place, or a steal of the Joker there? */
function fits(kind, onSlot, slot) {
  if (!onSlot) return kind === JOKER || kind === slot;
  return onSlot.kind === JOKER && kind === slot;
}

function renderPlayHands(game, mine) {
  for (const p of [ME, SOLVER]) {
    byId(`pt-hand-${p}`).replaceChildren(...game.hands[p].map((card) => {
      const img = cardImage(card.kind, card.suit);
      if (p !== ME) return img;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pt-hold';
      button.classList.toggle('selected', play.selected === card);
      button.classList.toggle('fresh', game.fresh.includes(card));
      button.disabled = !mine;
      button.append(img);
      button.addEventListener('click', () => {
        play.selected = play.selected === card ? null : card;
        renderPlay();
      });
      return button;
    }));
  }
}

function playOn(slot) {
  const { game, selected } = play;
  if (!selected) return;
  const onSlot = game.board[slot];
  const action = onSlot ? { type: 'steal', slot } : { type: 'place', kind: selected.kind, slot };
  takeTurn(action);
}

export function takeTurn(action) {
  const { game } = play;
  try {
    // A Joker of the same kind is interchangeable, but the one picked is the one played.
    if (play.selected) moveToFront(game.hands[ME], play.selected);
    log(applyAction(game, action));
  } catch (error) {
    byId('pt-status').textContent = error.message;
    return;
  }
  play.selected = null;
  if (action.type === 'trade') return renderPlay();
  return nextTurn();
}

function moveToFront(hand, card) {
  hand.splice(hand.indexOf(card), 1);
  hand.unshift(card);
}

