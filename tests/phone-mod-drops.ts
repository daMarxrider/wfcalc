import assert from 'node:assert/strict';

/**
 * The Build slot's drops button (#301), driven in the phone browser: the tab switches, the search holds the mod
 * name, drop lines show, and the other slot actions (rank stars, remove, rename of an empty slot) still work.
 * Runs on the build the FILL step loaded into Build.
 */
export const MOD_DROPS = `(async () => {
  const slots = () => [...document.querySelectorAll('#slots .slot')];
  const filled = () => slots().filter((slot) => slot.dataset.mod);
  const out = { buttons: [], opened: [], bubble: null, emptyHasButton: false, riven: null, rename: false, rank: null, remove: null };
  tab('build');
  out.emptyHasButton = slots().some((slot) => !slot.dataset.mod && slot.querySelector('.drops-btn'));
  out.buttons = filled().map((slot) => {
    const button = slot.querySelector('.drops-btn');
    return { mod: slot.dataset.mod, label: button?.getAttribute('aria-label'), tag: button?.tagName };
  });
  // a press on the button must not start the card's drag: the row is not draggable while the pointer is down
  const first = filled()[0];
  const firstButton = first.querySelector('.drops-btn');
  const wasDraggable = first.draggable;
  firstButton.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  const whilePressed = first.draggable;
  firstButton.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  out.drag = { before: wasDraggable, pressed: whilePressed, after: first.draggable };
  // the button is a fixed, big enough touch target, and sits away from the remove button
  const box = firstButton.getBoundingClientRect();
  const remove = first.querySelector('.remove').getBoundingClientRect();
  out.target = { width: box.width, height: box.height, gap: Math.hypot(box.left + box.width / 2 - (remove.left + remove.width / 2), box.top + box.height / 2 - (remove.top + remove.height / 2)) };
  // every filled slot: click, then the Drops tab shows the mod
  for (const { mod } of out.buttons) {
    tab('build');
    const button = filled().find((slot) => slot.dataset.mod === mod).querySelector('.drops-btn');
    document.getElementById('drops-rows').replaceChildren();
    // a tap focuses the button first, which shows its title in the touch bubble
    button.focus();
    document.getElementById('drops-result').hidden = true;
    document.getElementById('drops-name').textContent = '';
    button.click();
    await until(() => document.getElementById('drops-result') && !document.getElementById('drops-result').hidden && document.getElementById('drops-name').textContent !== '', 'drops result for ' + mod, 15000);
    if (mod === out.buttons[0].mod) { await sleep(50); const bubble = document.querySelector('.tip-bubble'); out.bubble = { exists: Boolean(bubble), shown: Boolean(bubble && !bubble.hidden) }; }
    out.opened.push({
      mod,
      active: document.querySelector('.tab.active').dataset.tab,
      panel: document.getElementById('tab-drops').classList.contains('active'),
      view: document.querySelector('input[name="drops-view"]:checked').value,
      search: document.getElementById('drops-q').value,
      heading: document.getElementById('drops-name').textContent,
      rows: document.querySelectorAll('#drops-rows tr').length,
      message: document.getElementById('drops-more').hidden ? '' : document.getElementById('drops-more').textContent,
    });
  }
  // a click from the Baro view still lands on the drop tables
  document.querySelector('input[name="drops-view"][value="baro"]').click();
  tab('build');
  filled()[0].querySelector('.drops-btn').click();
  await until(() => document.querySelector('input[name="drops-view"]:checked').value === 'tables', 'tables view');
  out.fromBaro = document.querySelector('input[name="drops-view"]:checked').value;
  // an empty slot still opens the rename input
  tab('build');
  const empty = slots().find((slot) => !slot.dataset.mod);
  if (empty) { empty.querySelector('.mod-name').click(); out.rename = Boolean(empty.querySelector('input.mod-name.editing') || document.querySelector('#slots input.mod-name.editing')); document.activeElement?.blur(); await sleep(100); }
  // rank stars: click star 1 on a slot that has stars
  const ranked = filled().find((slot) => slot.querySelector('.star[data-star]'));
  if (ranked) {
    const mod = ranked.dataset.mod;
    ranked.querySelector('.star[data-star="1"]').click();
    const again = filled().find((slot) => slot.dataset.mod === mod);
    out.rank = { mod, text: again.querySelector('.rank-value').textContent, tab: document.querySelector('.tab.active').dataset.tab };
  }
  // remove: the slot is emptied, the board keeps its shape
  const before = filled().length;
  const victim = filled()[0].dataset.mod;
  filled()[0].querySelector('.remove').click();
  out.remove = { before, after: filled().length, gone: !filled().some((slot) => slot.dataset.mod === victim), slots: slots().length };
  // an arcane field gets a button once it holds a name
  const arcaneInput = document.getElementById('arcane-input');
  const arcaneButton = arcaneInput.nextElementSibling;
  // the loaded weapon takes no arcanes (its field is hidden): a normal weapon shows them
  tab('build');
  setValue('weapon-input', 'Soma Prime');
  await until(() => !document.getElementById('mod-arcane').hidden, 'arcane field shown');
  openAll();
  const arcaneName = 'Arcane Energize';
  arcaneInput.value = '';
  arcaneInput.dispatchEvent(new Event('input', { bubbles: true }));
  out.arcane = { emptyHidden: arcaneButton.hidden, name: arcaneName };
  arcaneInput.value = arcaneName;
  arcaneInput.dispatchEvent(new Event('input', { bubbles: true }));
  out.arcane.filledShown = !arcaneButton.hidden;
  out.arcane.label = arcaneButton.getAttribute('aria-label');
  const arcaneBox = arcaneButton.getBoundingClientRect();
  out.arcane.size = { width: arcaneBox.width, height: arcaneBox.height, inside: arcaneBox.right <= arcaneInput.closest('.field').getBoundingClientRect().right + 1 };
  document.getElementById('drops-result').hidden = true;
  document.getElementById('drops-name').textContent = '';
  out.arcane.labelWhenEmpty = (() => { arcaneInput.value = ''; arcaneInput.dispatchEvent(new Event('input', { bubbles: true })); const label = arcaneButton.getAttribute('aria-label'); arcaneInput.value = arcaneName; arcaneInput.dispatchEvent(new Event('input', { bubbles: true })); return label; })();
  // a tap focuses the button first, then clicks: the arcane handler does not stop the click reaching the document
  arcaneButton.focus();
  arcaneButton.click();
  await sleep(50);
  { const bubble = document.querySelector('.tip-bubble'); out.arcane.bubbleShown = Boolean(bubble && !bubble.hidden); }
  try { await until(() => !document.getElementById('drops-result').hidden && document.getElementById('drops-name').textContent !== '', 'x', 8000); } catch { out.arcane.timedOut = JSON.stringify({ hidden: arcaneButton.hidden, tab: document.querySelector('.tab.active').dataset.tab, name: arcaneName, value: arcaneInput.value }); }
  out.arcane.active = document.querySelector('.tab.active').dataset.tab;
  out.arcane.search = document.getElementById('drops-q').value;
  // a value set from state (a loaded build, a weapon change) shows the button too, without any typing
  tab('build');
  arcaneInput.value = '';
  arcaneInput.dispatchEvent(new Event('input', { bubbles: true }));
  out.arcane.hiddenAgain = arcaneButton.hidden;
  arcaneInput.value = arcaneName;
  arcaneInput.dispatchEvent(new Event('change', { bubbles: true }));
  out.arcane.shownByState = !arcaneButton.hidden;
  tab('build');
  arcaneInput.value = '';
  arcaneInput.dispatchEvent(new Event('input', { bubbles: true }));
  arcaneInput.dispatchEvent(new Event('change', { bubbles: true }));
  return out;
})()`;

