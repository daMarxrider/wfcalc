/**
 * Portau advisor in a real browser (#314): a screenshot pasted with Ctrl+V is read like a photo, from
 * the play view too, and a text paste into a number field is left alone. Without a mouse (phones, and
 * headless Chrome) there is no paste button and the hint asks for a photo. The paste is a synthetic
 * ClipboardEvent carrying one of the photo fixtures (portau-vision.test.ts has what it shows).
 * Skipped without a Chromium-family browser.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { browserName, launchBrowser, type Browser } from './browser.ts';

const WAIT = `const until = async (check, what, ms = 15000) => { const end = Date.now() + ms; for (;;) { const found = check(); if (found) return found; if (Date.now() > end) throw new Error('timed out: ' + what); await new Promise((r) => setTimeout(r, 50)); } };`;

function started(child: ChildProcess, ready: RegExp): Promise<void> {
  return new Promise((resolve, reject) => {
    let seen = '';
    child.stdout?.on('data', (chunk) => { seen += String(chunk); if (ready.test(seen)) resolve(); });
    child.on('exit', (code) => { reject(new Error(`exited with code ${String(code)} before it was ready: ${seen}`)); });
  });
}

interface Pasted { view: string; advise: boolean; status: string; yours: string[]; theirs: string[]; textKept: boolean; button: boolean; hint: string }

const photo = readFileSync(new URL('./fixtures/portau/photo-tilted.png', import.meta.url)).toString('base64');

/** Pastes the photo on the play view, waits for the reading, then pastes text into a score field. */
const PASTE = `(async () => { ${WAIT}
  await until(() => document.getElementById('tab-portau').classList.contains('active'), 'the Portau tab');
  const hint = document.getElementById('pa-photo-status').textContent;
  const bytes = Uint8Array.from(atob('${photo}'), (c) => c.charCodeAt(0));
  const image = new DataTransfer();
  image.items.add(new File([bytes], 'screenshot.png', { type: 'image/png' }));
  document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: image, bubbles: true, cancelable: true }));
  const status = document.getElementById('pa-photo-status');
  await until(() => /^(Read\\.|Could not)/.test(status.textContent), 'the reading', 60000);
  const alts = (id) => [...document.querySelectorAll('#' + id + ' img')].map((img) => img.alt);
  const text = new DataTransfer();
  text.setData('text/plain', '12');
  const event = new ClipboardEvent('paste', { clipboardData: text, bubbles: true, cancelable: true });
  document.getElementById('pa-score-0').dispatchEvent(event);
  return {
    view: document.querySelector('input[name="portau-mode"]:checked').value,
    advise: !document.getElementById('portau-advise').hidden,
    status: status.textContent, yours: alts('pa-hand-0'), theirs: alts('pa-hand-1'),
    textKept: !event.defaultPrevented, button: !document.getElementById('pa-paste').hidden, hint,
  };
})()`;

async function checkPaste(browser: Browser, port: number): Promise<void> {
  const pasted = await browser.evaluate(`http://127.0.0.1:${String(port)}/?tab=portau`, PASTE) as Pasted;
  assert.match(pasted.status, /^Read\./, pasted.status);
  assert.equal(pasted.view, 'advise', 'a pasted screenshot switches to the advisor');
  assert.equal(pasted.advise, true);
  assert.deepEqual(pasted.yours, ['10', 'K', '3', 'Q']);
  assert.deepEqual(pasted.theirs, ['A', '3', '2', '2']);
  assert.equal(pasted.textKept, true, 'a text paste into a number field is not taken over');
  // Headless Chrome reports no mouse, like a phone: no paste button, and the hint asks for a photo.
  assert.equal(pasted.button, false, 'no Paste screenshot button without a mouse');
  assert.match(pasted.hint, /^Photograph the game/);
}

void test('Portau: a pasted screenshot is read into the advisor (#314)', { skip: (!browserName && 'no Chromium-family browser installed'), timeout: 120_000 }, async () => {
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const server = spawn(process.execPath, ['src/server.ts', '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
  let browser: Browser | undefined;
  try {
    await started(server, /wfcalc web UI/);
    browser = await launchBrowser();
    await checkPaste(browser, port);
  } finally {
    await browser?.close();
    server.kill();
  }
});
