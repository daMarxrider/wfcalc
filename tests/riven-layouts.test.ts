/**
 * The riven picker over all four layouts (#351): what a weapon can roll, the values of a perfect
 * riven, the negative stat at its better roll, and the early stop that keeps it affordable.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, planBruteForce, runShard, type BruteForceBuild } from '../src/engine/bruteforce.ts';
import { enumerateRivens, rivenGpuModel, rivenPicker, type RivenPick, type RivenPickerRequest } from '../src/engine/riven-picker.ts';
import type { RivenSearchResult } from '../src/engine/riven-search.ts';
import { perfectRiven, RIVEN_ATTRIBUTES, rivenEffects, rivenLayout } from '../src/engine/riven.ts';
import type { EnemyData } from '../src/types.ts';
import { CH, proxyScore, rivenAt, rivenDrift } from '../src/web/gpu-search.js';
import { mod, snapshot, weapon } from './builders.ts';

const real = loadSnapshot();
const LAYOUTS = ['+2', '+2 -1', '+3', '+3 -1'];
const dummy: EnemyData = {
  id: 'Dummy', name: 'Dummy', faction: 'grineer', healthClass: 'Grineer', kind: 'Grineer', baseLevel: 1,
  health: 100_000, shield: 0, armor: 0, pools: [{ type: 'Neutral Flesh', category: 'health', amount: 100_000 }], toxinBypassesShields: true,
};
const small: EnemyData = { ...dummy, id: 'Small', name: 'Small', health: 8000, pools: [{ type: 'Neutral Flesh', category: 'health', amount: 8000 }] };
const armored: EnemyData = { ...dummy, id: 'Armored', name: 'Armored', health: 20_000, armor: 2000, pools: [{ type: 'Neutral Flesh', category: 'health', amount: 20_000 }, { type: 'Ferrite', category: 'armor', amount: 2000 }] };

/** A one-weapon snapshot whose rivens roll only these stats. */
function world(table: Record<string, number>, stats: Parameters<typeof weapon>[0] = { impact: 100, critChance: 0.2, critMultiplier: 2, statusChance: 0.3 }, more: ReturnType<typeof mod>[] = []) {
  const snap = snapshot([weapon(stats)], [mod('Serration', 10, ['+165% Damage']), mod('Cryo Rounds', 5, ['+90% Cold']), ...more], [dummy, small, armored]);
  snap.rivenStats.rifle = table;
  return snap;
}
const request: RivenPickerRequest = { weapon: 'Test Weapon', enemy: 'Dummy', level: 1, mods: [{ name: 'Serration' }, { name: 'Cryo Rounds' }], kills: 10 };

/** The layouts among the rows, in LAYOUTS order. */
const layoutsOf = (picks: RivenPick[]): string[] => LAYOUTS.filter((layout) => picks.some((pick) => pick.layout === layout));

function countsByLayout(rivens: { stats: string[]; malus?: string }[]): Record<string, number> {
  const counts: Record<string, number> = Object.fromEntries(LAYOUTS.map((layout) => [layout, 0]));
  for (const riven of rivens) counts[rivenLayout(riven)]++;
  return counts;
}

void test('riven layouts: every pair and triple is rolled once, alone and with each negative it does not hold', () => {
  const rivens = enumerateRivens(world({ Damage: 1.65, Multishot: 0.9, Zoom: 0.6, 'Critical Chance': 1.5, 'Viral Damage': 0.9 }), 'Test Weapon');
  // 5 stats: 10 pairs and 10 triples. 4 can be the negative (Viral is spliced, always positive).
  // Pairs: the 4 with Viral leave 3 negatives, the 6 without leave 2. Triples: 6 leave 2, 4 leave 1.
  assert.deepEqual(countsByLayout(rivens), { '+2': 10, '+2 -1': 4 * 3 + 6 * 2, '+3': 10, '+3 -1': 6 * 2 + 4 * 1 });
  assert.equal(new Set(rivens.map((riven) => JSON.stringify(riven))).size, rivens.length);
});

