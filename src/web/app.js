/**
 * wfcalc UI. Vanilla JS, no build step: the server serves these three files directly.
 *
 * Everything the browser shows comes from POST /api/calc, so the UI can never drift from
 * the CLI or the tests. State lives in one object, is mirrored to the URL fragment (so a
 * build is shareable) and to localStorage (so it survives closing the tab).
 */

import { gpuAdapter, adapterName, gpuSearch, gpuRivenSearch, rivenAt, setMargin } from './gpu-search.js';
import { initDropsTab, openItemDrops, showDropsTab, showRecipe } from './drops.js';
import { modDropsButton, openModDrops, syncDropsButton } from './mod-drops.js';
import { showPrimesTab } from './primes.js';
import { showPortauTab } from './portau.js';
import { RENAMED_MODS } from './renamed-mods.js';
import { askInToast, initScreenshotImport, openChoices, readScreenshot, showImportToast } from './build-import.js';
import { ARCANE_SET_TRIES, arcaneCandidates, bestSetResult } from './all-rounder.js';
import { createStatusLine, statusLineEnabled, STATUS_KEY } from './find-progress.js';
import { bruteRoute, enemyRoomText, missionChips, missionRequestFields, noKillLines, resultScore, withMissionAsked } from './mission.js';

/** Artwork: the server caches it under img/ and card/; the GitHub Pages build ships the same folders (tools/build-pages.ts). */
// Relative, so the same paths work from the Node server (/) and the Pages build (/wfcalc/).
const imgUrl = (file) => `img/${file}`;
const cardUrl = (file) => `card/${encodeURIComponent(file)}`;

const MAX_SLOTS = 8; // plus exilus; melee also gets a stance slot that adds capacity
const STORAGE_KEY = 'wfcalc.builds';
const GPU_KEY = 'wfcalc.gpu';
/** Reload buffs timed in the GPU pre-filter (#127): more accurate, up to 3x the GPU time. */
const GPU_RELOAD_KEY = 'wfcalc.gpuReloads';
/** localStorage key of the brute force's shortlist switch ('0' = every combination). */
const SHORTLIST_KEY = 'wfcalc.shortlist';

const ELEMENT_COLORS = {
  impact: '#8b93a8', puncture: '#a08a6a', slash: '#c0504d', heat: '#f0793a',
  cold: '#5bbcec', electricity: '#7f7fdc', toxin: '#9fc03a', blast: '#c6502a',
  corrosive: '#93c203', gas: '#7fb04a', magnetic: '#7f8fd0', radiation: '#c8b23c',
  viral: '#4aa88a', true: '#dcdcdc', void: '#b07fd0', tau: '#d0a05b',
  // Update 45 Tau combinations: Tau's gold mixed toward Impact, Puncture and Slash.
  bind: '#aea58a', marrow: '#c49a6a', rend: '#c87a55',
};

/** Warframe polarity colours, used to tint mod cards. */
const POLARITY_COLORS = {
  madurai: '#e2664f', vazarin: '#4f9de2', naramon: '#c9d24a', zenurik: '#b07fd0',
  unairu: '#7ac77a', penjaga: '#4ac7bb', umbra: '#e0b04a', universal: '#9aa3b5',
};
const polarityColor = (polarity) => POLARITY_COLORS[String(polarity ?? '').toLowerCase()] ?? POLARITY_COLORS.universal;

/** Polarity glyphs as the game shows them on a slot. */
const POLARITY_GLYPH = {
  madurai: 'V', vazarin: 'D', naramon: '–', zenurik: '=', unairu: 'Ω',
  penjaga: 'P', umbra: 'U', universal: '·',
};
const glyph = (polarity) => POLARITY_GLYPH[String(polarity ?? '').toLowerCase()] ?? '';

/** Rarity colours, bronze to platinum like the game. */
const RARITY_COLORS = {
  common: '#c08a5a', uncommon: '#b9c2d0', rare: '#e0b04a', legendary: '#e8e8f0', riven: '#a98ad8',
};
const rarityColor = (rarity) => RARITY_COLORS[String(rarity ?? '').toLowerCase()] ?? '#8d95a7';

/**
 * The headline stat of a mod at a given rank. `levels` holds one line per rank, so an R8
 * Serration shows +135% and not the max-rank +165% the description carries.
 */
function headline(mod, rank) {
  const levels = mod.levels ?? [];
  const line = levels[rank ?? levels.length - 1] ?? (mod.description ?? '').split('\n')[0] ?? '';
  // Keep the number and its sign, drop the rest of the phrase ("+165% Damage" -> "+165%").
  const match = /([+-]?\d+(?:[.,]\d+)?%?)/.exec(line);
  return match ? match[1] : '';
}

// Element names for the colour tags that stand alone ("apply <DT_SLASH_COLOR> on Critical").
const DT_NAMES = { SLASH: 'Slash', PUNCTURE: 'Puncture', FIRE: 'Heat', POISON: 'Toxin', ELECTRICITY: 'Electricity', GAS: 'Gas', RADIANT: 'Void' };

/**
 * Every stat line of a mod at a given rank. The description only holds max-rank values, so
 * each line's first number is scaled the way the engine scales effects; the first line takes
 * its number from `levels` when that has one.
 */
function statLines(mod, rank) {
  const maxRank = mod.maxRank ?? 0;
  const fraction = rank === undefined || maxRank <= 0 ? 1 : (rank + 1) / (maxRank + 1);
  const number = /[+-]?\d+(?:\.\d+)?/;
  return (mod.description ?? '')
    .replace(/<DT_(\w+?)_COLOR>(?![A-Z])/g, (_, key) => DT_NAMES[key] ?? '')
    .replace(/<[^>]*>/g, '')
    .split('\n').filter(Boolean)
    .map((line, i) => {
      const fromLevels = i === 0 ? number.exec(mod.levels?.[rank ?? maxRank] ?? '')?.[0] : undefined;
      return line.replace(number, (n) => fromLevels
        ?? `${n.startsWith('+') ? '+' : ''}${Number((Number(n) * fraction).toFixed(1))}`);
    });
}

/**
 * One mod card: artwork, rarity frame, headline stat, drain, name, stats, compatibility and
 * rank stars — the game's mod card, whose frame is CSS rather than a baked image, so
 * the card always renders even when the artwork fails.
 */
function modCardMarkup(mod, options = {}) {
  const equipped = options.equipped ?? false;
  const showShare = options.showShare ?? false;
  const share = options.share ?? 0;
  const rank = options.rank ?? mod.maxRank ?? 0;
  // The slot passes the drain it really pays (halved on a polarity match); the library shows
  // the max-rank cost with no slot to halve it.
  const drain = options.drain ?? (mod.baseDrain ?? 0) + rank;
  // The frame is coloured by rarity, with a distinct one for Galvanized mods.
  const rarity = /galvan/i.test(mod.name)
    ? 'galvanized'
    : String(mod.rarity ?? 'common').toLowerCase();
  return `
    <div class="mcard ${rarity}" style="--rarity:${rarityColor(mod.rarity)}">
      <span class="mcard-glow" aria-hidden="true"></span>
      ${headline(mod, rank) ? `<span class="mcard-stat" title="${(mod.levels?.[rank] ?? mod.description ?? '').replace(/"/g, '&quot;')}">${headline(mod, rank)}</span>` : ''}
      ${showShare && share > 0.005 ? `<span class="mcard-share">+${(share * 100).toFixed(0)}%</span>` : ''}
      ${mod.isExilus ? '<span class="mcard-exilus" title="Exilus mod: only fits the Exilus slot">exilus</span>' : ''}
      <span class="mcard-drain">${drain}<i class="polarity" style="color:${polarityColor(mod.polarity)}">${glyph(mod.polarity)}</i></span>
      <figure class="mcard-image">
        ${mod.image ? `<img src="${imgUrl(mod.image)}" alt="" loading="lazy" decoding="async" draggable="false" onerror="this.style.display='none'" />` : ''}
      </figure>
      <div class="mcard-text">
        <b>${mod.name}</b>
        <div class="mcard-lines">${statLines(mod, rank).map((line) => `<span>${line}</span>`).join('')}</div>
      </div>
      <div class="mcard-compat">${(mod.classes ?? [])[0] ?? ''}</div>
      <div class="mcard-stars">${rankStars(mod.maxRank ?? 0, rank, options.index)}</div>
      ${equipped ? '<span class="mcard-badge">equipped</span>' : ''}
    </div>`;
}

/**
 * One star per rank, lit up to the current rank, like the game's card. In a slot (`index`
 * given) each star is a button: click star n for rank n, click the top lit star to drop one.
 */
function rankStars(maxRank, rank, index) {
  return Array.from({ length: maxRank }, (_, i) => {
    const lit = i < rank ? ' lit' : '';
    return index === undefined
      ? `<i class="star${lit}">★</i>`
      : `<button class="star${lit}" data-index="${index}" data-star="${i + 1}" title="rank ${i + 1}" aria-label="set rank ${i + 1}">★</button>`;
  }).join('');
}

const emptyState = () => ({
  weapon: '',
  mods: [], // [{ name, rank }]
  slotPolarities: [], // per-slot forma polarity override, null = weapon's own
  catalyst: false,
  arcanes: [],
  buffs: [],
  frame: '',
  frameMods: [],
  warframeArcanes: [],
  abilityStrength: 100,
  augments: [],
  chromaticElement: null,
  riven: null,
  rivenRoll: 1,
  rivenRank: 8,
  incarnon: [],
  comboHits: 0,
  heavyAttack: false,
  aoeDistance: null,
  elementBonus: null,
  enemy: 'Bombard',
  level: 100,
  // Steel Path: health and shields x2.5; with steelPathNodeLevel the level slider is the
  // star-chart node's level and the enemy is 100 levels higher.
  steelPath: false,
  steelPathNodeLevel: true,
  mode: '',
  conditions: {},
  // Where shots land, and how conditional effects (on kill, on hit, aiming) are counted.
  hit: 'body',
  stackMode: 'custom',
  sourceStacks: {}, // name -> stacks, overriding the mode for that mod/arcane/buff
  simulate: true, // status effects build up over a simulated fight
  // Armour strip brought by the squad, the weapon or an ability.
  corrosiveProjections: 0,
  armorStripPercent: 0,
  shatteringImpactHits: 0,
  stripFrom: '',
  lastAbility: '',
});

let state = emptyState();
let allMods = [];
/** Weapon metadata by name, for capacity and polarity matching. */
const weaponData = new Map();
let allBuffs = [];
/** Archon Shard bonuses by colour, from /api/shards. */
let shardCatalog = {};
/** Sniper zoom levels and combo minimums, from /api/snipers. */
let sniperCatalog = {};
/** Riven stat ids and labels, from /api/riven-stats. */
let rivenStatCatalog = [];
/** Warframe mods that give Ability Strength, from /api/frame-mods. */
let frameModNames = [];
/** Lower-case names of the Warframe mods that set Ability Strength (the rest, auras, leave the slider alone). */
let strengthModNames = new Set();
/** Enemy names, for the all-rounder enemy list. */
let enemyNames = [];
const SHARD_COLORS = { crimson: '#d9474b', amber: '#e8a33c', azure: '#4fa3e0', violet: '#a565e0', topaz: '#e2b04a', emerald: '#4fc28a' };
let allAbilities = [];
let calculationId = 0;
/** Mod name -> share of burst DPS, refreshed on every calculation. */
const lastContributions = new Map();

const $ = (id) => document.getElementById(id);
const fmt = (value, digits = 0) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '—'
    : value.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
const pct = (value) => `${(value * 100).toFixed(value < 0.1 ? 2 : 1)}%`;

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.json();
}

/** ---------- modular weapons ---------- */

/** Part names per kind (/api/modular): { zaw: [strikes, grips, links], ... }. */
let modularCatalog = {};
const MODULAR_LABELS = {
  zaw: ['Strike', 'Grip', 'Link'],
  'kitgun-primary': ['Chamber', 'Grip', 'Loader'],
  'kitgun-secondary': ['Chamber', 'Grip', 'Loader'],
  amp: ['Prism', 'Scaffold', 'Brace'],
};

/** Modular weapons are not in /api/weapons (thousands of combinations): fetch one when it is used. */
async function ensureWeaponMeta(name) {
  if (!name || weaponData.has(name) || !name.includes(' / ')) return;
  try {
    const meta = await getJson(`/api/weapon?name=${encodeURIComponent(name)}`);
    weaponData.set(meta.name, meta);
  } catch { /* unknown weapon: the calculation reports it */ }
}

/** The Build tab's kind + part pickers, showing the current weapon when it is modular. */
function renderModularBuilder(kind = weaponData.get(state.weapon)?.modular?.kind ?? $('modular-kind').value) {
  $('modular-kind').value = kind ?? '';
  const current = weaponData.get(state.weapon)?.modular;
  const fields = [...document.querySelectorAll('.modular-row .modular-part')];
  fields.forEach((select, index) => {
    const names = modularCatalog[kind]?.[index] ?? [];
    select.parentElement.hidden = !names.length;
    select.parentElement.querySelector('.modular-label').textContent = MODULAR_LABELS[kind]?.[index] ?? '';
    const chosen = current?.kind === kind ? current.parts[index] : select.value;
    select.innerHTML = '<option value="">—</option>' + names.map((name) => `<option>${escapeHtml(name)}</option>`).join('');
    select.value = names.includes(chosen) ? chosen : '';
  });
}

/** All three parts picked: that combination becomes the Build tab's weapon. */
async function pickModularPart() {
  const parts = [...document.querySelectorAll('.modular-row .modular-part')].map((select) => select.value);
  if (parts.some((part) => !part)) return;
  const name = parts.join(' / ');
  await ensureWeaponMeta(name);
  $('weapon-input').value = name;
  $('weapon-input').dispatchEvent(new Event('change'));
}

/** Find tab, "Modular parts": a box of owned parts per position, all ticked to start with. */
function renderPartsOwned() {
  const kind = $('parts-kind').value;
  $('parts-owned').innerHTML = (modularCatalog[kind] ?? []).map((names, index) => `<div class="field">
      <span class="field-label">${MODULAR_LABELS[kind][index]}s you own</span>
      <div class="status-picks" data-position="${index}">${names
        .map((name) => `<label class="switch"><input type="checkbox" value="${escapeHtml(name)}" checked /> ${escapeHtml(name)}</label>`).join('')}</div>
    </div>`).join('');
}

async function runPartSearch() {
  const base = buildPayload({ contributions: false });
  // What belongs to the Build tab's weapon (mods, riven, Incarnon, fire mode) does not carry over.
  for (const key of ['mods', 'weapon', 'riven', 'incarnon', 'mode', 'elementBonus']) delete base[key];
  if ($('parts-arcane').checked) delete base.arcanes;
  const names = (text) => text.split(',').map((name) => name.trim()).filter(Boolean);
  const parts = [...$('parts-owned').querySelectorAll('[data-position]')]
    .map((box) => [...box.querySelectorAll('input:checked')].map((input) => input.value));
  if (parts.some((list) => !list.length)) {
    $('find-out').innerHTML = '<p class="error">Tick at least one part in every group.</p>';
    return;
  }
  const asked = { objective: $('find-objective').value, ...missionFields() };
  $('find-out').innerHTML = '<div class="working"><p class="hint">scoring every part combination… (a few seconds)</p></div>';
  const response = await fetch('/api/part-search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      kind: $('parts-kind').value,
      parts,
      ...asked,
      kills: findKills(),
      enemy: $('find-enemy').value.trim() || 'Bombard',
      level: findLevel(),
      steelPath: $('find-sp').checked,
      capacity: Number($('find-capacity').value) || 60,
      maxForma: $('find-forma').value === '' ? null : Number($('find-forma').value),
      mustInclude: names($('find-must').value),
      exclude: names($('find-exclude').value),
      chooseArcane: $('parts-arcane').checked,
      simulate: state.simulate !== false,
      base,
    }),
  });
  const result = withMissionAsked(await response.json(), asked);
  if (result.error) {
    $('find-out').innerHTML = `<p class="error">${escapeHtml(result.error)}</p>`;
    return;
  }
  await Promise.all(result.results.map(({ weapon }) => ensureWeaponMeta(weapon)));
  renderFind({
    ...result,
    weapon: `best ${$('parts-kind').selectedOptions[0].textContent.toLowerCase()}`,
    headline: `${result.combinations} combinations scored, best ${result.results.length} searched`,
    builds: result.results.map(({ weapon, build }) => ({ ...build, weapon })),
  });
}

function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

/** ---------- state <-> URL <-> storage ---------- */

function saveToUrl() {
  try {
    history.replaceState(null, '', `#${btoa(unescape(encodeURIComponent(JSON.stringify(state))))}`);
  } catch {
    /* ignore: a non-serialisable state must never break the UI */
  }
}

/** A share link (or just its #hash) -> a full state, or null when it isn't one. */
function decodeState(link) {
  try {
    const hash = link.includes('#') ? link.slice(link.indexOf('#') + 1) : link;
    const decoded = JSON.parse(decodeURIComponent(escape(atob(hash.trim()))));
    return decoded && typeof decoded === 'object' && Array.isArray(decoded.mods) ? { ...emptyState(), ...decoded } : null;
  } catch {
    return null;
  }
}

function loadFromUrl() {
  if (!location.hash || location.hash.length < 2) return false;
  try {
    state = { ...emptyState(), ...JSON.parse(decodeURIComponent(escape(atob(location.hash.slice(1))))) };
    return true;
  } catch {
    return false;
  }
}

/** Set when a drop was refused, so the notes panel can say why. */
let dragWarning = '';

const loadLibrary = () => {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
  } catch {
    return [];
  }
};
const saveLibrary = (builds) => localStorage.setItem(STORAGE_KEY, JSON.stringify(builds));

/** ---------- parsing helpers ---------- */

/** "crit-chance=142.3,multishot,-zoom=40.1": ids with the card's values where given. */
const parseRivenInput = (text) => {
  const stats = [];
  let malus = null;
  const values = {};
  for (const token of text.split(',').map((part) => part.trim()).filter(Boolean)) {
    const negative = token.startsWith('-');
    const [id, raw] = (negative ? token.slice(1) : token).split('=').map((part) => part.trim());
    if (negative) malus = id;
    else stats.push(id);
    const value = raw === undefined ? NaN : Number(raw.replace(/^[x+]/i, '').replace(/%$/, ''));
    if (Number.isFinite(value)) values[id] = value;
  }
  return stats.length ? { stats, malus, ...(Object.keys(values).length ? { values } : {}) } : null;
};

/** Stat ids that can finish the last token of a riven text: `value` is the whole text with it filled in. */
const rivenSuggestions = (text, attributes) => {
  const head = text.slice(0, text.lastIndexOf(',') + 1);
  const last = text.slice(head.length).trimStart();
  // Keep the typed spacing: the browser only shows options that start with the input's text.
  const lead = text.slice(0, text.length - last.length);
  if (last.includes('=')) return [];
  const sign = last.startsWith('-') ? '-' : '';
  const used = new Set(head.split(',').map((part) => part.trim().replace(/^-/, '').split('=')[0].trim()));
  return attributes
    .filter((attribute) => !used.has(attribute.id) && attribute.id.startsWith(last.slice(sign.length).toLowerCase()))
    .map((attribute) => ({ value: `${lead}${sign}${attribute.id}`, name: `${sign}${attribute.id}`, label: attribute.label }));
};

/** Names that finish the last entry of a "Serration, Split Chamber:R3" list, skipping ones already listed. */
const nameSuggestions = (text, names) => {
  const head = text.slice(0, text.lastIndexOf(',') + 1);
  const typed = text.slice(head.length).trimStart();
  const lead = text.slice(0, text.length - typed.length);
  const last = typed.trimEnd().toLowerCase();
  if (!last || last.includes(':')) return [];
  const used = new Set(head.split(',').map((part) => part.split(':')[0].trim().toLowerCase()));
  return names
    .filter((name) => !used.has(name.toLowerCase()) && name.toLowerCase().startsWith(last))
    .map((name) => ({ value: `${lead}${name}`, name }));
};

/** Mod names that fit a weapon, fetched once per weapon. */
const modNameCache = new Map();
const modNamesFor = (weapon) => {
  if (!modNameCache.has(weapon)) {
    modNameCache.set(weapon, getJson(`/api/mods?weapon=${encodeURIComponent(weapon)}`)
      .then((mods) => mods.map((mod) => mod.name)).catch(() => []));
  }
  return modNameCache.get(weapon);
};

/** The one suggestion menu, shared by every autocompleted input: shows `name`, inserts `value`. */
const completeMenu = document.createElement('ul');
completeMenu.id = 'complete-menu';
completeMenu.className = 'complete-menu';
completeMenu.setAttribute('role', 'listbox');
completeMenu.hidden = true;
document.body.append(completeMenu);
let completeOwner = null;
let completeActive = -1;

const hideCompletions = () => {
  completeMenu.hidden = true;
  completeOwner?.setAttribute('aria-expanded', 'false');
  completeOwner?.removeAttribute('aria-activedescendant');
  completeOwner = null;
};

const highlightCompletion = (index) => {
  const items = completeMenu.children;
  completeActive = index;
  for (const [i, item] of [...items].entries()) item.setAttribute('aria-selected', String(i === index));
  if (items[index]) {
    completeOwner.setAttribute('aria-activedescendant', items[index].id);
    items[index].scrollIntoView({ block: 'nearest' });
  }
};

/** Pins the menu under its input; the menu is fixed, so it follows on scroll. */
const placeCompletions = () => {
  if (!completeOwner) return;
  const box = completeOwner.getBoundingClientRect();
  Object.assign(completeMenu.style, { left: `${box.left}px`, top: `${box.bottom + 4}px`, minWidth: `${Math.min(box.width, 320)}px` });
};

const pickCompletion = (input, value) => {
  input.value = value;
  hideCompletions();
  // A value set from code fires no change on blur; the fields recalc on change.
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new Event('change'));
};

/** Shows `suggest(text)` under the input as it is typed in; arrows + Enter or a click pick one. */
const autocomplete = (input, suggest) => {
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', 'complete-menu');
  input.addEventListener('input', async () => {
    // A picked entry matches itself again; nothing is left to offer then.
    const options = (await suggest(input.value)).filter((option) => option.value !== input.value);
    if (document.activeElement !== input) return;
    if (!options.length) return hideCompletions();
    completeMenu.replaceChildren(...options.map((option, i) => {
      const item = document.createElement('li');
      item.id = `complete-${i}`;
      item.setAttribute('role', 'option');
      item.textContent = option.name;
      if (option.label) item.append(Object.assign(document.createElement('span'), { className: 'hint', textContent: option.label }));
      // mousedown, not click: the input must keep focus.
      item.addEventListener('mousedown', (event) => {
        event.preventDefault();
        pickCompletion(input, option.value);
      });
      return item;
    }));
    completeOwner = input;
    placeCompletions();
    input.setAttribute('aria-expanded', 'true');
    completeMenu.hidden = false;
    highlightCompletion(-1);
  });
  input.addEventListener('keydown', (event) => {
    if (completeOwner !== input) return;
    const count = completeMenu.children.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      highlightCompletion((completeActive + (event.key === 'ArrowDown' ? 1 : count - 1) + (completeActive < 0 && event.key === 'ArrowUp' ? 1 : 0)) % count);
    } else if (event.key === 'Enter' && completeActive >= 0) {
      // Before the field's own Enter handling (the slot editor commits on Enter).
      event.preventDefault();
      event.stopImmediatePropagation();
      completeMenu.children[completeActive].dispatchEvent(new MouseEvent('mousedown', { cancelable: true }));
    } else if (event.key === 'Escape') {
      event.stopImmediatePropagation();
      hideCompletions();
    }
  });
  input.addEventListener('blur', hideCompletions);
};
window.addEventListener('scroll', placeCompletions, true);
window.addEventListener('resize', placeCompletions);

