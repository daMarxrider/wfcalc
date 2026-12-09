/**
 * What Baro Ki'Teer and Varzia sell right now: the "Right now" card on the Drops tab's Baro view and
 * "Prime Resurgence now" on the Primes tab. All markup is in index.html. Endpoint: /api/worldstate
 * (docs/api.md). The countdowns tick here; when one runs out, the world state is asked for again.
 */

const byId = (id) => document.getElementById(id);
const fromTemplate = (id) => byId(id).content.firstElementChild.cloneNode(true);
const number = (value) => value.toLocaleString('en-US');
const when = (ms) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const day = (ms) => new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
/** Asked again when shown after this long: Baro's stock appears in the world state when he arrives. */
const STALE = 5 * 60_000;

/** "2 d 4 h", "3 h 12 min", "8 min". */
function span(ms) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days) return `${days} d ${hours} h`;
  return hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

const ago = (ms) => (ms < 60_000 ? 'just now' : `${span(ms)} ago`);

const PANELS = {
  baro: {
    prefix: 'baro-now',
    noStock: (view) => (view.state === 'here'
      ? 'His stock is not in this copy of the world state: it was read before he arrived.'
      : 'His stock shows here once he arrives.'),
  },
  resurgence: {
    prefix: 'resurgence-now',
    noStock: () => 'This copy of the world state lists no rotation.',
  },
};

const ESTIMATE = '(usually every two weeks; an estimate, not in this copy)';

/**
 * The trader's state in words. A projected visit is an estimate: his gap is sometimes one or three
 * weeks, and the hour moves with US daylight saving, so it gets a date and no countdown.
 */
export function stateText(view, now) {
  if (view.projected) return view.state === 'here' ? `probably here until ${day(view.expiry)} ${ESTIMATE}` : `expected ${day(view.activation)} ${ESTIMATE}`;
  if (view.state === 'coming') return `arrives ${when(view.activation)}, in ${span(view.until - now)}`;
  if (view.state === 'here') return `here until ${when(view.expiry)}, ${span(view.until - now)} left`;
  return `rotation ended ${when(view.expiry)}; the next one is not in this copy`;
}

/**
 * Whether to ask for the world state again: a countdown has run out, or a trader is here whose
 * stock the world state does not list yet (it appears a little after his arrival). The server
 * and the Pages worker read it at most once a minute, whatever the rate of asking.
 */
export function needsReload(reply, now) {
  return [reply.baro, reply.resurgence].some((view) => view
    && ((view.until !== null && view.until <= now) || (view.state === 'here' && !view.items && !view.projected)));
}

function stockRow(item) {
  const row = fromTemplate('live-stock-row');
  row.querySelector('.nm').textContent = item.name;
  row.querySelector('.prime').textContent = item.primePrice ? number(item.primePrice) : '–';
  row.querySelector('.regular').textContent = item.regularPrice ? number(item.regularPrice) : '–';
  return row;
}

let reply = null;
let readAt = 0;
let pending = null;
let timer = 0;
const shown = new Set();

/** Where the data came from and how old it is. */
function metaText(now) {
  const source = new URL(reply.source).host;
  const read = `read ${when(Date.parse(reply.fetchedAt))}`;
  if (reply.live) return `Live from ${source}, ${read}.`;
  return `Live read failed (${reply.error}). Showing the copy from ${source}, ${read}, ${ago(now - Date.parse(reply.fetchedAt))}; times are worked out from it.`;
}

/** The stock table, or why there is none. Returns the explanation ('' when the table shows). */
function renderStock(id, view, panel) {
  const items = view && view.state !== 'gone' ? view.items : null;
  id('stock').hidden = !items;
  id('rows').replaceChildren(...(items ?? []).toSorted((a, b) => a.name.localeCompare(b.name)).map(stockRow));
  return view && !items && view.state !== 'gone' ? panel.noStock(view) : '';
}

function render(name) {
  const panel = PANELS[name];
  const view = reply[name];
  const now = Date.now();
  const id = (part) => byId(`${panel.prefix}-${part}`);
  id('state').textContent = view ? stateText(view, now) : 'not in the world state';
  // A projected visit has no relay: each visit is at another one.
  id('where').textContent = view ? (view.location ?? 'not known yet') : '–';
  id('age').textContent = `${reply.live ? 'live' : 'copy'}, read ${ago(now - Date.parse(reply.fetchedAt))}`;
  id('meta').textContent = [renderStock(id, view, panel), metaText(now)].filter(Boolean).join(' ');
}

/** Redraws every card shown, or asks again (see needsReload). */
function tick() {
  if (needsReload(reply, Date.now())) void load();
  else for (const name of shown) render(name);
}

async function load() {
  pending ??= (async () => {
    const response = await fetch('/api/worldstate');
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? `/api/worldstate: ${response.status}`);
    reply = body;
    readAt = Date.now();
  })().finally(() => { pending = null; });
  try {
    await pending;
    for (const name of shown) render(name);
    timer ||= setInterval(tick, 30_000);
  } catch (error) {
    for (const name of shown) byId(`${PANELS[name].prefix}-state`).textContent = `could not load: ${error.message}`;
  }
}

/** Called when the Baro view ('baro') or the Primes tab ('resurgence') is shown. */
export function showLive(name) {
  shown.add(name);
  if (reply && Date.now() - readAt < STALE) render(name);
  else void load();
}
