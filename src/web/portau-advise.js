/**
 * Portau advise view: enter an in-game position, by hand or from a photo (portau-vision.js), and get
 * every move ranked. Card counting: "fresh" counts every card out from the start; "ongoing" joined
 * mid-match, so the cards thrown away before are unknown (solver: unknownOut).
 */
import { describe, JOKER, RANKS, slotPoints, SLOTS } from './portau-game.js';
import { analyseAsync, byId, cardImage, readPhotoAsync, slotButton } from './portau-ui.js';

const ADVISE_MS = 1500;
const PHOTO_PX = 1600;
const ME = 0;

export const advice = {
  board: Array(SLOTS).fill(null), hands: [[], []], out: [], counting: 'fresh', seen: null, analysisId: 0,
};

function advisePosition() {
  const number = (id) => Math.max(0, Number(byId(id).value) || 0);
  const trades = [number('pa-trades-0'), number('pa-trades-1')];
  const position = {
    board: [...advice.board], hands: [[...advice.hands[0]], [...advice.hands[1]]],
    scores: [number('pa-score-0'), number('pa-score-1')], trades, turn: ME, out: [...advice.out],
  };
  // Ongoing: some cards left the game before we saw them. Each trade used threw one away.
  if (advice.counting === 'ongoing') position.unknownOut = (4 - trades[0]) + (4 - trades[1]);
  return position;
}

export function renderAdvise() {
  const filled = advice.board.reduce((mask, kind, slot) => (kind === null ? mask : mask | (1 << slot)), 0);
  byId('pa-board').replaceChildren(...advice.board.map((kind, slot) => {
    const button = slotButton(slot, filled, kind === null ? null : cardImage(kind));
    button.addEventListener('click', () => cycleSlot(slot));
    return button;
  }));
  for (const p of [0, 1]) {
    byId(`pa-hand-${p}`).replaceChildren(...advice.hands[p].map((kind, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pt-hold';
      button.title = 'Remove';
      button.append(cardImage(kind));
      button.addEventListener('click', () => {
        advice.hands[p].splice(index, 1);
        adviseChanged();
      });
      return button;
    }));
  }
  renderOut();
  byId('pa-count-hint').textContent = advice.counting === 'fresh'
    ? 'Counting from the first card: keep the cards that left the game (traded, Trade All) up to date below.'
    : 'Joined mid-match: what is on the board and in both hands is certain; cards thrown away before are assumed dead first (each trade used threw one away).';
}

/** Empty, the real card, a Joker, empty again. */
function cycleSlot(slot) {
  const kind = advice.board[slot];
  if (kind === null) advice.board[slot] = slot;
  else advice.board[slot] = kind === JOKER ? null : JOKER;
  adviseChanged();
}

function renderOut() {
  const counts = Array(JOKER + 1).fill(0);
  for (const kind of advice.out) counts[kind]++;
  byId('pa-out').replaceChildren(...counts.map((count, kind) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'pt-count';
    button.textContent = `${kind === JOKER ? 'Joker' : RANKS[kind]} ×${count}`;
    button.title = 'Out of the game: click to add one, shift-click to take one back';
    button.addEventListener('click', (event) => {
      const index = advice.out.indexOf(kind);
      if (event.shiftKey) {
        if (index >= 0) advice.out.splice(index, 1);
      } else advice.out.push(kind);
      adviseChanged();
    });
    return button;
  }));
}

export function renderPickers() {
  for (const picker of document.querySelectorAll('.pt-picker')) {
    const p = Number(picker.dataset.hand);
    picker.replaceChildren(...[...RANKS, 'Joker'].map((label, kind) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.addEventListener('click', () => {
        if (advice.hands[p].length >= 4) return;
        advice.hands[p].push(kind);
        adviseChanged();
      });
      return button;
    }));
  }
}

let adviseTimer = 0;
export function adviseChanged() {
  renderAdvise();
  clearTimeout(adviseTimer);
  adviseTimer = setTimeout(runAdvice, 250);
}

async function runAdvice() {
  const id = ++advice.analysisId;
  const best = byId('pa-best');
  const position = advisePosition();
  if (!position.hands[ME].length) {
    best.textContent = 'Enter your hand to start.';
    byId('pa-moves').replaceChildren();
    return;
  }
  best.textContent = 'Thinking…';
  try {
    const analysis = await analyseAsync(position, { timeMs: ADVISE_MS });
    if (id === advice.analysisId) showAdvice(analysis);
  } catch (error) {
    if (id === advice.analysisId) best.textContent = error.message;
  }
}

const percent = (win) => (Number.isNaN(win) ? '–' : `${Math.round(win * 100)}%`);