/** The riven back as text, values included. */
const rivenText = (riven) => (riven
  ? [...riven.stats.map((id) => (riven.values?.[id] !== undefined ? `${id}=${riven.values[id]}` : id)),
    ...(riven.malus ? [`-${riven.malus}${riven.values?.[riven.malus] !== undefined ? `=${riven.values[riven.malus]}` : ''}`] : [])].join(',')
  : '');

const parseElementBonus = (text) => {
  const [type, raw] = text.split(':');
  const amount = Number((raw ?? '').replace('%', ''));
  if (!type?.trim() || !Number.isFinite(amount)) return null;
  return { type: type.trim().toLowerCase(), value: amount > 1 ? amount / 100 : amount };
};

const parseNameList = (text) =>
  text.split(',').map((name) => name.trim()).filter(Boolean).map((name) => ({ name }));

/** ---------- tabs ---------- */

function showTab(name) {
  for (const tab of document.querySelectorAll('.tab')) {
    tab.classList.toggle('active', tab.dataset.tab === name);
    // the tab bar scrolls on phones: keep the chosen tab visible
    if (tab.dataset.tab === name) tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  for (const panel of document.querySelectorAll('.tab-panel')) panel.classList.toggle('active', panel.id === `tab-${name}`);
  document.querySelector('.tip-bubble')?.setAttribute('hidden', '');
  if (name === 'find') renderFindForm();
  renderContext();
  renderStageSums();
  if (name === 'riven') renderRivenTab();
  if (name === 'drops') showDropsTab();
  if (name === 'primes') showPrimesTab();
  if (name === 'portau') showPortauTab();
}

/**
 * The board backdrop is the weapon art, blurred. Chrome blurs it with a CSS filter; Firefox repaints a
 * filtered full-board layer on every scroll frame, so there the art is blurred once into a small canvas.
 * If the canvas is unusable (art from another origin) the CSS blur stays.
 */
let silhouetteToken = 0;
async function setSilhouette(board, art) {
  const token = ++silhouetteToken;
  board.classList.remove('soft-art');
  board.style.setProperty('--silhouette', art ? `url("${art}")` : 'none');
  if (!art || document.documentElement.dataset.engine !== 'firefox') return;
  try {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.src = art;
    await image.decode();
    const side = 128;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = side;
    const ctx = canvas.getContext('2d');
    ctx.filter = 'blur(2.5px) brightness(0.45) saturate(0.7)';
    const scale = (side * 0.8) / Math.max(image.naturalWidth, image.naturalHeight);
    const w = image.naturalWidth * scale;
    const h = image.naturalHeight * scale;
    ctx.drawImage(image, (side - w) / 2, (side - h) / 2, w, h);
    const url = canvas.toDataURL('image/png');
    if (token !== silhouetteToken) return;
    board.style.setProperty('--silhouette', `url("${url}")`);
    board.classList.add('soft-art');
  } catch { /* keep the CSS blur */ }
}

/** Theme: the inline script in index.html sets it before first paint; this wires the Settings picker. */
function initTheme() {
  const current = document.documentElement.dataset.theme || 'dark';
  for (const radio of document.querySelectorAll('input[name="theme"]')) {
    radio.checked = radio.value === current;
    radio.addEventListener('change', () => {
      document.documentElement.dataset.theme = radio.value;
      try { localStorage.setItem('wfcalc-theme', radio.value); } catch { /* private mode: the choice lasts for this visit */ }
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(document.body).backgroundColor);
    });
  }
}

/** Context strip: what Build holds, shown on every tab. */
/** The weapon field is an input and cannot wrap: on phones a wrapping copy of its text shows instead (style.css). */
function syncWeaponTitle(name) {
  $('weapon-title').textContent = name;
}

function renderContext() {
  const mods = state.mods.filter((mod) => mod?.name).length;
  $('ctx-weapon').textContent = state.weapon || 'No weapon';
  $('ctx-target').textContent = `${state.enemy || 'No enemy'} L${state.level}${state.steelPath ? ' · SP' : ''}`;
  $('ctx-mods').textContent = `${mods} mod${mods === 1 ? '' : 's'}`;
  // One-line chips end in an ellipsis on a narrow screen: the full text stays in the title.
  for (const id of ['ctx-weapon', 'ctx-target', 'ctx-mods']) $(id).title = $(id).textContent;
  syncWeaponTitle(state.weapon);
}

/** A stage row shows its current value: data-sum="id[:prefix],…" lists the inputs it reads (0 and empty are skipped). */
function renderStageSums() {
  for (const el of document.querySelectorAll('[data-sum]')) {
    el.textContent = el.dataset.sum.split(',').filter(Boolean).map((entry) => {
      const [id, prefix = ''] = entry.split(':');
      if (id.startsWith('find-mission-') && $('find-objective').value !== 'mission') return '';
      const input = $(id);
      if (!input) return '';
      if (input.type === 'checkbox') return input.checked ? prefix : '';
      const text = input.tagName === 'SELECT' ? input.selectedOptions[0]?.textContent : (input.value ?? input.textContent).trim();
      return text && !(input.type === 'number' && Number(text) === 0) ? prefix + text : '';
    }).filter(Boolean).join(' · ') || 'Default';
  }
  const text = (id) => $(id).tagName === 'SELECT' ? $(id).selectedOptions[0]?.textContent : $(id).value.trim();
  const mods = state.mods.filter((mod) => mod?.name).length;
  const build = `${state.weapon || 'No weapon'} · ${mods} mod${mods === 1 ? '' : 's'} · ${state.enemy || 'No enemy'} L${state.level}`;
  $('cmp-a-sum').textContent = build;
  $('riven-build-sum').textContent = build;
  const dock = (id, rows) => { $(id).innerHTML = rows.map(([k, v]) => `<div title="${escapeHtml(k + ': ' + v)}">${k}<b>${escapeHtml(v)}</b></div>`).join(''); };
  const method = { search: 'Quick search', bruteforce: 'Brute force', parts: 'Modular parts' }[findMethod()];
  dock('find-sum', [
    ['Target', `${findMethod() === 'parts' ? text('parts-kind') : $('find-weapon').value.trim() || state.weapon || '—'} · L${$('find-level').value}${$('find-sp').checked ? ' · SP' : ''}`],
    ['Goal', `${text('find-objective')} ×${$('find-kills').value}`],
    ['Search', method],
  ]);
  dock('ability-sum', [
    ['Ability', text('ability-select') || '—'],
    ['Target', `${$('ability-enemy').value.trim() || $('ability-enemy').placeholder} · L${$('ability-level').value}${$('ability-sp').checked ? ' · SP' : ''}`],
  ]);
  const bMods = $('b-mods').value.split(',').filter((name) => name.trim()).length;
  dock('compare-sum', [
    ['A', `${state.weapon || '—'} · current`],
    ['B', compareB && !bMods && !$('b-weapon').value.trim() ? compareB.label : `${$('b-weapon').value.trim() || compareB?.state.weapon || 'same weapon'} · ${bMods ? `${bMods} mod${bMods === 1 ? '' : 's'}` : compareB ? compareB.label : 'A\'s mods'}`],
  ]);
  dock('riven-sum', [['Weapon', state.weapon || '—'], ['Goal', text('riven-objective')]]);
}

/** ---------- Incarnon evolutions ---------- */

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
// Firefox and mobile browsers show only the option text, so it must lead with the value.
const listOption = (value, hint) => `<option value="${escapeHtml(value)}">${escapeHtml(hint ? `${value} · ${hint}` : value)}</option>`;
// Arcane descriptions hold colour tags and literal "\n" sequences.
const arcaneHint = (arcane) => (arcane.description || '').replace(/<[^>]*>/g, '').replace(/\\n|\n/g, ' ').slice(0, 60);

const incarnonCache = new Map();
const incarnonOptions = (weapon) => {
  if (!incarnonCache.has(weapon)) {
    incarnonCache.set(weapon, fetch(`/api/incarnons?weapon=${encodeURIComponent(weapon)}`)
      .then((response) => (response.ok ? response.json() : []))
      .catch(() => []));
  }
  return incarnonCache.get(weapon);
};
const sameName = (a, b) => String(a).toLowerCase().replace(/[^a-z0-9]/g, '') === String(b).toLowerCase().replace(/[^a-z0-9]/g, '');

/** The option a saved entry picks, read the way the engine reads it: "EVO2:Name", "EVO2:1" (index in the tier) or "Name". */
function chosenOption(entry, options) {
  const separator = entry.indexOf(':');
  const tier = separator >= 0 ? entry.slice(0, separator) : null;
  const rest = separator >= 0 ? entry.slice(separator + 1) : entry;
  const sameTier = options.filter((option) => !tier || sameName(option.tier, tier));
  return sameTier.find((option) => sameName(option.name, rest))
    ?? (/^\d+$/.test(rest) ? sameTier[Number(rest)] : undefined)
    ?? (!tier ? options.find((option) => sameName(option.name, entry)) : undefined);
}

/** The Build tab's picks that exist on `weapon` (the Find tab can search another weapon than the Build tab's). */
async function incarnonPicksFor(weapon) {
  const picks = state.incarnon ?? [];
  if (!picks.length || weapon === state.weapon) return picks;
  const options = await incarnonOptions(weapon);
  return picks.filter((entry) => (sameName(entry, 'form') ? options.length > 0 : chosenOption(entry, options)));
}

/** One row of icon cards per evolution tier, plus the form switch; the picks live in state.incarnon. */
async function renderIncarnonPicker({ weaponChanged = false } = {}) {
  const box = $('incarnon-picker');
  const weapon = state.weapon;
  if (!weapon) { box.innerHTML = ''; return; }
  const options = await incarnonOptions(weapon);
  if (weapon !== state.weapon) return; // another weapon was picked meanwhile
  // A new weapon keeps only the picks its own tree has (Soma -> Soma Prime keeps them all).
  if (weaponChanged) state.incarnon = (state.incarnon ?? []).filter((entry) => sameName(entry, 'form') || chosenOption(entry, options));
  const picks = state.incarnon ?? [];
  const formOn = picks.some((entry) => sameName(entry, 'form'));
  if (!options.length) {
    box.innerHTML = '<p class="hint">No Incarnon evolutions for this weapon in the data.</p>';
    return;
  }
  const picked = new Set(picks.map((entry) => chosenOption(entry, options)).filter(Boolean));
  const tiers = [...new Set(options.map((option) => option.tier))];
  const card = (attributes, image, label, selected, title) => `<button type="button" class="evo-option${selected ? ' selected' : ''}" aria-pressed="${selected}" title="${escapeHtml(title)}" ${attributes}>
      ${image ? `<img src="${cardUrl(image)}" alt="" loading="lazy" decoding="async" />` : '<span class="evo-glyph" aria-hidden="true">✦</span>'}
      <span>${escapeHtml(label)}</span></button>`;
  box.innerHTML = `
    <div class="evo-row"><span class="evo-tier">Form</span><div class="evo-options">
      ${card('data-evo-form', null, formOn ? 'Incarnon form on' : 'Incarnon form off', formOn,
        'Transforms the weapon (Evo 1). The evolutions below also work untransformed, as in game.')}</div></div>
    ${tiers.map((tier) => `<div class="evo-row"><span class="evo-tier">${escapeHtml(tier.replace(/^EVO/i, 'Evo '))}</span><div class="evo-options">
      ${options.filter((option) => option.tier === tier).map((option) => card(
        `data-evo-tier="${escapeHtml(tier)}" data-evo-name="${escapeHtml(option.name)}"`, option.image, option.name, picked.has(option),
        [option.name, ...option.text].join('\n'))).join('')}
    </div></div>`).join('')}`;
  box.querySelector('[data-evo-form]').onclick = () => {
    state.incarnon = formOn ? picks.filter((entry) => !sameName(entry, 'form')) : [...picks, 'form'];
    void renderIncarnonPicker();
    recalc();
  };
  for (const button of box.querySelectorAll('[data-evo-tier]')) {
    button.onclick = () => {
      const { evoTier: tier, evoName: name } = button.dataset;
      const option = options.find((candidate) => candidate.tier === tier && candidate.name === name);
      // One pick per tier: drop this tier's pick, then add this one unless it was the pick.
      const kept = picks.filter((entry) => sameName(entry, 'form') || chosenOption(entry, options)?.tier !== tier);
      state.incarnon = picked.has(option) ? kept : [...kept, `${tier}:${name}`];
      void renderIncarnonPicker();
      recalc();
    };
  }
}

/** ---------- riven picker ---------- */

const rivenHasForm = () => Boolean(weaponData.get(state.weapon)?.incarnonForm);

/** The Riven tab's view of the Build tab: its mods, and the stat lists for the filters. */
function renderRivenTab() {
  const mods = state.mods.filter((mod) => mod.name && mod.name !== RIVEN);
  const rivenNote = state.mods.slice(0, EXILUS_SLOT).some((mod) => mod.name === RIVEN)
    ? ' <span class="hint">The build has a riven: every pick replaces it, the other mods stay.</span>' : '';
  $('riven-build').innerHTML = state.weapon
    ? `<span class="chip fixed">${escapeHtml(state.weapon)}</span>${mods.map((mod) => `<span class="chip">${escapeHtml(mod.name)}</span>`).join('')
      || '<span class="hint">no mods on the Build tab yet</span>'}${rivenNote}`
    : '<span class="hint">Pick a weapon and mods on the Build tab first.</span>';
  $('riven-form-box').hidden = !rivenHasForm();
  const options = (none) => `<option value="">${none}</option>${rivenStatCatalog
    .map((stat) => `<option value="${escapeHtml(stat.id)}">${escapeHtml(stat.label)}</option>`).join('')}`;
  for (const id of ['riven-stat-1', 'riven-stat-2', 'riven-stat-3', 'riven-malus']) {
    const select = $(id);
    if (select.options.length) continue;
    select.innerHTML = options(id === 'riven-malus' ? 'any' : '—');
  }
}

async function runRivenPicker() {
  const mods = state.mods.filter((mod) => mod.name && mod.name !== RIVEN);
  // A weapon takes one riven: with one in the build, the new riven only takes its slot (#358).
  const replaceRiven = state.mods.slice(0, EXILUS_SLOT).some((mod) => mod.name === RIVEN);
  if (!state.weapon || (!mods.length && !replaceRiven)) {
    $('riven-out').innerHTML = '<p class="error">Put a weapon and its mods on the Build tab first.</p>';
    return;
  }
  const form = rivenHasForm() ? document.querySelector('input[name="riven-form"]:checked')?.value : 'normal';
  if (!form) {
    $('riven-out').innerHTML = '<p class="error">This weapon has an Incarnon form: choose “normal” or “Incarnon form” above.</p>';
    return;
  }
  const payload = {
    ...buildPayload({ contributions: false }),
    // The riven only takes one of the eight standard slots; Exilus and stance stay.
    mods: state.mods.slice(0, EXILUS_SLOT).filter((mod) => mod.name && mod.name !== RIVEN),
    replaceRiven,
    fixed: state.mods.slice(EXILUS_SLOT).filter((mod) => mod.name),
    riven: null,
    form,
    objective: $('riven-objective').value,
    kills: findKills(),
    stats: ['riven-stat-1', 'riven-stat-2', 'riven-stat-3'].map((id) => $(id).value).filter(Boolean),
    malus: $('riven-malus').value || undefined,
    limit: 100,
  };
  const button = $('riven-run');
  button.disabled = true;
  $('riven-out').innerHTML = '<p class="hint">Trying every riven against every mod…</p>';
  const post = async (path, data) => (await fetch(path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
  })).json();
  const runOne = async (request) => {
    let result = null;
    let gpuFailure = '';
    if (await gpuWanted()) {
      try {
        result = await gpuRivenPicker(request, post);
      } catch (error) {
        gpuFailure = String(error.message ?? error);
      }
    }
    if (!result) result = await post('/api/riven-picker', request);
    if (gpuFailure && !result.error) result.assumptions = [await gpuFailed(gpuFailure), ...(result.assumptions ?? [])];
    return result;
  };
  const topPick = (result) => Math.max(result.picks?.[0]?.score ?? -Infinity, result.picks?.[0]?.swap?.score ?? -Infinity);
  try {
    const modes = form === 'incarnon' ? [payload.mode || undefined] : fireModesFor(state.weapon, payload.mode, $('riven-best-mode').checked);
    const result = await bestFireMode(modes, (mode) => runOne({ ...payload, mode }), topPick);
    if (result.error) {
      $('riven-out').innerHTML = `<p class="error">${escapeHtml(result.error)}</p>`;
      return;
    }
    renderRivenResult(result);
  } catch (error) {
    $('riven-out').innerHTML = `<p class="error">${escapeHtml(String(error.message ?? error))}</p>`;
  } finally {
    button.disabled = false;
  }
}

/** GPU path: every riven on the GPU, then the best 2,000 (matching the filter) scored exactly on the server. */
async function gpuRivenPicker(payload, post) {
  const model = await post('/api/riven-picker/gpu-model', payload);
  if (model.error) return model;
  const found = await gpuRivenSearch(model, {
    onProgress: (done, total) => { $('riven-out').innerHTML = `<p class="hint">GPU: ${fmt(done, 0)} of ${fmt(total, 0)} riven × mod pairs…</p>`; },
  });
  const rivens = model.rivenIndex.length / 4;
  const replacedCounts = Object.fromEntries(model.candidates.slice(0, model.slots).map((name) => [name, 0]));
  for (let riven = 0; riven < rivens; riven++) replacedCounts[model.candidates[found.bestSlot[riven]]]++;
  const wanted = (spec) => payload.stats.every((id) => spec.stats.includes(id)) && (!payload.malus || spec.malus === payload.malus);
  const order = Array.from({ length: rivens }, (_, riven) => riven).sort((a, b) => found.bestScore[b] - found.bestScore[a]);
  const shortlist = [];
  for (const riven of order) {
    const spec = rivenAt(model, riven);
    if (wanted(spec)) shortlist.push(spec);
    if (shortlist.length >= 2000) break;
  }
  $('riven-out').innerHTML = `<p class="hint">Scoring the best ${fmt(shortlist.length, 0)} rivens exactly…</p>`;
  return post('/api/riven-picker/gpu-finish', {
    ...payload,
    rivens: shortlist,
    gpu: { rivens, replacedCounts, elapsedMs: found.elapsedMs, adapter: found.adapter, drift: found.drift },
  });
}

let shownPicks = [];

/** Put a picked riven into the build, in the slot of the mod it replaces; false when that mod is gone. */
function applyRiven(pick) {
  const at = state.mods.findIndex((mod, index) => index < MAX_SLOTS && mod.name === pick.replaces);
  if (at < 0) return false;
  const old = state.mods.findIndex((mod) => mod.name === RIVEN);
  if (old >= 0) state.mods[old] = { name: '', rank: undefined };
  state.mods[at] = { name: RIVEN, rank: 0 };
  // the card gets the values the picker scored, so the build has the same numbers
  Object.assign(state, { riven: { stats: pick.stats, malus: pick.malus, values: pick.values }, rivenRoll: 1.1, rivenRank: 8 });
  // The attack a best-fire-mode pick was scored on ('' = arsenal).
  if (shownMode !== undefined) state.mode = shownMode ?? '';
  rivenLines = [];
  $('riven-input').value = rivenText(state.riven);
  $('riven-roll').value = '1.1';
  $('roll-value').textContent = '1.10';
  $('riven-rank').value = '8';
  $('rinkrank-value').textContent = '8';
  showTab('build');
  renderSlots();
  recalc();
  return true;
}

let shownMode;

function renderRivenResult(result) {
  shownPicks = result.picks;
  shownMode = result.mode;
  const ttk = result.objective === 'ttk';
  const value = (score, kill) => (ttk ? (kill === null ? '—' : `${fmt(kill, 2)}s`) : result.objective === 'kpm' ? `${fmt(score, 1)} kills/min` : `${fmt(score, 0)} dps`);
  const total = Object.values(result.replacedCounts).reduce((sum, count) => sum + count, 0) || 1;
  $('riven-out').innerHTML = `
    <div class="stat-line">
      <span class="chip">${fmt(result.rivens, 0)} rivens</span>
      <span class="chip">${fmt(result.groups, 0)} distinct effects</span>
      <span class="chip">${fmt(result.evaluated, 0)} builds scored</span>
      <span class="chip">${escapeHtml(result.device ?? `${result.workers} threads`)}</span>
      <span class="chip">${(result.elapsedMs / 1000).toFixed(1)}s</span>
      <span class="chip fixed">now: ${value(result.baseline.score, result.baseline.timeToKill)}</span>
    </div>
    <h3>Which mod rivens replace <span class="hint">· share of all ${fmt(result.rivens, 0)} rivens</span></h3>
    <div class="build-mods">${Object.entries(result.replacedCounts).sort((a, b) => b[1] - a[1])
      .map(([name, count]) => `<span class="chip${count ? '' : ' subtle'}">${escapeHtml(name)} ${pct(count / total)}</span>`).join('')}</div>
    <h3>Best rivens</h3>
    <div class="riven-rows">${result.picks.map((pick, index) => `<div class="riven-row">
      <b class="riven-rank">${index + 1}</b>
      <div class="riven-stats">${pick.lines.map((line) => `<span class="chip${/ -/.test(line) ? ' warn' : ''}">${escapeHtml(line)}</span>`).join('')}
        <span class="hint">${escapeHtml(pick.layout)}</span>
        ${pick.equivalent > 1 ? `<span class="hint" title="${escapeHtml(pick.examples.join('\n'))}">+${pick.equivalent - 1} riven(s) with the same effect here</span>` : ''}</div>
      <div class="riven-action"><div>replaces <b>${escapeHtml(pick.replaces)}</b> → ${value(pick.score, pick.timeToKill)}
        ${pick.swap ? `<div class="hint">then ${escapeHtml(pick.swap.out)} → ${escapeHtml(pick.swap.in)}: ${value(pick.swap.score, pick.swap.timeToKill)}</div>` : ''}</div>
        <button class="riven-apply" data-pick="${index}" title="Put this riven into the build, in place of ${escapeHtml(pick.replaces)}">Apply</button></div>
    </div>`).join('') || '<p class="hint">No riven matches that filter.</p>'}</div>
    ${(result.assumptions ?? []).map((line) => `<p class="hint">· ${escapeHtml(line)}</p>`).join('')}`;
}

/** ---------- settings ---------- */

// A per-browser preference: storage can be missing (private windows), so every access is guarded.
const gpuSetting = () => { try { return localStorage.getItem(GPU_KEY) === '1'; } catch { return false; } };
const gpuReloadSetting = () => { try { return localStorage.getItem(GPU_RELOAD_KEY) === '1'; } catch { return false; } };
const statusLineSetting = () => statusLineEnabled(safeStorage());
/** localStorage, or null where it is blocked (private windows, some embedded browsers). */
function safeStorage() { try { return localStorage; } catch { return null; } }
/** A search's status line (find-progress.js), painting into #find-progress-text. With the setting off it does nothing: no element, no timer. */
function searchStatus() {
  if (!statusLineSetting()) return { html: '', update: () => {}, stop: () => {} };
  const line = createStatusLine({ paint: (text) => { const element = $('find-progress-text'); if (element) element.textContent = text; } });
  return { ...line, html: '<p class="find-status" id="find-progress-text" aria-live="off"></p>' };
}
const shortlistSetting = () => { try { return localStorage.getItem(SHORTLIST_KEY) !== '0'; } catch { return true; } };
let adapterLookup = null;
const findAdapter = () => (adapterLookup ??= gpuAdapter());

