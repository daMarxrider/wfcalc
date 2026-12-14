import assert from 'node:assert/strict';

/**
 * The Build slot's drops button (#301), driven in the phone browser: the tab switches, the search holds the mod
 * name, drop lines show, and the other slot actions (rank stars, remove, rename of an empty slot) still work.
 * Runs on the build the FILL step loaded into Build.
 */
export const MOD_DROPS = `(async () => {
  const slots = () => [...document.querySelectorAll('#slots .slot')];
  const filled = () => slots().filter((slot) => slot.dataset.mod);
  const out = { buttons: [], opened: [], emptyHasButton: false, riven: null, rename: false, rank: null, remove: null };
  tab('build');
  out.emptyHasButton = slots().some((slot) => !slot.dataset.mod && slot.querySelector('.slot-drops'));
  out.buttons = filled().map((slot) => {
    const button = slot.querySelector('.slot-drops');
    return { mod: slot.dataset.mod, label: button?.getAttribute('aria-label'), tag: button?.tagName };
  });
  // every filled slot: click, then the Drops tab shows the mod
  for (const { mod } of out.buttons) {
    tab('build');
    const button = filled().find((slot) => slot.dataset.mod === mod).querySelector('.slot-drops');
    document.getElementById('drops-rows').replaceChildren();
    document.getElementById('drops-result').hidden = true;
    document.getElementById('drops-name').textContent = '';
    button.click();
    await until(() => document.getElementById('drops-result') && !document.getElementById('drops-result').hidden && document.getElementById('drops-name').textContent !== '', 'drops result for ' + mod, 15000);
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
  filled()[0].querySelector('.slot-drops').click();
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
  return out;
})()`;

export interface ModDropsRun {
  buttons: { mod: string; label: string | null; tag: string | undefined }[];
  opened: { mod: string; active: string; panel: boolean; view: string; search: string; heading: string; rows: number; message: string }[];
  emptyHasButton: boolean;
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
  assert.equal(run.rename, true, 'an empty slot no longer opens the rename input');
  if (run.rank) {
    assert.equal(run.rank.text, 'R1', 'clicking star 1 did not set rank 1');
    assert.equal(run.rank.tab, 'build', 'clicking a star left the Build tab');
  }
  assert.equal(run.remove.after, run.remove.before - 1, 'remove did not empty exactly one slot');
  assert.ok(run.remove.gone, 'the removed mod is still in the build');
}
