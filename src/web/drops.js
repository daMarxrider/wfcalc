/**
 * The Drops tab: DE's drop tables (search, then every line of an item or a source) and Baro
 * Ki'Teer's forecast and record; his current visit is live.js. All markup is in index.html; rows
 * are cloned from its templates.
 * Endpoints: docs/api.md (/api/drops*, /api/baro*).
 */

import { showLive } from './live.js';

const byId = (id) => document.getElementById(id);
const fromTemplate = (id) => byId(id).content.firstElementChild.cloneNode(true);
const number = (value) => value.toLocaleString('en-US');
/** A percentage without trailing zeros: DE's figures to two decimals (three under 1%), estimates to one. */
const percent = (value, decimals = value >= 1 ? 2 : 3) => `${Number(value.toFixed(decimals))}%`;
const visits = (count) => `${count} ${count === 1 ? 'visit' : 'visits'}`;
/** Baro comes every two weeks outside events. */
const weeks = (count) => `about ${count * 2} weeks`;

async function getJson(url) {
  const response = await fetch(url);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? `${url}: ${response.status}`);
  return body;
}

function debounce(run, ms) {
  let timer = 0;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => run(...args), ms);
  };
}

/* ---------- drop tables ---------- */

const KIND_LABEL = { item: 'item', source: 'source' };

function showMatches(matches) {
  const box = byId('drops-matches');
  box.replaceChildren(...matches.map((match) => {
    const row = fromTemplate('drops-match-row');
    row.querySelector('.nm').textContent = match.name;
    row.querySelector('.badge').textContent = KIND_LABEL[match.kind];
    row.onclick = () => showDrops(match.name, match.kind);
    return row;
  }));
  box.hidden = !matches.length;
}

async function searchDrops() {
  const query = byId('drops-q').value.trim();
  if (!query) return showMatches([]);
  const matches = await getJson(`/api/drops/search?q=${encodeURIComponent(query)}`);
  // An answer that arrives after the field changed belongs to an older query.
  if (byId('drops-q').value.trim() === query) showMatches(matches);
}

/* ---------- where an enemy spawns (#302) ---------- */

/** Entries a "Spawns at" list shows before "Show all". */
const SPAWN_LIMIT = 8;
/** " · level 7–9" that wraps before the level, never inside it (no-break space and word joiners). */
const levels = (range) => (range ? ` · level\u00a0${range[0]}\u2060–\u2060${range[1]}` : '');

/** One node: a link to the mission's own drop lookup when the drop tables have it, else plain text. */
function spawnEntry(place, withPlanet) {
  const item = document.createElement('li');
  const name = document.createElement(place.source ? 'button' : 'span');
  name.className = place.source ? 'linkish spawn-node' : 'spawn-node';
  name.textContent = place.node;
  if (place.source) {
    name.type = 'button';
    name.onclick = () => showDrops(place.source, 'source');
  }
  const sub = document.createElement('span');
  sub.className = 'sub';
  const planet = withPlanet ? `${place.planet} · ` : '';
  sub.textContent = `${planet}${place.missionType}${levels(place.levelRange)}`;
  item.append(name, ' ', sub);
  return item;
}

/** A titled list of nodes, its entries past SPAWN_LIMIT behind a "Show all" button; `byPlanet` groups them under planet names. */
function spawnGroup(title, places, byPlanet) {
  const group = document.createElement('div');
  group.className = 'spawn-group';
  const head = document.createElement('h5');
  head.textContent = `${title} (${places.length})`;
  const lists = [];
  const holder = document.createElement('div');
  const planets = byPlanet ? [...new Set(places.map((place) => place.planet))] : [''];
  for (const planet of planets) {
    const list = document.createElement('ul');
    list.className = 'spawn-list';
    const entries = places.filter((place) => !byPlanet || place.planet === planet);
    list.append(...entries.map((place) => spawnEntry(place, !byPlanet)));
    if (byPlanet) {
      const label = document.createElement('div');
      label.className = 'spawn-planet';
      label.textContent = planet;
      holder.append(label);
    }
    holder.append(list);
    lists.push(list);
  }
  group.append(head, holder);
  const items = lists.flatMap((list) => [...list.children]);
  if (items.length > SPAWN_LIMIT) collapseSpawns(group, holder, items);
  return group;
}