void test('riven layouts: at most one spliced stat in every layout', () => {
  const rivens = enumerateRivens(world({ Damage: 1.65, Multishot: 0.9, 'Viral Damage': 0.9, 'Gas Damage': 0.9 }), 'Test Weapon');
  // Viral and Gas never together: 5 of the 6 pairs, and the triples damage + multishot + one of them.
  assert.deepEqual(countsByLayout(rivens), { '+2': 5, '+2 -1': 4 * 1, '+3': 2, '+3 -1': 0 });
});

void test('riven layouts: the counts of a real rifle and a real melee weapon', () => {
  // Soma Prime: 25 ordinary stats (no Impact: 10% of its damage, 6% in the form), 13 spliced, 20 of the ordinary ones can be negative.
  // Pairs C(25,2) + 25 x 13; each negative is in 24 + 13 of them. Triples C(25,3) + C(25,2) x 13; in C(24,2) + 24 x 13 of them.
  assert.deepEqual(countsByLayout(enumerateRivens(real, 'Soma Prime')), { '+2': 625, '+2 -1': 625 * 20 - 20 * 37, '+3': 6200, '+3 -1': 6200 * 20 - 20 * 588 });
  // Nikana Prime: 17 ordinary (no Puncture), 10 spliced, 12 negatives (Melee Damage and the elements never are).
  assert.deepEqual(countsByLayout(enumerateRivens(real, 'Nikana Prime')), { '+2': 306, '+2 -1': 306 * 12 - 12 * 26, '+3': 2040, '+3 -1': 2040 * 12 - 12 * 280 });
});

// Wiki, Riven Mods: base x 1.2 x layout weight x roll. Rifle bases: Multishot 90%, Critical Chance
// 149.994%, Zoom 59.994%, Punch Through 2.7 m. The comment is the wiki's own table entry.
const BY_HAND: { layout: string; riven: { stats: string[]; malus?: string }; values: Record<string, number>; lines: string[] }[] = [
  {
    layout: '+2', riven: { stats: ['multishot', 'crit-chance'] },
    values: { multishot: 90 * 1.2 * 0.99 * 1.1, 'crit-chance': 149.994 * 1.2 * 0.99 * 1.1 }, // 117.6%, 196.0%
    lines: ['Multishot +117.6%', 'Critical Chance +196.0%'],
  },
  {
    layout: '+2 -1', riven: { stats: ['multishot', 'crit-chance'], malus: 'zoom' },
    values: { multishot: 90 * 1.2 * 1.2375 * 1.1, 'crit-chance': 149.994 * 1.2 * 1.2375 * 1.1, zoom: 59.994 * 1.2 * 0.495 * 0.9 }, // 147.0%, 245.0%, -32.1%
    lines: ['Multishot +147.0%', 'Critical Chance +245.0%', 'Zoom -32.1%'],
  },
  {
    layout: '+3', riven: { stats: ['multishot', 'crit-chance', 'punch'] },
    values: { multishot: 90 * 1.2 * 0.75 * 1.1, 'crit-chance': 149.994 * 1.2 * 0.75 * 1.1, punch: 2.7 * 1.2 * 0.75 * 1.1 }, // 89.1%, 148.5%, 2.7 m
    lines: ['Multishot +89.1%', 'Critical Chance +148.5%', 'Punch Through +2.7m'],
  },
  {
    layout: '+3 -1', riven: { stats: ['multishot', 'crit-chance', 'faction-grineer'], malus: 'faction-corpus' },
    values: { multishot: 90 * 1.2 * 0.9375 * 1.1, 'crit-chance': 149.994 * 1.2 * 0.9375 * 1.1, 'faction-grineer': 1 + 0.45 * 1.2 * 0.9375 * 1.1, 'faction-corpus': 1 - 0.45 * 1.2 * 0.75 * 0.9 }, // 111.4%, 185.6%, x1.56, x0.64
    lines: ['Multishot +111.4%', 'Critical Chance +185.6%', 'Damage vs. Grineer +55.7%', 'Damage vs. Corpus -36.5%'],
  },
];
for (const { layout, riven, values, lines } of BY_HAND) {
  void test(`perfect riven, ${layout}: the card values computed by hand, and the engine reads them back`, () => {
    const soma = real.weapons['Soma Prime'];
    const spec = perfectRiven(real, soma, riven, 0.9);
    assert.equal(rivenLayout(spec), layout);
    assert.deepEqual(Object.keys(spec.values), Object.keys(values));
    for (const [id, value] of Object.entries(values)) assert.ok(Math.abs(spec.values[id] - value) < 1e-5, `${id}: ${String(spec.values[id])}, by hand ${String(value)}`);
    assert.deepEqual(rivenEffects(real, soma, spec).lines, lines);
  });
}

