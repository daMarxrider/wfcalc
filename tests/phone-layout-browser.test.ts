/**
 * The web UI on phones (#235): no text may overflow its parent and the page may not scroll sideways.
 * A headless Chromium-family browser emulates a phone (320, 360, 390, 412 px portrait plus one
 * landscape size, device scale factor 3), loads the served UI, fills it with long names (weapon, enemy)
 * and real results (quick search, a small brute force, its progress bar, saved builds, compare, riven,
 * abilities, drops), then visits every tab with every stage opened in every theme, at normal text size
 * and at a 1.3x text size (Android font scale), and lists each visible element whose text sticks out.
 *
 * What counts as overflow: an element whose content is wider than it is (scrollWidth > clientWidth)
 * unless it scrolls on purpose (overflow auto/scroll: the tab bar, wide tables), a text line that
 * leaves its block, an element that leaves the viewport outside such a scroller, and a clipped
 * one-line text without a title (ellipsis is fine once the full text is in the title).
 * WFCALC_PHONE_SHOTS=<dir> also writes viewport screenshots of every tab (dark theme) at each size.
 * Skipped when no such browser is installed.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { browserName, launchBrowser, type Browser } from './browser.ts';

const SIZES = [
  { width: 320, height: 640 }, { width: 360, height: 740 }, { width: 390, height: 844 }, { width: 412, height: 915 },
  { width: 800, height: 360 }, // landscape
];
const THEMES = ['dark', 'light', 'retro-dark', 'retro-light', 'hacker'];
const TEXT_SCALES = [1, 1.3];
const TABS = ['build', 'find', 'abilities', 'compare', 'saved', 'riven', 'drops', 'primes', 'settings'];
const WEAPON = 'Deth Machine Rifle Prime';
const ENEMY = 'Sump Dazannah (proxy: Anarch Libritor stats)';

/** Runs in the page: every visible element whose text sticks out of its parent, as { path, kind, text, detail }. */
const FIND_OVERFLOW = `(() => {
  const found = new Map();
  const view = document.documentElement.clientWidth;
  const path = (el) => {
    const parts = [];
    for (let node = el; node && node.nodeType === 1 && parts.length < 5; node = node.parentElement) {
      parts.unshift(node.tagName.toLowerCase() + (node.id ? '#' + node.id : '') + [...node.classList].slice(0, 2).map((c) => '.' + c).join(''));
    }
    return parts.join(' > ');
  };
  const report = (el, kind, detail) => {
    const key = path(el) + '|' + kind;
    if (!found.has(key)) found.set(key, { path: path(el), kind, text: (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 50), detail });
  };
  const scrolls = (style) => /(auto|scroll)/.test(style.overflowX);
  const clips = (style) => /(hidden|clip)/.test(style.overflowX);
  const insideScroller = (el) => {
    for (let node = el.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(node).overflowX)) return true;
    }
    return false;
  };
  // Content that really leaves the box: a child element or a text line past its padding edge. Decoration
  // (pointer-events: none: glows, blurred backdrops, shimmer) may bleed out on purpose.
  const sticksOut = (el) => {
    const right = el.getBoundingClientRect().left + el.clientLeft + el.clientWidth + 1;
    for (const child of el.childNodes) {
      if (child.nodeType === 1) {
        if (getComputedStyle(child).pointerEvents === 'none' || child.getClientRects().length === 0) continue;
        if (child.getBoundingClientRect().right > right) return true;
      } else if (child.nodeType === 3 && child.textContent.trim()) {
        const range = document.createRange();
        range.selectNodeContents(child);
        if (range.getBoundingClientRect().right > right) return true;
      }
    }
    return false;
  };
  const ellipsisWithTitle = (el, style) => clips(style) && style.textOverflow === 'ellipsis' && Boolean(el.title);
  if (document.documentElement.scrollWidth > innerWidth) report(document.body, 'page-scroll', 'scrollWidth ' + document.documentElement.scrollWidth + ' > ' + innerWidth);
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue;
    if (!el.checkVisibility({ checkVisibilityCSS: true }) || el.getClientRects().length === 0) continue;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    // A text field cannot wrap: a value wider than the field must end in an ellipsis, not be cut off.
    if (el.tagName === 'INPUT' && /^(text|search)$/.test(el.type) && el.scrollWidth > el.clientWidth + 1 && style.textOverflow !== 'ellipsis') {
      report(el, 'input-cut-off', 'value ' + el.scrollWidth + ' > field ' + el.clientWidth);
    }
    if (!scrolls(style) && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && el.tagName !== 'INPUT' && style.display !== 'inline'
      && !ellipsisWithTitle(el, style) && sticksOut(el)) {
      report(el, clips(style) ? 'clipped' : 'content-wider', 'scrollWidth ' + el.scrollWidth + ' > clientWidth ' + el.clientWidth);
    }
    if (/(hidden|clip)/.test(style.overflowY) && !/^[1-9]/.test(style.webkitLineClamp) && el.scrollHeight > el.clientHeight + 1 && ownText && el.clientHeight > 0) {
      report(el, 'clipped-tall', 'scrollHeight ' + el.scrollHeight + ' > clientHeight ' + el.clientHeight);
    }
    if (rect.width > 0 && (rect.right > view + 1 || rect.left < -1) && !insideScroller(el) && !scrolls(style) && style.position !== 'fixed') {
      report(el, 'off-screen', 'rect ' + Math.round(rect.left) + '..' + Math.round(rect.right) + ' in ' + view);
    }
    for (const node of el.childNodes) {
      if (node.nodeType !== 3 || !node.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      let block = el;
      while (block.parentElement && getComputedStyle(block).display === 'inline') block = block.parentElement;
      const blockStyle = getComputedStyle(block);
      if (scrolls(blockStyle) || ellipsisWithTitle(block, blockStyle)) continue;
      const box = block.getBoundingClientRect();
      if (text.width > 0 && (text.right > box.right + 1.5 || text.left < box.left - 1.5)) {
        report(block, 'text-outside', 'text ' + Math.round(text.left) + '..' + Math.round(text.right) + ' box ' + Math.round(box.left) + '..' + Math.round(box.right));
      }
    }
  }
  return [...found.values()];
})()`;

