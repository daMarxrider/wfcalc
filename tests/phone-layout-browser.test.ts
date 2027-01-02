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
import { assertMission, MISSION, type MissionRun } from './phone-mission.ts';
import { assertModDrops, MOD_DROPS, type ModDropsRun } from './phone-mod-drops.ts';
import { SPAWN_VIEWS } from './phone-spawns.ts';

// Larger text (Android font scale 1.3) is tried on the narrow phones, where it hurts; the wider ones keep the run short.
const ALL_SIZES = [
  { width: 320, height: 640, scales: [1, 1.3] }, { width: 360, height: 740, scales: [1, 1.3] }, { width: 390, height: 844, scales: [1] }, { width: 412, height: 915, scales: [1] },
  { width: 800, height: 360, scales: [1] }, // landscape
];
const ALL_THEMES = ['dark', 'light', 'retro-dark', 'retro-light', 'hacker', 'xp'];
// WFCALC_PHONE_WIDTHS=320,360 and WFCALC_PHONE_THEMES=xp narrow a run while fixing something.
const only = (name: string): string[] | undefined => process.env[name]?.split(',');
const SIZES = ALL_SIZES.filter((size) => only('WFCALC_PHONE_WIDTHS')?.includes(String(size.width)) ?? true);
const THEMES = ALL_THEMES.filter((theme) => only('WFCALC_PHONE_THEMES')?.includes(theme) ?? true);
const TABS = ['build', 'find', 'abilities', 'compare', 'saved', 'riven', 'drops', 'primes', 'settings'];
const WEAPON = 'Balefire Charger Prime';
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
    const right = el.getBoundingClientRect().right + 1;
    for (const child of el.childNodes) {
      if (child.nodeType === 1) {
        const childStyle = getComputedStyle(child);
        if (childStyle.pointerEvents === 'none' || childStyle.position === 'fixed' || child.getClientRects().length === 0) continue;
        if (child.getBoundingClientRect().right > right) return path(child);
      } else if (child.nodeType === 3 && child.textContent.trim()) {
        const range = document.createRange();
        range.selectNodeContents(child);
        if (range.getBoundingClientRect().right > right) return 'text ' + range.toString().trim().slice(0, 20);
      }
    }
    return '';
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
    // The weapon heading is an input: it must not be what the reader sees (see the heading check below).
    if (el.tagName === 'INPUT' && /^(text|search)$/.test(el.type) && style.opacity !== '0' && el.scrollWidth > el.clientWidth + 1
      && (style.textOverflow !== 'ellipsis' || el.id === 'weapon-input')) {
      report(el, 'input-cut-off', 'value ' + el.scrollWidth + ' > field ' + el.clientWidth);
    }
    const culprit = !scrolls(style) && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && el.tagName !== 'INPUT' && style.display !== 'inline'
      && !ellipsisWithTitle(el, style) ? sticksOut(el) : '';
    if (culprit) {
      report(el, clips(style) ? 'clipped' : 'content-wider', 'scrollWidth ' + el.scrollWidth + ' > clientWidth ' + el.clientWidth + ', because of ' + culprit);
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
  // The Build heading: a wrapping copy of the weapon name is what shows, the field itself is invisible on top.
  const weaponInput = document.getElementById('weapon-input');
  if (weaponInput.checkVisibility({ checkVisibilityCSS: true })) {
    const title = document.getElementById('weapon-title');
    if (!title || !title.checkVisibility()) report(weaponInput, 'weapon-heading', 'no visible #weapon-title next to the field');
    else if (title.textContent !== weaponInput.value) report(title, 'weapon-heading', 'shows "' + title.textContent + '" for the value "' + weaponInput.value + '"');
    else if (title.scrollWidth > title.clientWidth + 1) report(title, 'weapon-heading', 'scrollWidth ' + title.scrollWidth + ' > clientWidth ' + title.clientWidth);
    else if (getComputedStyle(weaponInput).opacity !== '0' && document.activeElement !== weaponInput) report(weaponInput, 'weapon-heading', 'the field itself is what shows');
  }
  // Fixed and sticky bars (tab bar, dock, context strip) hide what scrolls under them: opaque (alpha >= .95), or an opaque image. Then, scrolled to the end,
  // the last line of text must sit above the topmost bar.
  const bars = [...document.querySelectorAll('.sidenav, .dock')].filter((bar) => bar.checkVisibility() && getComputedStyle(bar).position === 'fixed');
  const stuck = [...document.querySelectorAll('.sidenav, .dock, .ctx')].filter((bar) => bar.checkVisibility() && /^(fixed|sticky)$/.test(getComputedStyle(bar).position));
  for (const bar of stuck) {
    const bg = getComputedStyle(bar);
    const alpha = (/^rgba?\\(([^)]*)\\)$/.exec(bg.backgroundColor)?.[1] ?? '').split(/[ ,/]+/).filter(Boolean)[3];
    if (Number(alpha ?? 1) < 0.95 && bg.backgroundImage === 'none') report(bar, 'see-through-bar', 'background ' + bg.backgroundColor);
  }
  if (bars.length) {
    const barTop = Math.min(...bars.map((bar) => bar.getBoundingClientRect().top));
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
    let lowest = null;
    for (const node of document.querySelectorAll('.tab-panel.active *')) {
      if (bars.some((bar) => bar.contains(node)) || !node.checkVisibility() || getComputedStyle(node).position === 'fixed') continue;
      for (const child of node.childNodes) {
        if (child.nodeType !== 3 || !child.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(child);
        const box = range.getBoundingClientRect();
        if (box.height > 0 && (!lowest || box.bottom > lowest.bottom)) lowest = { bottom: box.bottom, text: child.textContent.trim().slice(0, 40), node };
      }
    }
    if (lowest && lowest.bottom > barTop + 1) report(lowest.node, 'under-bar', 'text ends at ' + Math.round(lowest.bottom) + ', bar starts at ' + Math.round(barTop));
    window.scrollTo({ top: 0, behavior: 'instant' });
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
  await until(() => (document.getElementById('weapon-list')?.children.length ?? 0) > 100, 'weapon list');
  setValue('weapon-input', ${JSON.stringify(WEAPON)});
  setValue('enemy-input', ${JSON.stringify(ENEMY)});
  await until(() => document.querySelector('#weapon-summary .kpi'), 'weapon summary');
  // quick search, then load its first build into Build
  tab('find');
  setValue('find-enemy', ${JSON.stringify(ENEMY)});
  document.getElementById('find-run').click();
  await until(() => document.querySelector('#find-out .build-card'), 'quick search result');
  document.querySelector('[data-find-load="0"]').click();
  await until(() => document.getElementById('ctx-mods').textContent !== '0 mods', 'build loaded into Build');
  tab('build');
  document.getElementById('save-build').click();
  await until(() => JSON.parse(localStorage.getItem('wfcalc.builds') ?? '[]').length > 0, 'build saved');
  // a small brute force
  tab('find');
  const brute = document.querySelector('input[name="find-method"][value="bruteforce"]');
  brute.checked = true; brute.dispatchEvent(new Event('change', { bubbles: true }));
  setValue('find-max-evals', '2000');
  document.getElementById('find-out').innerHTML = '';
  document.getElementById('find-run').click();
  await until(() => document.querySelector('#find-out .build-card'), 'brute force result', 90000);
  // the shortlist is past the 2000 budget by its seeds: the result says so
  if (![...document.querySelectorAll('#find-out .chip')].some((chip) => chip.textContent.trim().startsWith('planned'))) throw new Error('no planned-vs-budget chip');
  // the other tabs
  tab('abilities'); document.getElementById('ability-run').click(); await until(() => document.getElementById('ability-out').children.length, 'ability result');
  tab('compare'); document.querySelector('.compare-list li:last-child .compare-pick').click(); await until(() => document.querySelector('#compare-out table.compare'), 'compare result');
  tab('riven'); document.getElementById('riven-run').click(); await until(() => document.getElementById('riven-out').children.length, 'riven result');
  tab('drops'); setValue('drops-q', 'Serration'); await until(() => document.querySelector('#drops-matches > *'), 'drops matches');
  const match = document.querySelector('#drops-matches > *'); if (match) match.click();
  await until(() => !document.getElementById('drops-result').hidden, 'drops result');
  tab('find');
  // The mod library lists hundreds of cards; sixteen show the layout and keep the scans quick.
  const cap = document.createElement('style'); cap.textContent = '#mod-list .lib-card:nth-child(n+17) { display: none; }'; document.head.append(cap);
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
  // The status line is an opt-in setting (#300): on for these scans, with a long step name and big numbers.
  localStorage.setItem('wfcalc.progressText', '1');
  tab('find');
  document.getElementById('find-run').click();
  await until(() => document.querySelector('#find-progress'), 'progress bar');
  await until(() => document.getElementById('find-phase').textContent.includes('combinations'), 'progress text');
  await until(() => document.getElementById('find-progress-text')?.textContent.includes('last update'), 'status line');
  return [document.getElementById('find-phase').textContent, document.getElementById('find-progress-text').textContent];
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
    if ((message as { method?: string }).method === 'Page.javascriptDialogOpening') void send('Page.handleJavaScriptDialog', { accept: true, promptText: 'Phone build with a rather long name' });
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
      // The running search's bar and status line sit below the form: bring them into the shot.
      if (where.includes('running')) await session.run("document.getElementById('find-out').scrollIntoView({ block: 'center', behavior: 'instant' })");
      const shot = await session.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(shots, `${where.replace(/[^\w.-]+/g, '_')}_${name}.png`), Buffer.from(shot?.data ?? '', 'base64'));
    }
  }
  return all;
}

