/**
 * Drops-tab states for the phone overflow scans (#302), run in the page by phone-layout-browser.test.ts
 * after its main pass: an enemy with a long, expanded "Spawns at" list grouped by planet, an enemy with
 * the wiki's picks, an enemy no source places, and an item lookup with a where-line under each enemy.
 * Each script looks the name up through the search box, fails with a message when the expected piece
 * of the page is missing (so a scan never passes over an empty section), and returns what it found.
 */

/** Runs in the page: searches `name`, opens the match of exactly that name, then runs `after`. */
const lookup = (name: string, after: string): string => `(async () => {
  tab('drops');
  document.getElementById('drops-name').textContent = '';
  setValue('drops-q', ${JSON.stringify(name)});
  await until(() => [...document.querySelectorAll('#drops-matches .nm')].some((el) => el.textContent === ${JSON.stringify(name)}), 'a match for ${name}');
  [...document.querySelectorAll('#drops-matches .nm')].find((el) => el.textContent === ${JSON.stringify(name)}).closest('button').click();
  await until(() => document.getElementById('drops-name').textContent === ${JSON.stringify(name)}, 'the lookup of ${name}');
  ${after}
})()`;

export const SPAWN_VIEWS: { name: string; script: string }[] = [
  {
    name: 'spawns-long',
    // 70 nodes in planet groups; "Show all" opens every one: the widest state of the section
    script: lookup('Corpus Tech', `
      await until(() => document.querySelector('#drops-spawns .spawn-toggle'), 'the Show all button');
      document.querySelector('#drops-spawns .spawn-toggle').click();
      const shown = [...document.querySelectorAll('#drops-spawns .spawn-list li')].filter((li) => !li.hidden).length;
      if (shown !== 70) throw new Error('expanded list shows ' + shown + ' of 70');
      document.getElementById('drops-spawns').scrollIntoView({ block: 'start', behavior: 'instant' });
      return shown;`),
  },
  {
    name: 'spawns-picks',
    script: lookup('Heavy Gunner', `
      await until(() => document.querySelectorAll('#drops-spawns button.spawn-node').length === 5, 'five linked nodes');
      document.getElementById('drops-spawns').scrollIntoView({ block: 'start', behavior: 'instant' });
      return 5;`),
  },
  {
    name: 'spawns-unknown',
    script: lookup('Lyon Allard', `
      await until(() => !document.getElementById('drops-spawns-unknown').hidden, 'the unknown note');
      document.getElementById('drops-spawns').scrollIntoView({ block: 'center', behavior: 'instant' });
      return 0;`),
  },
  {
    name: 'spawns-hints',
    script: lookup('Blunderbuss', `
      await until(() => document.querySelectorAll('#drops-rows .spawn-hint').length >= 3, 'where-lines');
      document.querySelector('#drops-rows .spawn-hint').scrollIntoView({ block: 'center', behavior: 'instant' });
      return document.querySelectorAll('#drops-rows .spawn-hint').length;`),
  },
];