/** Makes every px font size scale times larger, like Android's font scale (px text does not follow the browser's font setting). */
const SCALE_TEXT = (scale: number) => `(async () => {
  const link = document.querySelector('link[rel=stylesheet][href*="style.css"]');
  let style = document.getElementById('text-scale');
  if (!style) {
    style = document.createElement('style');
    style.id = 'text-scale';
    style.dataset.source = await (await fetch(link.href)).text();
    document.head.append(style);
  }
  const scale = ${String(scale)};
  style.textContent = style.dataset.source.replace(/(font-size:\\s*|font:[^;]*?)([\\d.]+)px/g, (m, pre, n) => pre + (n * scale).toFixed(2) + 'px');
  link.disabled = scale !== 1;
  style.disabled = scale === 1;
  await document.fonts.ready;
})()`;

/** Page script helpers, installed once per load. */
const HELPERS = `
  window.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.until = async (check, what, ms = 60000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (check()) return; await sleep(100); }
    throw new Error('timed out: ' + what);
  };
  window.setValue = (id, value) => { const el = document.getElementById(id); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
  window.tab = (name) => { document.querySelector('.tab[data-tab="' + name + '"]').click(); };
  window.openAll = () => { for (const d of document.querySelectorAll('details')) d.open = true; };
`;