void test('riven picker: +2 -1 with a harmless negative beats every +3 -1 when only two stats do anything', async () => {
  const { picks, rivens, replacedCounts } = await rivenPicker(world({ Damage: 1.65, Multishot: 0.9, Zoom: 0.6, Recoil: 0.9, 'Ammo Maximum': 0.5 }), { ...request, limit: 1000 });
  assert.equal(picks[0].layout, '+2 -1');
  assert.deepEqual(picks[0].stats, ['damage', 'multishot']);
  assert.ok(['ammo', 'zoom', 'recoil'].includes(picks[0].malus ?? ''), picks[0].malus);
  const threes = picks.filter((pick) => pick.layout === '+3 -1');
  assert.ok(threes.length > 0);
  for (const pick of threes) assert.ok(picks[0].score > pick.score, `${pick.stats.join('+')} -${String(pick.malus)}`);
  // Every riven of every layout is in one row and in the counts.
  assert.equal(picks.reduce((sum, pick) => sum + pick.equivalent, 0), rivens);
  assert.equal(Object.values(replacedCounts).reduce((sum, count) => sum + count, 0), rivens);
});

void test('riven picker: a negative that hurts is scored at its smallest roll', async () => {
  const { picks } = await rivenPicker(world({ Damage: 1.65, Multishot: 0.9, 'Critical Chance': 1.5 }), { ...request, limit: 1000 });
  const row = picks.find((pick) => pick.stats.join() === 'damage,multishot' && pick.malus === 'crit-chance');
  assert.ok(row);
  assert.ok(Math.abs(row.values['crit-chance'] - 150 * 1.2 * 0.495 * 0.9) < 1e-5, String(row.values['crit-chance']));
  assert.ok(Math.abs(row.values.damage - 165 * 1.2 * 1.2375 * 1.1) < 1e-5, String(row.values.damage));
});

void test('riven picker: a negative that helps here is scored at its largest roll', async () => {
  // Nearly every proc of this gun is worth most as Slash (it ignores armor): less Impact, more Slash procs.
  const snap = world({ Multishot: 0.9, 'Status Chance': 0.9, 'Impact Damage': 0.9 }, { impact: 30, slash: 70, statusChance: 1 });
  const { picks } = await rivenPicker(snap, { ...request, enemy: 'Armored', level: 100, limit: 1000 });
  const row = picks.find((pick) => pick.layout === '+2 -1' && pick.malus === 'impact');
  assert.ok(row);
  assert.ok(Math.abs(row.values.impact - 90 * 1.2 * 0.495 * 1.1) < 1e-5, String(row.values.impact));
});

/** The exclusions that leave only these stats, so a real weapon has few enough rivens to score them all twice. */
const only = (stats: string[], maluses: string[]): Pick<RivenPickerRequest, 'rivenExclude' | 'rivenExcludeMalus'> => {
  const without = (kept: string[]): string[] => RIVEN_ATTRIBUTES.map((attribute) => attribute.id).filter((id) => !kept.includes(id));
  return { rivenExclude: without(stats), rivenExcludeMalus: without(maluses) };
};

