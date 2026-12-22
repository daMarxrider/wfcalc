/**
 * Shared parts of the Portau tab (portau.js): the solver worker, card images and board slots.
 * Every analysis also lands in window.wfcalcPortau.debug, including the hidden ones of the play view.
 */
import { JOKER, RANKS, slotPoints, SUITS } from './portau-game.js';

export const byId = (id) => document.getElementById(id);
export const debug = [];
window.wfcalcPortau = { debug };

// ------------------------------------------------------------------------------------- the worker

let worker = null;
let nextId = 0;
const waiting = new Map();

/** Runs analyse() in the worker; resolves with the analysis. */
export const analyseAsync = (position, options) => inWorker({ job: 'analyse', position, options });

/** Reads a photo (ImageData) in the worker; its pixels are handed over, not copied. */
export const readPhotoAsync = (image) => inWorker({ job: 'read', image }, [image.data.buffer]);

function inWorker(message, transfer = []) {
  worker ??= createWorker();
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, ...message }, transfer);
  });
}

function createWorker() {
  const created = new Worker(new URL('./portau-worker.js', import.meta.url), { type: 'module' });
  created.addEventListener('message', ({ data }) => {
    const job = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) job?.reject(new Error(data.error));
    else job?.resolve(data.result);
  });
  return created;
}

// ------------------------------------------------------------------------------------- cards

const RANK_FILE = { 0: 'a', 10: 'jack', 11: 'queen', 12: 'king' };
const cardFile = (suit, kind) => `portau/${suit}-${kind === JOKER ? 'joker' : (RANK_FILE[kind] ?? String(kind + 1))}.webp`;

/** A card image; `suit` is cosmetic (suits never matter in Portau). */
export function cardImage(kind, suit = SUITS[kind % 4]) {
  const img = document.createElement('img');
  img.className = 'pt-card';
  img.src = cardFile(suit, kind);
  img.alt = kind === JOKER ? 'Joker' : RANKS[kind];
  img.draggable = false;
  return img;
}

export function slotButton(slot, filled, content) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'pt-slot';
  button.dataset.slot = String(slot);
  if (content) button.append(content);
  else {
    const label = document.createElement('span');
    label.textContent = RANKS[slot];
    button.append(label);
  }
  button.classList.toggle('filled', Boolean(content));
  button.dataset.points = filled === null ? '' : String(slotPoints(filled, slot));
  return button;
}
