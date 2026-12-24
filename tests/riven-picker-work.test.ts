/**
 * What the riven picker does not score, and why that changes nothing: stats the attack fired cannot use, stats a mod
 * locks, the order of the work, and the rows the riven search's shortlist never reads.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import type { Build } from '../src/engine/build.ts';
import { makeScorer, scaleTarget } from '../src/engine/bruteforce.ts';
import { idleStats, rivenPicker, runKey, setKey, type RivenPick, type RivenPickerRequest } from '../src/engine/riven-picker.ts';
import { perfectRiven, RIVEN_ATTRIBUTES } from '../src/engine/riven.ts';
import type { Effect, EnemyData, ModData, Snapshot } from '../src/types.ts';
import { defined, mod, snapshot, weapon } from './builders.ts';

const real = loadSnapshot();
const small: EnemyData = {
  id: 'Small', name: 'Small', faction: 'grineer', healthClass: 'Grineer', kind: 'Grineer', baseLevel: 1,
  health: 8000, shield: 0, armor: 300, pools: [{ type: 'Neutral Flesh', category: 'health', amount: 8000 }, { type: 'Ferrite', category: 'armor', amount: 300 }], toxinBypassesShields: true,
};

interface Case { weapon: string; base?: Partial<Build>; mods?: string[]; stat: string }

/** The score with only +Damage on the riven, with the stat as a second bonus, and with it as the negative. */
function scoresWith({ weapon: name, base = {}, mods = [], stat }: Case): { plain: number; bonus: number; negative: number } {
  const target = { scaled: scaleTarget(real, {}, real.enemies.Bombard, 60), objective: 'ttk' as const, attenuation: null, mode: 'steady' as const, kills: 10 };
  const values = perfectRiven(real, real.weapons[name], { stats: ['damage', stat], malus: stat }, 1).values;
  const score = (stats: string[], malus?: string): number => makeScorer(real, name, { ...base, riven: { stats, malus, values, rank: 8 } }, target)(mods.map((entry) => ({ name: entry })), null);
  const canBeNegative = !RIVEN_ATTRIBUTES.find((attribute) => attribute.id === stat)?.noMalus;
  const plain = score(['damage']);
  assert.ok(plain > 0, `${name} never kills`);
  return { plain, bonus: score(['damage', stat]), negative: canBeNegative ? score(['damage'], stat) : plain };
}

const INCARNON = { mode: 'Incarnon Form' };
const RULES: { rule: string; idle: Case[]; counts: Case[] }[] = [
  {
    rule: 'weak point stats only count with weak point hits on',
    idle: ['Soma Prime', 'Hek', 'Vectis Prime'].flatMap((name) => ['weakpoint-damage', 'weakpoint-crit'].map((stat) => ({ weapon: name, stat, mods: ['Hunter Munitions'].slice(name === 'Soma Prime' ? 0 : 1) }))),
    counts: ['Soma Prime', 'Hek', 'Vectis Prime'].flatMap((name) => ['weakpoint-damage', 'weakpoint-crit'].flatMap((stat) => [{ weapon: name, stat, base: { headshot: true } }, { weapon: name, stat, base: { hit: 'head' as const } }])),
  },
  {
    rule: 'a physical type the attack has none of',
    idle: [{ weapon: 'Boar Prime', base: INCARNON, stat: 'impact' }, { weapon: 'Boar Prime', base: INCARNON, stat: 'slash' }, { weapon: 'Boltor Prime', stat: 'slash' }],
    counts: [{ weapon: 'Boar Prime', stat: 'impact' }, { weapon: 'Boltor Prime', stat: 'puncture' }],
  },
  {
    rule: 'the Incarnon form fires its own charges',
    idle: ['magazine', 'ammo-efficiency'].map((stat) => ({ weapon: 'Boar Prime', base: INCARNON, stat })),
    counts: ['magazine', 'ammo-efficiency'].map((stat) => ({ weapon: 'Boar Prime', stat })),
  },
  {
    rule: 'no magazine and no reload to change',
    idle: ['magazine', 'reload'].map((stat) => ({ weapon: 'Agkuza', stat })),
    counts: ['magazine', 'reload'].map((stat) => ({ weapon: 'Hek', stat })),
  },
];
for (const { rule, idle, counts } of RULES) {
  void test(`riven picker, idle stats: ${rule}`, () => {
    for (const entry of idle) {
      const label = `${entry.weapon} ${entry.stat}`;
      assert.ok(idleStats(real, real.weapons[entry.weapon], entry.base ?? {}).has(entry.stat), `${label} is not idle`);
      const { plain, bonus, negative } = scoresWith(entry);
      assert.equal(bonus, plain, label);
      assert.equal(negative, plain, label);
    }
    for (const entry of counts) {
      const label = `${entry.weapon} ${entry.stat}`;
      assert.ok(!idleStats(real, real.weapons[entry.weapon], entry.base ?? {}).has(entry.stat), `${label} is idle`);
      const { plain, bonus } = scoresWith(entry);
      assert.notEqual(bonus, plain, label);
    }
  });
}