export interface ModDropsRun {
  buttons: { mod: string; label: string | null; tag: string | undefined }[];
  opened: { mod: string; active: string; panel: boolean; view: string; search: string; heading: string; rows: number; message: string }[];
  emptyHasButton: boolean;
  drag: { before: boolean; pressed: boolean; after: boolean };
  target: { width: number; height: number; gap: number };
  bubble: { exists: boolean; shown: boolean } | null;
  arcane: { name: string; emptyHidden: boolean; filledShown: boolean; label: string | null; size: { width: number; height: number; inside: boolean }; labelWhenEmpty: string | null; bubbleShown: boolean; hiddenAgain: boolean; shownByState: boolean; active: string; search: string };
  fromBaro: string;
  rename: boolean;
  rank: { mod: string; text: string; tab: string } | null;
  remove: { before: number; after: number; gone: boolean; slots: number };
}

export function assertModDrops(run: ModDropsRun | undefined): void {
  assert.ok(run, 'the mod drops script did not run');
  assert.ok(run.buttons.length > 0, 'the loaded build has no filled slot');
  assert.equal(run.emptyHasButton, false, 'an empty slot has a drops button');
  for (const button of run.buttons) {
    assert.equal(button.tag, 'BUTTON', button.mod);
    assert.equal(button.label, `Where ${button.mod} drops`, button.mod);
  }
  for (const opened of run.opened) {
    assert.equal(opened.active, 'drops', `${opened.mod}: the Drops tab is not active`);
    assert.equal(opened.panel, true, opened.mod);
    assert.equal(opened.view, 'tables', opened.mod);
    assert.equal(opened.search, opened.mod, `${opened.mod}: the search box holds "${opened.search}"`);
    assert.equal(opened.heading, opened.mod, opened.mod);
  }
  // not every mod drops somewhere, but at least one of the build's mods does, and a mod with none says so
  assert.ok(run.opened.some((opened) => opened.rows > 0), 'no mod of the build showed a drop line');
  for (const opened of run.opened.filter((entry) => entry.rows === 0)) assert.ok(opened.message, `${opened.mod}: no drop lines and no message`);
  assert.equal(run.fromBaro, 'tables');
  // the drag guard: a press on the button switches the card's drag off, and a release switches it back on
  assert.deepEqual(run.drag, { before: true, pressed: false, after: true }, 'the button does not guard the card drag');
  // a fixed touch target of at least 24 px, well away from the remove button (a tap 10 px off must not remove the mod)
  assert.ok(run.target.width >= 24 && run.target.height >= 24, `the drops button is ${String(run.target.width)}x${String(run.target.height)}`);
  assert.ok(run.target.gap >= 30, `the drops button is only ${String(run.target.gap)} px from remove`);
  // the tap-tooltip bubble (touch screens) must not show up on the Drops tab after the jump
  assert.equal(run.bubble?.exists, true, 'no tip bubble: the page is not in touch mode, so the bubble check proves nothing');
  assert.equal(run.bubble?.shown, false, 'the tip bubble shows on the Drops tab after the jump');
  // arcanes: hidden while the field is empty, a labelled button once it holds a name, which opens its drops
  assert.equal((run.arcane as { timedOut?: string }).timedOut, undefined, 'no drops result for the arcane');
  assert.equal(run.arcane.emptyHidden, true, 'an empty arcane field has a drops button');
  assert.equal(run.arcane.filledShown, true, 'a filled arcane field has no drops button');
  assert.equal(run.arcane.label, `Where ${run.arcane.name} drops`);
  assert.ok(run.arcane.size.width >= 24 && run.arcane.size.height >= 24 && run.arcane.size.inside, JSON.stringify(run.arcane.size));
  assert.equal(run.arcane.hiddenAgain, true, 'clearing an arcane field leaves its drops button');
  assert.equal(run.arcane.shownByState, true, 'an arcane set from state has no drops button');
  assert.equal(run.arcane.labelWhenEmpty, '', 'a hidden arcane button keeps a label');
  assert.equal(run.arcane.bubbleShown, false, 'the tip bubble shows on the Drops tab after an arcane jump');
  assert.equal(run.arcane.active, 'drops');
  assert.equal(run.arcane.search, run.arcane.name);
  assert.equal(run.rename, true, 'an empty slot no longer opens the rename input');
  if (run.rank) {
    assert.equal(run.rank.text, 'R1', 'clicking star 1 did not set rank 1');
    assert.equal(run.rank.tab, 'build', 'clicking a star left the Build tab');
  }
  assert.equal(run.remove.after, run.remove.before - 1, 'remove did not empty exactly one slot');
  assert.ok(run.remove.gone, 'the removed mod is still in the build');
}
