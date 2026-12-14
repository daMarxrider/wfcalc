/**
 * The drops button on a Build slot (#301): opens the Drops tab on the slot's mod. A riven is rolled,
 * not dropped, so its button is disabled with a title that says so. An empty slot has no button.
 */

const RIVEN_TITLE = 'A riven is rolled from a challenge, it is not in the drop tables';

/** Markup of the button for slot `index`, or '' for an empty slot. */
export function modDropsButton(name, riven, index) {
  if (!name) return '';
  const label = (riven ? 'Rivens are not in the drop tables' : `Where ${name} drops`).replace(/"/g, '&quot;');
  const title = riven ? RIVEN_TITLE : label;
  return `<button type="button" class="slot-drops" data-drops="${index}" title="${title}" aria-label="${label}"${riven ? ' disabled' : ''}><svg class="i"><use href="#i-cube"/></svg></button>`;
}

/** Opens the Drops tab on `name` (kind item); does nothing for an empty slot or a riven. Returns whether it did. */
export function openModDrops(name, riven, { showTab, openItemDrops }) {
  if (!name || riven) return false;
  showTab('drops');
  void openItemDrops(name);
  return true;
}
