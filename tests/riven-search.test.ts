/**
 * "Shortlist + riven" (#367): the brute force with `riven: "search"`. Synthetic snapshot, so
 * everything runs on one thread and every mod is one line of card text.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bruteForce, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { rivenPicker } from '../src/engine/riven-picker.ts';
import type { RivenSearchResult } from '../src/engine/riven-search.ts';
import type { EnemyData } from '../src/types.ts';
import { byCodeUnit } from '../src/sort.ts';
import { InputError } from '../src/errors.ts';
import { mod, snapshot, weapon } from './builders.ts';

const dummy: EnemyData = {
  id: 'Dummy', name: 'Dummy', faction: 'grineer', healthClass: 'Grineer', kind: 'Grineer', baseLevel: 1,
  health: 100_000, shield: 0, armor: 0, pools: [{ type: 'Neutral Flesh', category: 'health', amount: 100_000 }], toxinBypassesShields: true,
};
const MODS = [
  mod('Serration', 10, ['+165% Damage'], { polarity: null as never }),
  mod('Split Chamber', 5, ['+90% Multishot'], { polarity: null as never }),
  mod('Point Strike', 5, ['+150% Critical Chance'], { polarity: null as never }),
  mod('Vital Sense', 5, ['+120% Critical Damage'], { polarity: null as never }),
  mod('Hellfire', 5, ['+90% Heat'], { polarity: null as never }),
  mod('Cryo Rounds', 5, ['+90% Cold'], { polarity: null as never }),
  mod('Infected Clip', 5, ['+90% Toxin'], { polarity: null as never }),
  mod('Speed Trigger', 5, ['+60% Fire Rate'], { polarity: null as never }),
  mod('Rifle Aptitude', 5, ['+90% Status Chance'], { polarity: null as never }),
  mod('Eagle Eye', 5, ['+40% Zoom'], { isExilus: true, polarity: null as never }),
];
function world() {
  const snap = snapshot([weapon({ impact: 100, critChance: 0.2, critMultiplier: 2, statusChance: 0.3 }, { modClasses: ['Rifle'], name: 'Test Weapon' })], MODS, [dummy]);
  snap.rivenStats.rifle = { Damage: 1.65, Multishot: 0.9, Zoom: 0.6, Recoil: 0.9, 'Critical Chance': 1.5, 'Viral Damage': 0.9 };
  return snap;
}
const request: BruteForceRequest = { weapon: 'Test Weapon', enemy: 'Dummy', level: 1, objective: 'ttk', simulate: false, capacity: 1000, workers: 1, limit: 3 };

void test('riven search: the best build is never slower than the plain brute force\'s', async () => {
  const snap = world();
  const plain = await bruteForce(snap, request);
  const searched = await bruteForce(snap, { ...request, riven: 'search', rivenRuns: 3 });
  const plainTtk = plain.builds[0]?.timeToKill;
  const searchedTtk = searched.builds[0]?.timeToKill;
  assert.ok(plainTtk && searchedTtk, 'both searches kill');
  assert.ok(searchedTtk <= plainTtk + 1e-12, `${String(searchedTtk)} > ${String(plainTtk)}`);
});

void test('riven search: a riven that adds damage here wins, with its card lines and the rivens that score the same', async () => {
  const result = await bruteForce(world(), { ...request, riven: 'search', rivenRuns: 3 }) as RivenSearchResult;
  const top = result.builds[0];
  assert.ok(top.rivenPick, 'the winner holds a searched riven');
  assert.ok(top.mods.some((entry) => entry.name === 'Riven'));
  assert.ok(top.riven.length >= 3, top.riven.join(' | '));
  assert.ok(top.rivenPick.equivalent >= 1);
  assert.ok(result.notes[0].startsWith('Riven search:'));
});

void test('riven search: at most rivenRuns brute force runs per shortlist, each with a riven the weapon can roll', async () => {
  const result = await bruteForce(world(), { ...request, riven: 'search', rivenRuns: 2, rivenRounds: 1 }) as RivenSearchResult;
  assert.ok(result.rivenSearch.runs.length >= 1 && result.rivenSearch.runs.length <= 4, String(result.rivenSearch.runs.length));
  const rollable = new Set(['damage', 'multishot', 'crit-chance', 'viral', 'zoom', 'recoil']);
  for (const run of result.rivenSearch.runs) for (const id of [...run.stats, ...(run.malus ? [run.malus] : [])]) assert.ok(rollable.has(id), id);
  assert.ok(result.rivenSearch.groups > 0);
});

void test('riven search: two runs of a round never hold the same positive stats', async () => {
  const result = await bruteForce(world(), { ...request, riven: 'search', rivenRuns: 8, rivenRounds: 1 }) as RivenSearchResult;
  // A riven with a base element runs twice (first and last in the order); none of these has one.
  const keys = result.rivenSearch.runs.map((run) => `${String(run.round)} ${[...run.stats].sort(byCodeUnit).join(',')}`);
  assert.equal(new Set(keys).size, keys.length, keys.join(' | '));
});

void test('riven picker: swaps false skips the element-mod swap', async () => {
  const result = await rivenPicker(world(), { weapon: 'Test Weapon', enemy: 'Dummy', level: 1, mods: [{ name: 'Serration' }, { name: 'Cryo Rounds' }, { name: 'Infected Clip' }], stats: ['viral'], swaps: false });
  assert.ok(result.picks.length > 0);
  assert.ok(result.picks.every((pick) => pick.swap === undefined));
});

void test('riven exclude: no riven carries an excluded stat as a positive, nor an excluded negative, and the answer says so', async () => {
  const result = await rivenPicker(world(), { weapon: 'Test Weapon', enemy: 'Dummy', level: 1, mods: [{ name: 'Serration' }], rivenExclude: ['damage'], rivenExcludeMalus: ['zoom'] });
  assert.ok(result.picks.length > 0);
  for (const pick of result.picks) {
    assert.ok(!pick.stats.includes('damage'), pick.stats.join(','));
    assert.notEqual(pick.malus, 'zoom');
  }
  assert.ok(result.assumptions.some((line) => line.includes('as positives: damage') && line.includes('as the negative: zoom')), result.assumptions.join(' | '));
});

void test('riven exclude: excluded stats hold in the riven search too', async () => {
  const result = await bruteForce(world(), { ...request, riven: 'search', rivenRuns: 4, rivenExclude: ['damage', 'multishot'] }) as RivenSearchResult;
  assert.ok(result.rivenSearch.runs.length > 0);
  for (const run of result.rivenSearch.runs) assert.ok(!run.stats.some((id) => id === 'damage' || id === 'multishot'), run.stats.join(','));
});

void test('riven exclude: an unknown stat id is the caller\'s mistake, with a code', async () => {
  await assert.rejects(
    rivenPicker(world(), { weapon: 'Test Weapon', enemy: 'Dummy', level: 1, mods: [{ name: 'Serration' }], rivenExclude: ['dammage'] }),
    (error: unknown) => error instanceof InputError && error.code === 'invalid_argument' && error.message.includes('dammage'),
  );
});