/** Fills the UI with long names and real results; ends on the Find tab with a brute-force result shown. */
const FILL = `(async () => {
  ${HELPERS}
  await until(() => document.getElementById('weapon-list').children.length > 100, 'weapon list');
  setValue('weapon-input', ${JSON.stringify(WEAPON)});
  setValue('enemy-input', ${JSON.stringify(ENEMY)});
  await until(() => document.querySelector('#weapon-summary .kpi'), 'weapon summary');
  // quick search, then load its first build into Build
  tab('find');
  setValue('find-enemy', ${JSON.stringify(ENEMY)});
  document.getElementById('find-run').click();
  await until(() => document.querySelector('#find-out .build-card'), 'quick search result');
  document.querySelector('[data-find-load="0"]').click();
  await sleep(300);
  tab('build');
  document.getElementById('save-build').click();
  await sleep(300);
  // a small brute force
  tab('find');
  const brute = document.querySelector('input[name="find-method"][value="bruteforce"]');
  brute.checked = true; brute.dispatchEvent(new Event('change', { bubbles: true }));
  setValue('find-max-evals', '2000');
  document.getElementById('find-run').click();
  await until(() => document.querySelector('#find-out .build-card'), 'brute force result', 90000);
  // the other tabs
  tab('abilities'); document.getElementById('ability-run').click(); await until(() => document.getElementById('ability-out').children.length, 'ability result');
  await sleep(300);
  tab('compare'); document.getElementById('compare-run').click(); await until(() => document.getElementById('compare-out').children.length, 'compare result');
  await sleep(300);
  tab('riven'); document.getElementById('riven-run').click(); await until(() => document.getElementById('riven-out').children.length, 'riven result');
  await sleep(300);
  tab('drops'); setValue('drops-q', 'Serration'); await until(() => document.querySelector('#drops-matches > *'), 'drops matches');
  const match = document.querySelector('#drops-matches > *'); if (match) match.click();
  await until(() => !document.getElementById('drops-result').hidden, 'drops result');
  tab('find');
  return true;
})()`;

/** Keeps the brute-force progress bar on screen: the next brute force never finishes. */
const FREEZE_PROGRESS = `(async () => {
  const real = window.fetch;
  window.fetch = (url, options) => {
    if (String(url).includes('/api/bruteforce')) {
      const encoder = new TextEncoder();
      return Promise.resolve(new Response(new ReadableStream({ start(controller) {
        controller.enqueue(encoder.encode(JSON.stringify({ progress: 123456789, total: 987654321 }) + '\\n'));
      } }), { headers: { 'content-type': 'application/x-ndjson' } }));
    }
    return real(url, options);
  };
  tab('find');
  document.getElementById('find-run').click();
  await until(() => document.querySelector('#find-progress'), 'progress bar');
  await sleep(300);
  return document.getElementById('find-phase').textContent;
})()`;

interface Reply { id: number; error?: unknown; result?: { exceptionDetails?: unknown; result?: { value?: unknown }; data?: string } }
interface Session {
  send: (method: string, params?: object) => Promise<Reply['result']>;
  run: (expression: string) => Promise<unknown>;
  close: () => void;
}