async function initSettings() {
  const box = $('setting-gpu');
  box.checked = gpuSetting();
  box.onchange = () => { try { localStorage.setItem(GPU_KEY, box.checked ? '1' : '0'); } catch { /* not remembered */ } };
  const reloads = $('setting-gpu-reloads');
  reloads.checked = gpuReloadSetting();
  reloads.onchange = () => { try { localStorage.setItem(GPU_RELOAD_KEY, reloads.checked ? '1' : '0'); } catch { /* not remembered */ } };
  const progressText = $('setting-progress-text');
  progressText.checked = statusLineSetting();
  progressText.onchange = () => { try { localStorage.setItem(STATUS_KEY, progressText.checked ? '1' : '0'); } catch { /* not remembered */ } };
  const all = $('find-all');
  all.checked = !shortlistSetting();
  $('find-max-evals').disabled = all.checked;
  all.onchange = () => {
    $('find-max-evals').disabled = all.checked;
    try { localStorage.setItem(SHORTLIST_KEY, all.checked ? '0' : '1'); } catch { /* not remembered */ }
  };
  const adapter = await findAdapter();
  box.disabled = !adapter;
  reloads.disabled = !adapter;
  // The saved choice is kept for a browser that gains WebGPU, but without a GPU the switch reads off.
  if (!adapter) box.checked = false;
  $('setting-gpu-status').textContent = adapter
    ? `Found: ${adapterName(adapter)}.${/Firefox\//.test(navigator.userAgent)
      ? ' Firefox runs the GPU brute force over 10x slower than Chrome or Brave (measured November 2026); leave this off in Firefox.'
      : ''}`
    : 'No hardware WebGPU in this browser, so brute force runs on the CPU. On Linux, Chrome and Brave need '
      + '"Unsafe WebGPU Support" and "Vulkan" in chrome://flags (brave://flags), and under Wayland also the '
      + '--ozone-platform=x11 start flag: Vulkan on a Wayland window leaves the browser invisible. '
      + 'Firefox has WebGPU on Windows and Apple-silicon Macs; elsewhere it needs dom.webgpu.enabled in about:config.';
}

/**
 * After a GPU run failed: look for the GPU again (the browser may have dropped it since the page
 * loaded, e.g. when its GPU process crashed), refresh the Settings line, and say what happened.
 */
async function gpuFailed(message) {
  adapterLookup = null;
  await initSettings();
  const gone = !(await findAdapter());
  return `The GPU run failed (${message}), so this is the server's CPU result, at CPU speed.`
    + (gone ? ' The browser no longer offers a GPU: its GPU process probably crashed in this session (brave://gpu then shows "Vulkan: Disabled"). Restart the browser to get it back.' : '');
}

/** True when the brute force should run on the GPU: switched on and a GPU is there. */
const gpuWanted = async () => gpuSetting() && Boolean(await findAdapter());

/** ---------- rendering: build ---------- */

/** Which polarity a slot accepts: the weapon's own, or the exilus polarity for slot 9. */
/** Slot roles: 0-7 normal, 8 exilus, 9 stance (melee only). */
const EXILUS_SLOT = 8;
const STANCE_SLOT = 9;
const isStance = (index) => index === STANCE_SLOT;
const hasStance = () => Boolean(weaponData.get(state.weapon)?.stancePolarity);
/** 8 standard slots, the Exilus slot and, on a melee weapon, the stance slot. */
const slotCount = () => MAX_SLOTS + 1 + (hasStance() ? 1 : 0);

/**
 * The board always shows every slot, empty ones included: the player sees how much room the
 * build has before touching anything, and the drop targets exist from the first render.
 */
function padSlots() {
  const total = slotCount();
  while (state.mods.length < total) state.mods.push({ name: '', rank: undefined });
  // Switching from melee to a rifle leaves one slot too many; drop it if it is empty.
  while (state.mods.length > total && !state.mods[state.mods.length - 1].name) state.mods.pop();
}

/** One copy of each mod: a saved or shared build from before the rule may carry two. */
function dedupeMods() {
  const seen = new Set();
  state.mods = state.mods.map((mod) => {
    if (!mod?.name) return { name: '', rank: undefined };
    const name = RENAMED_MODS[mod.name] ?? mod.name;
    if (seen.has(name)) return { name: '', rank: undefined };
    seen.add(name);
    return name === mod.name ? mod : { ...mod, name };
  });
}

/** Index of the slot already carrying this mod, ignoring one slot (the drop target). */
function equippedIndex(name, except = -1) {
  return state.mods.findIndex((entry, index) => index !== except && entry.name === name);
}

/** The riven sits in a standard slot as a card named RIVEN; its stats live in state.riven. */
const RIVEN = 'Riven';
// The riven's stat lines as the last calculation printed them.
let rivenLines = [];
const rivenInfo = () => ({
  name: RIVEN, rarity: 'Riven', polarity: state.rivenPolarity ?? null, baseDrain: state.rivenDrain ?? 16, maxRank: 0,
  description: (rivenLines.length ? rivenLines : [rivenText(state.riven)]).join('\n'),
});
const modInfo = (name) => (name === RIVEN ? rivenInfo() : allMods.find((entry) => entry.name === name));

/** One riven card on the board while there is a riven, always in a standard slot. */
function syncRivenSlot() {
  const at = state.mods.findIndex((mod) => mod.name === RIVEN);
  if (at >= 0 && state.riven && at < MAX_SLOTS) return;
  if (at >= 0) state.mods[at] = { name: '', rank: undefined };
  if (!state.riven) return;
  // shortcut: with all eight slots full the riven gets no card (it still counts), until a slot frees.
  const free = state.mods.findIndex((mod, index) => index < MAX_SLOTS && !mod.name);
  if (free >= 0) state.mods[free] = { name: RIVEN, rank: 0 };
}

/** Empty a slot; emptying the riven's slot removes the riven itself. */
function clearSlot(index) {
  const wasRiven = state.mods[index]?.name === RIVEN;
  state.mods[index] = { name: '', rank: undefined };
  if (!wasRiven) return;
  $('riven-input').value = '';
  $('riven-input').dispatchEvent(new Event('change'));
}

/** Briefly outline a slot, to show where the mod the player just tried to add already is. */
function flashSlot(index) {
  const row = $('slots')?.querySelectorAll('.slot')[index];
  if (!row) return;
  row.classList.remove('flash');
  void row.offsetWidth;
  row.classList.add('flash');
  setTimeout(() => row.classList.remove('flash'), 700);
}

function slotPolarity(index) {
  const forma = state.slotPolarities?.[index];
  if (forma) return forma;
  const weapon = weaponData.get(state.weapon);
  if (!weapon) return null;
  if (index === STANCE_SLOT) return weapon.stancePolarity ?? null;
  if (index === EXILUS_SLOT) return weapon.exilusPolarity ?? null;
  return weapon.polarities?.[index] ?? null;
}

/** Forma polarities cycle in the order the game offers them. */
const FORMA_ORDER = [null, 'madurai', 'vazarin', 'naramon', 'zenurik', 'unairu'];
function cycleForma(index) {
  state.slotPolarities = state.slotPolarities ?? [];
  const current = state.slotPolarities[index] ?? null;
  const next = FORMA_ORDER[(FORMA_ORDER.indexOf(current) + 1) % FORMA_ORDER.length];
  state.slotPolarities[index] = next;
  renderSlots();
}

/**
 * Mod capacity, as the game counts it: a mod costs `baseDrain + rank`, halved (rounded up)
 * when its polarity matches the slot's. Rank-30 weapons have 30 points, 60 with a Catalyst.
 */
function capacityInfo() {
  let total = state.catalyst ? 60 : 30;
  let used = 0;
  state.mods.forEach((mod, index) => {
    if (!mod.name) return;
    const info = modInfo(mod.name);
    if (!info) return;
    const base = (info.baseDrain ?? 0) + (mod.rank ?? info.maxRank ?? 0);
    const matches = Boolean(info.polarity && slotPolarity(index) && info.polarity === slotPolarity(index));
    const cost = matches ? Math.ceil(base / 2) : base;
    // A stance mod works like an aura: it grants capacity instead of spending it, doubled
    // when its polarity matches the stance slot.
    if (isStance(index)) total += matches ? base * 2 : base;
    else used += cost;
  });
  return { used, total };
}

/**
 * Hover preview: the full card plus its complete text, the way the game shows a mod when
 * you point at it. One element, positioned next to the pointer and clamped to the viewport.
 */
function showPreview(modName, event) {
  const mod = allMods.find((entry) => entry.name === modName);
  const bubble = $('preview');
  if (!mod || !bubble) return;
  const drain = (mod.baseDrain ?? 0) + (mod.maxRank ?? 0);
  bubble.innerHTML = `
    ${mod.card ? `<img src="${cardUrl(mod.card)}" alt="" decoding="async" />` : ''}
    <div class="pv-body">
      <div class="pv-title"><span class="polarity" style="color:${polarityColor(mod.polarity)}">${glyph(mod.polarity)}</span>${mod.name}</div>
      <div class="pv-text">${(mod.description || '').replace(/\n/g, '<br>')}</div>
      <div class="pv-meta">
        <span>${mod.rarity ?? ''}</span>
        <span>drain ${drain}</span>
        <span>R${mod.maxRank}</span>
        ${lastContributions.get(mod.name) ? `<span class="pv-share">+${(lastContributions.get(mod.name) * 100).toFixed(0)}% dps</span>` : ''}
      </div>
      <div class="pv-source"></div>
    </div>`;
  bubble.dataset.mod = mod.name;
  bubble.hidden = false;
  positionPreview(event);
  void showSource(mod.name, event);
}

/** Where each item comes from (/api/drops/best), asked once per name. */
const sourceCache = new Map();
const sourceLine = (source) => {
  if (!source) return 'Not in the drop tables: a vendor, syndicate, quest or event.';
  if (source.kind === 'baro') return `Baro Ki'Teer: ${(source.chance * 100).toFixed(1)}% next visit, half back within ${source.medianWait} visits · ${source.ducats} ducats`;
  const where = [source.source, source.detail].filter(Boolean).join(', ');
  return `Best drop: ${where} · ${Number(source.chance.toFixed(source.chance >= 1 ? 2 : 3))}% · ${source.places} ${source.places === 1 ? 'place' : 'places'}`;
};

/** Fills the preview's source line, unless the pointer has moved on to another mod meanwhile. */
async function showSource(name, event) {
  if (!sourceCache.has(name)) sourceCache.set(name, getJson(`/api/drops/best?name=${encodeURIComponent(name)}`).then((reply) => reply.source));
  const bubble = $('preview');
  try {
    const source = await sourceCache.get(name);
    if (bubble.dataset.mod !== name || bubble.hidden) return;
    bubble.querySelector('.pv-source').textContent = sourceLine(source);
    positionPreview(event);
  } catch {
    // The source line is an extra: without it the preview still shows the mod.
    sourceCache.delete(name);
  }
}

function positionPreview(event) {
  const bubble = $('preview');
  if (!bubble || bubble.hidden) return;
  const pad = 12;
  const rect = bubble.getBoundingClientRect();
  let x = (event?.clientX ?? 0) + 16;
  let y = (event?.clientY ?? 0) + 16;
  if (x + rect.width + pad > window.innerWidth) x = Math.max(pad, (event?.clientX ?? 0) - rect.width - 16);
  if (y + rect.height + pad > window.innerHeight) y = Math.max(pad, window.innerHeight - rect.height - pad);
  bubble.style.left = `${x}px`;
  bubble.style.top = `${y}px`;
}

const hidePreview = () => {
  const bubble = $('preview');
  if (bubble) bubble.hidden = true;
};

/** Wires hover + keyboard focus preview onto any element carrying data-mod. */
function bindPreview(root) {
  for (const element of root.querySelectorAll('[data-mod]')) {
    const name = element.dataset.mod;
    element.addEventListener('mouseenter', (event) => showPreview(name, event));
    element.addEventListener('mousemove', positionPreview);
    element.addEventListener('mouseleave', hidePreview);
    element.addEventListener('focus', (event) => {
      const rect = element.getBoundingClientRect();
      showPreview(name, { clientX: rect.left + rect.width / 2, clientY: rect.top });
    });
    element.addEventListener('blur', hidePreview);
  }
}

/** Mods that were not in the previous render, so their card can animate in. */
let previousMods = [];
let lastContributionsVersion = 0;

/** The arcanes the Build tab's weapon takes (names), for reading a screenshot. */
let weaponArcanes = [];
/**
 * Readings from a screenshot to check (#321): slot index -> { name, alternatives } while the slot
 * still holds the name read; the arcane's in `arcaneCheck`.
 */
const importChecks = new Map();
let arcaneCheck = null;

/** Index of the slot being dragged, shared by the slot grid and the library. */
let dragFrom = null;
let dragPayload = null;

function renderSlots() {
  const container = $('slots');
  container.innerHTML = '';
  padSlots();
  syncRivenSlot();

  state.mods.forEach((mod, index) => {
    const info = modInfo(mod.name);
    const maxRank = info?.maxRank ?? 0;
    const exilus = index === EXILUS_SLOT;
    const stance = isStance(index);
    const row = document.createElement('div');
    // A reading from a screenshot counts as long as the slot still holds what was read.
    if (importChecks.get(index)?.name !== mod.name) importChecks.delete(index);
    const check = importChecks.get(index);
    row.className = `slot${mod.name ? ' filled' : ''}${exilus ? ' exilus' : ''}${stance ? ' stance' : ''}${check ? ' unsure' : ''}`;
    if (mod.name) row.dataset.mod = mod.name;
    const description = (info?.description ?? '').split('\n')[0];
    if (info?.polarity) row.style.borderLeftColor = polarityColor(info.polarity);
    if (info?.rarity) row.style.setProperty('--rarity', rarityColor(info.rarity));
    // Newcomers animate in, so dropping a mod feels like the card landing in the slot.
    if (mod.name && !previousMods.includes(mod.name)) row.classList.add('entering');
    const slotPolarityName = slotPolarity(index);
    const matches = Boolean(info?.polarity && slotPolarityName && info.polarity === slotPolarityName);
    const share = lastContributions.get(mod.name);
    const rank = mod.rank ?? maxRank;
    const realDrain = info
      ? matches ? Math.ceil(((info.baseDrain ?? 0) + rank) / 2) : (info.baseDrain ?? 0) + rank
      : 0;
    // Card layout: a small toolbar (rank + remove) above the name, then the mod's own text.
    row.innerHTML = `
      <div class="slot-top">
        <button class="polarity forma${state.slotPolarities?.[index] ? ' applied' : ''}" title="forma: cycle polarity"
                data-forma="${index}" style="color:${polarityColor(slotPolarityName)}">${glyph(slotPolarityName) || '·'}</button>
        <span class="rank-value">${mod.name && mod.name !== RIVEN ? `R${mod.rank ?? maxRank}` : ''}</span>
        <span class="drain${matches ? ' halved' : ''}">${mod.name && info ? realDrain : ''}</span>
        <span class="mod-share">${mod.name && share ? `+${(share * 100).toFixed(0)}%` : ''}</span>
        ${check ? `<button class="check-chip" data-check="${index}" title="Read from the screenshot with doubt: pick the right mod" aria-haspopup="menu">check ▾</button>` : ''}
        <button class="remove" data-index="${index}" title="remove">×</button>
      </div>
      ${info
        ? modCardMarkup(info, { showShare: true, share: share ?? 0, rank, drain: realDrain, index })
        : `<div class="slot-glyph" style="color:${polarityColor(slotPolarityName)}">${glyph(slotPolarityName) || '·'}</div>`}
      <div class="mod-name${mod.name ? ' sr-only' : ''}" data-index="${index}" tabindex="0" role="button"
           aria-label="edit mod">${mod.name ? mod.name.replace(/</g, '&lt;') : `<span class="placeholder">${exilus ? 'exilus slot' : 'empty slot'}</span>`}</div>
      ${mod.name && !info?.card && mod.name !== RIVEN ? `<div class="mod-desc">${description}</div>` : ''}
      ${modDropsButton(mod.name, mod.name === RIVEN, index)}`;

    // Drag a filled slot onto another to swap; drag it out of the grid to remove.
    if (mod.name) {
      row.draggable = true;
      row.addEventListener('dragstart', (event) => {
        dragFrom = { kind: 'slot', index };
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', mod.name);
        row.classList.add('dragging');
      });
      row.addEventListener('dragend', () => {
        row.classList.remove('dragging');
        dragFrom = null;
      });
    }
    row.addEventListener('dragover', (event) => {
      if (!dragFrom && !dragPayload) return;
      event.preventDefault();
      row.classList.add('drop-target');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
    row.addEventListener('drop', (event) => {
      // A dropped file (a screenshot) is for the board, not this slot.
      if (!dragFrom && !dragPayload) return;
      event.preventDefault();
      row.classList.remove('drop-target');
      event.stopPropagation();
      applyDrop(index);
    });
    container.appendChild(row);
  });

  previousMods = state.mods.map((mod) => mod.name).filter(Boolean);
  $('mod-count').textContent = state.mods.filter((mod) => mod.name).length;
  const capacity = capacityInfo();
  const formas = (state.slotPolarities ?? []).filter(Boolean).length;
  const wasted = (state.slotPolarities ?? []).filter((polarity, index) => {
    const weapon = weaponData.get(state.weapon);
    const innate = index === STANCE_SLOT ? weapon?.stancePolarity
      : index === EXILUS_SLOT ? weapon?.exilusPolarity
      : weapon?.polarities?.[index];
    return polarity && innate && polarity === innate;
  }).length;
  const over = capacity.used > capacity.total;
  $('capacity').innerHTML = `<div class="cap-bar${over ? ' over' : ''}">
      <i style="width:${Math.min(100, (capacity.used / capacity.total) * 100).toFixed(0)}%"></i>
    </div>
    <span class="cap-text${over ? ' over' : ''}">${capacity.used} / ${capacity.total}</span>
    ${formas ? `<span class="badge${wasted ? ' warn' : ''}" title="formas applied${wasted ? ` (${wasted} redundant: same as the slot's innate polarity)` : ''}">${formas}F</span>` : ''}`;
  // Dropping a dragged slot outside any card removes it.
  container.ondragover = (event) => {
    if (dragFrom?.kind === 'slot') event.preventDefault();
  };
  container.ondrop = (event) => {
    if (dragFrom?.kind !== 'slot') return;
    event.preventDefault();
    const index = dragFrom.index;
    dragFrom = null;
    // Dragging a slot out of the grid clears it; the slot itself stays.
    clearSlot(index);
    renderSlots();
    recalc();
  };
  renderLibrary();

  // The name is a label (so it can wrap) that becomes the input while editing.
  // Forma buttons must not start a drag.
  container.querySelectorAll('[data-forma]').forEach((button) => {
    button.addEventListener('mousedown', (event) => event.stopPropagation());
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      cycleForma(Number(button.dataset.forma));
    });
  });
  // The drops button opens the mod's drop lines in the Drops tab. The card is draggable, and a press on
  // the button must not start that drag: the row is not draggable while the pointer is down on it.
  container.querySelectorAll('[data-drops]').forEach((button) => {
    const row = button.closest('.slot');
    button.addEventListener('pointerdown', () => { row.draggable = false; });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) button.addEventListener(type, () => { row.draggable = true; });
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      const mod = state.mods[Number(button.dataset.drops)];
      openModDrops(mod?.name, mod?.name === RIVEN, { showTab, openItemDrops });
    });
  });
  container.querySelectorAll('[data-check]').forEach((button) => {
    const row = button.closest('.slot');
    button.addEventListener('pointerdown', () => { row.draggable = false; });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) button.addEventListener(type, () => { row.draggable = true; });
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      const index = Number(button.dataset.check);
      const check = importChecks.get(index);
      if (check) openChoices(button, [check.name, ...check.alternatives], (name) => pickChecked(index, name));
    });
  });
  container.querySelectorAll('.mod-name').forEach((label) => {
    const edit = () => {
      const index = Number(label.dataset.index);
      const input = document.createElement('input');
      input.className = 'mod-name editing';
      autocomplete(input, (text) => nameSuggestions(text, allMods.map((mod) => mod.name)
        .filter((name) => equippedIndex(name, index) < 0)));
      input.value = state.mods[index].name ?? '';
      input.dataset.index = String(index);
      label.replaceWith(input);
      input.focus();
      input.select();
      input.addEventListener('input', (event) => {
        state.mods[index].name = event.target.value;
        state.mods[index].rank = undefined;
        renderModList(event.target.value.toLowerCase());
      });
      // Typing the name of a mod that is already in another slot would duplicate it.
      const commit = () => {
        const index = Number(input.dataset.index);
        const typed = (state.mods[index]?.name ?? '').trim();
        const already = typed ? equippedIndex(typed, index) : -1;
        if (already >= 0) {
          state.mods[index] = { name: '', rank: undefined };
          dragWarning = `${typed} is already equipped: a build can only carry one copy.`;
          renderSlots();
          recalc();
          flashSlot(already);
          return;
        }
        renderSlots();
        recalc();
      };
      input.addEventListener('change', commit);
      input.addEventListener('blur', commit);
    };
    label.addEventListener('click', edit);
    label.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        edit();
      }
    });
  });
  container.querySelectorAll('.star[data-star]').forEach((star) => {
    star.addEventListener('click', (event) => {
      event.stopPropagation();
      const mod = state.mods[Number(star.dataset.index)];
      const picked = Number(star.dataset.star);
      const current = mod.rank ?? allMods.find((entry) => entry.name === mod.name)?.maxRank ?? 0;
      mod.rank = picked === current ? picked - 1 : picked;
      renderSlots();
      recalc();
    });
  });
  container.querySelectorAll('.remove').forEach((button) => {
    button.onclick = () => {
      // Empty the slot instead of removing it: the board keeps its shape.
      clearSlot(Number(button.dataset.index));
      renderSlots();
      recalc();
    };
  });
}

/**
 * Exilus mods only fit the Exilus slot, and nothing else fits it. WFCD has no Exilus flag, so
 * this comes from the wiki's "Exilus Weapon Mods" category, carried through the snapshot.
 * Returns the reason when the drop is illegal, or null when it is fine.
 */
function exilusConflict(name, index) {
  if (!name) return null;
  const info = allMods.find((mod) => mod.name === name) ?? null;
  if (!info) return null;
  if (info.isExilus && index !== EXILUS_SLOT) {
    return `${name} is an Exilus mod: it only fits the Exilus slot.`;
  }
  if (!info.isExilus && index === EXILUS_SLOT) {
    return `${name} cannot go in the Exilus slot.`;
  }
  return null;
}

/** Moves whatever was dragged into `index`. */
function applyDrop(index) {
  if (dragFrom?.kind === 'slot') {
    const from = dragFrom.index;
    if (from === index) return;
    const conflict = exilusConflict(state.mods[from]?.name, index)
      ?? exilusConflict(state.mods[index]?.name, from);
    if (conflict) {
      dragWarning = conflict;
      dragFrom = null;
      dragPayload = null;
      renderSlots();
      recalc();
      return;
    }
    const a = state.mods[from];
    state.mods[from] = state.mods[index] ?? { name: '', rank: undefined };
    state.mods[index] = a;
  } else if (dragFrom?.kind === 'library' && dragPayload) {
    const already = equippedIndex(dragPayload, index);
    if (already >= 0) {
      dragWarning = `${dragPayload} is already equipped: a build can only carry one copy.`;
      dragFrom = null;
      dragPayload = null;
      renderSlots();
      recalc();
      flashSlot(already);
      return;
    }
    const conflict = exilusConflict(dragPayload, index);
    if (conflict) {
      dragWarning = conflict;
      dragFrom = null;
      dragPayload = null;
      renderSlots();
      recalc();
      return;
    }
    state.mods[index] = { name: dragPayload, rank: undefined };
  }
  dragFrom = null;
  dragPayload = null;
  dragWarning = '';
  renderSlots();
  recalc();
}

