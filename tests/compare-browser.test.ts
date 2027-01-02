/**
 * The Compare tab in a real page (#573 to #578): builds picked from the list, one target for both, a result that follows
 * every change, and the phone layout. Skipped when no Chromium-family browser is installed.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { browserName, launchBrowser, type Browser } from './browser.ts';

const build = (mods: string[], more = {}) => ({ weapon: 'Braton Prime', mods: mods.map((name) => ({ name })), enemy: 'Heavy Gunner', level: 50, simulate: true, hit: 'body', stackMode: 'custom', ...more });
/** A name as a crafted share link or an imported build could carry it. */
const MARKUP = '<img src=x onerror="window.ranMarkup = true">';
const LIBRARY = [
  { name: 'strong', savedAt: 1, state: build(['Serration', 'Split Chamber'], { enemy: 'Bombard', level: 150, steelPath: true, hit: 'head' }) },
  { name: 'bare', savedAt: 2, state: build([]) },
  { name: 'misspelled', savedAt: 3, state: build(['Serratoin']) },
  { name: MARKUP, savedAt: 4, state: { ...build([]), weapon: MARKUP, enemy: MARKUP } },
];

/** Opens the app in a frame with the library in place (the saved list is drawn at boot) and runs `steps` against it. */
const inApp = (steps: string, size = 'width: 1400px; height: 900px') => `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (check, what) => { for (let i = 0; i < 150; i++) { const seen = check(); if (seen) return seen; await sleep(100); } throw new Error('timed out: ' + what); };
  localStorage.setItem('wfcalc.builds', ${JSON.stringify(JSON.stringify(LIBRARY))});
  const frame = document.createElement('iframe');
  frame.style.cssText = '${size}';
  const start = async (state) => {
    frame.src = 'about:blank';
    await sleep(50);
    frame.src = location.origin + '/?' + Math.random() + '#' + btoa(JSON.stringify(state));
    await until(() => frame.contentDocument?.querySelector('#saved-list .saved-item') && frame.contentDocument.querySelector('#weapon-summary .kpi'), 'the app');
  };
  document.body.append(frame);
  await start(${JSON.stringify(build([]))});
  const page = () => frame.contentDocument;
  const $ = (id) => page().getElementById(id);
  const tab = (name) => page().querySelector('.tab[data-tab="' + name + '"]').click();
  const verdict = () => page().querySelector('.compare-verdict')?.textContent ?? '';
  const row = (name) => [...page().querySelectorAll('.compare-item')].find((item) => item.querySelector('b').textContent === name);
  const sides = () => Object.fromEntries(['a', 'b'].map((side) => [side, page().querySelector('.compare-side[data-side="' + side + '"][aria-pressed="true"]')?.closest('li').querySelector('b').textContent ?? null]));
  const put = (name, side) => row(name).querySelector('.compare-side[data-side="' + side + '"]').click();
  const reads = (text) => until(() => verdict().includes(text), 'a verdict with "' + text + '", not "' + verdict() + '" / ' + $('compare-out').innerText.slice(0, 200));
  const set = (id, value) => { const el = $(id); if (el.type === 'checkbox') el.checked = value; else el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); };
  const numbers = () => Object.fromEntries([...page().querySelectorAll('table.compare tbody tr:not(.section)')].map((line) => [line.cells[0].textContent, [...line.cells].slice(1).map((cell) => cell.textContent.trim())]));
  const tone = (label) => [...page().querySelectorAll('table.compare tbody tr')].find((line) => line.cells[0].textContent === label).querySelector('.delta span').className;
  ${steps}
})()`;