void test('riven picker, idle stats: Coda Motovore\'s wheel goes by the bonuses, so its physical stats all count', () => {
  // It has all three; without them the wheel would still read the bonuses.
  const motovore = real.weapons['Coda Motovore'];
  const bare = { ...motovore, stats: { ...motovore.stats, impact: 0, puncture: 0, slash: 0 } };
  const idle = idleStats({ ...real, weapons: { ...real.weapons, 'Coda Motovore': bare } }, bare, {});
  assert.ok(!['impact', 'puncture', 'slash'].some((id) => idle.has(id)));
});

const without = (stats: string[], maluses: string[]): Pick<RivenPickerRequest, 'rivenExclude' | 'rivenExcludeMalus'> => {
  const others = (kept: string[]): string[] => RIVEN_ATTRIBUTES.map((attribute) => attribute.id).filter((id) => !kept.includes(id));
  return { rivenExclude: others(stats), rivenExcludeMalus: others(maluses) };
};
const hek: RivenPickerRequest = { weapon: 'Hek', enemy: 'Bombard', level: 60, mods: ['Primed Point Blank', 'Galvanized Hell', 'Toxic Barrage'].map((name) => ({ name })), workers: 1, replaceRiven: true, swaps: false, limit: 1000 };

void test('riven picker: weak point stats share the row of a stat that does nothing, and have rows of their own with weak point hits on', async () => {
  const asked = { ...hek, ...without(['damage', 'multishot', 'zoom', 'weakpoint-damage', 'weakpoint-crit'], []) };
  const rowsWith = (picks: RivenPick[]): RivenPick[] => picks.filter((pick) => pick.stats.length === 3 && pick.stats.includes('damage') && pick.stats.includes('multishot'));
  const off = rowsWith((await rivenPicker(real, asked)).picks);
  assert.equal(off.length, 1);
  assert.equal(off[0].equivalent, 3);
  const on = rowsWith((await rivenPicker(real, { ...asked, base: { headshot: true } })).picks);
  assert.equal(on.length, 3);
  assert.equal(new Set(on.map((pick) => pick.score)).size, 3);
  // The GPU path sends its best rivens for the exact pass: the same rule groups them.
  const sent = ['zoom', 'weakpoint-damage', 'weakpoint-crit'].map((id) => ({ stats: ['damage', 'multishot', id] }));
  const gpu = { rivens: 3, replacedCounts: {}, elapsedMs: 0 };
  assert.equal((await rivenPicker(real, { ...hek, rivens: sent, gpu })).picks.length, 1);
  assert.equal((await rivenPicker(real, { ...hek, rivens: sent, gpu, base: { headshot: true } })).picks.length, 3);
});

/** A mod with a rule that has no stat line, as tools/build-data.ts injects it. */
function lockMod(target: string): ModData {
  const lock = { target, op: 'add', value: 1, raw: 'cannot be modified' } as Effect;
  const plain = mod('Lock', 5, ['+20% Damage']);
  return { ...plain, effects: [...plain.effects, lock] };
}
const TABLE = { Damage: 1.65, Multishot: 0.9, 'Fire Rate': 0.6, 'Critical Chance': 1.5, 'Critical Damage': 1.2, Zoom: 0.6 };
function world(table: Record<string, number> = TABLE, lock = 'fireRateLock'): Snapshot {
  const snap = snapshot([weapon({ impact: 100, critChance: 0.2, critMultiplier: 2, statusChance: 0.3 })], [mod('Serration', 10, ['+165% Damage']), lockMod(lock)], [small]);
  snap.rivenStats.rifle = table;
  return snap;
}
const synthetic: RivenPickerRequest = { weapon: 'Test Weapon', enemy: 'Small', level: 1, mods: [{ name: 'Serration' }, { name: 'Lock' }], kills: 10, limit: 1000, workers: 1 };