/**
 * The mod library: the mods that fit the weapon, as a searchable grid of cards. Clicking one
 * fills the first empty slot; dragging one drops it wherever you want.
 */
function renderLibrary() {
  const query = ($('mod-filter')?.value ?? '').toLowerCase();
  const polarity = $('filter-polarity')?.value ?? '';
  const sort = $('filter-sort')?.value ?? 'name';
  const typeFilter = $('filter-type')?.value ?? '';
  const rarityFilter = $('filter-rarity')?.value ?? '';
  // Fusion cores and other inventory noise are not equippable mods.
  const JUNK = /^(Ancient Fusion Core|Flawed )/i;
  const list = allMods
    .filter((mod) => !JUNK.test(mod.name))
    // Conclave mods are PvP-only; they never fit a PvE build.
    .filter((mod) => !mod.conclave)
    .filter((mod) => !polarity || String(mod.polarity ?? '').toLowerCase() === polarity)
    .filter((mod) => !typeFilter || (mod.classes ?? []).some((name) => String(name).toLowerCase() === typeFilter))
    .filter((mod) => !rarityFilter || String(mod.rarity ?? '').toLowerCase() === rarityFilter)
    .filter((mod) => !query || mod.name.toLowerCase().includes(query) || (mod.description ?? '').toLowerCase().includes(query))
    .sort((a, b) =>
      sort === 'share'
        ? (lastContributions.get(b.name) ?? 0) - (lastContributions.get(a.name) ?? 0)
        : a.name.localeCompare(b.name),
    );
  $('lib-count').textContent = String(list.length);
  if (!state.weapon) {
    $('mod-list').innerHTML = '<p class="hint">Pick a weapon to see the mods that fit it.</p>';
    return;
  }

  $('mod-list').innerHTML = list
    .slice(0, 120)
    .map(
      (mod) => `<button class="lib-card${state.mods.some((entry) => entry.name === mod.name) ? ' equipped' : ''}"
        draggable="true" data-mod="${mod.name.replace(/"/g, '&quot;')}"
        style="border-left-color:${polarityColor(mod.polarity)}">
        ${modCardMarkup(mod, { equipped: state.mods.some((entry) => entry.name === mod.name) })}
      </button>`,
    )
    .join('') || '<p class="hint">No mod matches that search.</p>';

  for (const card of $('mod-list').querySelectorAll('.lib-card')) {
    const name = card.dataset.mod;
    card.addEventListener('dragstart', (event) => {
      dragFrom = { kind: 'library' };
      dragPayload = name;
      event.dataTransfer.effectAllowed = 'copy';
      event.dataTransfer.setData('text/plain', name);
    });
    card.addEventListener('dragend', () => {
      dragFrom = null;
      dragPayload = null;
    });
    card.addEventListener('click', () => {
      hidePreview();
      // One copy per build: clicking an equipped mod points at its slot instead of adding it.
      const already = equippedIndex(name);
      if (already >= 0) {
        flashSlot(already);
        return;
      }
      const empty = state.mods.findIndex((entry) => !entry.name);
      if (empty < 0) return;
      state.mods[empty] = { name, rank: undefined };
      renderSlots();
      recalc();
    });
  }
}

const renderModList = debounce(() => renderLibrary(), 80);

/** The buff picker exists twice (Build tab, brute force); both edit the same `state.buffs`. */
function renderBuffList() {
  for (const [listId, countId] of [['buff-list', 'buff-count'], ['find-buff-list', 'find-buff-count']]) {
    $(listId).innerHTML = allBuffs
      .map(
        (buff) => `<label title="${escapeHtml(buff.note ?? '')}">
          <input type="checkbox" value="${buff.id}" ${state.buffs.includes(buff.id) ? 'checked' : ''} />
          <span>${buff.ability}${buff.augments ? ' †' : buff.subsumable ? ' ‡' : ''} <span class="frame">${buff.frame}</span></span>
        </label>`,
      )
      .join('');
    $(countId).textContent = state.buffs.length ? String(state.buffs.length) : '';
    $(listId).querySelectorAll('input').forEach((input) => {
      input.addEventListener('change', () => {
        state.buffs = [...$(listId).querySelectorAll('input:checked')].map((element) => element.value);
        renderBuffList();
        recalc();
      });
    });
  }
}

/**
 * Five Archon Shard slots: one select lists every colour's bonuses ("Violet · +30% Primary
 * Electricity…"), plus a Tauforged box. Empty slots are allowed.
 */
function renderShards() {
  const shards = state.shards ?? [];
  const options = Object.entries(shardCatalog).flatMap(([color, bonuses]) =>
    Object.entries(bonuses).map(([bonus, text]) => ({ value: `${color}:${bonus}`, label: `${color[0].toUpperCase()}${color.slice(1)} · ${text}` })));
  $('shard-slots').innerHTML = [0, 1, 2, 3, 4].map((index) => {
    const shard = shards[index];
    const value = shard ? `${shard.color}:${shard.bonus}` : '';
    return `<div class="shard-slot">
      <i class="gem" style="color:${SHARD_COLORS[shard?.color] ?? 'transparent'};background:${SHARD_COLORS[shard?.color] ?? 'var(--panel-3)'}"></i>
      <select data-shard="${index}" aria-label="Archon Shard ${index + 1}">
        <option value="">empty slot</option>
        ${options.map((option) => `<option value="${option.value}" ${option.value === value ? 'selected' : ''}>${option.label}</option>`).join('')}
      </select>
      <label><input type="checkbox" data-tau="${index}" ${shard?.tauforged ? 'checked' : ''} ${shard ? '' : 'disabled'} /> tau</label>
    </div>`;
  }).join('');
  const filled = shards.filter(Boolean);
  $('shard-count').textContent = filled.length ? String(filled.length) : '';
  $('find-shards').textContent = filled.length
    ? `Archon Shards (Build tab): ${filled.map((shard) => `${shard.tauforged ? 'tau ' : ''}${shard.color} ${shard.bonus}`).join(', ')}`
    : '';
  const read = () => {
    const next = [0, 1, 2, 3, 4].map((index) => {
      const [color, bonus] = ($('shard-slots').querySelector(`[data-shard="${index}"]`).value || ':').split(':');
      if (!color) return null;
      return { color, bonus, tauforged: $('shard-slots').querySelector(`[data-tau="${index}"]`).checked };
    });
    state.shards = next.filter(Boolean);
    renderShards();
    recalc();
  };
  for (const element of $('shard-slots').querySelectorAll('select, input')) element.addEventListener('change', read);
}

/** Zoom level and Shot Combo, only for sniper rifles (wiki zoom table). */
function renderSniperFields() {
  const sniper = sniperCatalog[state.weapon];
  $('sniper-fields').hidden = !sniper;
  if (!sniper) return;
  $('zoom-select').innerHTML = `<option value="0">unscoped</option>${sniper.zooms
    .map((zoom, index) => `<option value="${index + 1}" ${Number(state.zoom) === index + 1 ? 'selected' : ''}>${zoom.zoom}x · ${zoom.text}</option>`)
    .join('')}`;
  $('sniper-combo').value = String(state.sniperCombo ?? 0);
  const hits = Number(state.sniperCombo ?? 0);
  const steps = hits >= sniper.minimumCombo ? 1.5 + 0.5 * Math.floor(Math.log(hits / sniper.minimumCombo) / Math.log(3) + 1e-9) : 1;
  $('sniper-combo-value').textContent = `x${steps} (min ${sniper.minimumCombo})`;
}

/** Arch-guns hold a Primary and a Secondary arcane; every other weapon holds one. */
const isArchgun = (name) => weaponData.get(name)?.category === 'archgun';
/**
 * Weapons with a second arcane field: arch-guns, zaws and kitguns (their own Exodia/Pax/Residual
 * slot next to the weapon arcane) and amps (two amp arcanes, or one plus an Operator arcane).
 */
const modularKind = (name) => weaponData.get(name)?.modular?.kind ?? (weaponData.get(name)?.category === 'amp' ? 'amp' : null);
const secondArcaneLabel = (name) => {
  if (isArchgun(name)) return 'Secondary arcane (Archgun Arcane Adapter)';
  const kind = modularKind(name);
  if (kind === 'zaw') return 'Zaw arcane (Exodia)';
  if (kind?.startsWith('kitgun')) return 'Kitgun arcane (Pax, Residual)';
  return kind === 'amp' ? 'Second amp arcane (Amp Arcane Adapter)' : null;
};

const BUILD_ARCANE_IDS = ['arcane-input', 'arcane2-input', 'arcane3-input', 'arcane4-input'];
const FIND_ARCANE_IDS = ['find-arcane', 'find-arcane2', 'find-arcane3', 'find-arcane4'];
/** Fields a weapon shows: one, a second for arch-guns, modular weapons and amps, and the two Operator arcanes on amps. */
const arcaneFieldCount = (name) => (modularKind(name) === 'amp' ? 4 : secondArcaneLabel(name) ? 2 : 1);

/** Slot of every arcane by name, to tell an amp's arcanes from the Operator's. */
const arcaneSlot = new Map();
/** The arcane in field `index`: on an amp the first two fields hold amp arcanes, the last two Operator ones. */
function arcaneInField(name, index) {
  const picked = state.arcanes ?? [];
  if (modularKind(name) !== 'amp') return picked[index]?.name ?? '';
  const mine = picked.filter((arcane) => (arcaneSlot.get(arcane.name) === 'operator') === (index >= 2));
  return mine[index % 2]?.name ?? '';
}

/** Writes the arcane fields of both tabs from state, and shows the extra slots a weapon has. */
function renderArcaneFields() {
  const buildArch = isArchgun(state.weapon);
  const findName = $('find-weapon').value.trim() || state.weapon;
  const findArch = isArchgun(findName);
  for (const [ids, name] of [[BUILD_ARCANE_IDS, state.weapon], [FIND_ARCANE_IDS, findName]]) {
    ids.forEach((id, index) => {
      $(id).value = arcaneInField(name, index);
      if (ids === BUILD_ARCANE_IDS) syncDropsButton($(id).nextElementSibling, $(id).value);
      if (index > 0) $(id).closest('label').hidden = index >= arcaneFieldCount(name);
    });
  }
  // The arcane read from a screenshot with doubt, while the field still holds it.
  if (arcaneCheck && arcaneCheck.name !== $('arcane-input').value) arcaneCheck = null;
  $('arcane-input').classList.toggle('unsure', Boolean(arcaneCheck));
  $('arcane-check').hidden = !arcaneCheck;
  const buildSecond = secondArcaneLabel(state.weapon);
  if (buildSecond) $('arcane2-label').textContent = buildSecond;
  $('arcane-label').textContent = buildArch ? 'Primary arcane (Archgun Arcane Adapter)' : 'Weapon arcane';
  const findSecond = secondArcaneLabel(findName);
  if (findSecond) $('find-arcane2-label').textContent = findSecond;
  $('find-arcane-label').textContent = findArch ? 'Primary arcane (arch-gun)' : 'Weapon arcane';
}

/** Arcanes from a tab's fields: only the fields the weapon shows count. */
function setArcanes(values, weapon) {
  state.arcanes = values.slice(0, arcaneFieldCount(weapon)).map((name) => name.trim()).filter(Boolean).map((name) => ({ name }));
  renderArcaneFields();
  recalc();
}

/** The brute force may target another weapon than the Build tab: list the arcanes that fit it. */
async function refreshFindArcanes() {
  const weapon = $('find-weapon').value.trim() || state.weapon;
  if (!weapon) return;
  try {
    const arcanes = await getJson(`/api/arcanes?weapon=${encodeURIComponent(weapon)}`);
    $('find-arcane-list').innerHTML = arcanes.map((arcane) => listOption(arcane.name, arcaneHint(arcane))).join('');
    for (const arcane of arcanes) arcaneSlot.set(arcane.name, arcane.slot);
  } catch {
    /* the list is a convenience; typing a name still works */
  }
  renderArcaneFields();
}

function renderWeaponMeta(result) {
  if (!result?.weapon) {
    $('weapon-meta').innerHTML = '';
    const empty = document.getElementById('weapon-desc');
    if (empty) { empty.textContent = ''; empty.hidden = true; }
    $('mode-field').hidden = true;
    void showRecipe('');
    return;
  }
  const weapon = result.weapon;
  void showRecipe(weapon.name);
  // `type` is usually the first mod class, so don't print it twice.
  const classes = weapon.modClasses.filter((name) => name !== weapon.type);
  const meta = weaponData.get(state.weapon);
  // Exalted weapon art is named after the wiki's files, which WFCD does not have: fetch it from the wiki.
  const art = meta?.image ? (meta.exalted ? cardUrl(meta.image) : imgUrl(meta.image)) : null;
  $('weapon-art').innerHTML = art ? `<img src="${art}" alt="" />` : '';
  // The weapon's artwork, blurred, becomes the board's backdrop.
  const board = document.querySelector('.board');
  if (board) {
    void setSilhouette(board, art);
  }
  // The weapon's flavour text, the way the game prints it under the build name.
  const description = String(meta?.description ?? '').trim();
  // Forma count, the way the arsenal shows it next to mastery rank.
  const formas = (state.slotPolarities ?? []).filter(Boolean).length;
  $('weapon-meta').innerHTML = `<span class="chip">${weapon.type}</span>
    <span class="chip">MR ${weapon.masteryRank}</span>
    ${formas ? `<span class="chip forma">${formas} forma${formas === 1 ? '' : 's'}</span>` : ''}
    <span class="chip" title="Riven disposition is retired: every weapon rolls at 1.20x">riven 1.20x</span>
    ${classes.length ? `<span class="chip">${classes.join(' / ')}</span>` : ''}`;
  const desc = document.getElementById('weapon-desc');
  if (desc) {
    desc.textContent = description;
    desc.hidden = !description;
    desc.title = description;
  }
  const modes = weapon.modes ?? [];
  // Kuva/Tenet/Coda: the bonus element and its share, as the Elemental Vice switches it in game.
  $('element-field').hidden = !weapon.hasBonusElement;
  if (weapon.hasBonusElement) {
    const bonus = state.elementBonus ?? result.elementBonus;
    $('element-select').value = bonus?.type ?? 'none';
    $('element-input').value = String(Math.round((bonus?.value || 0.6) * 100));
    $('element-input').disabled = $('element-select').value === 'none';
    $('element-value').textContent = $('element-select').value === 'none' ? 'off' : `${$('element-input').value}%`;
  }
  $('mode-field').hidden = modes.length === 0;
  if (modes.length) {
    // A saved part name the list no longer shows ("Alt-Fire AoE") still resolves: keep it as an option.
    const shown = state.mode && !modes.includes(state.mode) ? [...modes, state.mode] : modes;
    $('mode-select').innerHTML = ['<option value="">arsenal (default)</option>', ...shown.map((mode) => `<option value="${escapeHtml(mode)}">${escapeHtml(mode)}</option>`)].join('');
    $('mode-select').value = state.mode;
  }
}

function renderResults(result) {
  if (result.error) {
    $('stats').innerHTML = `<p class="error">${escapeHtml(result.error)}${result.suggestions?.length ? ` — did you mean ${escapeHtml(result.suggestions.join(', '))}?` : ''}</p>`;
    $('weapon-summary').innerHTML = '';
    $('damage-bars').innerHTML = '';
    $('contributions').innerHTML = '';
    $('target-report').innerHTML = '';
    $('notes').innerHTML = '';
    return;
  }
  const target = result.target;
  const dot = target?.dot ?? [];
  const dotDps = dot.reduce((sum, entry) => sum + entry.dps, 0);

  // Headline numbers, like the game's "total damage" block.
  $('weapon-summary').innerHTML = `
    <div class="kpi"><span>damage / shot</span><b>${fmt(result.averageShotDamage, 0)}</b></div>
    <div class="kpi" title="Damage per second while the magazine lasts"><span>burst dps</span><b>${fmt(result.burstDps, 0)}</b></div>
    <div class="kpi" title="Average DPS including reloads"><span>sustained</span><b>${fmt(result.sustainedDps, 0)}</b></div>
    ${target ? `<div class="kpi accent"><span>ttk lv${target.level}</span><b>${target.timeToKill === null ? '—' : `${fmt(target.timeToKill, 2)}s`}</b></div>` : ''}
  `;

  // Stats as a dense label/value list, the way the arsenal presents them.
  const rows = [
    ['section', 'Weapon'],
    ['Crit ch.', pct(result.critChance)],
    ['Crit dmg', `×${fmt(result.critMultiplier, 2)}`],
    ['Fire rate', `${fmt(result.fireRate, 2)}/s`],
    ['Magazine', fmt(result.magazineSize)],
    ['Multishot', `×${fmt(result.multishot, 2)}`],
    ['Status', pct(result.statusChance)],
    ['Reload', `${fmt(result.reloadTime, 2)}s`],
    ['section', 'Against target'],
  ];
  for (const entry of result.elements.slice().sort((a, b) => b.share - a.share)) {
    rows.push([entry.type, `${fmt(result.damage[entry.type], 1)}  (${pct(entry.share)})`]);
  }
  rows.push(['section', 'Result']);
  rows.push(['Avg hit', fmt(result.averageShotDamage, 0)]);
  rows.push(['Burst dps', fmt(result.burstDps, 0)]);
  rows.push(['Sust. dps', fmt(result.sustainedDps, 0)]);
  if (dot.length) rows.push(['Status dps', fmt(dotDps, 0)]);
  if (result.critVariance && result.critVariance.pellets >= 2) {
    rows.push(['Crit spread', `${result.critVariance.expectedCrits.toFixed(1)} of ${result.critVariance.pellets.toFixed(1)} · ${pct(result.critVariance.atLeastOneCrit)} land one`]);
  }
  if (target) {
    rows.push(['Shots', fmt(target.shotsToKill, 1)]);
    rows.push(['TTK', target.timeToKill === null ? '—' : `${fmt(target.timeToKill, 2)}s`]);
    rows.push(['Kills/min', target.timeToKill === null ? '—' : fmt(target.killsPerMinute, 1)]);
  }
  $('stats').innerHTML = rows
    .map(([label, value]) =>
      label === 'section'
        ? `<div class="section">${value}</div>`
        : `<div class="k">${label}</div><div class="v">${value}</div>`,
    )
    .join('');

  $('damage-bars').innerHTML = result.elements
    .slice()
    .sort((a, b) => b.share - a.share)
    .map(
      (element) => `<div class="bar-row">
        <span class="bar-label">${element.type}</span>
        <div class="bar"><i style="width:${(element.share * 100).toFixed(1)}%;background:${ELEMENT_COLORS[element.type] ?? '#888'}"></i></div>
        <span class="bar-value">${fmt(result.damage[element.type], 1)} <small>${pct(element.share)}</small></span>
      </div>`,
    )
    .join('');

  // Per-mod contribution: the share of the burst DPS that disappears without that mod.
  const contributions = result.contributions ?? [];
  lastContributions.clear();
  for (const entry of contributions) lastContributions.set(entry.name, entry.deltaPct);
  // Refresh the "+62%" badge on each slot card without re-rendering the grid.
  document.querySelectorAll('#slots .slot').forEach((slot, index) => {
    const badge = slot.querySelector('.mod-share');
    const name = state.mods[index]?.name;
    if (!badge) return;
    const share = name ? lastContributions.get(name) : undefined;
    badge.textContent = share && share > 0.005 ? `+${(share * 100).toFixed(0)}%` : '';
  });
  $('contributions').innerHTML = contributions.length
    ? contributions
        .slice()
        .sort((a, b) => b.deltaPct - a.deltaPct)
        .map(
          (entry) => `<div class="bar-row" title="${entry.name}${entry.conditional ? ' (conditional: activate its stacks to see its value)' : ''}">
            <span class="bar-label" title="${entry.name}">${entry.name.length > 14 ? `${entry.name.slice(0, 13)}…` : entry.name}</span>
            <div class="bar"><i style="width:${Math.max(0, Math.min(100, entry.deltaPct * 100)).toFixed(1)}%;background:var(--accent)"></i></div>
            <span class="bar-value">${entry.deltaPct > 0 ? `+${pct(entry.deltaPct)}` : entry.conditional ? 'conditional' : pct(entry.deltaPct)}</span>
          </div>`,
        )
        .join('')
    : '<p class="hint">Add mods to see what each one contributes.</p>';

  if (target) {
    $('target-report').innerHTML = `
      <div class="meta">
        <span class="chip">${target.name}</span>
        <span class="chip">${fmt(target.health)} hp</span>
        ${target.shield ? `<span class="chip">${fmt(target.shield)} shields</span>` : ''}
        ${target.armor ? `<span class="chip">${fmt(target.armor)} armor</span>` : ''}
        ${target.pools.map((pool) => `<span class="chip subtle">${pool.type}</span>`).join('')}
      </div>
      <table class="breakdown">
        <thead><tr><th>type</th><th>raw</th><th>vs health</th><th>dmg</th><th>procs</th></tr></thead>
        <tbody>${target.breakdown
          .slice()
          .sort((a, b) => b.toHealth - a.toHealth)
          .map(
            (entry) => `<tr><td><i class="dot" style="background:${ELEMENT_COLORS[entry.type] ?? '#888'}"></i>${entry.type}</td>
              <td>${fmt(entry.raw, 1)}</td><td>×${entry.healthMultiplier.toFixed(2)}</td>
              <td>${fmt(entry.toHealth, 1)}</td><td>${pct(entry.procShare)}</td></tr>`,
          )
          .join('')}</tbody>
      </table>
      ${dot.length ? `<table class="breakdown">
        <thead><tr><th>status</th><th>proc/s</th><th>tick</th><th>ticks</th><th>dps</th></tr></thead>
        <tbody>${dot
          .slice()
          .sort((a, b) => b.dps - a.dps)
          .map(
            (entry) => `<tr><td><i class="dot" style="background:${ELEMENT_COLORS[entry.type] ?? '#888'}"></i>${entry.type}</td>
              <td>${fmt(entry.procsPerSecond, 2)}</td><td>${fmt(entry.tickDamage, 1)}</td><td>${entry.ticks}</td>
              <td>${fmt(entry.dps, 0)}</td></tr>`,
          )
          .join('')}</tbody></table>` : ''}`;
    $('target-report').innerHTML += renderFight(target.simulation);
  } else {
    $('target-report').innerHTML = '';
  }
  renderStackList(result.conditionalSources ?? []);

  const notes = [...result.warnings];
  if (result.unsupportedMods.length) notes.push(`Unknown mod effects (lower bound): ${result.unsupportedMods.join(', ')}`);
  if (result.inactiveConditions.length) notes.push(`${result.inactiveConditions.length} conditional effect(s) inactive`);
  if (result.weapon.mode) notes.push(`Using fire mode: ${result.weapon.mode}`);
  if (result.incarnon?.length) notes.push(`Incarnon: ${result.incarnon.join(' / ')}`);
  if (result.riven?.length) notes.push(`Riven: ${result.riven.join(', ')}`);
  if (result.traits?.length) notes.push(`Weapon traits: ${result.traits.join(' · ')}`);
  if (String(result.riven ?? []) !== String(rivenLines)) {
    rivenLines = result.riven ?? [];
    renderSlots();
  }
  if (state.conditions.statusTypes !== undefined) {
    notes.push(`Status types pinned to ${state.conditions.statusTypes} by this link; edit “Extra status types” to count each build's own instead.`);
  }
  // A refused drop has no effect on the build, so it is reported on its own.
  if (dragWarning) notes.unshift(dragWarning);
  // An exilus mod sitting outside the exilus slot is an illegal build; flag it even when it
  // arrived from a shared link rather than a drag.
  for (const [index, mod] of state.mods.entries()) {
    const conflict = exilusConflict(mod?.name, index);
    if (conflict) notes.push(conflict);
  }
  // Notes repeat names from the build, which a shared link sets: text, never markup.
  $('notes').innerHTML = notes.map((note) => `<p>· ${escapeHtml(note)}</p>`).join('');
}

