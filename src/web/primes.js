/**
 * The Primes tab: which Warframes are expected to be primed next, and the release history.
 * All markup is in index.html; rows are cloned from its templates. Endpoint: /api/primes (docs/api.md).
 */

import { showLive } from './live.js';

const byId = (id) => document.getElementById(id);
const fromTemplate = (id) => byId(id).content.firstElementChild.cloneNode(true);
const day = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const monthOf = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const share = (value) => `${Math.round(value * 100)}%`;

const RELICS = { available: 'dropping', vaulted: 'vaulted', never: 'Founders only' };
const RHYTHM = { alternating: 'one and one', pairs: 'two and two', none: 'no rhythm to be seen' };

/** "Rauta (Primary), Vitrica (Melee)" with the names set off from their kinds. */
function gearList(cell, gear, marked) {
  cell.replaceChildren(...gear.flatMap((item, index) => {
    const name = document.createElement('b');
    name.textContent = item.name;
    const mark = marked && item.signature ? '*' : '';
    return [index ? ', ' : '', name, ` ${item.kind.toLowerCase()}${mark}`];
  }));
  if (!gear.length) cell.textContent = '–';
}

function forecastRow(row) {
  const line = fromTemplate('primes-forecast-row');
  if (row.position === 1) line.className = 'next';
  line.querySelector('.pos').textContent = row.position;
  line.querySelector('.nm').textContent = `${row.frame} Prime`;
  line.querySelector('.sex').textContent = row.sex;
  line.querySelector('.expected').textContent = monthOf(row.expected);
  line.querySelector('.window').textContent = `${monthOf(row.earliest)} to ${monthOf(row.latest)}`;
  line.querySelector('.age').textContent = row.ageRank;
  line.querySelector('.released').textContent = monthOf(row.released);
  gearList(line.querySelector('.gear'), row.releasedWith, false);
  return line;
}

function historyRow(row) {
  const line = fromTemplate('primes-history-row');
  line.querySelector('.nm').textContent = `${row.frame} Prime`;
  line.querySelector('.sex').textContent = row.sex;
  line.querySelector('.primed').textContent = day(row.primed);
  line.querySelector('.version').textContent = row.version;
  line.querySelector('.waited').textContent = `${(row.waitDays / 365.25).toFixed(1)} y`;
  line.querySelector('.rank').textContent = row.rank || '–';
  gearList(line.querySelector('.gear'), row.with, true);
  line.querySelector('.relics').textContent = RELICS[row.relics];
  return line;
}

function standalone(item) {
  const entry = document.createElement('span');
  const date = document.createElement('small');
  date.textContent = ` ${monthOf(item.prime.date)}`;
  entry.append(`${item.name} Prime`, date);
  return entry;
}

function showFacts(reply) {
  const [next] = reply.forecast;
  const { backtest, pace } = reply;
  byId('primes-next').textContent = next ? `${next.frame} Prime, around ${monthOf(next.expected)}` : 'every Warframe has its Prime';
  byId('primes-rhythm').textContent = backtest.due ? `${RHYTHM[backtest.rhythm]}: a ${backtest.due.toLowerCase()} Warframe is due` : RHYTHM[backtest.rhythm];
  byId('primes-pace').textContent = `a Prime every ${Math.round(pace.days)} days (${pace.shortest} to ${pace.longest} lately)`;
  byId('primes-track').textContent = `Over the last ${backtest.releases} Primes: the rotation rule named ${share(backtest.rotation)} of them, age alone ${share(backtest.oldest)}; `
    + `every one was among the ${backtest.worstRank} oldest Warframes waiting. ${share(backtest.releasedWith)} of releases primed a weapon from the Warframe's own update.`;
}

async function load() {
  const response = await fetch('/api/primes');
  const reply = await response.json();
  if (!response.ok) throw new Error(reply.error ?? `/api/primes: ${response.status}`);
  showFacts(reply);
  byId('primes-forecast-rows').replaceChildren(...reply.forecast.map(forecastRow));
  byId('primes-history-rows').replaceChildren(...[...reply.history].reverse().map(historyRow));
  byId('primes-standalone').replaceChildren(...reply.standalone.flatMap((item, index) => (index ? [' · ', standalone(item)] : [standalone(item)])));
  byId('primes-meta').textContent = `Release data from wiki.warframe.com, read ${day(reply.fetchedAt.slice(0, 10))}. * a weapon from the Warframe's own update.`;
}

let loaded = null;

/** Called when the Primes tab is opened; the data is asked for once. */
export function showPrimesTab() {
  showLive('resurgence');
  loaded ??= load().catch((error) => {
    loaded = null;
    byId('primes-meta').textContent = `Could not load: ${error.message}`;
  });
}