async function inPage<Seen>(expression: string): Promise<Seen> {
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
const DAMAGE = ['Burst DPS', 'Sustained DPS', 'Average hit', 'Total'];

void test('two saved builds are compared from the list, against the same target, without touching the Build tab', { skip, timeout: 120_000 }, async () => {
  interface Seen { first: Record<string, string | null>; asked: string; better: Record<string, string[]>; tones: string[]; worse: Record<string, string[]>; worseTones: string[]; swapped: object; own: string[]; weaponMods: string; target: string; markup: string; images: number; ran: boolean }
  const seen = await inPage<Seen>(inApp(`
    tab('compare');
    const first = sides();
    const asked = $('compare-out').innerText;
    row('strong').querySelector('.compare-pick').click();
    put('bare', 'a');
    await reads('strong kills');
    const labels = ${JSON.stringify(['Time to kill', ...DAMAGE])};
    const better = numbers(), tones = labels.map(tone);
    const own = [...page().querySelectorAll('.compare-own')].map((card) => card.innerText.replace(/\\s+/g, ' '));
    $('compare-swap').click();
    await reads('bare kills');
    const worse = numbers(), worseTones = labels.map(tone), swapped = sides();
    return { first, asked, better, tones, worse, worseTones, swapped, own, weaponMods: $('ctx-mods').textContent, target: $('compare-target').textContent,
      markup: row(${JSON.stringify(MARKUP)}).querySelector('small').textContent, images: page().querySelectorAll('.compare-list img, #saved-list img').length, ran: Boolean(frame.contentWindow.ranMarkup) };
  `));
  assert.deepEqual(seen.first, { a: 'Current build', b: null });
  assert.match(seen.asked, /Pick a build/);
  assert.match(String(seen.better['Time to kill']?.[2]), /^[\d.]+× faster$/);
  assert.match(String(seen.worse['Time to kill']?.[2]), /^[\d.]+× slower$/);
  for (const label of DAMAGE) {
    assert.match(String(seen.better[label]?.[2]), /^\+[\d.]+%$/, label);
    assert.match(String(seen.worse[label]?.[2]), /^-[\d.]+%$/, label);
    assert.deepEqual(seen.worse[label]?.slice(0, 2), seen.better[label]?.slice(0, 2).reverse(), `${label} trades places`);
  }
  assert.deepEqual(seen.tones, Array(5).fill('up'));
  assert.deepEqual(seen.worseTones, Array(5).fill('down'));
  assert.deepEqual(seen.swapped, { a: 'strong', b: 'bare' });
  assert.match(String(seen.own[0]), /^Only in A · bare nothing$/);
  assert.match(String(seen.own[1]), /^Only in B · strong Serration Split Chamber$/);
  // "strong" was saved for a Steel Path Bombard: the Build tab's target counts, and the Build tab stays as it was.
  assert.match(seen.target, /^Heavy Gunner · level 50 · \d+ kills in a row$/);
  assert.equal(seen.weaponMods, '0 mods');
  assert.ok(seen.markup.includes(MARKUP), 'a name is text');
  assert.equal(seen.images, 0);
  assert.equal(seen.ran, false);
});

void test('the result follows the target, the Build tab and a reload by itself, and a late older answer never wins', { skip, timeout: 120_000 }, async () => {
  interface Seen { at50: string; at120: string; buildLevel: string; target: string; kept: string; keptSides: { a: string; b: string }; reloaded: string; reloadedSides: object; late: string }
  const seen = await inPage<Seen>(inApp(`
    const time = (side) => numbers()['Time to kill']?.[side];
    const changed = async (before, what) => { await until(() => time(0) && time(0) !== before, what); return time(0); };
    tab('compare');
    put('strong', 'b');
    const at50 = await changed(undefined, 'the first result');
    set('compare-level', '120');
    const at120 = await changed(at50, 'the result at level 120');
    const buildLevel = $('level-input').value, target = $('compare-target').textContent;
    // Kept as B, then the Build tab changes: the two differ at once.
    tab('build');
    $('set-as-b').click();
    set('hit-head', true);
    $('strip-input').value = '50'; $('strip-input').dispatchEvent(new Event('change', { bubbles: true }));
    tab('compare');
    await reads('equally fast');
    const kept = verdict(), keptSides = sides();
    put('strong', 'b');
    await reads('strong kills');
    frame.contentWindow.location.reload();
    await until(() => !frame.contentDocument?.querySelector('.compare-verdict') && frame.contentDocument?.querySelector('#weapon-summary .kpi'), 'the reloaded app');
    tab('compare');
    await reads('strong kills');
    const reloaded = verdict(), reloadedSides = sides();
    // The first comparison answers after the second one.
    const real = frame.contentWindow.fetch;
    let held = 0;
    frame.contentWindow.fetch = async (url, options) => { const mine = held++; const answer = await real(url, options); if (mine < 2) await sleep(1500); return answer; };
    put('bare', 'b');
    put('misspelled', 'b');
    await until(() => $('compare-out').innerText.includes('mod not found: Serratoin'), 'the warning of build B');
    await sleep(2000);
    return { at50, at120, buildLevel, target, kept, keptSides, reloaded, reloadedSides, late: $('compare-out').innerText };
  `));
  assert.ok(parseFloat(seen.at120) > parseFloat(seen.at50), `${seen.at120} at level 120, ${seen.at50} at level 50`);
  assert.equal(seen.buildLevel, '120');
  assert.match(seen.target, /level 120/);
  assert.match(seen.keptSides.b, /^Braton Prime kept /);
  assert.equal(seen.keptSides.a, 'Current build');
  assert.match(seen.reloaded, /^strong kills/);
  assert.deepEqual(seen.reloadedSides, { a: 'Current build', b: 'strong' });
  assert.match(seen.late, /B: mod not found: Serratoin/);
});

void test('search, share links, and errors that name the build', { skip, timeout: 120_000 }, async () => {
  interface Seen { found: string[]; none: boolean; badLink: boolean; linked: string | null; goodLink: boolean; failed: string; alone: string }
  const link = `https://example.org/#${Buffer.from(JSON.stringify(build(['Serration']))).toString('base64')}`;
  const seen = await inPage<Seen>(inApp(`
    tab('compare');
    const search = async (text) => { $('compare-search').value = text; $('compare-search').dispatchEvent(new Event('input', { bubbles: true })); return [...page().querySelectorAll('.compare-item b')].map((name) => name.textContent); };
    const found = await search('STRO');
    await search('no such build');
    const none = !$('compare-nothing').hidden;
    await search('');
    set('compare-link', 'https://example.org/');
    const badLink = !$('compare-link-error').hidden;
    set('compare-link', ${JSON.stringify(link)});
    await reads('Shared link kills');
    const linked = sides().b, goodLink = $('compare-link-error').hidden;
    put(${JSON.stringify(MARKUP)}, 'b');
    await until(() => page().querySelector('#compare-out .error'), 'the error');
    const failed = $('compare-out').innerText;
    localStorage.setItem('wfcalc.builds', '[]');
    localStorage.removeItem('wfcalc.compareB');
    frame.src = location.origin + '/?empty';
    await sleep(300);
    await until(() => frame.contentDocument?.querySelector('#saved-list .hint'), 'the app without builds');
    tab('compare');
    return { found, none, badLink, linked, goodLink, failed, alone: $('compare-empty').hidden ? '' : $('compare-empty').innerText };
  `));
  assert.deepEqual(seen.found, ['Current build', 'strong']);
  assert.equal(seen.none, true);
  assert.equal(seen.badLink, true);
  assert.equal(seen.linked, 'Shared link');
  assert.equal(seen.goodLink, true);
  assert.match(seen.failed, /^Build B \(.*weapon not found/);
  assert.match(seen.alone, /No saved builds yet.*save build/s);
});

void test('on a phone the chosen builds and the result share the first screen; the list opens on demand', { skip, timeout: 120_000 }, async () => {
  interface Seen { openFirst: boolean; names: string[]; verdictBottom: number; focus: string; reopened: number; tooWide: boolean }
  const seen = await inPage<Seen>(inApp(`
    tab('compare');
    const visible = () => [...page().querySelectorAll('.compare-item')].filter((item) => item.checkVisibility());
    const openFirst = visible().length === 5;
    const button = row('strong').querySelector('.compare-side[data-side="b"]');
    button.focus();
    button.click();
    await reads('strong kills');
    const names = visible().map((item) => item.querySelector('b').textContent);
    const verdictBottom = page().querySelector('.compare-verdict').getBoundingClientRect().bottom;
    const focus = page().activeElement.getAttribute('aria-label') ?? '';
    $('compare-more').click();
    return { openFirst, names, verdictBottom, focus, reopened: visible().length, tooWide: page().documentElement.scrollWidth > page().documentElement.clientWidth };
  `, 'width: 390px; height: 844px'));
  assert.equal(seen.openFirst, true);
  assert.deepEqual(seen.names, ['Current build', 'strong']);
  assert.ok(seen.verdictBottom < 844 - 64, `the verdict ends at ${String(seen.verdictBottom)}, the tab bar starts at 780`);
  assert.equal(seen.focus, 'strong as build B');
  assert.equal(seen.reopened, 5);
  assert.equal(seen.tooWide, false);
});