/** The tabs in every theme at every text size. Screenshots (when asked for) are the dark theme at normal size. */
async function scanEverySetting(session: Session, view: { label: string; tabs: string[]; scales: number[]; shots?: string }): Promise<Finding[]> {
  const { label, tabs, scales, shots } = view;
  const all: Finding[] = [];
  for (const scale of scales) {
    await session.run(SCALE_TEXT(scale));
    for (const theme of THEMES) {
      await session.run(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
      all.push(...await scan(session, `${label} ${theme} x${String(scale)}`, tabs, theme === 'dark' && scale === 1 ? shots : undefined));
    }
  }
  return all;
}

/** Screenshots of the mission fields and the first result card at the first size, dark theme, normal text. */
async function shootMission(session: Session, shots: string, firstSize: () => Promise<unknown>): Promise<void> {
  await firstSize();
  await session.run(SCALE_TEXT(1));
  await session.run("document.documentElement.dataset.theme = 'dark'");
  for (const [name, selector] of [['fields', '#find-mission-count'], ['result', '#find-out .build-card']]) {
    await session.run(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center', behavior: 'instant' })`);
    const shot = await session.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(shots, `mission_${name}_${String(SIZES[0].width)}.png`), Buffer.from(shot?.data ?? '', 'base64'));
  }
}

/** The Drops tab's spawn lists and where-lines (#302), in every theme and text size; with `shots`, the section itself at the first size. */
async function scanSpawnViews(session: Session, setSize: (size: (typeof SIZES)[number]) => Promise<unknown>, shots?: string): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const view of SPAWN_VIEWS) {
    if (shots) {
      // scrolled into view: the scans below start each tab from its top
      await setSize(SIZES[0]);
      await session.run(SCALE_TEXT(1));
      await session.run("document.documentElement.dataset.theme = 'dark'");
      await session.run(view.script);
      const shot = await session.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(shots, `${view.name}_${String(SIZES[0].width)}.png`), Buffer.from(shot?.data ?? '', 'base64'));
    }
    await session.run(view.script);
    for (const size of SIZES) {
      await setSize(size);
      findings.push(...await scanEverySetting(session, { label: `${String(size.width)}x${String(size.height)} ${view.name}`, tabs: ['drops'], scales: size.scales, shots }));
    }
  }
  return findings;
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
  let mission: MissionRun | undefined;
  let modDrops: ModDropsRun | undefined;
  try {
    await started(server, /wfcalc web UI/);
    browser = await launchBrowser();
    const session = await connect(browser.port);
    await session.send('Page.enable');
    // One page load and one fill (the searches are the slow part); the phone size changes underneath it.
    const setSize = (size: (typeof SIZES)[number]) => session.send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 3, mobile: true });
    await setSize(SIZES[0]);
    // A pretend GPU (MISSION switches it on): the brute force would use it (and fall back to the CPU) unless the objective forbids it (#266).
    await session.send('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(navigator, 'gpu', { value: { requestAdapter: () => Promise.resolve({ info: { vendor: 'test' } }) } });" });
    // A touch screen (hover: none): the app then shows a tapped control's title in a bubble (#301 checks it does not outlive a tab switch).
    await session.send('Page.addScriptToEvaluateOnNewDocument', { source: "const realMatchMedia = window.matchMedia.bind(window); window.matchMedia = (query) => (/hover:\\s*none/.test(query) ? { matches: true, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : realMatchMedia(query));" });
    await session.send('Page.navigate', { url: `http://127.0.0.1:${String(appPort)}/` });
    await session.run(`(async () => { ${HELPERS} await until(() => document.readyState === 'complete' && location.pathname === '/' && document.querySelector('.tab') && document.getElementById('weapon-list'), 'page loaded'); })()`);
    await session.run(FILL);
    for (const size of SIZES) {
      await setSize(size);
      findings.push(...await scanEverySetting(session, { label: `${String(size.width)}x${String(size.height)}`, tabs: TABS, scales: size.scales, shots }));
    }
    // the mission objective: fields, requests and chips (#266); the scans below show its fields and result
    mission = await session.run(MISSION) as MissionRun;
    if (shots) await shootMission(session, shots, () => setSize(SIZES[0]));
    for (const size of SIZES) {
      await setSize(size);
      findings.push(...await scanEverySetting(session, { label: `${String(size.width)}x${String(size.height)} mission`, tabs: ['find'], scales: size.scales, shots }));
    }
    findings.push(...await scanSpawnViews(session, setSize, shots));
    // the progress bar of a running brute force, in every theme and text size
    const [bar, statusLine] = await session.run(FREEZE_PROGRESS) as string[];
    assert.match(bar, /combinations/);
    assert.match(statusLine, /^Walking the combinations · 123,456,789 of 987,654,321 combinations · last update \ds ago$/);
    for (const size of SIZES) {
      await setSize(size);
      findings.push(...await scanEverySetting(session, { label: `${String(size.width)}x${String(size.height)} running`, tabs: ['find'], scales: size.scales, shots }));
    }
    // the Build slot's drops button, rank, remove and rename (#301), on the build the fill loaded; last, because it removes a mod
    await setSize(SIZES[0]);
    // The Build slots with a wide fallback font (a CI runner without the usual fonts): nothing may overflow (#301).
    await setSize(SIZES[0]);
    await session.run(`(() => { const style = document.createElement('style'); style.id = 'wide-font'; style.textContent = '* { font-family: monospace !important }'; document.head.append(style); })()`);
    await session.run(SCALE_TEXT(1.3));
    await session.run("document.documentElement.dataset.theme = 'dark'");
    findings.push(...await scan(session, 'wide font 1.3x dark', ['build']));
    await session.run("document.getElementById('wide-font').remove()");
    await session.run(SCALE_TEXT(1));
    if (shots) {
      await session.run(SCALE_TEXT(1));
      await session.run("document.documentElement.dataset.theme = 'dark'; tab('build'); document.getElementById('slots').scrollIntoView({ block: 'start', behavior: 'instant' })");
      const shot = await session.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(shots, `mod_drops_slots_${String(SIZES[0].width)}.png`), Buffer.from(shot?.data ?? '', 'base64'));
    }
    modDrops = await session.run(MOD_DROPS) as ModDropsRun;
    if (shots) {
      await session.run("tab('drops'); window.scrollTo({ top: 0, behavior: 'instant' })");
      const shot = await session.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(shots, `mod_drops_opened_${String(SIZES[0].width)}.png`), Buffer.from(shot?.data ?? '', 'base64'));
    }
    session.close();
  } finally {
    await browser?.close();
    server.kill();
  }
  assertMission(mission);
  assertModDrops(modDrops);
  const lines = describeFindings(findings);
  assert.equal(lines.length, 0, `${String(lines.length)} overflowing elements:\n${lines.join('\n')}`);
});
