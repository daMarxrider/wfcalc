/**
 * The Compare tab in a real page: a saved build sent there as B, and how the table reads (#573).
 * Skipped when no Chromium-family browser is installed.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { browserName, launchBrowser, type Browser } from './browser.ts';

const build = (mods: string[]) => ({ weapon: 'Braton Prime', mods: mods.map((name) => ({ name })), enemy: 'Heavy Gunner', level: 50, simulate: true, hit: 'body', stackMode: 'custom' });
/** A name as a crafted share link or an imported build could carry it. */
const MARKUP = '<img src=x onerror="window.ranMarkup = true">';
const LIBRARY = [
  { name: 'strong', state: build(['Serration', 'Split Chamber']) },
  { name: 'bare', state: build([]) },
  { name: MARKUP, state: { ...build([]), weapon: MARKUP, enemy: MARKUP } },
];

const RUN = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (check, what) => { for (let i = 0; i < 150; i++) { const seen = check(); if (seen) return seen; await sleep(100); } throw new Error('timed out: ' + what); };
  // The saved list is drawn at boot: a second copy of the app, in a frame, starts with the library in place.
  localStorage.setItem('wfcalc.builds', ${JSON.stringify(JSON.stringify(LIBRARY))});
  const frame = document.createElement('iframe');
  frame.style.cssText = 'width: 1400px; height: 900px';
  frame.src = location.href;
  document.body.append(frame);
  await until(() => frame.contentDocument?.querySelector('#saved-list .saved-item'), 'the saved list');
  const document_ = frame.contentDocument;
  const $ = (id) => document_.getElementById(id);
  const tab = (name) => document_.querySelector('.tab[data-tab="' + name + '"]').click();
  const load = (index) => {
    tab('saved');
    document_.querySelector('[data-load="' + index + '"]').click();
  };
  const compare = async (index) => {
    $('compare-out').innerHTML = '';
    tab('saved');
    document_.querySelector('[data-compare="' + index + '"]').click();
    await until(() => document_.querySelector('#compare-out table'), 'the comparison');
    return [...document_.querySelectorAll('#compare-out tbody tr')]
      .map((row) => [row.cells[0].textContent, row.cells[3].textContent, row.cells[3].firstElementChild?.className ?? '']);
  };
  load(1);
  const strongerB = await compare(0);
  const names = [...document_.querySelectorAll('#saved-list .saved-item')].at(-1);
  const markup = { title: names.querySelector('b').textContent, images: document_.querySelectorAll('#saved-list img').length };
  load(0);
  const weakerB = await compare(1);
  return { strongerB, weakerB, markup, ran: Boolean(frame.contentWindow.ranMarkup) };
})()`;

interface Seen { strongerB: string[][]; weakerB: string[][]; markup: { title: string; images: number }; ran: boolean }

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

void test('B vs A: a stronger B reads as better in every row, a weaker B as worse; saved names are text', { skip, timeout: 120_000 }, async () => {
  const seen = await inPage(RUN);
  const better = seen.strongerB.filter(([label]) => label !== 'Elements');
  const worse = seen.weakerB.filter(([label]) => label !== 'Elements');
  assert.equal(better.length, 4);
  assert.equal(worse.length, 4);
  for (const [label, text, tone] of better) {
    assert.match(String(text), label === 'Time to kill' ? /^[\d.]+× faster$/ : /^\+[\d.]+%$/, label);
    assert.equal(tone, 'up', label);
  }
  for (const [label, text, tone] of worse) {
    assert.match(String(text), label === 'Time to kill' ? /^[\d.]+× slower$/ : /^-[\d.]+%$/, label);
    assert.equal(tone, 'down', label);
  }
  assert.deepEqual(seen.markup, { title: MARKUP, images: 0 });
  assert.equal(seen.ran, false);
});
