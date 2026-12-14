/**
 * The Drops tab's "Spawns at" section in a real browser (#302): an enemy lookup lists its nodes with
 * links to each mission's own lookup, long lists collapse after 8 entries behind "Show all", an enemy no
 * source places says "spawn locations unknown", and an item lookup puts a compact where-line under each
 * enemy. The overflow scans at phone sizes are in phone-layout-browser.test.ts. Skipped without a
 * Chromium-family browser.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { browserName, launchBrowser, type Browser } from './browser.ts';

const WAIT = `const until = async (check, what, ms = 8000) => { const end = Date.now() + ms; for (;;) { const found = check(); if (found) return found; if (Date.now() > end) throw new Error('timed out: ' + what); await new Promise((r) => setTimeout(r, 50)); } };`;

function started(child: ChildProcess, ready: RegExp): Promise<void> {
  return new Promise((resolve, reject) => {
    let seen = '';
    child.stdout?.on('data', (chunk) => { seen += String(chunk); if (ready.test(seen)) resolve(); });
    child.on('exit', (code) => { reject(new Error(`exited with code ${String(code)} before it was ready: ${seen}`)); });
  });
}

interface Spawns {
  heading: string;
  note: boolean;
  unknown: boolean;
  nodes: string[];
  linked: string[];
  subs: string[];
  visible: number;
  toggle: string | null;
}

/** What the section shows after the lookup in the URL has finished. */
const READ = `(async () => { ${WAIT}
  await until(() => !document.getElementById('drops-result').hidden && document.getElementById('drops-name').textContent, 'a lookup');
  const section = document.getElementById('drops-spawns');
  const items = [...section.querySelectorAll('.spawn-list li')];
  return {
    hidden: section.hidden,
    heading: section.querySelector('h4').textContent,
    note: !document.getElementById('drops-spawns-note').hidden,
    unknown: !document.getElementById('drops-spawns-unknown').hidden,
    nodes: items.map((item) => item.querySelector('.spawn-node').textContent),
    subs: items.map((item) => item.querySelector('.sub').textContent),
    linked: items.filter((item) => item.querySelector('button.spawn-node')).map((item) => item.querySelector('button').textContent),
    visible: items.filter((item) => !item.hidden && item.offsetParent !== null).length,
    toggle: section.querySelector('.spawn-toggle')?.textContent ?? null,
    name: document.getElementById('drops-name').textContent,
  };
})()`;

const open = (browser: Browser, port: number, query: string, extra = ''): Promise<unknown> =>
  browser.evaluate(`http://127.0.0.1:${String(port)}/?tab=drops&${query}`, `(async () => { ${WAIT} ${extra} return (${READ}); })()`);

interface App { browser: Browser; port: number }

const urlOf = (app: App, query: string): string => `http://127.0.0.1:${String(app.port)}/?tab=drops&${query}`;

async function checkPicksAndLinks(app: App): Promise<void> {
  // an enemy with the wiki's picks: five nodes, all shown, each a link to its mission table
  const gunner = await open(app.browser, app.port, 'source=Heavy%20Gunner') as Spawns & { hidden: boolean };
  assert.equal(gunner.hidden, false);
  assert.equal(gunner.heading, 'Spawns at');
  assert.equal(gunner.note, true, 'the approximate note');
  assert.deepEqual(gunner.nodes, ['Elion', 'Caloris', 'Lex', 'Rusalka', 'Ara']);
  assert.deepEqual(gunner.linked, gunner.nodes, 'every node has a mission table in the drop tables');
  assert.equal(gunner.toggle, null, 'five entries do not collapse');
  // the level never breaks across lines: a no-break space after "level", word joiners around the dash
  assert.equal(gunner.subs[0], 'Mercury · Capture · level\u00a07\u2060–\u20609');
  assert.equal(gunner.subs[3], 'Sedna · Sabotage · level\u00a032\u2060–\u206036');
  // clicking a node opens that mission's own lookup, and the enemy-only section goes away
  const clicked = await app.browser.evaluate(urlOf(app, 'source=Heavy%20Gunner'),
    `(async () => { ${WAIT} await until(() => document.querySelector('#drops-spawns button.spawn-node'), 'node links');
      document.querySelector('#drops-spawns button.spawn-node').click();
      await until(() => document.getElementById('drops-name').textContent === 'Mercury/Elion (Capture)', 'the mission lookup');
      return { section: document.getElementById('drops-spawns').hidden, q: document.getElementById('drops-q').value, rows: document.querySelectorAll('#drops-rows tr').length };
    })()`) as { section: boolean; q: string; rows: number };
  assert.equal(clicked.section, true, 'a mission lookup has no Spawns at');
  assert.equal(clicked.q, 'Mercury/Elion (Capture)');
  assert.ok(clicked.rows > 0);
}