/** ---------- conditional stacks and the fight ---------- */

const SOURCE_KIND = { mod: 'mod', weaponArcane: 'arcane', warframeArcane: 'frame arcane', buff: 'ability', incarnon: 'incarnon', riven: 'riven' };

/**
 * One row per conditional mod, arcane or ability in the build: an empty box follows the stack
 * mode, a number pins that source (0 turns it off). The cap is DE's "Stacks up to Nx".
 */
function renderStackList(sources) {
  $('stack-list').innerHTML = sources
    .map((source) => {
      const pinned = state.sourceStacks?.[source.name];
      return `<label class="stack-item">
        <span class="name" title="${escapeHtml(`${source.name}: ${source.conditions.join(', ')}`)}">${escapeHtml(source.name)} <small>${SOURCE_KIND[source.kind] ?? source.kind}</small></span>
        <input type="number" min="0" max="${source.cap}" step="1" data-source="${source.name}"
          value="${pinned ?? ''}" placeholder="${source.stacks}" title="empty: follow the mode" />
        <span class="cap">/ ${source.cap}</span>
      </label>`;
    })
    .join('');
  for (const input of $('stack-list').querySelectorAll('input[data-source]')) {
    input.addEventListener('change', () => {
      const name = input.dataset.source;
      const sourceStacks = { ...(state.sourceStacks ?? {}) };
      if (input.value === '') delete sourceStacks[name];
      else sourceStacks[name] = Math.max(0, Math.min(Number(input.max), Number(input.value)));
      state.sourceStacks = sourceStacks;
      recalc();
    });
  }
}

/** The simulated fight: health falling, Viral and Corrosive stacks rising, as one small chart. */
function renderFight(simulation) {
  if (!simulation?.timeline?.length) return '';
  const points = simulation.timeline;
  const end = points[points.length - 1].t || 1;
  const startPool = Math.max(1, points[0].health + points[0].shield + points[0].overguard);
  const x = (t) => ((t / end) * 300).toFixed(1);
  const line = (value) => points.map((p) => `${x(p.t)},${(80 - value(p) * 76).toFixed(1)}`).join(' ');
  const atEnd = simulation.atEnd;
  const dealt = Object.entries(simulation.damageBySource ?? {}).filter(([, value]) => value > 0);
  const total = dealt.reduce((sum, [, value]) => sum + value, 0) || 1;
  return `<div class="fight">
    <h3>Fight (simulated)</h3>
    <svg viewBox="0 0 300 84" preserveAspectRatio="none" role="img" aria-label="Target pools and status stacks over the fight">
      <polyline fill="none" stroke="var(--accent)" stroke-width="1.6" points="${line((p) => (p.health + p.shield + p.overguard) / startPool)}" />
      <polyline fill="none" stroke="${ELEMENT_COLORS.viral}" stroke-width="1.2" points="${line((p) => p.viral / 10)}" />
      <polyline fill="none" stroke="${ELEMENT_COLORS.corrosive}" stroke-width="1.2" stroke-dasharray="3 2" points="${line((p) => p.corrosive / 10)}" />
      <polyline fill="none" stroke="${ELEMENT_COLORS.heat}" stroke-width="1.2" stroke-dasharray="1 2" points="${line((p) => p.heatStrip / 0.5)}" />
    </svg>
    <div class="legend">
      <span><i style="background:var(--accent)"></i>target pools</span>
      <span><i style="background:${ELEMENT_COLORS.viral}"></i>viral ${fmt(atEnd.viral, 1)}</span>
      <span><i style="background:${ELEMENT_COLORS.corrosive}"></i>corrosive ${fmt(atEnd.corrosive, 1)}</span>
      <span><i style="background:${ELEMENT_COLORS.heat}"></i>heat strip ${pct(atEnd.heatStrip)}</span>
      <span>${fmt(end, 1)}s</span>
    </div>
    <div class="meta">${dealt.sort((a, b) => b[1] - a[1]).map(([source, value]) => `<span class="chip">${source} ${pct(value / total)}</span>`).join('')}</div>
  </div>`;
}

/** ---------- calculation ---------- */

/** The enemy's actual level: the Steel Path adds 100 to a node's level. */
const effectiveLevel = (level, steelPath, nodeLevel) => Number(level) + (steelPath && nodeLevel ? 100 : 0);

function renderSteelPath() {
  $('sp-box').classList.toggle('on', Boolean(state.steelPath));
  $('sp-summary').innerHTML = state.steelPath
    ? `<span class="chip sp">lv ${effectiveLevel(state.level, true, state.steelPathNodeLevel)}</span><span class="chip">health &amp; shields ×2.5</span>`
    : '';
}

function buildPayload(extra = {}, s = state) {
  return {
    ...s,
    level: effectiveLevel(s.level, s.steelPath, s.steelPathNodeLevel),
    mods: s.mods.filter((mod) => mod.name && mod.name !== RIVEN),
    riven: s.riven
      ? {
          ...s.riven,
          roll: s.rivenRoll,
          rank: s.rivenRank,
          ...(s.rivenDrain !== undefined && s.rivenDrain !== null ? { drain: s.rivenDrain } : {}),
          ...(s.rivenPolarity ? { polarity: s.rivenPolarity } : {}),
        }
      : null,
    kills: findKills(),
    ...extra,
  };
}

async function postCalc(payload) {
  const response = await fetch('/api/calc', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return response.json();
}

async function recalc() {
  saveToUrl();
  renderContext();
  renderStageSums();
  if (!state.weapon) {
    $('stats').innerHTML = '<p class="hint">Pick a weapon to start.</p>';
    for (const id of ['weapon-summary', 'damage-bars', 'contributions', 'target-report', 'notes']) $(id).innerHTML = '';
    return;
  }
  const id = ++calculationId;
  const result = await postCalc(buildPayload({ contributions: true }));
  if (id !== calculationId) return; // a newer request is in flight
  renderWeaponMeta(result);
  renderResults(result);
  // The target report below lists hp, armour and health types; this line only flags the mode.
  $('enemy-meta').innerHTML = result.target && state.steelPath
    ? `<span class="chip sp">Steel Path · lv ${result.target.level ?? effectiveLevel(state.level, true, state.steelPathNodeLevel)}</span>`
    : '';
}

/** ---------- compare ---------- */

const COMPARE_KEY = 'wfcalc.compareB';
let compareB = (() => {
  try {
    return JSON.parse(localStorage.getItem(COMPARE_KEY));
  } catch {
    return null;
  }
})();

/** Slot B = a full build snapshot (label + state); null means "A with the override fields". */
function setCompareB(label, snapshot) {
  const copy = JSON.parse(JSON.stringify(snapshot));
  const seen = new Set();
  // one copy of each mod, like dedupeMods does for A
  copy.mods = (copy.mods ?? []).map((mod) => (mod?.name ? { ...mod, name: RENAMED_MODS[mod.name] ?? mod.name } : mod))
    .map((mod) => (!mod?.name || seen.has(mod.name) ? { name: '' } : (seen.add(mod.name), mod)));
  compareB = { label, state: { ...emptyState(), ...copy } };
  persistCompareB();
}

function persistCompareB() {
  if (compareB) localStorage.setItem(COMPARE_KEY, JSON.stringify(compareB));
  else localStorage.removeItem(COMPARE_KEY);
  renderCompareB();
}

function renderCompareB() {
  const mods = compareB?.state.mods.filter((mod) => mod.name).length;
  $('compare-b-source').textContent = compareB
    ? `B: ${compareB.label} · ${compareB.state.weapon} · ${mods} mods`
    : 'B: same build as A (use the fields below to change it)';
  $('compare-swap').hidden = $('compare-clear').hidden = !compareB;
  renderStageSums();
}

async function runCompare() {
  if (!state.weapon) {
    $('compare-out').innerHTML = '<p class="hint">Pick a weapon in Build first.</p>';
    return;
  }
  const bState = compareB?.state ?? state;
  const bMods = parseFixed($('b-mods').value);
  const bWeapon = $('b-weapon').value.trim() || bState.weapon;
  const bElement = parseElementBonus($('b-element').value);
  const bArcane = $('b-arcane').value.trim();
  const bBase = buildPayload({ contributions: false }, bState);

  const [a, b] = await Promise.all([
    postCalc(buildPayload({ contributions: false })),
    postCalc({
      ...bBase,
      weapon: bWeapon,
      mods: bMods.length ? bMods : bBase.mods,
      elementBonus: $('b-element').value.trim() ? bElement : bState.elementBonus,
      arcanes: bArcane ? [{ name: bArcane }] : bState.arcanes,
    }),
  ]);

  if (a.error || b.error) {
    $('compare-out').innerHTML = `<p class="error">${escapeHtml(a.error ?? b.error)}</p>`;
    return;
  }
  const rows = [
    ['Damage / projectile', fmt(a.projectileTotal, 1), fmt(b.projectileTotal, 1), ratioCell(a.projectileTotal, b.projectileTotal)],
    ['Burst DPS', fmt(a.burstDps, 0), fmt(b.burstDps, 0), ratioCell(a.burstDps, b.burstDps)],
    ['Sustained DPS', fmt(a.sustainedDps, 0), fmt(b.sustainedDps, 0), ratioCell(a.sustainedDps, b.sustainedDps)],
    ['Elements', a.elements.map((e) => `${e.type} ${pct(e.share)}`).join(', '), b.elements.map((e) => `${e.type} ${pct(e.share)}`).join(', '), ''],
    ['Time to kill', a.target?.timeToKill != null ? `${fmt(a.target.timeToKill, 2)}s` : '—', b.target?.timeToKill != null ? `${fmt(b.target.timeToKill, 2)}s` : '—', ratioCell(b.target?.timeToKill ?? 0, a.target?.timeToKill ?? 0)],
  ];
  $('compare-out').innerHTML = `<table class="breakdown compare">
    <thead><tr><th></th><th>A (current)</th><th>B</th><th>B vs A</th></tr></thead>
    <tbody>${rows.map(([label, left, right, delta]) => `<tr><td>${label}</td><td>${left}</td><td>${right}</td><td class="delta">${delta}</td></tr>`).join('')}</tbody>
  </table>`;
}

/** ratio of B against A, as a signed percentage. */
function ratioCell(b, a) {
  if (!a || !b || !Number.isFinite(a) || !Number.isFinite(b)) return '—';
  const change = (b / a - 1) * 100;
  const cls = change > 0.5 ? 'up' : change < -0.5 ? 'down' : '';
  return `<span class="${cls}">${change > 0 ? '+' : ''}${change.toFixed(1)}%</span>`;
}

/** ---------- find a build ---------- */

const findMethod = () => document.querySelector('input[name="find-method"]:checked')?.value ?? 'search';

function renderFindMethod() {
  const brute = findMethod() === 'bruteforce';
  const parts = findMethod() === 'parts';
  $('tab-find').classList.toggle('find-brute', brute);
  $('tab-find').classList.toggle('find-parts', parts);
  $('tab-find').classList.toggle('find-mission', $('find-objective').value === 'mission');
  $('find-mission-respawn').disabled = $('find-mission-norespawn').checked;
  if (parts && !$('parts-owned').children.length) renderPartsOwned();
  $('find-must-label').textContent = brute ? 'Fixed mods (always kept, :R3 for a rank)' : 'Must include';
  $('find-run').textContent = brute ? 'brute force' : parts ? 'find parts' : 'search';
  $('find-sp-box').classList.toggle('on', $('find-sp').checked);
  renderStageSums();
}

/** "Serration, Hunter Munitions:R3" -> [{ name, rank? }] */
const parseFixed = (text) => text.split(',').map((entry) => entry.trim()).filter(Boolean).map((entry) => {
  const match = /^(.*?)[\s:]+R(\d+)$/i.exec(entry);
  return match ? { name: match[1].trim(), rank: Number(match[2]) } : { name: entry };
});

async function runFind() {
  if (findMethod() === 'parts') return runPartSearch();
  const weapon = $('find-weapon').value.trim() || state.weapon;
  if (!weapon) {
    $('find-out').innerHTML = '<p class="hint">Pick a weapon in Build first, or type one above.</p>';
    return;
  }
  if (!formChosen()) return;
  if (findMethod() === 'bruteforce') return runBruteForce(weapon);
  const chooseIncarnon = $('find-incarnon').checked;
  const base = buildPayload({ contributions: false });
  // The search chooses the mods (and, if asked, the evolutions): do not pin them here.
  delete base.mods;
  // The Build tab's fire mode belongs to its weapon, not to another one searched here.
  if (weapon !== state.weapon) delete base.mode;
  base.incarnon = (chooseIncarnon ? [] : await incarnonPicksFor(weapon)).filter((entry) => !sameName(entry, 'form'));
  if (findForm() === 'incarnon') base.incarnon.push('form');
  const names = (text) => text.split(',').map((name) => name.trim()).filter(Boolean);
  const payload = {
    weapon,
    objective: $('find-objective').value,
    ...missionFields(),
    kills: findKills(),
    enemy: $('find-enemy').value.trim() || 'Bombard',
    level: findLevel(),
    steelPath: $('find-sp').checked,
    capacity: Number($('find-capacity').value) || 60,
    maxForma: $('find-forma').value === '' ? null : Number($('find-forma').value),
    mustInclude: names($('find-must').value),
    exclude: names($('find-exclude').value),
    factionMods: $('find-faction-mods').checked,
    chooseIncarnon,
    bestMode: $('find-best-mode').checked,
    simulate: state.simulate !== false,
    base,
  };
  $('find-out').innerHTML = '<p class="hint">searching…</p>';
  const response = await fetch('/api/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const result = withMissionAsked(await response.json(), payload);
  if (result.error) {
    $('find-out').innerHTML = `<p class="error">${escapeHtml(result.error)}</p>`;
    return;
  }
  renderFind(result);
}

/** Weapons with an Incarnon form need the player's normal/form choice before any search. */
const findWeaponName = () => $('find-weapon').value.trim() || state.weapon;
function renderFindForm() {
  const hasForm = Boolean(weaponData.get(findWeaponName())?.incarnonForm);
  $('find-form-box').hidden = !hasForm;
}
/** "normal", "incarnon", or null when the weapon has a form and none was chosen. */
const findForm = () => {
  if (!weaponData.get(findWeaponName())?.incarnonForm) return 'normal';
  return document.querySelector('input[name="find-form"]:checked')?.value ?? null;
};
/** Shows the prompt and returns false when the form still has to be chosen. */
function formChosen() {
  if (findForm()) return true;
  $('find-out').innerHTML = '<p class="error">This weapon has an Incarnon form: choose “normal” or “Incarnon form” above, then search.</p>';
  $('find-form-box').scrollIntoView({ block: 'center', behavior: 'smooth' });
  return false;
}

/** Kills in the run the time to kill is averaged over (the Kills field; 1 = a single kill). */
const findKills = () => Math.min(100, Math.max(1, Math.floor(Number($('find-kills')?.value) || 10)));
/** The mission objective's request fields (mission.js): none for the other objectives. */
const missionFields = () => missionRequestFields({
  objective: $('find-objective').value,
  count: $('find-mission-count').value,
  respawn: $('find-mission-respawn').value,
  noRespawn: $('find-mission-norespawn').checked,
  seed: $('find-mission-seed').value,
  pack: $('find-mission-pack').value,
  packRadius: $('find-mission-pack-radius').value,
  move: $('find-mission-move').value,
});
const findLevel = () => effectiveLevel(Number($('find-level').value) || 150, $('find-sp').checked, $('find-sp-offset').checked);

async function runBruteForce(weapon) {
  const base = buildPayload({ contributions: false });
  // Mods are searched; everything else on the Build tab (buffs, strength, Incarnon, arcane,
  // riven, debuffs) is the player's input and goes in as it stands.
  delete base.mods;
  delete base.level;
  delete base.steelPath;
  if (weapon !== state.weapon) delete base.mode; // the Build tab's mode is its own weapon's
  base.incarnon = await incarnonPicksFor(weapon);
  const payload = {
    form: findForm(),
    weapon,
    objective: $('find-objective').value,
    ...missionFields(),
    kills: findKills(),
    enemy: $('find-enemy').value.trim() || 'Bombard',
    level: findLevel(),
    steelPath: $('find-sp').checked,
    capacity: Number($('find-capacity').value) || 60,
    maxForma: $('find-forma').value === '' ? null : Number($('find-forma').value),
    fixed: parseFixed($('find-must').value),
    exclude: $('find-exclude').value.split(',').map((name) => name.trim()).filter(Boolean),
    factionMods: $('find-faction-mods').checked,
    ...(await findEnemySet()),
    requireStatus: [...document.querySelectorAll('#find-status input:checked')].map((box) => box.value),
    maxEvaluations: Number($('find-max-evals').value) || undefined,
    allCombinations: $('find-all').checked,
    ...($('find-riven-search').checked ? { riven: 'search' } : {}),
    simulate: state.simulate !== false,
    stream: true,
    base,
  };
  const started = performance.now();
  const button = $('find-run');
  button.disabled = true;
  const status = searchStatus();
  $('find-out').innerHTML = `<div class="working"><span id="find-phase">Ranking the candidate mods…</span> <span id="find-clock">0s</span>
    <div class="progress" role="progressbar" aria-label="Brute-force progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" id="find-progress">
      <div class="progress-track"><div class="progress-fill" id="find-fill"></div></div><span class="progress-pct" id="find-pct">0%</span>
      <button id="find-stop" class="stop-button" type="button" title="Stop the brute force; the server stops working on it at once.">stop</button>
    </div>${status.html}</div>`;
  // Stop: dropping the request makes the server terminate its worker threads.
  const stopper = new AbortController();
  $('find-stop').addEventListener('click', () => stopper.abort());
  // `info` (optional) names what the numbers count: { label, done, total, unit } of one step, apart from the bar's scaled numbers.
  const showProgress = (done, total, phase, info) => {
    if (phase === 'planning' || phase === 'simulating') {
      // These leave the bar alone: the staged runs scale done and total, and the combinations restart it.
      $('find-phase').textContent = phase === 'planning' ? 'Ranking the candidate mods…' : `Simulating the best builds over the fight: ${fmt(done, 0)} of ${fmt(total, 0)}`;
      status.update(phase === 'planning'
        ? { label: 'Ranking the candidate mods', done, total, unit: 'steps' }
        : { label: 'Simulating the best builds over the fight', done, total, unit: 'builds' });
      return;
    }
    const share = total > 0 ? Math.min(1, done / total) : 0;
    const percent = share * 100;
    $('find-fill').style.width = `${percent}%`;
    $('find-pct').textContent = `${percent < 10 && percent > 0 ? percent.toFixed(1) : Math.floor(percent)}%`;
    $('find-progress').setAttribute('aria-valuenow', String(Math.floor(percent)));
    $('find-phase').textContent = label(done, total, share, info);
    status.update(info ?? (share >= 1
      ? { label: 'Simulating the best builds over the fight' }
      : { label: 'Walking the combinations', done, total, unit: 'combinations' }));
  };
  const label = (done, total, share, info) => {
    if (info?.unit === 'builds') return `${fmt(info.done, 0)} of ${fmt(info.total, 0)} ${info.unit ?? 'combinations'}`;
    return share >= 1 ? 'Simulating the best builds over the fight…' : `${fmt(done, 0)} of ${fmt(total, 0)} combinations`;
  };
  const clock = setInterval(() => {
    const el = $('find-clock');
    if (el) el.textContent = `${((performance.now() - started) / 1000).toFixed(0)}s`;
  }, 500);
  const runOne = async (request, progress) => {
    let result = null;
    let gpuFailure = '';
    // The GPU path refuses the mission objective (until #267): it goes to the CPU, with a note.
    // The riven search runs on the CPU: the GPU path has no riven runs.
    const route = bruteRoute(request.objective, !request.riven && await gpuWanted());
    if (route.gpu) {
      try {
        result = request.enemies
          ? await gpuAllRounder(request, stopper.signal, progress)
          : await gpuBruteForce(request, stopper.signal, progress);
      } catch (error) {
        if (stopper.signal.aborted) throw error;
        gpuFailure = String(error.message ?? error);
      }
    }
    if (!result) result = await serverBruteForce(request, stopper.signal, progress);
    if (gpuFailure && result && !result.error) {
      result.notes = [await gpuFailed(gpuFailure), ...(result.notes ?? [])];
    }
    if (route.note && result && !result.error) result.notes = [route.note, ...(result.notes ?? [])];
    return result ? withMissionAsked(result, request) : result;
  };
  const runSearch = async (request) => {
    const search = { runOne, signal: stopper.signal, started };
    if ($('find-arcane-auto').checked && request.enemies) {
      const stages = (request.enemies.length + 1) * ARCANE_SET_TRIES;
      let stage = 0;
      search.step = () => { const at = stage++; return (done, total, phase, info) => showProgress(at * total + done, stages * total, phase, info); };
      return allRounderArcanes(request, search);
    }
    if ($('find-arcane-auto').checked) {
      let stage = 0;
      search.step = () => { const at = stage++; return (done, total, phase, info) => showProgress(at * total + done, ARCANE_SET_TRIES * total, phase, info); };
      return arcaneBruteForce(request, search);
    }
    return runOne(request, showProgress);
  };
  try {
    // An all-rounder keeps one attack (bruteforce.ts bruteForceSet); a single enemy may try them all.
    const modes = payload.enemies || payload.form === 'incarnon' ? [payload.base.mode] : fireModesFor(weapon, payload.base.mode, $('find-best-mode').checked);
    const result = await bestFireMode(modes, (mode) => runSearch({ ...payload, base: { ...payload.base, mode } }));
    if (!result || result.error) {
      $('find-out').innerHTML = `<p class="error">${escapeHtml(result?.error ?? 'the search ended without a result')}</p>`;
      return;
    }
    renderFind(result);
  } catch (error) {
    $('find-out').innerHTML = stopper.signal.aborted
      ? `<p class="hint">Stopped after ${((performance.now() - started) / 1000).toFixed(0)}s, at ${$('find-pct')?.textContent ?? '0%'}. No build was kept: the best ones are only known at the end.</p>`
      : `<p class="error">${escapeHtml(error.message ?? error)}</p>`;
  } finally {
    clearInterval(clock);
    status.stop();
    button.disabled = false;
  }
}

/**
 * Arcanes with the mods: the server ranks the arcane sets, each of the best few gets a brute force.
 * `search`: runOne, the stop signal, the start time and `step()`, a progress callback per brute force.
 */
async function arcaneBruteForce(payload, search) {
  $('find-phase').textContent = 'Ranking the arcanes…';
  const ranked = await postJson(search.signal)('/api/bruteforce/arcane-sets', withoutStream(payload));
  if (ranked.error) return ranked;
  const results = [];
  for (const arcanes of ranked.sets) {
    const one = await search.runOne({ ...payload, base: { ...payload.base, arcanes } }, search.step());
    if (!one || one.error) return one;
    results.push(one);
  }
  return bestArcaneSet(results, performance.now() - search.started);
}

/**
 * Arcanes with an all-rounder, the same flow as bruteforce.ts bruteForceSet: each enemy's own
 * brute force chooses its arcanes and gives that enemy's best; the arcane sets that won on most
 * enemies then get one all-rounder search each, and all-rounder.js picks the best of those.
 */
async function allRounderArcanes(payload, search) {
  const entries = [];
  const winners = [];
  for (const enemy of payload.enemies) {
    const one = await arcaneBruteForce({ ...payload, enemies: undefined, enemy }, search);
    if (!one || one.error) return one;
    if (!one.best) return { error: `no build fits and kills ${enemy}, so it cannot be part of the set` };
    entries.push({ enemy: one.enemy, best: one.best });
    winners.push(one.builds[0]?.arcanes ?? []);
  }
  const results = [];
  for (const arcanes of arcaneCandidates(winners)) {
    const one = await search.runOne({ ...payload, enemies: entries, base: { ...payload.base, arcanes } }, search.step());
    if (!one || one.error) return one;
    results.push(one);
  }
  return bestSetResult(results, performance.now() - search.started);
}

/**
 * The attacks a best-fire-mode search tries (build.ts fireModeChoices): the arsenal profile
 * (undefined) and the weapon's attacks (the first only where it differs from the arsenal); just
 * the picked one when Build names a mode or the switch is off. Callers keep one attack for the
 * Incarnon form.
 */
function fireModesFor(weapon, picked, wanted) {
  const others = weaponData.get(weapon)?.fireModes ?? [];
  if (picked || !wanted || !others.length) return [picked || undefined];
  return [undefined, ...others];
}

/**
 * Runs `run(mode)` per fire mode and keeps the best (search.ts pickFireMode); `score` defaults to
 * the best build's. The result names the mode (null: arsenal) and says what was tried.
 */
async function bestFireMode(modes, run, score = resultScore) {
  const tries = [];
  for (const mode of modes) {
    const result = await run(mode);
    if (!result || result.error || modes.length === 1) return result;
    tries.push({ mode, result });
  }
  const best = tries.reduce((a, b) => (score(b.result) > score(a.result) + 1e-9 ? b : a), tries[0]);
  const label = (mode) => mode ?? 'arsenal';
  const note = `Best fire mode: ${label(best.mode)} (tried ${tries.map((entry) => label(entry.mode)).join(', ')}).`;
  const { result } = best;
  return { ...result, mode: best.mode ?? null, ...(result.notes ? { notes: [note, ...result.notes] } : { assumptions: [note, ...(result.assumptions ?? [])] }) };
}

/** Same pick as bruteforce.ts bestArcaneSet: the best of one brute force per arcane set. */
function bestArcaneSet(results, elapsedMs) {
  const best = results.reduce((a, b) => (resultScore(b) > resultScore(a) + 1e-9 ? b : a));
  const label = (result) => result.builds?.[0]?.arcanes?.map((arcane) => arcane.name).join(' + ') || 'no arcane';
  return {
    ...best,
    elapsedMs: Math.round(elapsedMs),
    combinations: results.reduce((sum, result) => sum + result.combinations, 0),
    evaluated: results.reduce((sum, result) => sum + result.evaluated, 0),
    notes: [`Arcanes chosen with the mods: the quick search's best ${results.length} arcane set${results.length === 1 ? '' : 's'} (${results.map(label).join('; ')}) each got a full brute force; ${label(best)} won.`, ...(best.notes ?? [])],
  };
}

/** The CPU brute force on the server, streaming its progress. */
async function serverBruteForce(payload, signal, showProgress) {
  const response = await fetch('/api/bruteforce', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  return readStream(response, showProgress);
}

/**
 * The answer of a `stream: true` request: progress arrives as one JSON object per line, then the
 * result (or an {error}); errors before the search starts come as plain JSON.
 */
async function readStream(response, showProgress) {
  if (!response.headers.get('content-type')?.includes('ndjson')) return response.json();
  let result = null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  for (;;) {
    const { value, done } = await reader.read();
    buffered += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    const lines = buffered.split('\n');
    buffered = lines.pop();
    for (const line of lines.filter(Boolean)) {
      const message = JSON.parse(line);
      if (message.progress !== undefined) showProgress(message.progress, message.total, message.phase);
      else result = message.result ?? message;
    }
    if (done) break;
  }
  return result;
}

/** The all-rounder fields of a brute force: the enemy list, when the toggle is on. */
async function findEnemySet() {
  if (!$('find-all-rounder').checked) return {};
  const enemies = $('find-enemies').value.split(',').map((name) => name.trim()).filter(Boolean);
  // An emptied list means the default set: named here, since the GPU path runs per enemy.
  return { enemies: enemies.length ? enemies : (await getJson('/api/bruteforce/all-rounder')).enemies };
}

/** The request without its streaming switch: the GPU model endpoint answers in one piece. */
function withoutStream(payload) {
  const body = { ...payload };
  delete body.stream;
  return body;
}

/** A JSON POST that stops with `signal`. */
const postJson = (signal) => (path, data) => fetch(path, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data), signal,
}).then((response) => response.json());

/** The exact pass on the GPU's shortlist, streaming builds scored of the total, then the simulation (#300). */
async function gpuFinish(body, signal, showProgress, label) {
  const response = await fetch('/api/bruteforce/gpu-finish', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, stream: true }), signal,
  });
  return readStream(response, (done, total, phase) => showProgress(done, total, phase, { label, done, total, unit: 'builds' }));
}