const rowOf = (picks: RivenPick[], stats: string[], malus?: string): RivenPick =>
  defined(picks.find((pick) => setKey(pick.stats) === setKey(stats) && pick.malus === malus), `${stats.join('+')} -${String(malus)}`);

for (const { lock, stat, other } of [{ lock: 'fireRateLock', stat: 'fire-rate', other: 'multishot' }, { lock: 'multishotLock', stat: 'multishot', other: 'fire-rate' }]) {
  void test(`riven picker, ${lock}: its rivens are not scored again and stay rows of their own`, async () => {
    const asked = { ...synthetic, replaceRiven: true, swaps: false };
    const once = await rivenPicker(world(TABLE, lock), asked);
    const full = await rivenPicker(world(TABLE, lock), { ...asked, prune: false });
    assert.deepEqual(once.picks, full.picks);
    assert.deepEqual(once.replacedCounts, full.replacedCounts);
    assert.ok(once.evaluated < full.evaluated, `${String(once.evaluated)} of ${String(full.evaluated)} scored`);
    assert.equal(rowOf(once.picks, ['damage', 'crit-chance', stat]).score, rowOf(once.picks, ['damage', 'crit-chance', 'zoom']).score);
    assert.equal(rowOf(once.picks, ['damage', 'crit-chance', 'crit-damage'], stat).score, rowOf(once.picks, ['damage', 'crit-chance', 'crit-damage'], 'zoom').score);
    // Only that stat: the other one a mod can lock still counts.
    assert.ok(rowOf(once.picks, ['damage', 'crit-chance', other]).score > rowOf(once.picks, ['damage', 'crit-chance', 'zoom']).score);
    assert.deepEqual((await rivenPicker(world(TABLE, lock), { ...asked, workers: 3 })).picks, full.picks);
  });

  void test(`riven picker, ${lock}: where the riven replaces the mod that locks it, the stat counts`, async () => {
    const once = await rivenPicker(world(TABLE, lock), synthetic);
    const full = await rivenPicker(world(TABLE, lock), { ...synthetic, prune: false });
    assert.deepEqual(once.picks, full.picks);
    assert.deepEqual(once.replacedCounts, full.replacedCounts);
    const counts = rowOf(once.picks, ['damage', 'crit-chance', stat]);
    assert.equal(counts.replaces, 'Lock');
    assert.ok(counts.score > rowOf(once.picks, ['damage', 'crit-chance', 'zoom']).score);
  });
}

for (const { name, acuity, other } of [{ name: 'Soma Prime', acuity: 'Primary Acuity', other: 'Serration' }, { name: 'Lex Prime', acuity: 'Pistol Acuity', other: 'Hornet Strike' }]) {
  void test(`riven picker, ${acuity}: Multishot does nothing beside it, positive or negative, and counts where the riven replaces it`, async () => {
    const asked: RivenPickerRequest = {
      weapon: name, enemy: 'Bombard', level: 30, mods: [{ name: other }, { name: acuity }], kills: 10, limit: 1000, workers: 1, swaps: false,
      ...without(['damage', 'multishot', 'crit-chance', 'zoom', 'status-chance'], ['multishot', 'zoom']),
    };
    const beside = await rivenPicker(real, { ...asked, replaceRiven: true });
    const besideFull = await rivenPicker(real, { ...asked, replaceRiven: true, prune: false });
    assert.deepEqual(beside.picks, besideFull.picks);
    assert.ok(beside.evaluated < besideFull.evaluated, `${String(beside.evaluated)} of ${String(besideFull.evaluated)} scored`);
    assert.equal(rowOf(beside.picks, ['damage', 'crit-chance', 'multishot']).score, rowOf(beside.picks, ['damage', 'crit-chance', 'zoom']).score);
    assert.equal(rowOf(beside.picks, ['damage', 'crit-chance', 'status-chance'], 'multishot').score, rowOf(beside.picks, ['damage', 'crit-chance', 'status-chance'], 'zoom').score);
    // Without weak point hits the Acuity mod adds nothing, so its slot is the one to take.
    const instead = await rivenPicker(real, asked);
    assert.deepEqual(instead.picks, (await rivenPicker(real, { ...asked, prune: false })).picks);
    const counts = rowOf(instead.picks, ['damage', 'crit-chance', 'multishot']);
    assert.equal(counts.replaces, acuity);
    assert.ok(counts.score > rowOf(instead.picks, ['damage', 'crit-chance', 'zoom']).score);
  });
}