const EARLY_STOP: { label: string; weapon: string; mods: string[] }[] = [
  { label: 'a rifle', weapon: 'Soma Prime', mods: ['Serration', 'Galvanized Chamber', 'Primed Cryo Rounds'] },
  { label: 'a shotgun', weapon: 'Hek', mods: ['Primed Point Blank', 'Galvanized Hell', 'Toxic Barrage'] },
  { label: 'a melee weapon', weapon: 'Nikana Prime', mods: ['Primed Pressure Point', 'Organ Shatter', 'Vicious Frost'] },
];
for (const { label, weapon: name, mods } of EARLY_STOP) {
  void test(`riven picker: the early stop gives the same rows and counts as no early stop: ${label} (${name})`, async () => {
    const asked: RivenPickerRequest = { weapon: name, enemy: 'Bombard', level: 60, mods: mods.map((entry) => ({ name: entry })), limit: 6, workers: 1, ...only(['damage', 'multishot', 'crit-damage', 'fire-rate', 'viral'], ['multishot', 'crit-chance', 'faction-corpus']) };
    for (const extra of [{}, { replaceRiven: true, swaps: false }, { objective: 'dps' as const }]) {
      const pruned = await rivenPicker(real, { ...asked, ...extra });
      const full = await rivenPicker(real, { ...asked, ...extra, prune: false });
      assert.deepEqual(pruned.picks, full.picks);
      assert.deepEqual(pruned.replacedCounts, full.replacedCounts);
      assert.equal(full.givenUp, 0);
      assert.ok(pruned.givenUp > 0, 'nothing was given up: the test proves nothing');
    }
  });
}

void test('riven picker: a riven that only pays off with its element mod swapped is not given up before the swap', async () => {
  const asked: RivenPickerRequest = {
    weapon: 'Hek', enemy: 'Bombard', level: 60, mods: ['Primed Point Blank', 'Toxic Barrage', 'Primed Chilling Grasp'].map((name) => ({ name })), limit: 2, workers: 1, replaceRiven: true,
    ...only(['damage', 'multishot', 'crit-damage', 'heat', 'viral'], ['faction-corpus']),
  };
  const pruned = await rivenPicker(real, asked);
  const full = await rivenPicker(real, { ...asked, prune: false });
  assert.deepEqual(pruned.picks, full.picks);
  assert.ok(full.picks.some((pick) => pick.swap), 'no swap in the rows: the test proves nothing');
});

void test('riven picker: worker threads on one floor give the rows of one thread', async () => {
  const asked: RivenPickerRequest = { weapon: 'Hek', enemy: 'Bombard', level: 60, mods: EARLY_STOP[1].mods.map((name) => ({ name })), limit: 5, swaps: false, ...only(['damage', 'multishot', 'crit-damage', 'fire-rate', 'heat', 'viral'], ['damage', 'multishot', 'crit-chance', 'crit-damage']) };
  const one = await rivenPicker(real, { ...asked, workers: 1 });
  const three = await rivenPicker(real, { ...asked, workers: 3 });
  assert.equal(three.workers, 3);
  assert.deepEqual(three.picks, one.picks);
  assert.deepEqual(three.replacedCounts, one.replacedCounts);
});

void test('riven picker: with a filter the floor comes from the rows that pass it', async () => {
  const snap = world({ Damage: 1.65, Multishot: 0.9, Zoom: 0.6, Recoil: 0.9, 'Critical Chance': 1.5 });
  const asked = { ...request, stats: ['zoom'], malus: 'damage', limit: 2 };
  const pruned = await rivenPicker(snap, { ...asked, replaceRiven: true });
  const full = await rivenPicker(snap, { ...asked, replaceRiven: true, prune: false });
  assert.equal(full.picks.length, 2);
  assert.deepEqual(pruned.picks, full.picks);
});

void test('riven exclude: an excluded stat is in no layout, as a positive and as the negative', async () => {
  const table = { Damage: 1.65, Multishot: 0.9, Zoom: 0.6, Recoil: 0.9, 'Critical Chance': 1.5, 'Critical Damage': 1.2 };
  const { picks } = await rivenPicker(world(table), { ...request, limit: 1000, rivenExclude: ['damage'], rivenExcludeMalus: ['zoom'] });
  assert.deepEqual(layoutsOf(picks), LAYOUTS);
  for (const pick of picks) {
    assert.ok(!pick.stats.includes('damage'), pick.stats.join('+'));
    assert.notEqual(pick.malus, 'zoom');
    for (const example of pick.examples) assert.ok(!example.includes('+damage') && !example.includes('-zoom'), example);
  }
});