/** The GPU pre-filter for one request: the model from the server, then the GPU's shortlist (or the server's error). */
async function gpuShortlist(body, signal, showProgress) {
  $('find-phase').textContent = 'Preparing the GPU model…';
  const model = await postJson(signal)('/api/bruteforce/gpu-model', { ...body, ...(gpuReloadSetting() ? { reloadTiming: true } : {}) });
  if (model.error) return { error: model };
  const started = performance.now();
  const found = await gpuSearch(model, { signal, onProgress: (done, total) => showProgress(done, total, undefined, { label: 'Scanning on the GPU', done, total, unit: 'combinations' }) });
  return {
    model,
    winners: found.winners,
    combinations: found.winners.map(({ combo }) => combo.map((index) => model.candidates[index])),
    gpu: { combinations: model.combinations, elapsedMs: performance.now() - started, adapter: found.adapter, drift: found.drift },
  };
}

/** The GPU brute force: the server sends the model, the GPU pre-filters, the server scores the shortlist exactly. */
async function gpuBruteForce(payload, signal, showProgress) {
  const body = withoutStream(payload);
  const { error, combinations, gpu } = await gpuShortlist(body, signal, showProgress);
  if (error) return error;
  $('find-phase').textContent = `Scoring the best ${fmt(combinations.length, 0)} exactly…`;
  return gpuFinish({ ...body, combinations, gpu }, signal, showProgress, 'Scoring the shortlist exactly');
}

/**
 * The all-rounder on the GPU (#139): per enemy, the GPU pre-filter and its exact pass, which give
 * that enemy's best; then one exact pass that scores the union of the shortlists on the whole set.
 */
async function gpuAllRounder(payload, signal, showProgress) {
  const body = withoutStream(payload);
  const started = performance.now();
  // The exact pass takes at most 100,000 combinations: the enemies share them.
  const keep = Math.floor(100_000 / body.enemies.length);
  const union = new Map();
  const entries = [];
  const lists = [];
  const gpu = { combinations: 0, elapsedMs: 0, adapter: undefined, drift: 0 };
  // An entry may already carry its best (arcanes chosen per enemy first): then only its shortlist is needed.
  for (const [index, entry] of body.enemies.entries()) {
    const enemy = typeof entry === 'string' ? entry : entry.enemy;
    const single = { ...body, enemies: [], enemy, keep, limit: 1 };
    const progress = (done, total, phase, info) => showProgress(index * total + done, body.enemies.length * total, phase, info && { ...info, label: `${info.label}, enemy ${index + 1} of ${body.enemies.length}` });
    const { error, model, winners, combinations, gpu: run } = await gpuShortlist(single, signal, progress);
    if (error) return error;
    const known = await enemyBest(entry, { ...single, combinations, gpu: run }, signal, showProgress);
    if (known.error) return known;
    entries.push(known);
    lists.push({ model, winners, weight: entry.weight ?? 1 });
    for (const combo of combinations) union.set([...combo].sort().join('|'), combo);
    gpu.combinations += run.combinations;
    gpu.adapter = run.adapter;
    gpu.drift = Math.max(gpu.drift, run.drift ?? 0);
  }
  $('find-phase').textContent = `Scoring ${fmt(union.size, 0)} builds on the whole set…`;
  gpu.margin = setMargin(lists);
  gpu.elapsedMs = performance.now() - started;
  return gpuFinish({ ...body, enemies: entries, combinations: [...union.values()], gpu }, signal, showProgress, 'Scoring the shortlists on the whole set');
}

/** An enemy of the set with its best: as given, or from the exact pass on its own GPU shortlist. */
async function enemyBest(entry, finish, signal, showProgress) {
  if (typeof entry !== 'string' && entry.best) return entry;
  $('find-phase').textContent = `Scoring the best builds on ${finish.enemy} exactly…`;
  const one = await gpuFinish(finish, signal, showProgress, `Scoring the best builds on ${finish.enemy}`);
  if (one.error) return one;
  if (!one.best) return { error: `no build fits and kills ${finish.enemy}, so it cannot be part of the set` };
  return { enemy: one.enemy, best: one.best };
}

/** An all-rounder build's place against the best on each enemy, as chips. */
function setChips(build) {
  if (!build.enemies) return '';
  const each = build.enemies.map((entry) => {
    const ttk = enemyRoomText(entry) ?? (entry.timeToKill === null ? 'no kill' : `${fmt(entry.timeToKill, 2)}s`);
    return `<span class="chip subtle" title="${escapeHtml(entry.enemy)}: ${pct(1 / entry.ratio)} of the best build's speed there">`
      + `${escapeHtml(entry.enemy)} ${ttk} · ${pct(1 / entry.ratio)}</span>`;
  });
  return `<div class="meta">${each.join('')}</div>`;
}

/** A result build's riven chip: a searched riven (#367) names the rivens that score the same here. */
function rivenChip(build) {
  const lines = escapeHtml((build.riven ?? []).join(', '));
  const pick = build.rivenPick;
  if (!pick) return `<span class="chip fixed" title="riven, kept in its slot">Riven: ${lines}</span>`;
  const many = pick.equivalent > 1;
  const same = many ? ` · ${pick.equivalent} rivens score the same here` : '';
  const examples = pick.examples.length ? ` (e.g. ${pick.examples.join('; ')})` : '';
  const stats = [...pick.stats.map((id) => `+${id}`), ...(pick.malus ? [`-${pick.malus}`] : [])];
  const title = `${pick.layout} riven chosen by the search: ${stats.join(' ')}${same}${examples}`;
  const count = many ? ` <small>×${pick.equivalent}</small>` : '';
  return `<span class="chip" title="${escapeHtml(title)}">Riven: ${lines}${count}</span>`;
}
/** A build card's headline: its time to kill, or for an all-rounder its share of the best. */
function buildHeadline(build) {
  if (build.enemies?.some((entry) => entry.mission?.noKill)) return 'does not kill every enemy of the set';
  if (build.aggregateRatio !== undefined) return `${pct(1 / build.aggregateRatio)} of the best, over the set`;
  // A mission row without a room result (`mission: null`: it never kills in the room) falls back to the time to kill.
  if (build.mission?.noKill) return 'no room kill';
  if (build.mission) return `${fmt(build.mission.killsPerMinute, 1)} room kills/min`;
  return build.timeToKill === null ? 'cannot kill' : `${fmt(build.timeToKill, 2)}s`;
}

function renderFind(result) {
  const builds = result.builds ?? [];
  const sp = result.steelPath ? ' <span class="chip sp">Steel Path</span>' : '';
  const target = result.set
    ? `${result.weapon} as an all-rounder vs ${result.set.enemies.map((entry) => escapeHtml(entry.enemy)).join(', ')} · level ${result.level}${sp}`
    : `${result.weapon} vs ${result.enemy} level ${result.level}${sp}`;
  // An all-rounder has one set of pools per enemy: none in the headline.
  const pools = result.set ? '' : ` · ${fmt(result.health, 0)} hp · ${fmt(result.shield, 0)} shields · ${fmt(result.armor, 0)} armor`;
  const brute = result.candidates !== undefined;
  $('find-out').innerHTML = `
    ${brute
      ? `<div class="stat-line">
          <span class="chip">${fmt(result.combinations, 0)} combinations</span>
          ${result.budget && result.plannedCombinations > result.budget
            ? `<span class="chip" title="More combinations than the budget: the seed builds' mods or the extension for builds that beat every plain seed; see the notes">planned ${fmt(result.plannedCombinations, 0)}, budget ${fmt(result.budget, 0)} (${fmt(result.plannedCombinations / result.budget, 1)}x)</span>` : ''}
          <span class="chip">${fmt(result.evaluated, 0)} builds scored</span>
          <span class="chip">${result.device ?? `${result.workers} threads`}</span>
          <span class="chip">${(result.elapsedMs / 1000).toFixed(1)}s</span>
          <span class="chip${result.exhaustive ? ' fixed' : ''}">${result.device
            ? `all ${result.candidates.length} mods, GPU pre-filter`
            : result.exhaustive ? `exhaustive: all ${result.candidates.length} mods` : `shortlist of ${result.candidates.length} mods`}</span>
        </div>
        <p class="hint">${target}${pools}</p>`
      : `<p class="hint">${result.headline ?? `${result.evaluated} builds tried`} in ${result.elapsedMs} ms · ${target}</p>`}
    ${builds
      .map((build, index) => `<div class="build-card">
        <div class="build-head">
          <div>
            <b>${index + 1}. ${build.weapon ? `${escapeHtml(build.weapon)} · ` : ''}${buildHeadline(build)}</b>
            <span class="meta">
              ${build.mission ? '' : build.timeToKill === null ? '' : `<span class="chip">${fmt(build.killsPerMinute, 1)} kills/min</span>`}
              ${missionChips(build.mission, result.missionNoRespawn, build.timeToKill).map((chip) => `<span class="chip${chip.warn ? ' warn' : ''}" title="${escapeHtml(chip.title)}">${chip.text}</span>`).join('')}
              <span class="chip">${fmt(build.totalDps, 0)} dps</span>
              <span class="chip">${fmt(build.sustainedDps, 0)} direct</span>
              <span class="chip">crit ${pct(build.critChance)} ×${fmt(build.critMultiplier, 1)}</span>
              <span class="chip">status ${pct(build.statusChance)}</span>
              <span class="chip">×${fmt(build.multishot, 2)} multishot</span>
              <span class="chip${build.capacityUsed > build.capacity ? ' warn' : ''}">${build.capacityUsed}/${build.capacity} cap</span>
              ${build.formaNeeded ? `<span class="chip">${build.formaNeeded} forma</span>` : ''}
            </span>
          </div>
          <button class="ghost" data-find-load="${index}">load</button>
        </div>
        <div class="build-mods">${build.mods
          .map((mod) => (mod.name === 'Riven'
            ? rivenChip(build)
            : `<span class="chip${mod.fixed ? ' fixed' : ''}" ${mod.fixed ? 'title="fixed mod"' : ''}>${mod.name}${mod.rank < 99 ? ` R${mod.rank}` : ''}</span>`))
          .join('')}${build.exilus ? `<span class="chip fixed">${build.exilus.name} R${build.exilus.rank} · exilus</span>` : ''}${
          (build.arcanes ?? []).map((arcane) => `<span class="chip fixed">${escapeHtml(arcane.name)} · arcane</span>`).join('')}</div>
        ${build.statusAtKill ? `<div class="meta">${[
          ['viral', build.statusAtKill.viral], ['corrosive', build.statusAtKill.corrosive],
          ['magnetic', build.statusAtKill.magnetic], ['cold', build.statusAtKill.cold],
        ].filter(([, value]) => value > 0.05).map(([name, value]) => `<span class="chip subtle">${name} ${fmt(value, 1)} at kill</span>`).join('')}${
          build.statusAtKill.heatStrip > 0.01 ? `<span class="chip subtle">heat strip ${pct(build.statusAtKill.heatStrip)}</span>` : ''}${
          build.damageBySource ? Object.entries(build.damageBySource).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 3)
            .map(([source, value]) => `<span class="chip subtle">${source} ${pct(value / Object.values(build.damageBySource).reduce((a, b) => a + b, 0))}</span>`).join('') : ''}</div>` : ''}
        ${setChips(build)}
        ${noKillLines(build).map((line) => `<p class="hint">${escapeHtml(line)}</p>`).join('')}
        ${build.incarnonNames?.length ? `<div class="meta">${build.incarnonNames.map((name) => `<span class="chip subtle">${name}</span>`).join('')}</div>` : ''}
        ${build.partialMods?.length ? `<p class="hint">lower bound: ${escapeHtml(build.partialMods.join(', '))}</p>` : ''}
        ${build.warnings?.length ? `<p class="hint">${escapeHtml(build.warnings.join(' · '))}</p>` : ''}
      </div>`)
      .join('') || `<p class="hint">${escapeHtml(result.noScore ?? 'No build fits those limits.')}</p>`}
    ${(result.assumptions ?? []).map((line) => `<p class="hint">· ${escapeHtml(line)}</p>`).join('')}
    ${(result.notes ?? []).filter((line) => line !== result.noScore).map((line) => `<p class="hint">· ${escapeHtml(line)}</p>`).join('')}
    ${brute && !result.exhaustive && result.leftOut?.length ? `<p class="hint">· Left out: ${result.leftOut.join(', ')}</p>` : ''}`;

  for (const button of $('find-out').querySelectorAll('[data-find-load]')) {
    button.onclick = async () => {
      const build = builds[Number(button.dataset.findLoad)];
      if (!build) return;
      // The search counted capacity with the Forma it decided to spend; put those on the
      // matching slots, or the loaded build would show as over capacity.
      const weapon = build.weapon ?? result.weapon;
      const innate = weaponData.get(weapon)?.polarities ?? [];
      const slotPolarities = build.mods.map((mod, index) =>
        mod.halvedByPolarity && innate[index] !== mod.polarity ? mod.polarity : null);
      const keptMode = weapon === state.weapon ? state.mode : '';
      state = {
        ...state,
        weapon,
        enemy: result.enemy,
        // The answer carries the enemy's actual level; keep the Build tab's node-level reading.
        level: result.steelPath && state.steelPathNodeLevel ? result.level - 100 : result.level,
        steelPath: Boolean(result.steelPath),
        catalyst: result.capacity >= 60,
        slotPolarities,
        // The riven keeps the slot the search gave it; its stats stay in state.riven.
        mods: Object.assign(
          Array.from({ length: MAX_SLOTS }, (_, index) => build.mods[index]
            ? { name: build.mods[index].name, rank: build.mods[index].rank }
            : { name: '', rank: undefined }),
          build.exilus ? { [EXILUS_SLOT]: { name: build.exilus.name, rank: build.exilus.rank } } : {},
        ),
        // The brute force takes the Incarnon evolutions as input, so it returns none.
        incarnon: build.incarnon ? [...build.incarnon] : state.incarnon,
        // An arcane the search picked (modular parts) comes along.
        arcanes: build.arcanes?.length ? build.arcanes.map(({ name, rank }) => ({ name, rank })) : state.arcanes,
        // The attack a best-fire-mode search chose ('' = arsenal); another weapon's mode is dropped.
        mode: result.mode === undefined ? keptMode : (result.mode ?? ''),
        // A riven the riven search chose comes along at the values it was scored with.
        riven: build.rivenPick ? { stats: [...build.rivenPick.stats], malus: build.rivenPick.malus, values: { ...build.rivenPick.values }, rank: 8 } : state.riven,
      };
      renderModularBuilder();
      await loadModsForWeapon();
      syncInputs();
      renderSlots();
      showTab('build');
      recalc();
    };
  }
}

/** ---------- abilities ---------- */

async function runAbility() {
  const name = $('ability-select').value;
  if (!name) return;
  state.lastAbility = name;
  saveToUrl();
  const params = new URLSearchParams({
    name,
    strength: $('ability-strength').value,
    enemy: $('ability-enemy').value.trim() || 'Bombard',
    level: $('ability-level').value || '150',
    ...($('ability-sp').checked ? { steelPath: '1' } : {}),
  });
  try {
    renderAbility(await getJson(`/api/ability?${params}`));
  } catch (error) {
    $('ability-out').innerHTML = `<p class="error">${escapeHtml(error.message ?? error)}</p>`;
  }
}

function renderAbility(result) {
  $('ability-out').innerHTML = `
    <div class="build-head">
      <div>
        <h3>${result.frame} — ${result.ability}${result.damageType ? ` <span class="chip">${result.damageType}</span>` : ''}</h3>
        <span class="meta">
          <span class="chip">${fmt(result.baseDamage, 0)}${result.perSecond ? '/s' : ''} at 100%</span>
          <span class="chip">${fmt(result.scaledDamage, 0)}${result.perSecond ? '/s' : ''} at ${fmt(result.strength, 0)}%</span>
          ${result.durationSeconds ? `<span class="chip">${result.durationSeconds}s</span>` : ''}
          ${result.radius ? `<span class="chip">${fmt(result.radius, 1)} m</span>` : ''}
          ${result.armorStrip
            ? `<span class="chip">strip ${result.armorStrip.fraction !== null ? `${(result.armorStrip.fraction * 100).toFixed(0)}%` : `${fmt(result.armorStrip.points, 0)} pts`}</span>`
            : ''}
        </span>
      </div>
    </div>
    ${result.ticks ? `<p class="hint">plus ${fmt(result.ticks.perSecond, 0)}/s ${result.ticks.damageType ?? ''} for ${result.ticks.seconds}s</p>` : ''}
    <div class="kpi-row">
      <div class="kpi"><span>full cast</span><b>${fmt(result.totalDamage, 0)}</b></div>
      ${result.target ? `<div class="kpi"><span>on ${result.target.enemy} lv${result.target.level}</span><b>${fmt(result.target.perCast, 0)}</b></div>` : ''}
      ${result.target ? `<div class="kpi"><span>health modifier</span><b>×${fmt(result.target.healthMultiplier, 2)}</b></div>` : ''}
      ${result.target ? `<div class="kpi"><span>armour removes</span><b>${pct(result.target.armorReduction)}</b></div>` : ''}
      ${result.target?.castsToKill !== null && result.target ? `<div class="kpi accent"><span>casts to kill</span><b>${fmt(result.target.castsToKill, 0)}</b></div>` : ''}
    </div>
    ${(result.notes ?? []).map((note) => `<p class="hint">· ${escapeHtml(note)}</p>`).join('')}`;
}

/** ---------- library ---------- */

function renderSaved() {
  const builds = loadLibrary();
  $('saved-count').textContent = builds.length;
  $('saved-list').innerHTML = builds.length
    ? builds
        .map(
          (entry, index) => `<div class="saved-item">
            <div>
              <b>${entry.name}</b>
              <small>${entry.state.weapon} · ${entry.state.mods.filter((mod) => mod.name).length} mods · ${entry.state.enemy}</small>
            </div>
            <div class="saved-actions">
              <button data-load="${index}" class="ghost">load</button>
              <button data-compare="${index}" class="ghost">compare</button>
              <button data-delete="${index}" class="ghost danger">delete</button>
            </div>
          </div>`,
        )
        .join('')
    : '<p class="hint">No saved builds yet. Build something and press “save build”.</p>';

  for (const button of $('saved-list').querySelectorAll('[data-load]')) {
    button.onclick = () => {
      const entry = loadLibrary()[Number(button.dataset.load)];
      if (!entry) return;
      state = { ...emptyState(), ...entry.state };
      dedupeMods();
      syncInputs();
      showTab('build');
      recalc();
    };
  }
  for (const button of $('saved-list').querySelectorAll('[data-compare]')) {
    button.onclick = () => {
      const entry = loadLibrary()[Number(button.dataset.compare)];
      if (!entry) return;
      setCompareB(entry.name, entry.state);
      showTab('compare');
      runCompare();
    };
  }
  for (const button of $('saved-list').querySelectorAll('[data-delete]')) {
    button.onclick = () => {
      const builds = loadLibrary();
      builds.splice(Number(button.dataset.delete), 1);
      saveLibrary(builds);
      renderSaved();
    };
  }
}

