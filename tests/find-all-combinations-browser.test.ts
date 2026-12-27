/**
 * The Find tab's "All combinations" switch in a real page (#434): it reaches the brute-force request,
 * greys out Max combinations and is remembered. Skipped when no Chromium-family browser is installed.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { browserName, launchBrowser, type Browser } from './browser.ts';

/** Runs in the page: a brute force with the switch off, then on (the requests are caught), then a fresh load of the page. */
const RUN = `(async () => {
  const until = async (check, what) => { for (let i = 0; i < 300; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error('timed out: ' + what); };
  const sent = [];
  const real = window.fetch;
  window.fetch = (url, options) => {
    if (!String(url).includes('/api/bruteforce')) return real(url, options);
    sent.push(JSON.parse(options.body).allCombinations);
    return Promise.resolve(new Response(JSON.stringify({ error: 'caught by the test' }), { status: 400, headers: { 'content-type': 'application/json' } }));
  };
  await until(() => document.querySelectorAll('#weapon-list > *').length > 100, 'weapon list');
  const weapon = document.getElementById('weapon-input');
  weapon.value = 'Hek'; weapon.dispatchEvent(new Event('input', { bubbles: true })); weapon.dispatchEvent(new Event('change', { bubbles: true }));
  await until(() => document.querySelector('#weapon-summary .kpi'), 'weapon summary');
  document.querySelector('.tab[data-tab="find"]').click();
  const brute = document.querySelector('input[name="find-method"][value="bruteforce"]');
  brute.checked = true; brute.dispatchEvent(new Event('change', { bubbles: true }));
  const look = (doc) => ({ on: doc.getElementById('find-all').checked, maxDisabled: doc.getElementById('find-max-evals').disabled });
  const search = async () => { const before = sent.length; document.getElementById('find-run').click(); await until(() => sent.length > before && !document.getElementById('find-run').disabled, 'request'); };
  const off = look(document);
  await search();
  document.getElementById('find-all').click();
  const on = look(document);
  await search();
  const again = document.createElement('iframe');
  again.src = location.href; document.body.append(again);
  await until(() => again.contentDocument?.querySelectorAll('#weapon-list > *').length > 100, 'second load');
  return { off, on, reloaded: look(again.contentDocument), sent };
})()`;

interface Look { on: boolean; maxDisabled: boolean }
interface Seen { off: Look; on: Look; reloaded: Look; sent: boolean[] }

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

void test('All combinations: off by default, sent with the search, greys out Max combinations, remembered', { skip, timeout: 120_000 }, async () => {
  const seen = await inPage(RUN);
  assert.deepEqual(seen.off, { on: false, maxDisabled: false });
  assert.deepEqual(seen.on, { on: true, maxDisabled: true });
  assert.deepEqual(seen.sent, [false, true]);
  assert.deepEqual(seen.reloaded, { on: true, maxDisabled: true }, 'a fresh load of the page keeps the choice');
});