void test('riven picker: the filters work in every layout; asking for a negative leaves the layouts with one', async () => {
  const snap = world({ Damage: 1.65, Multishot: 0.9, Zoom: 0.6, Recoil: 0.9, 'Critical Chance': 1.5 });
  const some = await rivenPicker(snap, { ...request, stats: ['damage', 'multishot'], limit: 1000 });
  assert.deepEqual(layoutsOf(some.picks), LAYOUTS);
  assert.ok(some.picks.every((pick) => pick.stats.includes('damage') && pick.stats.includes('multishot')));
  const zoom = await rivenPicker(snap, { ...request, malus: 'zoom', limit: 1000 });
  assert.deepEqual(layoutsOf(zoom.picks), ['+2 -1', '+3 -1']);
});

void test('riven search: the winning riven is scored, and reported, at its own layout and values', async () => {
  const snap = world({ Damage: 1.65, Multishot: 0.9, Zoom: 0.6, Recoil: 0.9 });
  const result = await bruteForce(snap, { weapon: 'Test Weapon', enemy: 'Dummy', level: 1, simulate: false, capacity: 1000, workers: 1, limit: 2, riven: 'search', rivenRuns: 3 }) as RivenSearchResult;
  const top = result.builds[0];
  assert.ok(top.rivenPick);
  assert.equal(top.rivenPick.layout, '+2 -1');
  assert.deepEqual(top.riven, ['Damage +269.5%', 'Multishot +147.0%', 'Zoom -32.1%']);
  assert.deepEqual(top.rivenPick.lines, top.riven);
  assert.ok(result.notes[0].includes('best: +damage +multishot -zoom.'), result.notes[0]);
});

// Every stat counts here, so no negative is harmless and its roll matters.
const COUNTING = { Damage: 1.65, Multishot: 0.9, 'Critical Chance': 1.5, 'Critical Damage': 1.2, 'Status Chance': 0.9 };
const searched = { weapon: 'Test Weapon', enemy: 'Small', level: 1, capacity: 1000, workers: 1, limit: 2, kills: 10 };

void test('riven search: +3 -1 with the negative at its largest roll stays in the race, whatever scores better in the plain winner', async () => {
  const { rivenSearch } = await bruteForce(world(COUNTING), { ...searched, riven: 'search', rivenRuns: 3 }) as RivenSearchResult;
  // Base values x 1.2 x 0.75 x 1.1 (+3 -1, the negative at its largest).
  const largest = (id: string): number => ({ damage: 165, multishot: 90, 'crit-chance': 150, 'crit-damage': 120, 'status-chance': 90 }[id] ?? 0) * 1.2 * 0.75 * 1.1;
  const isLargest = rivenSearch.runs.map(({ malus, values }) => malus !== undefined && Math.abs(values[malus] - largest(malus)) < 1e-5);
  assert.deepEqual(isLargest.slice(0, 3), [true, true, true]);
  assert.ok(isLargest.slice(3).includes(false), 'the better roll has no run of its own');
  assert.ok(new Set(rivenSearch.runs.map((run) => run.layout)).size > 1, 'only one layout ran');
});

for (const objective of ['ttk', 'mission'] as const) void test(`riven search: leaving out builds that cannot enter the best ones changes no result: ${objective}`, async () => {
  const lines: Record<string, string> = {
    'Split Chamber': '+90% Multishot', 'Point Strike': '+150% Critical Chance', 'Vital Sense': '+120% Critical Damage', Hellfire: '+90% Heat',
    'Infected Clip': '+90% Toxin', 'Speed Trigger': '+60% Fire Rate', 'Fast Hands': '+30% Reload Speed',
  };
  const snap = world(COUNTING, undefined, Object.entries(lines).map(([name, line]) => mod(name, 5, [line])));
  const asked = { ...searched, objective, ...(objective === 'mission' ? { missionCount: 10 } : {}) };
  const scoreOf = (build: BruteForceBuild): number => (objective === 'mission' ? -(build.missionScore ?? 0) : build.timeToKill ?? Infinity);
  const result = await bruteForce(snap, { ...asked, riven: 'search', rivenRuns: 3, rivenRounds: 1 }) as RivenSearchResult;
  const all = [await bruteForce(snap, asked)];
  for (const { stats, malus, values } of result.rivenSearch.runs) all.push(await bruteForce(snap, { ...asked, base: { riven: { stats, malus, values, rank: 8 } } }));
  const times = all.flatMap(({ builds }) => builds.map(scoreOf)).sort((a, b) => a - b);
  assert.deepEqual(result.builds.map(scoreOf), times.slice(0, 2));
});

