/**
 * The page side of reading a build from a screenshot (issue #321): turns a picked, pasted or
 * dropped image into pixels and has build-read-worker.js read it.
 */

/** Screenshots wider than this are scaled down first: the reader needs no more, and it is faster. */
const MAX_WIDTH = 2600;

let worker = null;
let nextId = 0;
const waiting = new Map();

function workerFor() {
  if (worker) return worker;
  worker = new Worker(new URL('./build-read-worker.js', import.meta.url), { type: 'module' });
  worker.addEventListener('message', ({ data }) => {
    const job = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) job?.reject(new Error(data.error));
    else job?.resolve(data.result);
  });
  return worker;
}

/** An image file's pixels as ImageData, scaled down to MAX_WIDTH. */
export async function pixelsOf(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_WIDTH / bitmap.width);
  const [width, height] = [Math.round(bitmap.width * scale), Math.round(bitmap.height * scale)];
  const context = new OffscreenCanvas(width, height).getContext('2d');
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return context.getImageData(0, 0, width, height);
}

/**
 * Reads the build on a screenshot. `mods`: the weapon's mods ({ name, maxRank, isExilus }),
 * `arcanes`: the names of the arcanes it takes. Resolves to build-read.js's reading.
 */
export async function readScreenshot(file, mods, arcanes) {
  const image = await pixelsOf(file);
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    workerFor().postMessage({ id, image, mods, arcanes: [...arcanes] }, [image.data.buffer]);
  });
}

/**
 * The image on the clipboard, read when the Paste button is clicked, or null when the clipboard
 * holds none. Throws when the browser cannot read it or the user did not allow it.
 */
export async function clipboardImage() {
  if (!navigator.clipboard?.read) throw new Error('this browser cannot read the clipboard from a button: press Ctrl+V instead');
  for (const item of await navigator.clipboard.read()) {
    const type = item.types.find((t) => t.startsWith('image/'));
    if (type) return new File([await item.getType(type)], 'clipboard', { type });
  }
  return null;
}

/** The first image in a paste or drop, or null. */
export function imageIn(transfer) {
  for (const item of transfer?.items ?? []) {
    if (item.kind === 'file' && item.type.startsWith('image/')) return item.getAsFile();
  }
  return null;
}

const byId = (id) => document.getElementById(id);
let toastTimer = 0;
/** Called when the toast is closed or replaced: a pending question counts as answered no. */
let onDismiss = () => undefined;

/**
 * Shows the toast with `message` and, with `action` ({ label, run }), a button that runs it and
 * closes the toast. It closes by itself after `wait` ms (never with 0).
 */
function toast(message, action, wait) {
  const box = byId('import-toast');
  const dismissed = onDismiss;
  onDismiss = () => undefined;
  dismissed();
  byId('import-message').textContent = message;
  const button = byId('import-action');
  button.hidden = !action;
  button.textContent = action?.label ?? '';
  button.onclick = action ? () => { box.hidden = true; action.run(); } : null;
  box.hidden = false;
  clearTimeout(toastTimer);
  if (wait) toastTimer = setTimeout(() => { box.hidden = true; }, wait);
}

/** The import's toast at the bottom of the window; `undo` adds an Undo button (and keeps the toast longer: it is the way back). */
export function showImportToast(message, undo = null) {
  toast(message, undo && { label: 'Undo', run: undo }, undo ? 20_000 : 8000);
}

/** Asks in the toast whether to go on: resolves true for `label`, false when it is closed or another message replaces it. */
export function askInToast(message, label) {
  return new Promise((resolve) => {
    toast(message, { label, run: () => { onDismiss = () => undefined; resolve(true); } }, 0);
    onDismiss = () => resolve(false);
  });
}

/**
 * Wires paste, drop and the file picker to `importFile`. `panel` is the Mods board: a dropped
 * image file anywhere on it is read (a dragged mod card is not a file and keeps its own handling).
 * A pasted image is read while the Build tab (`buildTab`) is shown.
 */
export function initScreenshotImport({ panel, buildTab, importFile }) {
  const hasFile = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files');
  panel.addEventListener('dragover', (event) => {
    if (!hasFile(event)) return;
    event.preventDefault();
    panel.classList.add('import-over');
  });
  panel.addEventListener('dragleave', (event) => {
    if (!panel.contains(event.relatedTarget)) panel.classList.remove('import-over');
  });
  panel.addEventListener('drop', (event) => {
    if (!hasFile(event)) return;
    event.preventDefault();
    panel.classList.remove('import-over');
    const file = imageIn(event.dataTransfer);
    if (file) void importFile(file);
    else showImportToast('That is not an image: drop a screenshot of the Upgrades screen.');
  });
  document.addEventListener('paste', (event) => {
    if (!buildTab.classList.contains('active')) return;
    const file = imageIn(event.clipboardData);
    if (!file) return;
    event.preventDefault();
    void importFile(file);
  });
  byId('import-paste').addEventListener('click', async () => {
    try {
      const file = await clipboardImage();
      if (file) void importFile(file);
      else showImportToast('No image on the clipboard: copy a screenshot of the Upgrades screen first.');
    } catch (error) {
      showImportToast(`Could not read the clipboard: ${error.message}`);
    }
  });
  byId('import-shot').addEventListener('click', () => byId('import-file').click());
  byId('import-file').addEventListener('change', (event) => {
    const [file] = event.target.files;
    event.target.value = '';
    if (file) void importFile(file);
  });
  byId('import-close').addEventListener('click', () => {
    byId('import-toast').hidden = true;
    const dismissed = onDismiss;
    onDismiss = () => undefined;
    dismissed();
  });
}

let menu = null;
let stopListening = () => undefined;

function closeChoices() {
  menu?.remove();
  menu = null;
  stopListening();
}

/** A small menu under `anchor` with `choices` (names); picking one calls `onPick(name)`. Escape or a click elsewhere closes it. */
export function openChoices(anchor, choices, onPick) {
  closeChoices();
  menu = document.createElement('ul');
  menu.className = 'complete-menu import-choices';
  menu.setAttribute('role', 'menu');
  for (const [i, name] of choices.entries()) {
    const item = document.createElement('li');
    item.setAttribute('role', 'menuitem');
    item.tabIndex = -1;
    item.textContent = name;
    if (i === 0) item.append(Object.assign(document.createElement('span'), { className: 'hint', textContent: 'as read' }));
    item.addEventListener('click', () => {
      closeChoices();
      onPick(name);
    });
    item.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        item.click();
      }
    });
    menu.append(item);
  }
  const box = anchor.getBoundingClientRect();
  Object.assign(menu.style, { left: `${box.left}px`, top: `${box.bottom + 4}px` });
  document.body.append(menu);
  menu.firstElementChild?.focus();
  const away = (event) => {
    if (event.type === 'keydown' ? event.key !== 'Escape' : menu?.contains(event.target)) return;
    closeChoices();
    anchor.focus();
  };
  document.addEventListener('pointerdown', away, true);
  document.addEventListener('keydown', away, true);
  stopListening = () => {
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', away, true);
  };
}