/** Hides the entries past SPAWN_LIMIT, and each planet label and list left empty, behind a toggle. */
function collapseSpawns(group, holder, items) {
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'chip spawn-toggle';
  const apply = (expanded) => {
    items.forEach((item, at) => { item.hidden = !expanded && at >= SPAWN_LIMIT; });
    for (const list of holder.querySelectorAll('ul')) {
      const empty = [...list.children].every((item) => item.hidden);
      list.hidden = empty;
      if (list.previousElementSibling?.classList.contains('spawn-planet')) list.previousElementSibling.hidden = empty;
    }
    toggle.textContent = expanded ? 'Show fewer' : `Show all ${items.length}`;
    toggle.setAttribute('aria-expanded', String(expanded));
  };
  toggle.onclick = () => apply(toggle.getAttribute('aria-expanded') !== 'true');
  apply(false);
  group.append(toggle);
}

/** The "Spawns at" section of an enemy lookup: `spawns` is { picks, area }, or null when no source places the enemy. */
function showSpawns(spawns) {
  const section = byId('drops-spawns');
  const lists = byId('drops-spawns-lists');
  lists.replaceChildren();
  section.hidden = false;
  byId('drops-spawns-unknown').hidden = spawns !== null;
  byId('drops-spawns-note').hidden = spawns === null;
  if (!spawns) return;
  if (spawns.picks.length) lists.append(spawnGroup('Best-known nodes', spawns.picks, false));
  if (spawns.area.length) lists.append(spawnGroup(spawns.picks.length ? 'Also on its planets' : 'On its planets', spawns.area, true));
}

/** The compact "where" line under an enemy on an item lookup; `hint` is null for an enemy no source places. */
function addSpawnHint(row, hint) {
  const line = document.createElement('span');
  line.className = 'spawn-hint';
  if (!hint) line.textContent = 'spawn locations unknown';
  else {
    const more = hint.total - hint.places.length;
    const rest = hint.kind === 'area' ? ` (${hint.total} nodes)` : ` +${more} more`;
    line.textContent = `${hint.kind === 'picks' ? 'at' : 'on'} ${hint.places.join(', ')}${more > 0 ? rest : ''}`;
  }
  row.querySelector('td').append(line);
}

/** One line: for an item the source it drops from, for a source the item it drops. */
function dropRow(drop, kind, hints) {
  const row = fromTemplate('drops-row');
  const other = kind === 'item' ? drop.source : drop.item;
  const link = row.querySelector('.linkish');
  link.textContent = other;
  link.onclick = () => showDrops(other, kind === 'item' ? 'source' : 'item');
  if (hints && drop.source in hints) addSpawnHint(row, hints[drop.source]);
  const where = row.querySelector('.where');
  where.querySelector('.kind').textContent = kind === 'item' ? drop.sectionLabel : drop.detail;
  where.querySelector('.sub').textContent = kind === 'item' ? drop.detail : '';
  row.querySelector('.rarity').textContent = drop.rarity;
  row.querySelector('.share').textContent = percent(drop.chance);
  const effective = row.querySelector('.eff');
  effective.textContent = percent(drop.effectiveChance);
  if (drop.tableChance !== null) effective.title = `rolls its table ${percent(drop.tableChance)} of the time`;
  return row;
}

async function showDrops(name, kind) {
  const result = byId('drops-result');
  showMatches([]);
  try {
    const reply = await getJson(`/api/drops/${kind}?name=${encodeURIComponent(name)}`);
    const shownName = kind === 'item' ? reply.drops[0].item : reply.drops[0].source;
    byId('drops-name').textContent = shownName;
    byId('drops-q').value = shownName;
    byId('drops-count').textContent = kind === 'item' ? `drops in ${number(reply.total)} places` : `${number(reply.total)} drops`;
    byId('drops-col-name').textContent = kind === 'item' ? 'Source' : 'Item';
    byId('drops-rows').replaceChildren(...reply.drops.map((drop) => dropRow(drop, kind, reply.hints)));
    if ('spawns' in reply) showSpawns(reply.spawns);
    else byId('drops-spawns').hidden = true;
    const more = byId('drops-more');
    more.hidden = reply.total <= reply.drops.length;
    more.textContent = `Showing the first ${number(reply.drops.length)} of ${number(reply.total)}.`;
  } catch (error) {
    byId('drops-name').textContent = name;
    byId('drops-q').value = name;
    byId('drops-count').textContent = '';
    byId('drops-rows').replaceChildren();
    byId('drops-spawns').hidden = true;
    byId('drops-more').hidden = false;
    byId('drops-more').textContent = `${error.message}. Check the spelling, or pick a match from the list.`;
  }
  result.hidden = false;
}

