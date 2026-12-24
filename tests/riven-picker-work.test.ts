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
  const idle = idleStats(real, real.weapons['Coda Motovore'], {});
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
function world(table: Record<string, number> = TABLE): Snapshot {
  const snap = snapshot([weapon({ impact: 100, critChance: 0.2, critMultiplier: 2, statusChance: 0.3 })], [mod('Serration', 10, ['+165% Damage']), lockMod('fireRateLock')], [small]);
  snap.rivenStats.rifle = table;
  return snap;
}
const synthetic: RivenPickerRequest = { weapon: 'Test Weapon', enemy: 'Small', level: 1, mods: [{ name: 'Serration' }, { name: 'Lock' }], kills: 10, limit: 1000, workers: 1 };

void test('riven picker, locked fire rate: its rivens are not scored again and stay rows of their own', async () => {
  const asked = { ...synthetic, replaceRiven: true, swaps: false };
  const once = await rivenPicker(world(), asked);
  const full = await rivenPicker(world(), { ...asked, prune: false });
  assert.deepEqual(once.picks, full.picks);
  assert.deepEqual(once.replacedCounts, full.replacedCounts);
  assert.ok(once.evaluated < full.evaluated, `${String(once.evaluated)} of ${String(full.evaluated)} scored`);
  const score = (stat: string): number => defined(once.picks.find((pick) => pick.layout === '+3' && setKey(pick.stats) === setKey(['damage', 'multishot', stat]))).score;
  assert.equal(score('fire-rate'), score('zoom'));
  assert.equal(await rivenPicker(world(), { ...asked, workers: 3 }).then(({ picks }) => picks.length), full.picks.length);
});

void test('riven picker, locked fire rate: where the riven replaces the mod that locks it, Fire Rate counts', async () => {
  const once = await rivenPicker(world(), synthetic);
  const full = await rivenPicker(world(), { ...synthetic, prune: false });
  assert.deepEqual(once.picks, full.picks);
  assert.deepEqual(once.replacedCounts, full.replacedCounts);
  const rate = defined(once.picks.find((pick) => pick.layout === '+3' && setKey(pick.stats) === setKey(['damage', 'multishot', 'fire-rate'])));
  const zoom = defined(once.picks.find((pick) => pick.layout === '+3' && setKey(pick.stats) === setKey(['damage', 'multishot', 'zoom'])));
  assert.equal(rate.replaces, 'Lock');
  assert.ok(rate.score > zoom.score);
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

void test('riven picker: with a shortlist, every row it can read is there, and fewer rivens are scored to the end', async () => {
  const asked = { ...synthetic, mods: [{ name: 'Serration' }], replaceRiven: true, swaps: false, limit: 400, largest: 200 };
  const all = await rivenPicker(world(MANY), asked);
  const largest = defined(all.largest);
  // The best sets have run already, with every negative among the first rows: the next sets are the ones to find.
  const ran = [...all.picks.slice(0, 60), ...largest.slice(0, 25)].map(runKey);
  for (const workers of [1, 3]) for (const already of [[], ran]) {
    const listed = await rivenPicker(world(MANY), { ...asked, workers, shortlist: { sets: 4, ran: already } });
    const read = readBy(all.picks, 4, new Set(already));
    const readLargest = readBy(largest, 4, new Set(already));
    assert.ok(read.length > 4 && read.length < all.picks.length && readLargest.length < largest.length);
    assert.deepEqual(listed.picks.slice(0, read.length), read);
    assert.deepEqual(defined(listed.largest).slice(0, readLargest.length), readLargest);
    if (workers === 1) assert.ok(listed.givenUp > all.givenUp, `${String(listed.givenUp)} against ${String(all.givenUp)} given up`);
  }
});
