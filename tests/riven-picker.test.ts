/**
 * The riven picker's edges: what it refuses, what it filters, and the element-mod swap it offers
 * when the riven itself carries a combined element. Synthetic snapshot, so everything runs on one
 * thread and every mod is one line of card text.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enumerateRivens, rivenGpuModel, rivenPicker, type RivenPickerRequest } from '../src/engine/riven-picker.ts';
import { InputError } from '../src/errors.ts';
import type { EnemyData } from '../src/types.ts';
import { mod, snapshot, weapon } from './builders.ts';

const dummy: EnemyData = {
  id: 'Dummy', name: 'Dummy', faction: 'grineer', healthClass: 'Grineer', kind: 'Grineer', baseLevel: 1,
  health: 100_000, shield: 0, armor: 0, pools: [{ type: 'Neutral Flesh', category: 'health', amount: 100_000 }], toxinBypassesShields: true,
};
const MODS = [
  mod('Serration', 10, ['+165% Damage']),
  mod('Split Chamber', 5, ['+90% Multishot']),
  mod('Hellfire', 5, ['+90% Heat']),
  mod('Cryo Rounds', 5, ['+90% Cold']),
  mod('Infected Clip', 5, ['+90% Toxin']),
  mod('Eagle Eye', 5, ['+40% Zoom'], { isExilus: true }),
];
function world() {
  const snap = snapshot([weapon({ impact: 100, critChance: 0.2, critMultiplier: 2, statusChance: 0.3 })], MODS, [dummy]);
  snap.rivenStats.rifle = { Damage: 1.65, Multishot: 0.9, Zoom: 0.6, Recoil: 0.9, 'Critical Chance': 1.5, 'Viral Damage': 0.9 };
  return snap;
}
const request = (extra: Partial<RivenPickerRequest> = {}): RivenPickerRequest => ({
  weapon: 'Test Weapon', enemy: 'Dummy', level: 1, mods: [{ name: 'Serration' }, { name: 'Cryo Rounds' }, { name: 'Infected Clip' }], ...extra,
});
const code = (expected: string) => (error: unknown) => error instanceof InputError && error.code === expected;

void test('riven picker: an unknown weapon or enemy is the caller\'s mistake, with a code', async () => {
  await assert.rejects(rivenPicker(world(), request({ weapon: 'Nope' })), code('unknown_weapon'));
  await assert.rejects(rivenPicker(world(), request({ enemy: 'Nope' })), code('unknown_enemy'));
  assert.throws(() => rivenGpuModel(world(), request({ weapon: 'Nope' })), code('unknown_weapon'));
  assert.throws(() => rivenGpuModel(world(), request({ enemy: 'Nope' })), code('unknown_enemy'));
});

void test('riven picker: without an enemy named it looks for a Bombard, which this snapshot lacks', async () => {
  await assert.rejects(rivenPicker(world(), { weapon: 'Test Weapon', mods: [{ name: 'Serration' }] }), code('unknown_enemy'));
});

void test('riven picker: a build with nothing the riven may replace is refused', async () => {
  await assert.rejects(rivenPicker(world(), request({ mods: [] })), code('invalid_argument'));
  // Unknown mods are dropped, and an Exilus mod is not a slot a riven takes.
  await assert.rejects(rivenPicker(world(), request({ mods: [{ name: 'Not A Mod' }, { name: 'Eagle Eye' }] })), code('invalid_argument'));
});

void test('riven picker: an unknown mod in the build is ignored, the rest still counts', async () => {
  const result = await rivenPicker(world(), request({ mods: [{ name: 'Serration' }, { name: 'Not A Mod' }, { name: 'Hellfire' }] }));
  assert.deepEqual(Object.keys(result.replacedCounts), ['Serration', 'Hellfire']);
});

void test('riven picker: the malus filter and the stats filter both narrow the rows, not the counts', async () => {
  const all = await rivenPicker(world(), request());
  const zoom = await rivenPicker(world(), request({ malus: 'zoom' }));
  assert.ok(zoom.picks.length > 0 && zoom.picks.length < all.picks.length);
  assert.ok(zoom.picks.every((pick) => pick.malus === 'zoom'));
  assert.equal(zoom.rivens, all.rivens);
  assert.deepEqual(zoom.replacedCounts, all.replacedCounts);
  const both = await rivenPicker(world(), request({ malus: 'zoom', stats: ['damage', 'multishot'] }));
  assert.ok(both.picks.length > 0);
  assert.ok(both.picks.every((pick) => pick.malus === 'zoom' && pick.stats.includes('damage') && pick.stats.includes('multishot')));
});

void test('riven picker: a filter no riven matches gives no rows', async () => {
  assert.deepEqual((await rivenPicker(world(), request({ stats: ['nonsense'] }))).picks, []);
  assert.deepEqual((await rivenPicker(world(), request({ malus: 'nonsense' }))).picks, []);
});

void test('riven picker: "limit" keeps the best rows, each with its stat lines', async () => {
  const all = await rivenPicker(world(), request());
  const top = await rivenPicker(world(), request({ limit: 2 }));
  assert.equal(top.picks.length, 2);
  assert.deepEqual(top.picks.map((pick) => pick.stats), all.picks.slice(0, 2).map((pick) => pick.stats));
  // Three positive lines and the negative one.
  assert.equal(top.picks[0].lines.length, 4);
});

void test('riven picker: the default objective is time to kill, and the baseline is the build without a riven', async () => {
  const result = await rivenPicker(world(), request());
  assert.equal(result.objective, 'ttk');
  assert.ok(result.baseline.timeToKill !== null && result.baseline.timeToKill > 0);
  assert.ok(Math.abs(result.baseline.score * result.baseline.timeToKill - 1) < 1e-9);
  const dps = await rivenPicker(world(), request({ objective: 'dps' }));
  assert.equal(dps.baseline.timeToKill, null);
  assert.ok(dps.picks.every((pick) => pick.timeToKill === null));
});

void test('riven picker: a riven with Viral on it may free one of the build\'s Cold/Toxin mods for a better one', async () => {
  const result = await rivenPicker(world(), request({ stats: ['viral'] }));
  const swapped = result.picks.filter((pick) => pick.swap);
  assert.ok(swapped.length > 0, 'no riven offered a swap');
  for (const pick of swapped) {
    assert.ok(pick.swap);
    assert.ok(['Cryo Rounds', 'Infected Clip'].includes(pick.swap.out), pick.swap.out);
    assert.ok(['Split Chamber', 'Hellfire'].includes(pick.swap.in), pick.swap.in);
    assert.notEqual(pick.swap.out, pick.replaces);
    assert.ok(pick.swap.score > pick.score);
  }
  // Rows are ordered by the better of the plain and the swapped score.
  const best = (pick: (typeof result.picks)[number]) => Math.max(pick.score, pick.swap?.score ?? -Infinity);
  for (let i = 1; i < result.picks.length; i++) assert.ok(best(result.picks[i - 1]) >= best(result.picks[i]));
});

void test('riven picker: the freed slot may take a weak point mod when the shots hit heads', async () => {
  const acuity = mod('Weak Point Test', 5, ['+350% Weak Point Damage']);
  const swappedIn = async (base: RivenPickerRequest['base']): Promise<Set<string>> => {
    const snap = world();
    // Nothing else is worth the slot.
    snap.mods = Object.fromEntries([...MODS.filter(({ name }) => name !== 'Split Chamber' && name !== 'Hellfire'), acuity].map((entry) => [entry.name, entry]));
    const { picks } = await rivenPicker(snap, request({ stats: ['viral'], base }));
    return new Set(picks.flatMap((pick) => (pick.swap ? [pick.swap.in] : [])));
  };
  assert.deepEqual(await swappedIn({ hit: 'head' }), new Set(['Weak Point Test']));
  assert.deepEqual(await swappedIn({ hit: 'body' }), new Set());
});

void test('riven picker: a riven without a combined element never offers a swap', async () => {
  const result = await rivenPicker(world(), request());
  assert.ok(result.picks.filter((pick) => !pick.stats.includes('viral')).every((pick) => pick.swap === undefined));
});

void test('riven picker, GPU finish: only the rivens sent are scored, unrollable ones dropped, the GPU\'s counts reported', async () => {
  const sent = [{ stats: ['damage', 'multishot', 'crit-chance'], malus: 'zoom' }, { stats: ['damage', 'multishot', 'heat'], malus: 'zoom' }];
  const result = await rivenPicker(world(), request({
    rivens: sent, gpu: { rivens: 16, replacedCounts: { Serration: 16 }, elapsedMs: 1000, adapter: 'Test GPU' },
  }));
  assert.equal(result.picks.length, 1);
  assert.deepEqual(result.picks[0].stats, ['damage', 'multishot', 'crit-chance']);
  assert.equal(result.rivens, 16);
  assert.deepEqual(result.replacedCounts, { Serration: 16 });
  assert.equal(result.device, 'GPU: Test GPU');
  assert.ok(result.elapsedMs >= 1000, 'the GPU\'s time is part of the total');
  assert.match(result.assumptions[0], /^GPU pre-filter on Test GPU: all 16 rivens scored with a reduced model; the best 1 exactly/);
});

void test('riven picker, GPU finish without an adapter name: plain "GPU"', async () => {
  const result = await rivenPicker(world(), request({ rivens: [], gpu: { rivens: 0, replacedCounts: {}, elapsedMs: 0 } }));
  assert.equal(result.device, 'GPU');
  assert.deepEqual(result.picks, []);
  assert.match(result.assumptions[0], /^GPU pre-filter: /);
});

void test('riven GPU model: the build mods first, then one vector per riven stat and sign; four indices a riven', () => {
  const snap = world();
  const model = rivenGpuModel(snap, request({ mods: [{ name: 'Serration' }, { name: 'Cryo Rounds' }, { name: 'Eagle Eye' }] }));
  const rivens = enumerateRivens(snap, 'Test Weapon');
  // The Exilus mod is fixed, not a slot.
  assert.equal(model.slots, 2);
  assert.equal(model.rivenSpecs.length, rivens.length);
  assert.equal(model.rivenIndex.length, rivens.length * 4);
  assert.ok(model.rivenIndex.every((index) => Number.isInteger(index) && index >= model.slots));
  assert.deepEqual(model.rivenSpecs[0], { stats: rivens[0].stats, malus: rivens[0].malus });
});

void test('riven picker, build with a riven (#358): every riven takes that riven\'s slot and all mods stay', async () => {
  const free = await rivenPicker(world(), request());
  const result = await rivenPicker(world(), request({ replaceRiven: true }));
  assert.ok(result.picks.length > 0);
  assert.ok(result.picks.every((pick) => pick.replaces === 'Riven'), 'a pick replaced a build mod');
  assert.deepEqual(Object.keys(result.replacedCounts), ['Riven']);
  assert.equal(result.replacedCounts.Riven, result.rivens);
  // Keeping Serration and the element mods beats giving one up.
  assert.ok(result.picks[0].score > free.picks[0].score);
});

void test('riven picker, build with only a riven (#358): the riven slot is still there to fill', async () => {
  const result = await rivenPicker(world(), request({ mods: [], replaceRiven: true }));
  assert.ok(result.picks.length > 0);
  assert.ok(result.picks.every((pick) => pick.replaces === 'Riven'));
});

void test('riven GPU model, build with a riven (#358): one slot, the riven\'s, and the mods are not slots', () => {
  const model = rivenGpuModel(world(), request({ replaceRiven: true }));
  assert.equal(model.slots, 1);
  assert.equal(model.candidates[0], 'Riven');
  assert.ok(!model.candidates.includes('Serration'));
  assert.ok(model.rivenIndex.every((index) => index >= 1));
});
