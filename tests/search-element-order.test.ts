/** The quick search's order of elemental mods (#446): every mod that adds an element takes part, by its data and not by its name. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { search, type SearchRequest } from '../src/engine/search.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import type { ModData, Snapshot } from '../src/types.ts';
import { close, defined, mod } from './builders.ts';

const real = loadSnapshot();
/** The real data with these mods only, so the search has nothing else to pick. */
const only = (mods: ModData[]): Snapshot => ({ ...real, mods: Object.fromEntries(mods.map((entry) => [entry.name, entry])) });
const named = (names: string[]): ModData[] => names.map((name) => defined(real.mods[name], name));

const permutations = (names: string[]): string[][] => (names.length < 2 ? [names] : names.flatMap((name, i) => permutations([...names.slice(0, i), ...names.slice(i + 1)]).map((rest) => [name, ...rest])));

const target = { enemy: 'Lancer', level: 100 };
function dpsOf(snapshot: Snapshot, weapon: string, names: string[]): number {
  const resolved = resolveBuild(snapshot, { weapon, mods: names.map((name) => ({ name })) });
  return hitEnemy(snapshot, resolved, scaleEnemy(snapshot, defined(snapshot.enemies[target.enemy]), target.level, {}), {}).totalDps;
}

/** The search's order of `mods`, all of them fixed in the order given. */
function ordered(mods: ModData[], weapon: string, extra: Partial<SearchRequest> = {}): { names: string[]; dps: number; snapshot: Snapshot } {
  const snapshot = only(mods);
  const [build] = search(snapshot, { ...target, weapon, objective: 'dps', limit: 1, mustInclude: mods.map((entry) => entry.name), ...extra }).builds;
  return { names: build.mods.map((entry) => entry.name), dps: build.totalDps, snapshot };
}

/** The search ends on the best of all orders, and that is better than the order it was given. */
function assertBestOrder(mods: ModData[], weapon: string): string[] {
  const { names, dps, snapshot } = ordered(mods, weapon);
  const given = mods.map((entry) => entry.name);
  const best = Math.max(...permutations(given).map((order) => dpsOf(snapshot, weapon, order)));
  assert.ok(best > dpsOf(snapshot, weapon, given) * 1.01, 'the premise: the given order is not the best one');
  close(dps, best);
  return names;
}

void test('a pistol with Toxin, Heat and Electricity mods gets Corrosive + Heat against Grineer, not Gas + Electricity', () => {
  const names = assertBestOrder(named(['Pathogen Rounds', 'Primed Heated Charge', 'Convulsion']), 'Lex Prime');
  assert.equal(names[2], 'Primed Heated Charge', names.join(', '));
});

void test('six elemental mods are ordered too', () => {
  assertBestOrder(named(['Pathogen Rounds', 'Pistol Pestilence', 'Primed Heated Charge', 'Scorch', 'Convulsion', 'Jolt']), 'Lex Prime');
});

void test('a mod without an element keeps its slot', () => {
  const names = assertBestOrder(named(['Pathogen Rounds', 'Hornet Strike', 'Primed Heated Charge', 'Convulsion']), 'Lex Prime');
  assert.equal(names[1], 'Hornet Strike', names.join(', '));
});

void test('an order that no longer fits the capacity is not taken', () => {
  // One naramon slot halves the first naramon mod: 16 -> 8 for the Heat mod, 11 -> 6 for the others.
  const mods = [mod('Heat Mod', 10, ['+165% Heat']), mod('Toxin Mod', 5, ['+90% Toxin']), mod('Electricity Mod', 5, ['+90% Electricity'])]
    .map((entry) => ({ ...entry, classes: ['Pistol'], polarity: 'naramon', baseDrain: 6 }));
  const lex = { ...defined(real.weapons['Lex Prime']), polarities: ['naramon'] };
  const snapshot = { ...only(mods), weapons: { 'Lex Prime': lex } };
  const request: SearchRequest = { ...target, weapon: 'Lex Prime', objective: 'dps', limit: 1, maxForma: 0, mustInclude: mods.map((entry) => entry.name) };
  const roomy = search(snapshot, { ...request, capacity: 60 }).builds[0];
  assert.equal(roomy.mods[2].name, 'Heat Mod', 'the premise: with room to spare the Heat mod goes last');
  const tight = search(snapshot, { ...request, capacity: 30 }).builds[0];
  assert.ok(tight.fits, `${String(tight.capacityUsed)} of ${String(tight.capacity)}`);
  assert.equal(tight.capacityUsed, 30);
});
