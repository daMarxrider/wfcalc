/**
 * The Find tab's status line in a real page (#300): off by default (no element, no timer), on with
 * the setting (phase, numbers, "last update"), driven by a canned brute-force stream that never ends.
 * Skipped when no Chromium-family browser is installed.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { browserName, launchBrowser, type Browser } from './browser.ts';

/** Runs in the page: a brute force over a stream that sends `lines` and then stays open. */
const run = (turnOn: boolean) => `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (check, what) => { for (let i = 0; i < 300; i++) { if (check()) return; await sleep(100); } throw new Error('timed out: ' + what + ' / ' + (document.getElementById('find-out')?.innerText ?? '').slice(0, 300)); };
  const delays = [];
  const realInterval = window.setInterval;
  window.setInterval = (fn, ms, ...rest) => { delays.push(ms); return realInterval(fn, ms, ...rest); };
  localStorage.removeItem('wfcalc.progressText');
  const real = window.fetch;
  window.fetch = (url, options) => {
    if (!String(url).includes('/api/bruteforce')) return real(url, options);
    const lines = [{ progress: 3, total: 9, phase: 'planning' }, { progress: 500, total: 1000 }, { progress: 40, total: 200, phase: 'simulating' }];
    const encoder = new TextEncoder();
    return Promise.resolve(new Response(new ReadableStream({ start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(JSON.stringify(line) + '\\n'));
    } }), { headers: { 'content-type': 'application/x-ndjson' } }));
  };
  await until(() => document.querySelectorAll('#weapon-list option, #weapon-list > *').length > 100, 'weapon list');
  const settingBox = document.getElementById('setting-progress-text');
  const before = { exists: Boolean(settingBox), checked: settingBox?.checked };
  ${turnOn ? 'settingBox.click();' : ''}
  const setting = { ...before, saved: localStorage.getItem('wfcalc.progressText') };
  const set = (id, value) => { const el = document.getElementById(id); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
  set('weapon-input', 'Hek');
  await until(() => document.querySelector('#weapon-summary .kpi'), 'weapon summary');
  document.querySelector('.tab[data-tab="find"]').click();
  const brute = document.querySelector('input[name="find-method"][value="bruteforce"]');
  brute.checked = true; brute.dispatchEvent(new Event('change', { bubbles: true }));
  document.getElementById('find-run').click();
  await until(() => document.getElementById('find-phase')?.textContent.includes('Simulating'), 'the simulating phase');
  await sleep(300);
  return {
    setting,
    statusLine: document.getElementById('find-progress-text')?.textContent ?? null,
    ariaLive: document.getElementById('find-progress-text')?.getAttribute('aria-live') ?? null,
    statusTimers: delays.filter((ms) => ms === 1500).length,
  };
})()`;

interface Seen { setting: { exists: boolean; checked: boolean; saved: string | null }; statusLine: string | null; ariaLive: string | null; statusTimers: number }

async function inPage(expression: string): Promise<Seen> {
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const server = spawn(process.execPath, ['src/server.ts', '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
  let browser: Browser | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      let out = '';
      server.stdout.on('data', (chunk) => { out += String(chunk); if (out.includes('wfcalc web UI')) resolve(); });
      server.on('exit', () => { reject(new Error('the server exited')); });
    });
    browser = await launchBrowser();
    return await browser.evaluate(`http://127.0.0.1:${String(port)}/`, expression) as Seen;
  } finally {
    await browser?.close();
    server.kill();
  }
}

const skip = !browserName && 'no Chromium-family browser installed';

void test('the status line is off by default: a setting that is unchecked, no line, no paint timer', { skip, timeout: 120_000 }, async () => {
  const seen = await inPage(run(false));
  assert.deepEqual(seen.setting, { exists: true, checked: false, saved: null });
  assert.equal(seen.statusLine, null);
  assert.equal(seen.statusTimers, 0);
});

void test('with the setting on the line names the phase of a running search and repaints on a timer', { skip, timeout: 120_000 }, async () => {
  const seen = await inPage(run(true));
  assert.deepEqual(seen.setting, { exists: true, checked: false, saved: '1' }, 'ticking the box saves it');
  assert.match(seen.statusLine ?? '', /^Simulating the best builds over the fight · 40 of 200 builds · last update \ds ago$/);
  assert.equal(seen.ariaLive, 'off', 'the line is not announced');
  assert.equal(seen.statusTimers, 1);
});

void test('the GPU exact pass is requested as a stream, from the one place that posts to gpu-finish', () => {
  const app = readFileSync('src/web/app.js', 'utf8');
  assert.equal(app.split('/api/bruteforce/gpu-finish').length - 1, 1, 'every exact pass goes through gpuFinish');
  assert.match(app, /JSON\.stringify\(\{ \.\.\.body, stream: true \}\)/);
});