async function loadTables() {
  const meta = await getJson('/api/drops');
  byId('drops-meta').textContent = `DE's official drop tables of ${meta.updated}: ${number(meta.lines)} lines, ${number(meta.items)} items, ${number(meta.sources)} sources. PC version; figures are DE's, as published.`;
}

/* ---------- Baro Ki'Teer ---------- */

let baro = null;
let openItem = '';

const SORTS = {
  chance: (a, b) => b.chance - a.chance,
  away: (a, b) => b.visitsAway - a.visitsAway,
  wait: (a, b) => a.medianWait - b.medianWait || b.chance - a.chance,
  name: (a, b) => a.name.localeCompare(b.name),
};

const day = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** The item's whole record, shown under its row: every gap between two offerings as a bar. */
function recordRow(entry) {
  const row = fromTemplate('baro-record');
  const { record } = entry;
  const usual = record.medianGap === null ? '' : ` Usual gap ${visits(record.medianGap)} (${weeks(record.medianGap)}), longest ${visits(record.longestGap)}.`;
  row.querySelector('.summary').textContent = `Offered ${record.appearances} ${record.appearances === 1 ? 'time' : 'times'} since ${day(record.firstOffered)}, in ${percent(record.share * 100, 1)} of the visits since.${usual}${entry.seasonal ? ' Sold around a yearly event, so the forecast for it is unreliable.' : ''}`;
  const bars = row.querySelector('.gap-bars');
  const longest = Math.max(...record.gaps, entry.visitsAway, 1);
  const bar = (count, label, now) => {
    const item = document.createElement('i');
    item.style.setProperty('--h', `${Math.max(6, (count / longest) * 100)}%`);
    item.title = label;
    if (now) item.className = 'now';
    return item;
  };
  bars.replaceChildren(...record.gaps.map((gap) => bar(gap, `${visits(gap)} between two offerings`, false)), bar(entry.visitsAway, `${visits(entry.visitsAway)} away now`, true));
  bars.setAttribute('aria-label', `Gaps between offerings, in visits: ${record.gaps.join(', ') || 'none yet'}; ${entry.visitsAway} away now`);
  row.querySelector('.cost').textContent = `${number(record.ducats)} ducats and ${number(record.credits)} credits. Each bar is the gap before one return; the last, outlined bar is the time away now.`;
  return row;
}

function itemRow(entry) {
  const row = fromTemplate('baro-row');
  row.querySelector('.nm').textContent = entry.name;
  row.querySelector('.ty').textContent = entry.type;
  row.querySelector('.chance b').textContent = percent(entry.chance * 100, 1);
  row.querySelector('.chance i').style.width = `${entry.chance * 100}%`;
  row.querySelector('.away').textContent = entry.visitsAway;
  row.querySelector('.half').textContent = entry.medianWait;
  row.querySelector('.most').textContent = entry.longWait;
  row.querySelector('.gap').textContent = entry.record.medianGap ?? '–';
  row.querySelector('.times').textContent = entry.record.appearances;
  row.querySelector('.last').textContent = day(entry.record.lastOffered);
  const toggle = () => {
    openItem = openItem === entry.name ? '' : entry.name;
    renderBaro();
  };
  row.onclick = toggle;
  row.onkeydown = (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    toggle();
  };
  return row;
}

function renderBaro() {
  if (!baro) return;
  const group = document.querySelector('input[name="baro-group"]:checked').value;
  const words = byId('baro-q').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = baro.items
    .filter((entry) => (!group || entry.group === group) && words.every((word) => entry.name.toLowerCase().includes(word)))
    .sort(SORTS[byId('baro-sort').value]);
  byId('baro-rows').replaceChildren(...shown.flatMap((entry) => {
    const row = itemRow(entry);
    if (entry.name !== openItem) return [row];
    row.setAttribute('aria-expanded', 'true');
    return [row, recordRow(entry)];
  }));
  byId('baro-empty').hidden = shown.length > 0;
  byId('baro-meta').textContent = `${number(shown.length)} of ${number(baro.items.length)} items still sold. Select a row for its record.`;
}

async function loadBaro() {
  const reply = await getJson('/api/baro');
  const records = new Map(reply.history.map((record) => [record.name, record]));
  baro = { items: reply.forecast.map((entry) => ({ ...entry, record: records.get(entry.name) })) };
  byId('baro-next').textContent = `expected ${day(reply.nextVisit)} (usually every two weeks)`;
  byId('baro-visits').textContent = `${number(reply.visits)} since ${day(reply.firstVisit)}`;
  renderBaro();
  const test = await getJson('/api/baro/backtest');
  byId('baro-track').textContent = `${percent(test.hitRate * 100, 0)} of its top picks were there, over his last ${test.visits} visits (${percent(test.frequencyHitRate * 100, 0)} when ranking by plain frequency)`;
}