void test('riven picker, locked fire rate: a negative keeps its own score at each of its rolls', async () => {
  // Less Impact leaves more of the statuses to Slash: the largest negative is the better one.
  const snap = world({ Damage: 1.65, 'Fire Rate': 0.6, Zoom: 0.6, 'Impact Damage': 1.2 });
  Object.assign(snap.weapons['Test Weapon'].stats, { impact: 60, slash: 40, statusChance: 0.9 });
  const asked = { ...synthetic, replaceRiven: true, swaps: false };
  const once = await rivenPicker(snap, asked);
  const full = await rivenPicker(snap, { ...asked, prune: false });
  assert.deepEqual(once.picks, full.picks);
  const rolls = new Set(full.picks.filter((pick) => pick.malus === 'impact' && pick.layout === '+3 -1').map((pick) => pick.values.impact));
  assert.ok(rolls.size > 0, 'no row with less Impact');
  assert.ok(Math.max(...[...rolls].map(Math.abs)) > Math.abs(perfectRiven(snap, snap.weapons['Test Weapon'], { stats: ['damage', 'fire-rate', 'zoom'], malus: 'impact' }, 0.9).values.impact), 'the smallest negative was the better one');
});

const MANY = { ...TABLE, 'Status Chance': 0.9, 'Status Duration': 1, 'Reload Speed': 0.5, 'Magazine Capacity': 0.5, 'Impact Damage': 1.2, 'Damage vs. Grineer': 0.45, 'Heat Damage': 0.9, 'Toxin Damage': 0.9 };

void test('riven picker: the likely best first gives the rows of the order they come in', async () => {
  const asked = { ...synthetic, mods: [{ name: 'Serration' }], replaceRiven: true, swaps: false, limit: 40, largest: 12 };
  const first = await rivenPicker(world(MANY), asked);
  assert.ok(first.groups > 1000, `${String(first.groups)} groups: too few to be put in order`);
  const full = await rivenPicker(world(MANY), { ...asked, prune: false });
  assert.deepEqual(first.picks, full.picks);
  assert.deepEqual(first.largest, full.largest);
  assert.ok(first.givenUp > first.groups / 2);
});

/** The rows down to the `sets`-th set of positives with a row that has not run: all the shortlist can read. */
function readBy(rows: RivenPick[], sets: number, ran: Set<string>): RivenPick[] {
  const open = new Set<string>();
  const end = rows.findIndex((row) => {
    if (!ran.has(runKey(row))) open.add(setKey(row.stats));
    return open.size === sets;
  });
  return rows.slice(0, end + 1);
}

const SHORTLIST_WORLDS = [
  { groups: 'put in order', table: MANY },
  // Here the best sets come in late, when the floor already stands.
  { groups: 'too few to be put in order', table: { ...TABLE, 'Heat Damage': 0.9 } },
];
for (const { groups, table } of SHORTLIST_WORLDS) {
  void test(`riven picker: with a shortlist, every row it can read is there, and fewer rivens are scored to the end (groups ${groups})`, async () => {
    const snap = world(table);
    const asked = { ...synthetic, mods: [{ name: 'Serration' }], replaceRiven: true, swaps: false, limit: 400, largest: 200 };
    const all = await rivenPicker(snap, asked);
    const largest = defined(all.largest);
    // The best sets have run already, with every negative among the first rows: the next sets are the ones to find.
    const ran = [...all.picks.slice(0, 60), ...largest.slice(0, 25)].map(runKey);
    const cases = [2, 4, 7].flatMap((sets) => [[], ran].flatMap((already) => [1, 3].map((workers) => ({ sets, already, workers }))));
    for (const { sets, already, workers } of cases) {
      const listed = await rivenPicker(snap, { ...asked, workers, shortlist: { sets, ran: already } });
      const read = readBy(all.picks, sets, new Set(already));
      const readLargest = readBy(largest, sets, new Set(already));
      assert.ok(read.length >= sets && readLargest.length >= sets);
      assert.deepEqual(listed.picks.slice(0, read.length), read);
      assert.deepEqual(defined(listed.largest).slice(0, readLargest.length), readLargest);
      if (workers === 1) assert.ok(listed.givenUp > all.givenUp, `${String(listed.givenUp)} against ${String(all.givenUp)} given up`);
    }
  });
}