void test('brute force: keepAbove keeps exactly the builds that reach it, with and without the early stop', () => {
  const plan = { ...planBruteForce(real, { weapon: 'Hek', enemy: 'Bombard', level: 60, pool: 8, maxEvaluations: 1 }), exilus: null,
    candidates: ['Primed Point Blank', "Hell's Chamber", 'Primed Ravage', 'Toxic Barrage', 'Frigid Blast', 'Shotgun Barrage', 'Primed Charged Shell', 'Scattering Inferno', 'Galvanized Savvy', 'Critical Deceleration'] };
  const all = runShard(real, plan, { limit: 40, prune: false }).top;
  const keepAbove = all[4].score;
  for (const prune of [true, false]) assert.deepEqual(runShard(real, plan, { limit: 40, prune, keepAbove }).top, all.slice(0, 5));
});

void test('riven GPU model: the browser reads every riven back, and a vector has its layout\'s value', () => {
  const model = rivenGpuModel(world({ Damage: 1.65, Multishot: 0.9, Zoom: 0.6, 'Critical Chance': 1.5 }), request);
  assert.deepEqual(new Set(model.rivenSpecs.map(rivenLayout)), new Set(LAYOUTS));
  model.rivenSpecs.forEach((riven, i) => { assert.deepEqual(rivenAt(model, i), riven); });
  const multishot = (layout: string): number => model.vectors[model.candidates.indexOf(`+multishot ${layout}`) * (model.vectors.length / model.candidates.length) + CH.multishot];
  assert.ok(multishot('+3 -1') > 0);
  assert.ok(Math.abs(multishot('+2 -1') / multishot('+3 -1') - 1.2375 / 0.9375) < 1e-6);
});

void test('riven GPU model: the shader check passes single precision and catches one wrong stat', () => {
  const mods = ['Serration', 'Split Chamber', 'Point Strike'].map((name) => ({ name }));
  const full = rivenGpuModel(real, { weapon: 'Soma Prime', enemy: 'Bombard', level: 150, mods });
  // Every 500th riven is enough here.
  const model = { ...full, rivenIndex: full.rivenIndex.filter((_, at) => Math.floor(at / 4) % 500 === 0) };
  const rivens = model.rivenIndex.length / 4;
  // Stands in for the shader: every riven in place of the first mod.
  const driftOf = (shader: typeof model): number => rivenDrift(model, {
    bestScore: Float32Array.from({ length: rivens }, (_, riven) => proxyScore(shader, [1, 2, ...model.rivenIndex.slice(riven * 4, riven * 4 + 4)])),
    bestSlot: new Uint8Array(rivens),
  });
  const single = { ...model, vectors: model.vectors.map(Math.fround), params: model.params.map(Math.fround) };
  assert.ok(driftOf(single) < 1e-4);
  const size = model.vectors.length / model.candidates.length;
  const isMultishot = (at: number): boolean => at % size < size - 2 && model.candidates[Math.floor(at / size)].startsWith('+multishot');
  assert.ok(driftOf({ ...model, vectors: model.vectors.map((value, at) => (isMultishot(at) ? value * 1.05 : value)) }) > 1e-3);
});