/**
 * Hover help for every control. A field shared with the brute-force tab gets the same text on its
 * `find-` copy; the label carries it too, so hovering the words works.
 */
const TIPS = {
  'weapon-input': 'The weapon to build. Type to search all weapons.',
  'mode-select': 'Fire mode: the arsenal profile, an alt-fire, a charged shot or the Incarnon form.',
  'enemy-input': 'The target. Its faction decides health type, armour, shields and the weak-point multiplier.',
  'level-input': 'Enemy level. With Steel Path and "node level" on, 100 is added to this.',
  'sp-toggle': 'Steel Path: enemy health and shields x2.5. Armour is not multiplied.',
  'sp-offset': 'On: the level you set is the star-chart node level and the enemy is 100 higher. Off: the level you set is the enemy\'s actual level.',
  'hit-head': 'On: every shot is a headshot (3x weak point, 1.5x for Murmur/Techrot, 1x for shots without a headshot bonus such as Arca Plasmor; head crits double the crit multiplier, weak-point mods and arcanes work). Off: bodyshots.',
  'simulate': 'Simulate the fight shot by shot: Viral, Corrosive, Heat, Magnetic, Cold and the damage-over-time statuses build up from zero and expire. Off: statuses are counted at their long-run average.',
  'edit-conditions': 'Open the Conditions & stacks panel, which "custom" reads.',
  'catalyst': 'Orokin Catalyst: 60 mod capacity instead of 30.',
  'arcane-input': 'Weapon arcane. Arch-guns hold a Primary and a Secondary one.',
  'arcane2-input': 'Arch-guns only: the Secondary arcane (needs an Archgun Arcane Adapter).',
  'arcane3-input': 'Amps only: an Operator arcane (Magus Melt...).',
  'arcane4-input': 'Amps only: the Operator\'s second arcane.',
  'mod-filter': 'Search the mods that fit this weapon.',
  'filter-polarity': 'Show only mods of this polarity.',
  'filter-type': 'Show only mods of this class (Rifle, Primary...).',
  'filter-rarity': 'Show only mods of this rarity.',
  'filter-sort': 'Sort the library by name, or by how much each mod adds to this build.',
  'find-run': 'Run the search with the settings above.',
  'setting-gpu': 'Run the brute force on this device\'s GPU through WebGPU. Off: the server\'s CPU threads do it.',
  'setting-gpu-reloads': 'On-reload buffs (Spring-Loaded Chamber, Deadly Efficiency, Arcane Awakening...) only start after the first reload. Off: the GPU\'s quick model counts them from the first shot and can rank those builds too high; the exact scoring of the shortlist times them either way.',
  'ability-run': 'Price one cast of the ability against the target.',
  'compare-run': 'Compare build A (the Build tab) with B.',
  'copy-mods': 'Copy the mod names (with :R ranks) to paste into the B: mods field on the Compare tab.',
  'set-as-b': 'Use this build as slot B on the Compare tab.',
  'compare-swap': 'Make B the current build and the current build B.',
  'compare-clear': 'Forget B: it is the current build again, plus the fields below.',
  'compare-link': 'Paste a share link (the Build tab\'s "copy link") to use that build as B.',
  'residual-element': 'The Residual Arcane zone you stand in: Theorem Demulcent adds up to +180% of its element, combined with your elemental mods like one more element mod.',
  'resupply-element': 'The element Cyte-09 picked for Resupply: its extra hit deals this element and always applies its status. Counts with the Resupply buff on.',
  'surge-shot': 'Secondary Surge: Energy built up for the next shot after a cast (+0.5% damage per point, up to x8 at 1,400). Empty: off; the arcane only buffs that one shot, so "all" stacks never assume it.',
  'sliding': 'Sliding or aim gliding: turns on "while sliding" effects (Akimbo Slip Shot, Felarx and Laetum Incarnon Ammo Efficiency). Like aiming, "all" stacks never assume it.',
  'airborne': 'Airborne: turns on "while airborne" effects (Zazvat-Kar\'s Ammo Efficiency). Like aiming, "all" stacks never assume it.',
  'sprinting': 'Reloading while sprinting: Acceltra and Akarius reload faster (twice as much with Gauss). Like aiming, "all" stacks never assume it.',
  'throwing': 'Throwing: a glaive fires its throw (the charged throw on a heavy attack), and "Throw Damage" mods (Power Throw) count. Like aiming, "all" stacks never assume it.',
  'mercy-open': 'The target is open to a Mercy Kill (low health, a faction that can be Mercy-killed): turns on Exploitation, Death Sender and Final Mercy (+300% weak point damage). It counts for the whole fight, although a target only opens near death, so the kill time comes out faster than in game. Like aiming, "all" stacks never assume it.',
  'aiming': 'Aiming / scoped: turns on "when aiming" effects (Bladed Rounds, Argon Scope, Primary Compression).',
  'onkill': 'On-kill stacks you keep up (Merciless, Galvanized mods). Each effect stops at its own cap: Merciless 12, Galvanized Chamber 5; effects that do not stack count once.',
  'status-types': 'Status types OTHER sources keep on the target (an ally\'s Toxin, an ability\'s Cold). Each build adds the types it procs itself. Feeds Galvanized Aptitude, Galvanized Savvy and Condition Overload.',
  'viral': 'Viral STACKS (0-10) other sources keep on the target: 1 stack +100% damage to health, each more +25%, 10 = +325%. With the simulation on, your own Viral procs are added on top; this is the minimum.',
  'corrosive': 'Corrosive STACKS (0-10, more with Emerald shards) other sources keep on the target: 1 stack -26% armour, each more -6%, 10 = -80%. With the simulation on, this is the minimum.',
  'zoom-select': 'Sniper zoom level and the bonus it gives while scoped.',
  'sniper-combo': 'Sniper Shot Combo: hits in a row while scoped. 1.5x at the weapon\'s minimum combo, +0.5x every 3x more hits.',
  'cp-input': 'Corrosive Projection auras in the squad: -18% armour each, adding with other % strips.',
  'strip-input': 'Armour removed by other sources, in percent; adds with Corrosive Projection.',
  'shattering-input': 'Shattering Impact hits landed: each removes armour points from the base armour.',
  'strip-from': 'Take the armour strip of a Warframe ability, at the Ability Strength set below.',
  'frame-input': 'Your Warframe: checks that it can use the chosen buffs (Helminth).',
  'strength-input': 'Ability Strength in percent: scales Roar, Eclipse and the other buffs.',
  'exalted-strength': 'Ability Strength in percent: scales the exalted weapon\'s damage (same value as under Frame & buffs).',
  'chromatic-element': 'Excalibur\'s emissive colour: Chromatic Blade turns Exalted Blade\'s physical damage into this element.',
  'framemods-input': 'Warframe mods that change Ability Strength (Intensify, Blind Rage); overrides the slider.',
  'framearcane-input': 'Warframe arcanes: Arcane Avenger crit, Molt Augmented strength...',
  'covenant-damage': 'Harrow\'s Covenant: damage prevented during it, which sets its crit bonus.',
  'shard-slots': 'Archon Shards on your Warframe: up to five, one bonus each; Tauforged gives 1.5x.',
  'riven-input': 'Your riven, as on the card: crit-chance=142.3,multishot=110.2,-zoom=40.1 (minus = the malus; faction stats as the multiplier, faction-grineer=1.24). A stat without a value is estimated from disposition.',
  'riven-drain': 'The riven\'s drain shown on the card: counts against capacity in its slot. Empty: 16, a max-rank riven\'s usual drain.',
  'riven-polarity': 'The riven\'s polarity: half drain in a matching slot, +25% in a mismatched one.',
  'riven-roll': 'For stats without a value: the random roll, 0.9 (worst) to 1.1 (best).',
  'riven-rank': 'For stats without a value: the riven\'s rank, 8 = full value.',
  'incarnon-picker': 'Pick one evolution per tier (click again to drop it); they work untransformed too. The form switch transforms the weapon. The Find tab uses these as they are.',
  'combo-input': 'Melee combo counter hits.',
  'heavy': 'Count a heavy attack: the weapon\'s heavy attack damage after its wind-up, times the combo multiplier it spends.',
  'aoe-input': 'Distance from the blast centre, for explosion falloff.',
  'element-select': 'Kuva/Tenet/Coda bonus element, switchable in game with an Elemental Vice. Not picked: 60% Heat.',
  'element-input': 'Bonus element share of base damage: 25-60% in game.',
  'save-build': 'Save this build in the browser (Saved tab).',
  share: 'Copy a link that opens exactly this build.',
  'find-weapon': 'Weapon to search; empty uses the Build tab\'s.',
  'find-objective': 'Fastest kill of this target, highest damage per second against it, most kills per minute when they come one after another (reloads between kills count), the fastest clear of a group of 5, or the Mission sim: the most kills in a 100 m room of enemies around you over 60 s, as in a mission. The Mission sim runs on the CPU, never the GPU.',
  'find-mission-count': 'Mission sim: how many enemies stand in the 100 m room (1 to 500). Default 50.',
  'find-mission-respawn': 'Mission sim: seconds until a killed enemy comes back (0 = at once). Default 3.',
  'find-mission-norespawn': 'Mission sim: no enemy comes back. Builds are then ranked by how fast they empty the room.',
  'find-mission-move': 'Mission sim: whether you walk the room. Auto: melee and weapons that reach 30 m or less move (at the warframe\'s sprint speed, with Slash Dash or Wrathful Advance), guns that reach farther stand. Move walks whenever getting closer helps; Stand never moves.',
  'find-mission-seed': 'Mission sim: the seed of the enemy positions. The same seed gives the same room on every machine. Default 1.',
  'find-mission-pack': 'Mission sim: enemies stand in packs of this many. 1 spreads them evenly over the room. Default 6 (an assumption: no developer source gives a number).',
  'find-mission-pack-radius': 'Mission sim: metres from a pack\'s centre its enemies stand within. Default 6, about 2 m between neighbours.',
  'find-kills': 'Kills in the run the time to kill is averaged over. The Mission sim raises anything below 10 to 10: its fights are priced over at least 10 kills in a row.',
  'find-enemy': 'Target to optimise against.',
  'find-all-rounder': 'One build for several enemies: each enemy\'s time to kill is compared with the best build on that enemy, and the build with the best average wins. Each enemy gets its own search first, so it takes longer.',
  'find-enemies': 'The enemies of the all-rounder, all at the level below. Filled with one common heavy per faction.',
  'find-faction-mods': 'Also search faction mods (Bane, Cleanse, Expel). Off: they are never picked, only kept when you fix them.',
  'find-level': 'Enemy level (node level when Steel Path adds 100).',
  'find-capacity': 'Mod capacity: 60 with an Orokin Catalyst.',
  'find-forma': 'Most Forma you will spend; empty = as many as needed.',
  'find-must': 'Mods every build keeps (brute force: fixed). Add :R3 for a lower rank.',
  'find-exclude': 'Mods you do not own; they are never used.',
  'find-max-evals': 'How many combinations the brute force may try. Bigger = more candidate mods, slower. It sizes the shortlist; builds that beat every seed may add mods past it.',
  'find-status': 'Only builds that deal these damage types, e.g. Blast for its procs or Viral for the damage bonus. Combined elements come from their mods\' order.',
  'find-all': 'On: the brute force tries every combination of every candidate mod, with no shortlist. Can take a very long time. Off: it picks the best candidate mods, as many as Max combinations allows.',
  'find-riven-search': 'Choose the riven with the mods. The plain brute force runs first and its builds stay in the race, so the result is never worse. Then every riven the weapon can roll (two or three positive stats, with or without a negative, perfect rolls) is scored in its winner, and up to 16 of the best each get a brute force with that riven fixed; when that finds a better build, the rivens are scored once more in it. Runs on the CPU and takes many times longer than the plain brute force.',
  'find-incarnon': 'Let the quick search also pick Incarnon evolutions.',
  'find-arcane-auto': 'Also choose the arcanes: every empty arcane slot is filled (arch-guns get a primary and a secondary arcane), arcanes typed above stay. The best 3 arcane sets each get a full brute force, so it takes about 3x as long. With All-rounder, each enemy\'s own search chooses its arcanes, then the arcane sets that won on most enemies get one all-rounder search each.',
  'find-arcane': 'Weapon arcane, used as given (arch-guns: the Primary one).',
  'find-arcane2': 'Arch-guns only: the Secondary arcane.',
  'find-arcane3': 'Amps only: an Operator arcane.',
  'find-arcane4': 'Amps only: the Operator\'s second arcane.',
  'find-strength': 'Ability Strength for the buffs below.',
  'ability-select': 'Warframe ability to price.',
  'ability-strength': 'Ability Strength in percent.',
  'ability-enemy': 'Target for the ability.',
  'ability-level': 'The enemy\'s actual level.',
  'ability-sp': 'Steel Path: enemy health and shields x2.5.',
  'b-weapon': 'Build B: another weapon, or empty for the same.',
  'b-mods': 'Build B: its mods in slot order.',
  'b-element': 'Build B: Kuva/Tenet element bonus.',
  'b-arcane': 'Build B: its arcane.',
};
const SHARED_TIPS = { 'find-sp': 'sp-toggle', 'find-sp-offset': 'sp-offset', 'find-hit-head': 'hit-head', 'find-simulate': 'simulate' };

function applyTips() {
  const tip = (id, text) => {
    const element = $(id);
    if (!element || !text) return;
    element.title = text;
    element.closest('label')?.setAttribute('title', text);
  };
  for (const [id, text] of Object.entries(TIPS)) {
    tip(id, text);
    tip(`find-${id}`, text);
  }
  for (const [id, source] of Object.entries(SHARED_TIPS)) tip(id, TIPS[source]);
  // Touch screens have no hover: tapping or focusing a control shows its help in a bubble.
  if (matchMedia('(hover: none)').matches) {
    const bubble = document.createElement('div');
    bubble.className = 'tip-bubble';
    bubble.hidden = true;
    document.body.append(bubble);
    let timer;
    // A click that switched tabs (a jump button) must not show its control's title on the tab it landed on.
    const activeTab = () => document.querySelector('.tab.active')?.dataset.tab;
    let tabAtClick;
    document.addEventListener('click', () => { tabAtClick = activeTab(); }, true);
    const show = (event) => {
      const owner = event.target.closest?.('[title]');
      if (!owner || (event.type === 'click' && activeTab() !== tabAtClick)) { bubble.hidden = true; return; }
      const box = owner.getBoundingClientRect();
      bubble.textContent = owner.title;
      bubble.hidden = false;
      bubble.style.top = `${Math.min(window.innerHeight - 16, box.bottom + 6) + window.scrollY}px`;
      clearTimeout(timer);
      timer = setTimeout(() => { bubble.hidden = true; }, 5000);
    };
    document.addEventListener('click', show);
    document.addEventListener('focusin', show);
  }
  const modes = 'none: every conditional effect off. custom: the values in Conditions (aiming, on-kill...). all: every conditional effect at its cap; weak-point ones need headshots, aiming ones need aiming ticked.';
  for (const group of document.querySelectorAll('.segmented[aria-label^="Stack mode"]')) group.title = modes;
  const method = 'Quick search: greedy, fast, usually right. Brute force: every combination of the candidate mods, on every core.';
  document.querySelector('.segmented[aria-label="Search method"]')?.setAttribute('title', method);
}

/** Build-tab fields and their copies on the brute-force tab. */
const MIRRORED_FIELDS = [
  ['aiming', 'find-aiming'], ['sliding', 'find-sliding'], ['airborne', 'find-airborne'], ['sprinting', 'find-sprinting'], ['throwing', 'find-throwing'], ['mercy-open', 'find-mercy-open'], ['onkill', 'find-onkill'], ['status-types', 'find-status-types'],
  ['viral', 'find-viral'], ['corrosive', 'find-corrosive'], ['cp-input', 'find-cp-input'],
  ['strip-input', 'find-strip-input'], ['shattering-input', 'find-shattering-input'], ['strip-from', 'find-strip-from'],
  ['riven-input', 'find-riven-input'], ['riven-drain', 'find-riven-drain'], ['riven-polarity', 'find-riven-polarity'],
];

/** ---------- inputs ---------- */

/** Exalted weapons: their frame, the strength slider and the frame's augments that change them. */
function renderExalted() {
  const info = weaponData.get(state.weapon)?.exalted;
  $('exalted-box').hidden = !info;
  $('mod-arcane').hidden = Boolean(info && !info.arcanes); // only Regulators and Corecracker take arcanes
  if (!info) return;
  const fromMods = (state.frameMods ?? []).some((mod) => strengthModNames.has(mod.name.toLowerCase()));
  $('exalted-info').textContent = `${info.frame}'s ${info.ability}: damage scales with Ability Strength`
    + (fromMods ? ' (taken from the Warframe mods under Frame & buffs, the slider is ignored).' : '.');
  const picked = new Map((state.augments ?? []).map((augment) => [augment.name, augment.rank ?? 3]));
  // An augment typed into the Warframe mods field counts too (the engine reads both lists).
  const inFrameMods = new Set((state.frameMods ?? []).map((mod) => mod.name.toLowerCase()));
  $('exalted-augments').innerHTML = info.augments.length
    ? info.augments.map((augment) => {
        const typed = inFrameMods.has(augment.name.toLowerCase());
        return `<label data-augment="${escapeHtml(augment.name)}" title="${escapeHtml(typed ? 'Set in the Warframe mods field under Frame & buffs' : augment.text)}">
        <input type="checkbox" ${picked.has(augment.name) || typed ? 'checked' : ''} ${typed ? 'disabled' : ''} /> ${escapeHtml(augment.name)}${typed ? ' <small>(Warframe mods)</small>' : ''}
        <select aria-label="${escapeHtml(augment.name)} rank" ${typed ? 'hidden' : ''}>${[0, 1, 2, 3].map((rank) => `<option value="${rank}" ${(picked.get(augment.name) ?? 3) === rank ? 'selected' : ''}>R${rank}</option>`).join('')}</select>
      </label>`;
      }).join('')
    : '<span class="hint">No augment changes this weapon\'s damage.</span>';
  $('chromatic-field').hidden = !picked.has('Chromatic Blade') && !inFrameMods.has('chromatic blade');
  $('chromatic-element').value = state.chromaticElement ?? 'heat';
}

function syncInputs() {
  $('weapon-input').value = state.weapon;
  $('enemy-input').value = state.enemy;
  $('level-input').value = String(state.level);
  $('level-value').textContent = String(state.level);
  // Links from before the hit switch carried `headshot: true`.
  if (state.headshot) { state.hit = 'head'; delete state.headshot; }
  $('hit-head').checked = $('find-hit-head').checked = state.hit === 'head';
  for (const radio of document.querySelectorAll('input[name="stack-mode"], input[name="find-stack-mode"]')) {
    radio.checked = radio.value === (state.stackMode ?? 'custom');
  }
  document.querySelector('.fight-box').classList.toggle('custom', (state.stackMode ?? 'custom') === 'custom');
  $('simulate').checked = $('find-simulate').checked = state.simulate !== false;
  $('onkill').value = String(state.conditions.onKill ?? 0);
  // Older links pinned a total (conditions.statusTypes); it stays until this field is edited.
  $('status-types').value = String(state.extraStatusTypes ?? 0);
  $('aiming').checked = Boolean(state.conditions.aiming);
  $('sliding').checked = Boolean(state.conditions.sliding);
  $('airborne').checked = Boolean(state.conditions.airborne);
  $('sprinting').checked = Boolean(state.conditions.sprinting);
  $('throwing').checked = Boolean(state.conditions.throwing);
  $('mercy-open').checked = Boolean(state.conditions.mercyOpen);
  $('viral').value = String(state.debuffs?.viralStacks ?? 0);
  $('corrosive').value = String(state.debuffs?.corrosiveStacks ?? 0);
  $('covenant-damage').value = state.conditions.covenantDamage ? String(state.conditions.covenantDamage) : '';
  $('surge-shot').value = state.conditions.surgeShot ? String(state.conditions.surgeShot) : '';
  $('residual-element').value = state.residualElement ?? 'toxin';
  $('resupply-element').value = state.resupplyElement ?? 'heat';
  renderArcaneFields();
  $('strength-input').value = $('find-strength').value = $('exalted-strength').value = String(state.abilityStrength ?? 100);
  $('find-strength-value').textContent = $('strength-value').textContent = $('exalted-strength-value').textContent = `${state.abilityStrength ?? 100}%`;
  renderExalted();
  $('framemods-input').value = (state.frameMods ?? []).map((mod) => mod.name).join(', ');
  $('framearcane-input').value = (state.warframeArcanes ?? []).map((mod) => mod.name).join(', ');
  $('frame-input').value = state.frame ?? '';
  $('riven-input').value = rivenText(state.riven);
  $('riven-drain').value = state.rivenDrain ?? '';
  $('riven-polarity').value = state.rivenPolarity ?? '';
  $('riven-roll').value = String(state.rivenRoll ?? 1);
  $('roll-value').textContent = Number(state.rivenRoll ?? 1).toFixed(2);
  $('riven-rank').value = String(state.rivenRank ?? 8);
  $('rinkrank-value').textContent = String(state.rivenRank ?? 8);
  void renderIncarnonPicker();
  $('combo-input').value = String(state.comboHits ?? 0);
  $('combo-value').textContent = String(state.comboHits ?? 0);
  $('heavy').checked = Boolean(state.heavyAttack);
  $('aoe-input').value = String(state.aoeDistance ?? 0);
  $('aoe-value').textContent = state.aoeDistance ? `${state.aoeDistance} m` : 'centre';
  $('catalyst').checked = Boolean(state.catalyst);
  $('cp-input').value = String(state.corrosiveProjections ?? 0);
  $('strip-input').value = String(state.armorStripPercent ?? 0);
  $('shattering-input').value = String(state.shatteringImpactHits ?? 0);
  $('strip-from').value = state.stripFrom ?? '';
  $('find-weapon').value = '';
  $('find-enemy').value = state.enemy ?? 'Bombard';
  $('find-level').value = String(state.level ?? 150);
  $('sp-toggle').checked = Boolean(state.steelPath);
  $('sp-offset').checked = state.steelPathNodeLevel !== false;
  $('find-sp').checked = Boolean(state.steelPath);
  $('find-sp-offset').checked = state.steelPathNodeLevel !== false;
  renderSteelPath();
  renderFindMethod();
  renderBuffList();
  renderShards();
  renderSniperFields();
  for (const [main, copy] of MIRRORED_FIELDS) {
    if ($(main).type === 'checkbox') $(copy).checked = $(main).checked;
    else $(copy).value = $(main).value;
  }
}

let eventsBound = false;

