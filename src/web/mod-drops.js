/**
 * The drops buttons (#301): a filled Build slot and each filled arcane field get a button that opens
 * the Drops tab on that item. A riven is rolled, not dropped, so its button is disabled with a title
 * that says so. An empty slot has no button. The size is fixed in CSS (no text, only an icon) so a
 * wider font cannot push it out of its box.
 */

const RIVEN_TITLE = 'A riven is rolled from a challenge, it is not in the drop tables';
const ICON = '<svg class="i"><use href="#i-cube"/></svg>';

/** What the button says for an item. */
export const dropsLabel = (name) => `Where ${name} drops`;

/** Markup of the footer row of slot `index`, or '' for an empty slot. */
export function modDropsButton(name, riven, index) {
  if (!name) return '';
  const label = (riven ? 'Rivens are not in the drop tables' : dropsLabel(name)).replace(/"/g, '&quot;');
  const title = riven ? RIVEN_TITLE : label;
  return `<div class="slot-foot"><button type="button" class="drops-btn" data-drops="${index}" title="${title}" aria-label="${label}"${riven ? ' disabled' : ''}>${ICON}</button></div>`;
}

/** Shows an arcane field's button for the typed name, hides it when the field is empty. */
export function syncDropsButton(button, name) {
  const typed = (name ?? '').trim();
  button.hidden = !typed;
  // A hidden button keeps no label: "Where  drops" would be read out for nothing.
  button.setAttribute('aria-label', typed ? dropsLabel(typed) : '');
  button.title = typed ? dropsLabel(typed) : '';
}

/** Opens the Drops tab on `name` (kind item); does nothing for an empty slot or a riven. Returns whether it did. */
export function openModDrops(name, riven, { showTab, openItemDrops }) {
  if (!name || riven) return false;
  showTab('drops');
  void openItemDrops(name);
  return true;
}
