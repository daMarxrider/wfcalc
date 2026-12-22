// A run that is sure to be slower than what the brute force already keeps stops early
// (HitOptions.giveUp). It may only ever drop builds that would not have entered the list, and a
// build that stays must score the same to the last bit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { hitEnemy, type HitOptions } from '../src/engine/damage.ts';
import { scaleEnemy, type ScaledEnemy } from '../src/engine/enemy.ts';
import { makeScorer, planBruteForce, runShard, type BruteForcePlan } from '../src/engine/bruteforce.ts';
import { searchableMods } from '../src/engine/search.ts';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();
const target = (enemy: string, level: number): ScaledEnemy => scaleEnemy(snapshot, defined(findEnemy(snapshot, enemy).item), level, {});
const bombard = target('Bombard', 150);
const price = (input: Build, on: ScaledEnemy, options: HitOptions = {}): number | null =>
  hitEnemy(snapshot, resolveBuild(snapshot, input), on, { steadyStatus: true, kills: 10, input, ...options }).timeToKill;
const build = (weapon: string, ...mods: string[]): Build => ({ weapon, mods: mods.map((name) => ({ name })) });

const soma = build('Soma Prime', 'Galvanized Chamber', 'Serration', 'Hunter Munitions', 'Vital Sense', 'Point Strike', 'Rifle Elementalist', 'Critical Delay');
const strun = build('Strun', 'Primed Point Blank', 'Hell\'s Chamber', 'Contagious Spread', 'Chilling Grasp');

void test('a run within the limit is priced to the last bit as without one', () => {
  for (const input of [soma, strun]) {
    const plain = defined(price(input, bombard));
    assert.equal(price(input, bombard, { giveUp: plain }), plain);
  }
});

void test('a run far past the limit comes back as one that never kills', () => {
  for (const input of [soma, strun]) {
    const plain = defined(price(input, bombard));
    assert.equal(price(input, bombard, { giveUp: plain / 10 }), null);
  }
});

/** The walk's cases: small candidate lists, so every build can also be priced in full. */
const rifle = ['Serration', 'Galvanized Chamber', 'Stormbringer', 'Vital Sense', 'Point Strike', 'Primed Cryo Rounds', 'Infected Clip', 'Hellfire', 'Critical Delay', 'Hunter Munitions', 'Galvanized Aptitude'];
const shotgun = ['Primed Point Blank', 'Galvanized Hell', 'Primed Charged Shell', 'Galvanized Savvy', 'Primed Ravage', 'Blunderbuss', 'Contagious Spread', 'Chilling Grasp', 'Incendiary Coat', 'Critical Deceleration'];
const pistol = ['Hornet Strike', 'Galvanized Diffusion', 'Convulsion', 'Lethal Torrent', 'Primed Pistol Gambit', 'Primed Target Cracker', 'Pathogen Rounds', 'Deep Freeze', 'Scorch', 'Galvanized Shot'];
type Case = Pick<BruteForcePlan, 'weapon' | 'enemy' | 'level' | 'objective' | 'candidates'> & { arcane?: string };
const cases: Case[] = [
  { weapon: 'Soma Prime', enemy: 'Bombard', level: 150, objective: 'ttk', candidates: rifle },
  { weapon: 'Hek', enemy: 'Heavy Gunner', level: 100, objective: 'kpm', candidates: shotgun },
  { weapon: 'Lex Prime', enemy: 'Corpus Tech', level: 120, objective: 'dps', candidates: pistol },
  { weapon: 'Hek', enemy: 'Bombard', level: 150, objective: 'group', candidates: shotgun.slice(0, 10) },
  // An on-kill arcane, a build-up arcane and an on-reload buff: their probe fights need the real kill times.
  { weapon: 'Soma Prime', enemy: 'Bombard', level: 150, objective: 'ttk', candidates: rifle.slice(0, 10), arcane: 'Primary Merciless' },
  { weapon: 'Soma Prime', enemy: 'Bombard', level: 150, objective: 'ttk', candidates: rifle.slice(0, 10), arcane: 'Primary Blight' },
  { weapon: 'Hek', enemy: 'Bombard', level: 150, objective: 'ttk', candidates: [...shotgun.slice(0, 9), 'Chilling Reload'] },
];
// One real plan carries the rest of the fields; the cases replace what they are about.
const plan = planBruteForce(snapshot, { weapon: 'Soma Prime', enemy: 'Bombard', level: 150, fixed: rifle.slice(0, 8) });
const line = (entry: { score: number; mods: { name: string }[] }): string => `${String(entry.score)} ${entry.mods.map((mod) => mod.name).join(',')}`;
for (const { arcane, ...of } of cases) {
  const name = [of.weapon, of.objective, arcane, of.candidates.at(-1)].filter(Boolean).join(', ');
  void test(`the walk keeps the same builds, orders and scores as one that prices every build: ${name}`, () => {
    const walked: BruteForcePlan = { ...plan, ...of, fixed: [], exilus: null, freeSlots: 5, base: arcane ? { arcanes: [arcane] } : {} };
    // A list longer than the tree never fills, so nothing in this walk gives up.
    const every = runShard(snapshot, walked, { limit: 1_000_000 });
    assert.ok(every.top.length > 30, 'the tree holds more builds than the walk keeps');
    assert.deepEqual(runShard(snapshot, walked, { limit: 10 }).top.map(line), every.top.slice(0, 10).map(line));
  });
}

void test('a bar only turns scores under it into -Infinity', () => {
  const score = makeScorer(snapshot, 'Soma Prime', {}, { scaled: bombard, objective: 'ttk', attenuation: undefined, mode: 'steady', kills: 10 });
  const mods = soma.mods.map((mod) => (typeof mod === 'string' ? { name: mod } : mod));
  const plain = score(mods, null);
  assert.equal(score(mods, null, plain), plain);
  assert.equal(score(mods, null, plain * 10), -Infinity);
});

/** A fixed pseudo-random sequence (mulberry32), so a failure names a build that can be run again. */
function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The early stop rests on a measured margin, not on a proof: a change to the estimate that lets a
// run beat its best case by more than the margin must fail here.
void test('no run is dropped while its real mean is within the limit (random builds)', () => {
  const next = sequence(357);
  const pick = <T>(list: T[]): T => list[Math.floor(next() * list.length)];
  const targets = [bombard, target('Heavy Gunner', 100), target('Corpus Tech', 120), target('Butcher', 30)];
  const weapons = ['Soma Prime', 'Hek', 'Tigris Prime', 'Lex Prime', 'Amprex', 'Ignis Wraith', 'Torid', 'Phantasma', 'Convectrix', 'Kuva Brakk'];
  for (let i = 0; i < 200; i++) {
    const weapon = pick(weapons);
    const pool = searchableMods(snapshot, snapshot.weapons[weapon]).map((mod) => mod.name);
    const input = build(weapon, ...new Set(Array.from({ length: 8 }, () => pick(pool))));
    const on = pick(targets);
    const plain = price(input, on);
    if (plain === null) continue;
    assert.equal(price(input, on, { giveUp: plain }), plain, `${weapon}: ${input.mods.map((mod) => (typeof mod === 'string' ? mod : mod.name)).join(', ')}`);
  }
});