/** A DevTools session on the browser's page. */
async function connect(port: number): Promise<Session> {
  const listed = await (await fetch(`http://127.0.0.1:${String(port)}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
  const target = listed.find((entry) => entry.type === 'page');
  if (!target) throw new Error('the browser lists no page');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve); socket.addEventListener('error', reject); });
  let id = 0;
  const pending = new Map<number, (reply: Reply) => void>();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data)) as Reply;
    pending.get(message.id)?.(message);
    pending.delete(message.id);
    // A prompt() (naming a saved build) would block the page for good: accept it.
    if ((message as { method?: string }).method === 'Page.javascriptDialogOpening') void send('Page.handleJavaScriptDialog', { accept: true });
  });
  const send: Session['send'] = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, (reply) => {
      if (reply.error) reject(new Error(`${method}: ${JSON.stringify(reply.error)}`));
      else resolve(reply.result);
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const run: Session['run'] = async (expression) => {
    const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (reply?.exceptionDetails) throw new Error(JSON.stringify(reply.exceptionDetails).slice(0, 600));
    return reply?.result?.value;
  };
  return { send, run, close: () => { socket.close(); } };
}

interface Finding { path: string; kind: string; text: string; detail: string; where: string }

async function scan(session: Session, where: string, tabs: string[], shots?: string): Promise<Finding[]> {
  const all: Finding[] = [];
  for (const name of tabs) {
    await session.run(`(async () => { tab(${JSON.stringify(name)}); openAll(); await document.fonts.ready; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); })()`);
    const found = await session.run(FIND_OVERFLOW) as Omit<Finding, 'where'>[];
    for (const item of found) all.push({ ...item, where: `${where} ${name}` });
    if (shots) {
      const shot = await session.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(shots, `${where.replace(/[^\w.-]+/g, '_')}_${name}.png`), Buffer.from(shot?.data ?? '', 'base64'));
    }
  }
  return all;
}

/** The tabs in every theme at every text size. Screenshots (when asked for) are the dark theme at normal size. */
async function scanEverySetting(session: Session, label: string, tabs: string[], shots?: string): Promise<Finding[]> {
  const all: Finding[] = [];
  for (const scale of TEXT_SCALES) {
    await session.run(SCALE_TEXT(scale));
    for (const theme of THEMES) {
      await session.run(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
      all.push(...await scan(session, `${label} ${theme} x${String(scale)}`, tabs, theme === 'dark' && scale === 1 ? shots : undefined));
    }
  }
  return all;
}

/** One line per element and kind, with the views it showed up in. */
function describeFindings(findings: Finding[]): string[] {
  const grouped = new Map<string, { finding: Finding; views: string[] }>();
  for (const finding of findings) {
    const key = `${finding.kind} ${finding.path}`;
    const entry = grouped.get(key) ?? { finding, views: [] };
    entry.views.push(finding.where);
    grouped.set(key, entry);
  }
  return [...grouped.values()].map(({ finding, views }) =>
    `${finding.kind}: ${finding.path} "${finding.text}" (${finding.detail}) in ${String(views.length)} views, e.g. ${views.slice(0, 3).join('; ')}`);
}

/** Starts a process and resolves once a stdout line matches. */
function started(child: ChildProcess, ready: RegExp): Promise<void> {
  return new Promise((resolve, reject) => {
    let seen = '';
    child.stdout?.on('data', (chunk) => { seen += String(chunk); if (ready.test(seen)) resolve(); });
    child.on('exit', (code) => { reject(new Error(`exited with code ${String(code)} before it was ready: ${seen}`)); });
  });
}

void test('phone layout: no text overflows its parent, no sideways page scroll (#235)', { skip: (!browserName && 'no Chromium-family browser installed'), timeout: 600_000 }, async () => {
  const appPort = 20_000 + Math.floor(Math.random() * 20_000);
  const server = spawn(process.execPath, ['src/server.ts', '--port', String(appPort)], { stdio: ['ignore', 'pipe', 'inherit'] });
  const shots = process.env.WFCALC_PHONE_SHOTS;
  if (shots) mkdirSync(shots, { recursive: true });
  let browser: Browser | undefined;
  const findings: Finding[] = [];
  try {
    await started(server, /wfcalc web UI/);
    browser = await launchBrowser();
    const session = await connect(browser.port);
    await session.send('Page.enable');
    for (const size of SIZES) {
      const label = `${String(size.width)}x${String(size.height)}`;
      await session.send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 3, mobile: true });
      await session.send('Page.navigate', { url: `http://127.0.0.1:${String(appPort)}/` });
      await session.run(`(async () => { ${HELPERS} await until(() => document.querySelector('.tab'), 'ui'); })()`);
      await session.run(FILL);
      findings.push(...await scanEverySetting(session, label, TABS, shots));
      // the progress bar of a running brute force, in every theme and text size
      await session.run(SCALE_TEXT(1));
      await session.run(FREEZE_PROGRESS);
      findings.push(...await scanEverySetting(session, `${label} running`, ['find'], shots));
    }
    session.close();
  } finally {
    await browser?.close();
    server.kill();
  }
  const lines = describeFindings(findings);
  assert.equal(lines.length, 0, `${String(lines.length)} overflowing elements:\n${lines.join('\n')}`);
});
