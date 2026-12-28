/** The simulated fight takes a new build when a stack count or a reload buff moved, both ways, and resolves each state once (simulate.ts `rebuild`). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import type { BuildUpSource } from '../src/engine/arcanes.ts';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { simulateKill } from '../src/engine/simulate.ts';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();
const rifle = resolveBuild(snapshot, { weapon: 'Braton Prime', mods: ['Serration', 'Split Chamber'] });
const target = scaleTarget(snapshot, {}, snapshot.enemies['Heavy Gunner'], 60);

interface Fight { sources?: BuildUpSource[]; buffs?: number[]; reloadedAgo?: number }
interface State { stacks: number; up: boolean[] }

/** A fight whose build fires one more rifle's worth of projectiles for each stack and each reload buff that is up. */
function fight({ sources = [], buffs = [], reloadedAgo }: Fight): { seconds: number; asked: State[] } {
  const initial = { ...rifle, reloadBuffSeconds: buffs };
  const asked: State[] = [];
  const { timeToKill } = simulateKill(snapshot, initial, target, {
    factionMultiplier: 1, debuffs: {}, estimate: 10, step: 0.02,
    ...(reloadedAgo === undefined ? {} : { trigger: { ammoLeft: rifle.magazineSize, waitLeft: 0, reloadedAgo } }),
    buildUp: { sources, resolveAt: (counts, ago) => {
      const state = { stacks: Object.values(counts).reduce((sum, count) => sum + count, 0), up: buffs.map((seconds) => ago !== undefined && ago < seconds) };
      asked.push(state);
      return { ...initial, multishot: rifle.multishot * (1 + state.stacks + state.up.filter(Boolean).length) };
    } },
  });
  return { seconds: defined(timeToKill ?? undefined), asked };
}

const plain = fight({}).seconds;
const earned: BuildUpSource = { name: 'earned', trigger: 'hit', chance: 1, seconds: 20, stacks: 4, cap: 4 };
const lost: BuildUpSource = { name: 'lost', trigger: 'kill', chance: 1, seconds: 0.5, stacks: 4, cap: 4 };

void test('a reload buff ends in the fight: worth something, and less than one that stays up', () => {
  const short = fight({ buffs: [0.5], reloadedAgo: 0 });
  const long = fight({ buffs: [1000], reloadedAgo: 0 });
  assert.ok(long.seconds < 0.8 * short.seconds && short.seconds < 0.95 * plain, `${String(long.seconds)}, ${String(short.seconds)}, ${String(plain)} s`);
  assert.deepEqual(short.asked.map(({ up }) => up), [[true], [false]]);
  assert.deepEqual(long.asked.map(({ up }) => up), [[true]]);
});

void test('two reload buffs end one after the other', () => {
  assert.deepEqual(fight({ buffs: [0.3, 0.9], reloadedAgo: 0 }).asked.map(({ up }) => up), [[true, true], [false, true], [false, false]]);
});

void test('a buff comes back with the next reload, at the build already resolved for it', () => {
  const { asked, seconds } = fight({ buffs: [0.5] });
  assert.ok(seconds < plain, `${String(seconds)} of ${String(plain)} s`);
  assert.deepEqual(asked.map(({ up }) => up), [[false], [true]]);
});

void test('stacks that rise and stacks that run out reach the build', () => {
  const rising = fight({ sources: [earned] });
  const counts = rising.asked.map(({ stacks }) => stacks);
  assert.ok(rising.seconds < plain && counts.length > 2, JSON.stringify(counts));
  assert.deepEqual(counts, [...new Set(counts)].sort((a, b) => a - b));

  const falling = fight({ sources: [lost] });
  const left = falling.asked.map(({ stacks }) => stacks);
  assert.equal(left[0], 4);
  assert.ok(left.length > 2 && (left.at(-1) ?? 4) < 2, JSON.stringify(left));
  assert.deepEqual(left, [...new Set(left)].sort((a, b) => b - a));
});

void test('a stack and a reload buff move on their own', () => {
  const { asked } = fight({ sources: [lost], buffs: [0.7], reloadedAgo: 0 });
  assert.ok(asked.some(({ stacks, up }) => stacks < 4 && up[0]) && asked.some(({ stacks, up }) => stacks < 4 && !up[0]), JSON.stringify(asked));
});
