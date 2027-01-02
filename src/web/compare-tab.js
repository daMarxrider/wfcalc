/**
 * The Compare tab: a list of builds on the left (the current one, saved ones, shared links), A against B on the right.
 * The rules (what is better, what differs, one fight for both) are in compare.js; app.js hands in what belongs to the whole app.
 */
import { buildDifferences, compareStats, inFightOf, verdict } from './compare.js';

const $ = (id) => document.getElementById(id);
/** The side that follows the Build tab; any other build on a side is a snapshot { key, label, state }. */
const CURRENT = 'current';
const STORED = { a: 'wfcalc.compareA', b: 'wfcalc.compareB' };
/** The target fields here and the inputs they stand for: one target, so both tabs always agree. */
const TARGET = { 'compare-enemy': 'enemy-input', 'compare-level': 'level-input', 'compare-kills': 'find-kills', 'compare-sp': 'sp-toggle', 'compare-head': 'hit-head' };

const savedKey = (entry) => `${entry.savedAt ?? ''}|${entry.name}`;
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function stored(side) {
  try {
    const value = JSON.parse(localStorage.getItem(STORED[side]));
    return value === CURRENT || Array.isArray(value?.state?.mods) ? value : null;
  } catch {
    return null;
  }
}

/**
 * @param app what the tab needs of the app: `current()` the Build tab's state, `complete(state)` a full, tidy copy of a saved one,
 *   `saved()` the library, `calculate(state)` its numbers, `maxRanks(weapon)` mod and arcane name -> highest rank,
 *   `targetText()`, `decode(link)`, and the formatters `escapeHtml`, `fmt`, `pct`.
 */