/* ---------- a weapon's Foundry recipe, on the Build tab ---------- */

const hours = (seconds) => (seconds >= 3600 ? `${Number((seconds / 3600).toFixed(1))} h` : `${Math.round(seconds / 60)} min`);

/** Where an ingredient comes from, in a few words; '' if neither the drop tables nor Baro list it. */
function sourceText(source) {
  if (!source) return '';
  if (source.kind === 'baro') return `Baro Ki'Teer, ${percent(source.chance * 100, 1)} next visit`;
  return `${[source.source, source.detail].filter(Boolean).join(', ')} · ${percent(source.chance)}`;
}

function recipeRow(ingredient) {
  const row = fromTemplate('recipe-row');
  row.querySelector('.count').textContent = number(ingredient.count);
  row.querySelector('.what').textContent = ingredient.name;
  row.querySelector('.from').textContent = sourceText(ingredient.source);
  return row;
}

const recipes = new Map();
let recipeShown = '';

/** Shows what the weapon costs to build under its description; hidden for a weapon that is not built in the Foundry. */
export async function showRecipe(weapon) {
  const box = byId('weapon-recipe');
  if (weapon === recipeShown) return;
  recipeShown = weapon;
  box.hidden = true;
  if (!weapon) return;
  if (!recipes.has(weapon)) recipes.set(weapon, getJson(`/api/recipe?weapon=${encodeURIComponent(weapon)}`).then((reply) => reply.recipe));
  const recipe = await recipes.get(weapon).catch(() => null);
  // The answer may arrive after another weapon was chosen.
  if (recipeShown !== weapon || !recipe) return;
  const rush = recipe.rushPlatinum ? [`rush ${recipe.rushPlatinum} platinum`] : [];
  byId('recipe-sum').textContent = [`${number(recipe.credits)} credits`, hours(recipe.seconds), ...rush].join(' · ');
  byId('recipe-rows').replaceChildren(...recipe.ingredients.map(recipeRow));
  box.hidden = false;
}

/* ---------- the tab ---------- */

const loaded = { tables: null, baro: null };
const LOADERS = { tables: loadTables, baro: loadBaro };

function showView() {
  const view = document.querySelector('input[name="drops-view"]:checked').value;
  byId('drops-tables').hidden = view !== 'tables';
  byId('drops-baro').hidden = view !== 'baro';
  if (view === 'baro') showLive('baro');
  // Each view asks for its data once, the first time it is shown.
  loaded[view] ??= LOADERS[view]().catch((error) => {
    loaded[view] = null;
    byId(view === 'tables' ? 'drops-meta' : 'baro-meta').textContent = `Could not load: ${error.message}`;
  });
}

/** Shows the drop lines of an item on the "Drop tables" view (the Build tab's drops button, #301). */
export function openItemDrops(name) {
  document.querySelector('input[name="drops-view"][value="tables"]').checked = true;
  showView();
  return showDrops(name, 'item');
}

/** Called when the Drops tab is opened. */
export function showDropsTab() {
  showView();
}

/** Wires the tab's controls; call once at start-up. */
export function initDropsTab() {
  // ?tab=drops&drops=baro opens the tab on Baro's forecast.
  const wanted = new URLSearchParams(location.search).get('drops');
  for (const input of document.querySelectorAll('input[name="drops-view"]')) {
    if (input.value === wanted) input.checked = true;
    input.onchange = showView;
  }
  byId('drops-q').oninput = debounce(() => searchDrops().catch(() => showMatches([])), 150);
  for (const chip of document.querySelectorAll('#drops-examples [data-drop]')) chip.onclick = () => showDrops(chip.dataset.drop, chip.dataset.kind);
  for (const input of document.querySelectorAll('input[name="baro-group"]')) input.onchange = renderBaro;
  byId('baro-q').oninput = debounce(renderBaro, 120);
  byId('baro-sort').onchange = renderBaro;
  // ?tab=drops&item=Serration or &source=Axi%20A1%20Relic opens that lookup; &baro=Primed%20Continuity that item's record.
  const query = new URLSearchParams(location.search);
  openItem = query.get('baro') ?? '';
  byId('baro-q').value = openItem;
  for (const kind of ['item', 'source']) if (query.get(kind)) void showDrops(query.get(kind), kind);
}