async function checkCollapse(app: App): Promise<void> {
  // a long area list: 8 shown, "Show all 83", all after the click, 8 again after the second
  const toggle = (clicks: number): string => `await until(() => document.querySelector('.spawn-toggle'), 'toggle'); ${'document.querySelector(\'.spawn-toggle\').click();'.repeat(clicks)}`;
  const tech = await open(app.browser, app.port, 'source=Corpus%20Tech') as Spawns;
  assert.equal(tech.nodes.length, 83);
  assert.equal(tech.visible, 8);
  assert.equal(tech.toggle, 'Show all 83');
  const expanded = await open(app.browser, app.port, 'source=Corpus%20Tech', toggle(1)) as Spawns;
  assert.equal(expanded.visible, 83);
  assert.equal(expanded.toggle, 'Show fewer');
  const again = await open(app.browser, app.port, 'source=Corpus%20Tech', toggle(2)) as Spawns;
  assert.equal(again.visible, 8);
  assert.equal(again.toggle, 'Show all 83');
}

async function checkUnknown(app: App): Promise<void> {
  // an enemy the sources do not place: the note, no nodes, no approximate caveat
  const unknown = await open(app.browser, app.port, 'source=Lyon%20Allard') as Spawns;
  assert.equal(unknown.unknown, true);
  assert.equal(unknown.note, false);
  assert.deepEqual(unknown.nodes, []);
}

async function checkHints(app: App): Promise<void> {
  // an item lookup: a where-line under each enemy, "spawn locations unknown" for one without data
  const hints = await app.browser.evaluate(urlOf(app, 'item=Blunderbuss'),
    `(async () => { ${WAIT} await until(() => document.querySelector('#drops-rows .spawn-hint'), 'hints');
      const rows = [...document.querySelectorAll('#drops-rows tr')].map((row) => ({ name: row.querySelector('.linkish').textContent, hint: row.querySelector('.spawn-hint')?.textContent ?? null }));
      return { rows, section: document.getElementById('drops-spawns').hidden };
    })()`) as { rows: { name: string; hint: string | null }[]; section: boolean };
  assert.equal(hints.section, true, 'an item lookup has no Spawns at');
  const hint = (name: string): string | null | undefined => hints.rows.find((row) => row.name === name)?.hint;
  assert.equal(hint('Heavy Gunner'), 'at Elion (Mercury), Caloris (Mercury), Lex (Ceres) +2 more');
  assert.equal(hint('Narmer Butcher'), 'spawn locations unknown');
  assert.match(hint('Arid Butcher') ?? '', /^on Mars \(\d+ nodes\)$/);
}

void test('Drops tab: Spawns at, links, collapse, unknown note and where-hints (#302)', { skip: (!browserName && 'no Chromium-family browser installed'), timeout: 120_000 }, async () => {
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const server = spawn(process.execPath, ['src/server.ts', '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
  let browser: Browser | undefined;
  try {
    await started(server, /wfcalc web UI/);
    browser = await launchBrowser();
    const app = { browser, port };
    await checkPicksAndLinks(app);
    await checkCollapse(app);
    await checkUnknown(app);
    await checkHints(app);
  } finally {
    await browser?.close();
    server.kill();
  }
});