export function createCompareTab(app) {
  const { escapeHtml, fmt, pct } = app;
  const sides = { a: stored('a') ?? CURRENT, b: stored('b') };
  let rows = [];
  let latest = 0;

  const keyOf = (side) => (sides[side] === CURRENT ? CURRENT : sides[side]?.key ?? sides[side]?.label);
  const labelOf = (side) => (sides[side] === CURRENT ? 'Current build' : sides[side].label);
  const stateOf = (side) => (sides[side] === CURRENT ? app.current() : app.complete(sides[side].state));

  function keep() {
    for (const side of ['a', 'b']) {
      if (sides[side]) localStorage.setItem(STORED[side], JSON.stringify(sides[side]));
      else localStorage.removeItem(STORED[side]);
    }
  }

  /** Puts a build on a side. If it is on the other side already, the two trade places. */
  function put(side, build) {
    const other = side === 'a' ? 'b' : 'a';
    const before = sides[side];
    const wasOther = sides[other] && keyOf(other) === (build === CURRENT ? CURRENT : build.key);
    sides[side] = build;
    if (wasOther && before) sides[other] = before;
    keep();
    $('compare-list').classList.remove('open');
    show();
  }

  function rowsNow() {
    const saved = app.saved().map((entry) => ({ key: savedKey(entry), label: entry.name, state: entry.state }));
    const known = new Set([CURRENT, ...saved.map((row) => row.key)]);
    // A build on a side that is not in the library: a pasted link, "set as B", or a saved build deleted since.
    const loose = ['a', 'b'].filter((side) => sides[side] && !known.has(keyOf(side)))
      .map((side) => ({ key: keyOf(side), label: labelOf(side), state: sides[side].state }));
    const weapon = app.current().weapon;
    return [
      { key: CURRENT, label: 'Current build', state: app.current(), group: '' },
      ...loose.map((row) => ({ ...row, group: '' })),
      ...saved.filter((row) => row.state.weapon === weapon).map((row) => ({ ...row, group: weapon })),
      ...saved.filter((row) => row.state.weapon !== weapon).map((row) => ({ ...row, group: weapon ? 'Other weapons' : 'Saved builds' })),
    ];
  }

  function rowHtml(row, index) {
    const on = ['a', 'b'].filter((side) => keyOf(side) === row.key);
    const mods = (row.state.mods ?? []).filter((mod) => mod?.name).length;
    // Under its weapon's heading a row need not repeat the weapon.
    const weapon = row.group && row.group === row.state.weapon ? [] : [row.state.weapon || 'No weapon'];
    const detail = [...weapon, plural(mods, 'mod'), row.key === CURRENT ? 'on the Build tab' : row.state.enemy].filter(Boolean).join(' · ');
    const name = escapeHtml(row.label);
    return `<li class="compare-item${on.length ? ' on' : ''}">
      <button type="button" class="compare-pick" data-row="${index}" data-side="b"><b>${name}</b><small>${escapeHtml(detail)}</small></button>
      ${['a', 'b'].map((side) => `<button type="button" class="compare-side" data-row="${index}" data-side="${side}" aria-pressed="${on.includes(side)}"
        aria-label="${name} as build ${side.toUpperCase()}">${side.toUpperCase()}</button>`).join('')}</li>`;
  }

  function renderList() {
    rows = rowsNow();
    const words = $('compare-search').value.trim().toLowerCase();
    const shown = rows.map((row, index) => ({ row, index }))
      .filter(({ row }) => row.group === '' || `${row.label} ${row.state.weapon}`.toLowerCase().includes(words));
    const groups = [...new Set(shown.map(({ row }) => row.group))];
    $('compare-builds').innerHTML = groups.map((group) => `${group ? `<h3>${escapeHtml(group)}</h3>` : ''}
      <ul>${shown.filter(({ row }) => row.group === group).map(({ row, index }) => rowHtml(row, index)).join('')}</ul>`).join('');
    const saved = app.saved().length;
    $('compare-search').hidden = !saved;
    $('compare-empty').hidden = saved > 0;
    $('compare-nothing').hidden = !words || shown.some(({ row }) => row.group !== '');
    const hidden = rows.filter((row) => !['a', 'b'].some((side) => keyOf(side) === row.key)).length;
    $('compare-more').textContent = $('compare-list').classList.contains('open') ? 'Show fewer' : `Choose from ${plural(hidden, 'more build')}`;
    $('compare-more').hidden = !hidden;
  }

  function renderTarget() {
    $('compare-target').textContent = app.targetText();
    for (const [here, there] of Object.entries(TARGET)) {
      if ($(here).type === 'checkbox') $(here).checked = $(there).checked;
      else if (document.activeElement !== $(here)) $(here).value = $(there).value;
    }
  }

  const say = (text, tone = 'hint') => { $('compare-out').innerHTML = `<p class="${tone}">${escapeHtml(text)}</p>`; };
  const shownValue = (value, { form, digits }) => (value === null ? '—' : form === 'share' ? pct(value)
    : `${form === 'times' ? '×' : ''}${fmt(value, digits)}${form === 'seconds' ? 's' : form === 'rate' ? '/s' : ''}`);

  function differencesHtml(found) {
    const ranked = (side) => found.ranks.map((entry) => `${entry.name} ${entry[side] === null ? 'at its highest rank' : `R${entry[side]}`}`);
    const own = { a: [...found.onlyA, ...ranked('a')], b: [...found.onlyB, ...ranked('b')] };
    const card = (side) => `<div class="compare-own"><span>Only in ${side.toUpperCase()} · ${escapeHtml(labelOf(side))}</span>
      ${own[side].length ? `<ul>${own[side].map((name) => `<li>${escapeHtml(name)}</li>`).join('')}</ul>` : '<p class="hint">nothing</p>'}</div>`;
    const differs = own.a.length || own.b.length;
    return `${differs ? `<div class="compare-owns">${card('a')}${card('b')}</div>` : ''}
      ${found.settings.length ? `<table class="breakdown compare-settings"><thead><tr><th>Also different</th><th>A</th><th>B</th></tr></thead><tbody>
        ${found.settings.map((entry) => `<tr><td>${escapeHtml(entry.label)}</td><td>${escapeHtml(entry.a || 'not set')}</td><td>${escapeHtml(entry.b || 'not set')}</td></tr>`).join('')}</tbody></table>` : ''}
      ${found.reordered ? '<p class="hint">The mods both have sit in another order, which can change how elements combine.</p>' : ''}
      ${!differs && !found.settings.length && !found.reordered ? '<p class="hint">Both builds are the same.</p>' : ''}
      ${found.shared.length ? `<details class="compare-shared"><summary>The same in both: ${found.shared.length}</summary><p>${escapeHtml(found.shared.join(', '))}</p></details>` : ''}`;
  }

  function numbersHtml(a, b) {
    let section = '';
    const body = compareStats(a, b).map((row) => {
      const head = row.section === section ? '' : `<tr class="section"><th colspan="4" scope="colgroup">${row.section}</th></tr>`;
      section = row.section;
      return `${head}<tr${row.change.text === 'same' ? ' class="same"' : ''}><th scope="row">${escapeHtml(row.label)}</th><td>${shownValue(row.a, row)}</td><td>${shownValue(row.b, row)}</td>
        <td class="delta"><span class="${row.change.tone}">${row.change.text}</span></td></tr>`;
    }).join('');
    return `<table class="breakdown compare"><thead><tr><th></th><th title="${escapeHtml(labelOf('a'))}">A</th><th title="${escapeHtml(labelOf('b'))}">B</th><th class="delta">B vs A</th></tr></thead><tbody>${body}</tbody></table>`;
  }

  async function renderResult() {
    const id = ++latest;
    const out = $('compare-out');
    $('compare-swap').hidden = !sides.b;
    if (!sides.b) { say('Pick a build from the list: it becomes B and is compared with A.'); return; }
    const states = { a: inFightOf(app.current(), stateOf('a')), b: inFightOf(app.current(), stateOf('b')) };
    const empty = ['a', 'b'].find((side) => !states[side].weapon);
    if (empty) { say(`Build ${empty.toUpperCase()} (${labelOf(empty)}) has no weapon yet. Pick one on the Build tab, or choose another build from the list.`); return; }
    out.setAttribute('aria-busy', 'true');
    try {
      const [a, b, ranksA, ranksB] = await Promise.all([app.calculate(states.a), app.calculate(states.b), app.maxRanks(states.a.weapon), app.maxRanks(states.b.weapon)]);
      if (id !== latest) return; // a newer comparison is on its way
      const failed = [['a', a], ['b', b]].find(([, result]) => result.error);
      if (failed) { say(`Build ${failed[0].toUpperCase()} (${labelOf(failed[0])}): ${failed[1].error}`, 'error'); return; }
      const outcome = verdict(a, b, labelOf('b'), labelOf('a'));
      const warnings = [['a', a], ['b', b]].flatMap(([side, result]) => result.warnings.map((text) => `${side.toUpperCase()}: ${text}`));
      out.innerHTML = `<p class="compare-verdict">${escapeHtml(outcome.who)} <span class="${outcome.tone}">${escapeHtml(outcome.text)}</span></p>
        ${outcome.detail ? `<p class="hint">${escapeHtml(outcome.detail)}</p>` : ''}
        ${differencesHtml(buildDifferences(states.a, states.b, (name) => ranksA.get(name) ?? ranksB.get(name)))}
        ${numbersHtml(a, b)}
        ${warnings.length ? `<div class="notes">${warnings.map((text) => `<p>· ${escapeHtml(text)}</p>`).join('')}</div>` : ''}`;
    } catch (error) {
      if (id === latest) say(`The comparison failed: ${error.message ?? error}. Change a build or the target to try again.`, 'error');
    } finally {
      if (id === latest) out.removeAttribute('aria-busy');
    }
  }

  /** Draws everything from the builds as they are now. */
  function show() {
    renderList();
    renderTarget();
    void renderResult();
  }

  $('compare-list').classList.toggle('open', !sides.b);
  $('compare-builds').addEventListener('click', (event) => {
    const button = event.target.closest('[data-row]');
    if (!button) return;
    const { row, side } = button.dataset;
    const { key, label, state } = rows[Number(row)];
    put(side, key === CURRENT ? CURRENT : { key, label, state });
    // The list was drawn again: keep the keyboard where it was.
    const index = rows.findIndex((entry) => entry.key === key);
    $('compare-builds').querySelector(`.${button.classList[0]}[data-row="${index}"][data-side="${side}"]`)?.focus();
  });
  $('compare-search').addEventListener('input', renderList);
  $('compare-more').addEventListener('click', () => { $('compare-list').classList.toggle('open'); renderList(); });
  $('compare-swap').addEventListener('click', () => {
    [sides.a, sides.b] = [sides.b, sides.a];
    keep();
    show();
  });
  $('compare-link').addEventListener('change', () => {
    const state = app.decode($('compare-link').value);
    $('compare-link-error').hidden = Boolean(state);
    if (!state) return;
    $('compare-link').value = '';
    put('b', { key: `link|${Date.now()}`, label: 'Shared link', state });
  });
  for (const [here, there] of Object.entries(TARGET)) {
    $(here).addEventListener('change', () => {
      if ($(here).type === 'checkbox') $(there).checked = $(here).checked;
      else $(there).value = $(here).value;
      for (const type of ['input', 'change']) $(there).dispatchEvent(new Event(type, { bubbles: true }));
      show();
    });
  }

  return {
    show,
    /** A saved build as B. */
    compareSaved: (entry) => { put('b', { key: savedKey(entry), label: entry.name, state: entry.state }); },
    /** The Build tab as it is now, kept as B while the current build changes. */
    keepAsB: (state) => {
      sides.b = { key: `kept|${Date.now()}`, label: `${state.weapon || 'No weapon'} kept ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`, state: structuredClone(state) };
      // B was kept to be compared with what the current build becomes.
      sides.a = CURRENT;
      keep();
    },
  };
}