void test('riven picker: `largest` lists the best +3 -1 rivens with the negative at its largest roll, the same with the early stop', async () => {
  const asked: RivenPickerRequest = {
    weapon: 'Hek', enemy: 'Bombard', level: 60, mods: EARLY_STOP[1].mods.map((name) => ({ name })), workers: 1, replaceRiven: true, swaps: false,
    ...only(['damage', 'multishot', 'crit-damage', 'fire-rate', 'heat'], ['multishot', 'crit-chance', 'status-duration', 'zoom']),
  };
  const full = await rivenPicker(real, { ...asked, limit: 1000, largest: 1000, prune: false });
  assert.ok(full.largest);
  // Every +3 -1 group, whatever its negative scores at the smallest roll.
  assert.ok(full.largest.every((pick) => pick.layout === '+3 -1'));
  assert.equal(full.largest.length, full.picks.filter((pick) => pick.layout === '+3 -1').length);
  const smallest = new Map(full.picks.map((pick) => [`${pick.stats.join()} ${String(pick.malus)}`, pick]));
  const hurt = full.largest.filter((pick) => pick.malus === 'crit-chance');
  assert.ok(hurt.length > 0);
  for (const pick of hurt) {
    const best = smallest.get(`${pick.stats.join()} crit-chance`);
    assert.ok(best && pick.score <= best.score);
    assert.ok(Math.abs(pick.values['crit-chance'] / best.values['crit-chance'] - 1.1 / 0.9) < 1e-4);
  }
  // Long enough to hold rivens far below the three rows.
  const pruned = await rivenPicker(real, { ...asked, limit: 3, largest: 20 });
  assert.ok(pruned.givenUp > 0);
  assert.deepEqual(pruned.largest, full.largest.slice(0, 20));
  assert.deepEqual(pruned.picks, full.picks.slice(0, 3));
});

void test('riven search: a second round scores the rivens in the better build and never runs one twice', async () => {
  const asked = {
    weapon: 'Hek', enemy: 'Bombard', level: 100, objective: 'dps' as const, kills: 10, pool: 6, limit: 1, simulate: false, workers: 1,
    riven: 'search' as const, rivenRuns: 1, ...only(['multishot', 'heat', 'corrosive', 'faction-grineer'], ['status-duration']),
  };
  const one = await bruteForce(real, { ...asked, rivenRounds: 1 }) as RivenSearchResult;
  const more = await bruteForce(real, { ...asked, rivenRounds: 3 }) as RivenSearchResult;
  const { runs } = more.rivenSearch;
  assert.deepEqual(new Set(one.rivenSearch.runs.map((run) => run.round)), new Set([1]));
  assert.ok(runs.some((run) => run.round === 2));
  // The first round is the same; a later one can only add a better build.
  assert.deepEqual(runs.filter((run) => run.round === 1).map((run) => run.values), one.rivenSearch.runs.map((run) => run.values));
  assert.ok(more.builds[0].totalDps > one.builds[0].totalDps, 'the second round found nothing better: the test proves nothing');
  const keys = runs.map((run) => JSON.stringify([run.stats, run.values, run.rivenSlot]));
  assert.equal(new Set(keys).size, keys.length);
});

void test('riven search: the second round takes the best new riven of the first round\'s best build, not of the plain winner', async () => {
  // A melee weapon rolls neither of these negatives: only +2 and +3 rivens.
  const stats = only(['multishot', 'heat', 'corrosive', 'faction-grineer', 'crit-damage'], ['zoom', 'magazine']);
  const target = { weapon: 'Orthos Prime', enemy: 'Bombard', level: 100, objective: 'dps' as const, kills: 10, workers: 1, ...stats };
  const asked = { ...target, pool: 5, limit: 1, simulate: false, riven: 'search' as const, rivenRuns: 1 };
  const one = await bruteForce(real, { ...asked, rivenRounds: 1 }) as RivenSearchResult;
  const [winner] = one.builds;
  const [first] = one.rivenSearch.runs;
  const { runs } = (await bruteForce(real, { ...asked, rivenRounds: 2 }) as RivenSearchResult).rivenSearch;
  const { picks } = await rivenPicker(real, {
    ...target, replaceRiven: true, swaps: false,
    mods: winner.mods.filter((entry) => !entry.fixed).map(({ name, rank }) => ({ name, rank })), fixed: winner.exilus ? [{ name: winner.exilus.name, rank: winner.exilus.rank }] : [],
  });
  assert.deepEqual(runs.find((run) => run.round === 2)?.values, picks.find((pick) => JSON.stringify(pick.values) !== JSON.stringify(first.values))?.values);
});
