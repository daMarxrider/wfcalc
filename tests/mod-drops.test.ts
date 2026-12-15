/** The Build slot's drops button (#301): what it renders and what its click hands to the Drops tab (src/web/mod-drops.js). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { modDropsButton, openModDrops, syncDropsButton } from '../src/web/mod-drops.js';

/** Records the calls a click makes. */
function spies(): { calls: string[]; deps: { showTab: (name: string) => void; openItemDrops: (name: string) => unknown } } {
  const calls: string[] = [];
  return { calls, deps: { showTab: (name) => calls.push(`tab:${name}`), openItemDrops: (name) => calls.push(`item:${name}`) } };
}

void test('a click switches to the Drops tab, then looks the mod up as an item', () => {
  const { calls, deps } = spies();
  assert.equal(openModDrops('Serration', false, deps), true);
  assert.deepEqual(calls, ['tab:drops', 'item:Serration']);
});

void test('an empty slot does nothing', () => {
  const { calls, deps } = spies();
  for (const name of [undefined, '']) assert.equal(openModDrops(name, false, deps), false);
  assert.deepEqual(calls, []);
});

void test('a riven does nothing', () => {
  const { calls, deps } = spies();
  assert.equal(openModDrops('Riven', true, deps), false);
  assert.deepEqual(calls, []);
});

void test('the button is a real button with an aria-label that names the mod', () => {
  const html = modDropsButton('Serration', false, 3);
  assert.match(html, /^<div class="slot-foot"><button type="button" class="drops-btn" data-drops="3"/);
  assert.match(html, /aria-label="Where Serration drops"/);
  assert.match(html, /title="Where Serration drops"/);
  assert.doesNotMatch(html, /disabled/);
});

void test('an empty slot has no button', () => {
  assert.equal(modDropsButton('', false, 0), '');
  assert.equal(modDropsButton(undefined, false, 0), '');
});

void test('a riven button is disabled and its title says why', () => {
  const html = modDropsButton('Riven', true, 9);
  assert.match(html, / disabled>/);
  assert.match(html, /title="A riven is rolled from a challenge, it is not in the drop tables"/);
  assert.match(html, /aria-label="Rivens are not in the drop tables"/);
  assert.doesNotMatch(html, /Where Riven drops/);
});

void test('a quote in a mod name cannot break out of the aria-label', () => {
  const html = modDropsButton('Odd "Mod"', false, 0);
  assert.match(html, /aria-label="Where Odd &quot;Mod&quot; drops"/);
  assert.match(html, /title="Where Odd &quot;Mod&quot; drops"/);
});

/** The parts of an arcane field's button that syncDropsButton touches. */
function fakeButton(): { hidden: boolean; title: string; attributes: Record<string, string>; setAttribute: (name: string, value: string) => void } {
  const attributes: Record<string, string> = {};
  return { hidden: true, title: '', attributes, setAttribute: (name, value) => { attributes[name] = value; } };
}

void test('an arcane field with a name shows its button, labelled for that arcane', () => {
  const button = fakeButton();
  syncDropsButton(button, '  Primary Merciless ');
  assert.equal(button.hidden, false);
  assert.equal(button.attributes['aria-label'], 'Where Primary Merciless drops');
  assert.equal(button.title, 'Where Primary Merciless drops');
});

void test('an empty arcane field hides its button again', () => {
  const button = fakeButton();
  syncDropsButton(button, 'Primary Merciless');
  for (const empty of ['', '   ', undefined]) {
    syncDropsButton(button, 'Primary Merciless');
    syncDropsButton(button, empty);
    assert.equal(button.hidden, true, String(empty));
  }
});

void test('an emptied arcane field leaves its button without a label or title', () => {
  const button = fakeButton();
  syncDropsButton(button, 'Primary Merciless');
  syncDropsButton(button, '');
  assert.equal(button.attributes['aria-label'], '');
  assert.equal(button.title, '');
});