function bindEvents() {
  // main() can run again from the retry button; listeners must not stack up.
  if (eventsBound) return;
  eventsBound = true;
  for (const tab of document.querySelectorAll('.tab')) tab.onclick = () => showTab(tab.dataset.tab);
  initDropsTab();
  bindScreenshotImport();
  void initSettings();
  initTheme();
  for (const tab of document.querySelectorAll('.tab-panel')) for (const type of ['input', 'change']) tab.addEventListener(type, renderStageSums);
  for (const chip of document.querySelectorAll('[data-go]')) chip.onclick = () => showTab(chip.dataset.go);
  $('riven-run').addEventListener('click', () => void runRivenPicker());
  // Picking a datalist entry fires only `input` in Firefox and mobile browsers; blurring commits it as `change`.
  document.addEventListener('input', (event) => {
    if (event.target.list && (!(event instanceof InputEvent) || event.inputType === 'insertReplacementText')) event.target.blur();
  });

  $('weapon-input').addEventListener('input', (event) => { syncWeaponTitle(event.target.value); });
  $('weapon-input').addEventListener('change', async (event) => {
    const name = event.target.value;
    if (name === state.weapon) return;
    await ensureWeaponMeta(name);
    state.weapon = name;
    // The old weapon's fire mode means nothing here (a saved URL sets weapon and mode without this handler).
    state.mode = '';
    renderModularBuilder();
    renderExalted();
    state.mods = [];
    state.elementBonus = null; // the new weapon's own default (60% Heat on Kuva/Tenet/Coda)
    allMods = [];
    await loadModsForWeapon();
    renderSlots();
    await renderIncarnonPicker({ weaponChanged: true });
    renderFindForm();
    recalc();
  });

  $('modular-kind').addEventListener('change', (event) => renderModularBuilder(event.target.value));
  for (const select of document.querySelectorAll('.modular-row .modular-part')) select.addEventListener('change', () => void pickModularPart());
  $('parts-kind').addEventListener('change', renderPartsOwned);
  $('mod-filter').addEventListener('input', () => renderModList());
  // A new weapon needs its form chosen again.
  $('find-weapon').addEventListener('change', () => {
    for (const radio of document.querySelectorAll('input[name="find-form"]')) radio.checked = false;
    renderFindForm();
  });
  $('filter-polarity').addEventListener('change', () => renderLibrary());
  $('filter-sort').addEventListener('change', () => renderLibrary());
  $('filter-type').addEventListener('change', () => renderLibrary());
  $('filter-rarity').addEventListener('change', () => renderLibrary());
  $('catalyst').addEventListener('change', (event) => {
    state.catalyst = event.target.checked;
    renderSlots();
  });
  $('mode-select').addEventListener('change', (event) => {
    state.mode = event.target.value;
    recalc();
  });
  $('enemy-input').addEventListener('change', (event) => {
    state.enemy = event.target.value;
    recalc();
  });
  $('level-input').addEventListener('input', (event) => {
    state.level = Number(event.target.value);
    $('level-value').textContent = state.level;
    renderSteelPath();
    recalc();
  });
  $('sp-toggle').addEventListener('change', (event) => {
    state.steelPath = event.target.checked;
    $('find-sp').checked = state.steelPath;
    renderSteelPath();
    renderFindMethod();
    recalc();
  });
  $('sp-offset').addEventListener('change', (event) => {
    state.steelPathNodeLevel = event.target.checked;
    $('find-sp-offset').checked = event.target.checked;
    renderSteelPath();
    recalc();
  });
  for (const radio of document.querySelectorAll('input[name="find-method"]')) radio.addEventListener('change', renderFindMethod);
  $('find-sp').addEventListener('change', renderFindMethod);
  $('find-objective').addEventListener('change', renderFindMethod);
  $('find-mission-norespawn').addEventListener('change', renderFindMethod);
  for (const id of ['hit-head', 'find-hit-head']) {
    $(id).addEventListener('change', (event) => {
      state.hit = event.target.checked ? 'head' : 'body';
      $('hit-head').checked = $('find-hit-head').checked = state.hit === 'head';
      recalc();
    });
  }
  for (const radio of document.querySelectorAll('input[name="stack-mode"], input[name="find-stack-mode"]')) {
    radio.addEventListener('change', () => {
      state.stackMode = radio.value;
      for (const other of document.querySelectorAll('input[name="stack-mode"], input[name="find-stack-mode"]')) other.checked = other.value === state.stackMode;
      document.querySelector('.fight-box').classList.toggle('custom', state.stackMode === 'custom');
      recalc();
    });
  }
  for (const id of ['simulate', 'find-simulate']) {
    $(id).addEventListener('change', (event) => {
      state.simulate = event.target.checked;
      $('simulate').checked = $('find-simulate').checked = state.simulate;
      recalc();
    });
  }
  const conditionInput = (id, key, numeric) => {
    $(id).addEventListener('change', (event) => {
      const value = numeric ? Number(event.target.value) : event.target.checked;
      if (value) state.conditions[key] = value;
      else delete state.conditions[key];
      recalc();
    });
  };
  conditionInput('onkill', 'onKill', true);
  $('status-types').addEventListener('change', (event) => {
    state.extraStatusTypes = Math.max(0, Number(event.target.value) || 0);
    delete state.conditions.statusTypes;
    recalc();
  });
  conditionInput('aiming', 'aiming', false);
  conditionInput('sliding', 'sliding', false);
  conditionInput('airborne', 'airborne', false);
  conditionInput('sprinting', 'sprinting', false);
  conditionInput('throwing', 'throwing', false);
  conditionInput('mercy-open', 'mercyOpen', false);
  conditionInput('covenant-damage', 'covenantDamage', true);
  conditionInput('surge-shot', 'surgeShot', true);
  $('residual-element').addEventListener('change', (event) => {
    state.residualElement = event.target.value;
    recalc();
  });
  $('resupply-element').addEventListener('change', (event) => {
    state.resupplyElement = event.target.value;
    recalc();
  });

  const debuffInput = (id, key) => {
    $(id).addEventListener('change', (event) => {
      state.debuffs = { ...(state.debuffs ?? {}), [key]: Number(event.target.value) };
      recalc();
    });
  };
  debuffInput('viral', 'viralStacks');
  debuffInput('corrosive', 'corrosiveStacks');

  for (const id of ['strength-input', 'find-strength', 'exalted-strength']) {
    $(id).addEventListener('input', (event) => {
      state.abilityStrength = Number(event.target.value);
      $('strength-input').value = $('find-strength').value = $('exalted-strength').value = String(state.abilityStrength);
      $('strength-value').textContent = $('find-strength-value').textContent = $('exalted-strength-value').textContent = `${state.abilityStrength}%`;
      recalc();
    });
  }
  $('exalted-augments').addEventListener('change', () => {
    state.augments = [...document.querySelectorAll('#exalted-augments [data-augment]')]
      .filter((row) => row.querySelector('input').checked && !row.querySelector('input').disabled)
      .map((row) => ({ name: row.dataset.augment, rank: Number(row.querySelector('select').value) }));
    renderExalted();
    recalc();
  });
  $('chromatic-element').addEventListener('change', (event) => {
    state.chromaticElement = event.target.value;
    recalc();
  });
  $('framemods-input').addEventListener('change', (event) => {
    state.frameMods = parseNameList(event.target.value);
    renderExalted();
    recalc();
  });
  $('framearcane-input').addEventListener('change', (event) => {
    state.warframeArcanes = parseNameList(event.target.value);
    recalc();
  });
  $('frame-input').addEventListener('change', (event) => {
    state.frame = event.target.value.trim();
    recalc();
  });
  for (const id of BUILD_ARCANE_IDS) {
    const drops = $(id).nextElementSibling;
    $(id).addEventListener('input', () => syncDropsButton(drops, $(id).value));
    drops.addEventListener('click', () => openModDrops($(id).value.trim(), false, { showTab, openItemDrops }));
    $(id).addEventListener('change', () => setArcanes(BUILD_ARCANE_IDS.map((field) => $(field).value), state.weapon));
  }
  for (const id of FIND_ARCANE_IDS) {
    $(id).addEventListener('change', () => setArcanes(FIND_ARCANE_IDS.map((field) => $(field).value), $('find-weapon').value.trim() || state.weapon));
  }
  $('find-weapon').addEventListener('change', refreshFindArcanes);
  $('zoom-select').addEventListener('change', (event) => {
    state.zoom = Number(event.target.value);
    recalc();
  });
  $('sniper-combo').addEventListener('change', (event) => {
    state.sniperCombo = Math.max(0, Number(event.target.value) || 0);
    renderSniperFields();
    recalc();
  });
  for (const id of ['riven-input', 'find-riven-input']) autocomplete($(id), (text) => rivenSuggestions(text, rivenStatCatalog));
  $('find-all-rounder').addEventListener('change', async (event) => {
    const on = event.target.checked;
    $('find-enemies-box').hidden = !on;
    $('find-enemy').disabled = on;
    if (on && !$('find-enemies').value.trim()) {
      const { enemies } = await getJson('/api/bruteforce/all-rounder');
      $('find-enemies').value = enemies.join(', ');
    }
  });
  autocomplete($('find-enemies'), (text) => nameSuggestions(text, enemyNames));
  for (const id of ['find-must', 'find-exclude']) {
    autocomplete($(id), async (text) => nameSuggestions(text, await modNamesFor($('find-weapon').value.trim() || state.weapon)));
  }
  autocomplete($('b-mods'), async (text) => nameSuggestions(text, await modNamesFor($('b-weapon').value.trim() || state.weapon)));
  autocomplete($('framemods-input'), (text) => nameSuggestions(text, frameModNames));
  $('riven-input').addEventListener('change', (event) => {
    state.riven = parseRivenInput(event.target.value);
    rivenLines = [];
    renderSlots();
    recalc();
  });
  $('riven-out').addEventListener('click', (event) => {
    const button = event.target.closest('.riven-apply');
    if (!button || applyRiven(shownPicks[Number(button.dataset.pick)])) return;
    button.disabled = true;
    button.textContent = 'Build changed'; // a title alone never shows on a phone
    button.title = 'The build changed: that mod is no longer in it. Run the search again.';
  });
  $('riven-drain').addEventListener('change', (event) => {
    state.rivenDrain = event.target.value === '' ? null : Math.max(0, Number(event.target.value));
    renderSlots();
    recalc();
  });
  $('riven-polarity').addEventListener('change', (event) => {
    state.rivenPolarity = event.target.value || null;
    renderSlots();
    recalc();
  });
  // "custom" reads the Conditions & stacks panel: the link opens it and scrolls there.
  $('edit-conditions').addEventListener('click', () => {
    const panel = $('aiming').closest('details');
    panel.open = true;
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // The brute-force tab repeats the riven and the custom conditions. Each copy feeds its Build tab
  // twin, whose handler owns the logic, so both tabs always show one state.
  const copyField = (from, to) => {
    if (from.type === 'checkbox') to.checked = from.checked;
    else to.value = from.value;
  };
  for (const [main, copy] of MIRRORED_FIELDS) {
    $(copy).addEventListener('change', () => {
      copyField($(copy), $(main));
      $(main).dispatchEvent(new Event('change'));
    });
    $(main).addEventListener('change', () => copyField($(main), $(copy)));
  }
  $('riven-roll').addEventListener('input', (event) => {
    state.rivenRoll = Number(event.target.value);
    $('roll-value').textContent = state.rivenRoll.toFixed(2);
    recalc();
  });
  $('riven-rank').addEventListener('input', (event) => {
    state.rivenRank = Number(event.target.value);
    $('rinkrank-value').textContent = String(state.rivenRank);
    recalc();
  });
  $('combo-input').addEventListener('input', (event) => {
    state.comboHits = Number(event.target.value);
    $('combo-value').textContent = String(state.comboHits);
    recalc();
  });
  $('heavy').addEventListener('change', (event) => {
    state.heavyAttack = event.target.checked;
    recalc();
  });
  $('aoe-input').addEventListener('input', (event) => {
    const value = Number(event.target.value);
    state.aoeDistance = value === 0 ? null : value;
    $('aoe-value').textContent = value === 0 ? 'centre' : `${value} m`;
    recalc();
  });
  const pickElement = () => {
    const type = $('element-select').value;
    state.elementBonus = type === 'none' ? { type: 'none', value: 0 } : { type, value: Number($('element-input').value) / 100 };
    recalc();
  };
  $('element-select').addEventListener('change', pickElement);
  $('element-input').addEventListener('input', pickElement);

  const stripInput = (id, key) => {
    $(id).addEventListener('change', (event) => {
      state[key] = Math.max(0, Number(event.target.value) || 0);
      recalc();
    });
  };
  stripInput('cp-input', 'corrosiveProjections');
  stripInput('strip-input', 'armorStripPercent');
  stripInput('shattering-input', 'shatteringImpactHits');
  $('strip-from').addEventListener('change', (event) => {
    state.stripFrom = event.target.value;
    recalc();
  });

  $('find-run').onclick = runFind;
  $('ability-run').onclick = runAbility;
  $('ability-strength').addEventListener('input', (event) => {
    $('ability-strength-value').textContent = `${event.target.value}%`;
  });

  $('compare-run').onclick = runCompare;
  $('copy-mods').onclick = async () => {
    const list = state.mods.filter((mod) => mod.name && mod.name !== RIVEN).map((mod) => (mod.rank !== undefined ? `${mod.name}:R${mod.rank}` : mod.name)).join(', ');
    try {
      await navigator.clipboard.writeText(list);
      $('copy-mods').textContent = 'copied';
      setTimeout(() => ($('copy-mods').textContent = 'copy mods'), 1200);
    } catch {
      prompt('Copy these mods', list);
    }
  };
  $('set-as-b').onclick = () => {
    setCompareB('current build', state);
    $('set-as-b').textContent = 'set';
    setTimeout(() => ($('set-as-b').textContent = 'set as B'), 1200);
  };
  $('compare-clear').onclick = () => {
    compareB = null;
    persistCompareB();
  };
  $('compare-swap').onclick = () => {
    if (!compareB) return;
    const previousA = JSON.parse(JSON.stringify(state));
    state = { ...compareB.state };
    setCompareB('previous A', previousA);
    dedupeMods();
    syncInputs();
    recalc();
    runCompare();
  };
  $('compare-link').onchange = () => {
    const pasted = decodeState($('compare-link').value);
    $('compare-link').value = '';
    if (!pasted) {
      $('compare-out').innerHTML = '<p class="error">That is not a wfcalc share link.</p>';
      return;
    }
    setCompareB('shared link', pasted);
    runCompare();
  };
  renderCompareB();

  $('save-build').onclick = () => {
    const name = prompt('Name this build', `${state.weapon} ${new Date().toLocaleDateString()}`);
    if (!name) return;
    const builds = loadLibrary();
    builds.unshift({ name, state: JSON.parse(JSON.stringify(state)), savedAt: Date.now() });
    saveLibrary(builds.slice(0, 50));
    renderSaved();
  };

  $('share').onclick = async () => {
    saveToUrl();
    try {
      await navigator.clipboard.writeText(location.href);
      $('share').textContent = 'copied';
      setTimeout(() => ($('share').textContent = 'copy link'), 1200);
    } catch {
      prompt('Copy this link', location.href);
    }
  };
}

/** ---------- boot ---------- */

async function loadStaticLists() {
  const [weapons, enemies, buffs, arcanes, warframes, abilities, shards, rivenStats, frameMods] = await Promise.all([
    getJson('/api/weapons'),
    getJson('/api/enemies'),
    getJson('/api/buffs'),
    getJson('/api/arcanes'),
    getJson('/api/warframes'),
    getJson('/api/abilities'),
    getJson('/api/shards'),
    getJson('/api/riven-stats'),
    getJson('/api/frame-mods'),
  ]);
  shardCatalog = shards;
  rivenStatCatalog = rivenStats;
  frameModNames = frameMods.map((mod) => mod.name);
  strengthModNames = new Set(frameMods.filter((mod) => mod.strength).map((mod) => mod.name.toLowerCase()));
  sniperCatalog = await getJson('/api/snipers').catch(() => ({}));
  modularCatalog = await getJson('/api/modular').catch(() => ({}));
  await ensureWeaponMeta(state.weapon);
  $('frame-list').innerHTML = warframes.map((frame) => `<option value="${frame.name}"></option>`).join('');
  weaponData.clear();
  for (const weapon of weapons) weaponData.set(weapon.name, weapon);
  // Type filter options come from the mods we ship; filled on first weapon load.
  // Exalted weapons carry their Warframe in the hint, so typing the frame's name finds them.
  $('weapon-list').innerHTML = weapons.map((weapon) => listOption(weapon.name, weapon.exalted ? `exalted · ${weapon.exalted.frame}` : weapon.type)).join('');
  enemyNames = enemies.map((enemy) => enemy.name);
  $('enemy-list').innerHTML = enemies.map((enemy) => listOption(enemy.name, `${enemy.healthClass ?? enemy.faction ?? ''} hp${enemy.health}`.trim())).join('');
  $('arcane-list').innerHTML = arcanes.map((arcane) => listOption(arcane.name, arcaneHint(arcane))).join('');
  for (const arcane of arcanes) arcaneSlot.set(arcane.name, arcane.slot);
  allBuffs = buffs;
  allAbilities = abilities;
  renderBuffList();
  renderAbilityLists();
}

/** The ability picker and the armour-strip picker, both fed by the same list. */
function renderAbilityLists() {
  const select = $('ability-select');
  if (select) {
    select.innerHTML = allAbilities
      .map((ability) => `<option value="${ability.ability}">${ability.frame} — ${ability.ability}${ability.damageType ? ` (${ability.damageType})` : ''}</option>`)
      .join('');
    select.value = state.lastAbility && allAbilities.some((a) => a.ability === state.lastAbility)
      ? state.lastAbility
      : allAbilities[0]?.ability ?? '';
  }
  const strip = $('strip-from');
  if (strip) {
    const stripping = allAbilities.filter((ability) => ability.armorStrip);
    strip.innerHTML = '<option value="">none</option>' + stripping
      .map((ability) => `<option value="${ability.ability}">${ability.frame} — ${ability.ability}</option>`)
      .join('');
    strip.value = state.stripFrom ?? '';
    $('find-strip-from').innerHTML = strip.innerHTML;
    $('find-strip-from').value = strip.value;
  }
}

async function loadModsForWeapon() {
  if (!state.weapon) return;
  const [mods, arcanes] = await Promise.all([
    getJson(`/api/mods?weapon=${encodeURIComponent(state.weapon)}`),
    getJson(`/api/arcanes?weapon=${encodeURIComponent(state.weapon)}`),
  ]);
  allMods = mods;
  const types = [...new Set(mods.flatMap((mod) => mod.classes ?? []))].sort();
  $('filter-type').innerHTML = '<option value="">All types</option>' + types.map((type) => `<option value="${type.toLowerCase()}">${type}</option>`).join('');
  renderModList('');
  $('arcane-list').innerHTML = arcanes.map((arcane) => listOption(arcane.name, arcaneHint(arcane))).join('');
  for (const arcane of arcanes) arcaneSlot.set(arcane.name, arcane.slot);
  weaponArcanes = arcanes.map((arcane) => arcane.name);
  renderSniperFields();
  // A non-arch-gun keeps only its first arcane.
  if (!secondArcaneLabel(state.weapon) && (state.arcanes?.length ?? 0) > 1) state.arcanes = state.arcanes.slice(0, 1);
  refreshFindArcanes();
}

/** ---------- build from a screenshot (#321) ---------- */

/** The 8 slots and the Exilus as read; a slot the screenshot shows empty is emptied. */
const readMods = (reading) => [...reading.slots, reading.exilus].map((card) => (card ? { name: card.name, rank: card.rank } : { name: '', rank: undefined }));

/** Puts a reading on the board and returns how to undo it. Unsure cards and the arcane are marked to check. */
function applyReading(reading) {
  const before = { mods: state.mods.map((mod) => ({ ...mod })), arcanes: (state.arcanes ?? []).map((arcane) => ({ ...arcane })) };
  // The stance slot of a melee weapon is not on the screenshot's grid: it stays.
  state.mods = [...readMods(reading), ...state.mods.slice(EXILUS_SLOT + 1)];
  importChecks.clear();
  [...reading.slots, reading.exilus].forEach((card, index) => {
    if (card && !card.sure) importChecks.set(index, { name: card.name, rank: card.rank, alternatives: card.alternatives });
  });
  arcaneCheck = null;
  if (reading.arcane) {
    state.arcanes = [{ name: reading.arcane.name }, ...(state.arcanes ?? []).slice(1)];
    if (!reading.arcane.sure) arcaneCheck = { name: reading.arcane.name, alternatives: reading.arcane.alternatives };
  }
  renderSlots();
  renderArcaneFields();
  recalc();
  return () => {
    state.mods = before.mods;
    state.arcanes = before.arcanes;
    importChecks.clear();
    arcaneCheck = null;
    renderSlots();
    renderArcaneFields();
    recalc();
  };
}

/** Reads a screenshot onto the Build tab's weapon. */
async function importScreenshot(file) {
  if (!state.weapon || !allMods.length) {
    showImportToast('Choose the weapon first: the screenshot is read against the mods it takes.');
    return;
  }
  showImportToast('Reading the screenshot…');
  try {
    const mods = allMods.map((mod) => ({ name: mod.name, maxRank: mod.maxRank, isExilus: Boolean(mod.isExilus) }));
    const reading = await readScreenshot(file, mods, weaponArcanes);
    if (!reading.found) {
      showImportToast('No mod cards found: take the screenshot on the weapon\'s Upgrades screen, with the mods in view.');
      return;
    }
    // Replacing mods already on the board is asked first; an empty board just fills.
    const replaces = state.mods.slice(0, EXILUS_SLOT + 1).some((mod) => mod.name) || (reading.arcane && state.arcanes?.[0]?.name);
    if (replaces && !(await askInToast('Replace the build on the board with the one on the screenshot?', 'Replace'))) return;
    const undo = applyReading(reading);
    const count = [...reading.slots, reading.exilus].filter(Boolean).length;
    const doubts = importChecks.size + (arcaneCheck ? 1 : 0);
    const parts = [`${count} mod${count === 1 ? '' : 's'}`, reading.arcane ? ' and the arcane' : '', doubts ? `, ${doubts} to check` : ''];
    showImportToast(`Build read from the screenshot: ${parts.join('')}.`, undo);
  } catch (error) {
    showImportToast(`Could not read the screenshot: ${error.message}`);
  }
}

/** A slot's mod picked from the alternatives of a doubtful reading; a mod already on another slot moves here. */
function pickChecked(index, name) {
  const check = importChecks.get(index);
  importChecks.delete(index);
  if (name !== state.mods[index].name) {
    const other = equippedIndex(name, index);
    if (other >= 0) state.mods[other] = { name: '', rank: undefined };
    const maxRank = modInfo(name)?.maxRank;
    state.mods[index] = { name, rank: maxRank === undefined ? undefined : Math.min(check?.rank ?? maxRank, maxRank) };
  }
  renderSlots();
  recalc();
}

function bindScreenshotImport() {
  initScreenshotImport({ panel: document.querySelector('.mods-panel'), buildTab: $('tab-build'), importFile: importScreenshot });
  $('arcane-check').addEventListener('click', () => {
    if (!arcaneCheck) return;
    openChoices($('arcane-check'), [arcaneCheck.name, ...arcaneCheck.alternatives], (name) => {
      arcaneCheck = null;
      state.arcanes = [{ name }, ...(state.arcanes ?? []).slice(1)];
      renderArcaneFields();
      recalc();
    });
  });
}

/**
 * Boot failures used to leave a blank page: main() had no catch, so one failed request among
 * the five static lists silently stopped everything. Now it reports and offers a retry.
 */
function showBootError(error) {
  const target = $('stats');
  if (!target) return;
  const detail = String(error?.message ?? error ?? 'unknown error');
  target.innerHTML = `<p class="error">Could not load the data: ${detail.replace(/</g, '&lt;')}</p>
    <p class="hint">The page needs the wfcalc server; check that it is running and reachable.</p>
    <button id="boot-retry">retry</button>`;
  $('boot-retry')?.addEventListener('click', () => {
    target.innerHTML = '';
    void main();
  });
}

async function main() {
  try {
    loadFromUrl();
    dedupeMods();
    await loadStaticLists();
    bindEvents();
    applyTips();
    // ?tab=find opens a tab directly, so a link can point at the brute force.
    const startTab = new URLSearchParams(location.search).get('tab');
    if (startTab && $(`tab-${startTab}`)) showTab(startTab);
    syncInputs();
    renderModularBuilder();
    renderSaved();
    if (state.weapon) await loadModsForWeapon();
    // The board renders even with no weapon: the slots are the first thing to see.
    renderSlots();
    recalc();
  } catch (error) {
    console.error('wfcalc boot failed', error);
    showBootError(error);
  }
}

main();