function showAdvice(analysis) {
  const [top] = analysis.actions;
  byId('pa-best').textContent = top ? describe(top) : 'No move: the match is over.';
  const reach = analysis.exact ? 'exact to the end of the match' : `looked ${analysis.depth} turns ahead`;
  byId('pa-best-meta').textContent = top ? `${percent(top.win)} to win · ${reach}` : '';
  byId('pa-moves').replaceChildren(...analysis.actions.map((action) => {
    const row = document.createElement('tr');
    const cells = [describe(action), action.points > 0 ? `+${action.points}` : String(action.points), percent(action.win)];
    for (const [index, text] of cells.entries()) {
      const cell = document.createElement('td');
      cell.textContent = text;
      if (index) cell.className = 'num';
      row.append(cell);
    }
    const apply = document.createElement('td');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ghost';
    button.textContent = 'I played it';
    button.addEventListener('click', () => applyAdvice(action));
    apply.append(button);
    row.append(apply);
    return row;
  }));
}

/** Records your move in the advisor: the card leaves your hand, points are added, a trade counts as out. */
function applyAdvice(action) {
  const hand = advice.hands[ME];
  const score = byId('pa-score-0');
  const take = (kind) => hand.splice(hand.indexOf(kind), 1);
  if (action.type === 'place') {
    score.value = String(Number(score.value) + slotPoints(advice.board.reduce((m, k, s) => (k === null ? m : m | (1 << s)), 0), action.slot));
    take(action.kind);
    advice.board[action.slot] = action.kind === JOKER ? JOKER : action.slot;
  } else if (action.type === 'steal') {
    take(action.slot);
    hand.push(JOKER);
    advice.board[action.slot] = action.slot;
  } else if (action.type === 'trade') {
    take(action.kind);
    advice.out.push(action.kind);
    score.value = String(Number(score.value) - 1);
    byId('pa-trades-0').value = String(Number(byId('pa-trades-0').value) - 1);
  } else if (action.type === 'tradeAll') {
    advice.out.push(...hand.splice(0));
  }
  adviseChanged();
}

export function resetAdvice() {
  Object.assign(advice, { board: Array(SLOTS).fill(null), hands: [[], []], out: [], seen: null });
  for (const p of [0, 1]) {
    byId(`pa-score-${p}`).value = '0';
    byId(`pa-trades-${p}`).value = '4';
  }
  byId('pa-photo-status').textContent = photoHint();
  adviseChanged();
}

/** A mouse means a PC: there the game is on this screen, so a screenshot beats a photo. */
export const hasMouse = () => matchMedia('(pointer: fine)').matches;

export const photoHint = () => (hasMouse()
  ? 'Take a screenshot of the game and paste it here (Ctrl+V), or open a photo, or enter the cards below.'
  : 'Photograph the game on your screen with the whole table in view, or enter the cards below.');

// ------------------------------------------------------------------------------------- photo

/** The "Paste screenshot" button: reads the first image on the clipboard (Ctrl+V works without it). */
export async function pasteScreenshot() {
  const status = byId('pa-photo-status');
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((t) => t.startsWith('image/'));
      if (type) return await photoChosen(await item.getType(type));
    }
    status.textContent = 'No image on the clipboard. Take a screenshot of the game first (Print Screen, or Win+Shift+S), then paste.';
  } catch (error) {
    status.textContent = `Could not read the clipboard (${error.message}). Press Ctrl+V on this page instead.`;
  }
}

/** Reads a photo of the game into the advisor; in a fresh game, cards that vanished count as out. */
export async function photoChosen(file) {
  const status = byId('pa-photo-status');
  status.textContent = 'Reading the photo…';
  try {
    const bitmap = await createImageBitmap(file);
    // Scaled down (the browser averages the pixels): the reader samples single pixels, which is
    // noisy on a full-size phone photo, and it was tuned on photos of this size.
    const scale = Math.min(1, PHOTO_PX / Math.max(bitmap.width, bitmap.height));
    const [width, height] = [Math.round(bitmap.width * scale), Math.round(bitmap.height * scale)];
    const context = new OffscreenCanvas(width, height).getContext('2d');
    context.drawImage(bitmap, 0, 0, width, height);
    const read = await readPhotoAsync(context.getImageData(0, 0, width, height));
    if (advice.counting === 'fresh' && advice.seen) advice.out.push(...vanished(advice.seen, read));
    advice.board = read.board;
    advice.hands = [read.hands[0], read.hands[1]];
    advice.seen = read;
    status.textContent = read.notes.length ? `Read. Check: ${read.notes.join('; ')}.` : 'Read. Check the cards, scores and trades, then look at the best move.';
  } catch (error) {
    status.textContent = `Could not read the photo: ${error.message}`;
  }
  adviseChanged();
}

/**
 * Cards seen in a hand on the last photo that are gone now and did not reach the board: traded or
 * thrown away by Trade All. A card that went onto the board is no longer counted twice.
 */
export function vanished(before, after) {
  const gone = [];
  for (const p of [0, 1]) {
    const now = [...after.hands[p]];
    for (const kind of before.hands[p]) {
      const index = now.indexOf(kind);
      if (index >= 0) now.splice(index, 1);
      else if (!landed(before, after, kind)) gone.push(kind);
    }
  }
  return gone;
}

const landed = (before, after, kind) => {
  if (kind === JOKER) return after.board.filter((k) => k === JOKER).length > before.board.filter((k) => k === JOKER).length;
  return after.board[kind] === kind && before.board[kind] !== kind;
};

