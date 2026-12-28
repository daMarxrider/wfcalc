// The room bound prices a pull from the build at its on-kill caps (damage.ts pullCeiling), as the run bound does. A long
// fight of the room's run falls below the stacks it starts with (#441), so the same builds must get no room bound either.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { mostSteadyRoom } from '../src/engine/damage.ts';
import { missionOptions } from '../src/engine/room.ts';

const snapshot = loadSnapshot();
const bombard = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 150);
const mods = (...names: string[]): { name: string }[] => names.map((name) => ({ name }));
const mission = missionOptions({ layouts: 1 });

/** The most the build's steady room can score, as far as that is proven: Infinity when nothing is claimed. */
const most = (input: Build): number => mostSteadyRoom(snapshot, resolveBuild(snapshot, input), bombard, { steadyStatus: true, kills: 10, input, mission });

const ENERVATE = ['Secondary Enervate'];
const PISTOL = mods('Galvanized Diffusion', 'Lethal Torrent', 'Hornet Strike', 'Primed Pistol Gambit', 'Primed Target Cracker');

void test('no room bound when fewer on-kill stacks than the run starts with fire slower (Gorgon Frenzy counted on)', () => {
  assert.equal(most({ weapon: 'Gorgon', mods: mods('Serration', 'Gorgon Frenzy', 'Split Chamber'), conditions: { onKill: true } }), Infinity);
});

void test('no room bound when fewer stacks crit more (Secondary Enervate with Galvanized Diffusion, stack mode max)', () => {
  assert.equal(most({ weapon: 'Lex Prime', mods: PISTOL, arcanes: ENERVATE, stackMode: 'max' }), Infinity);
});

void test('no room bound when the crit chance peaks between two stack counts (the same pair on a projectile pistol)', () => {
  assert.equal(most({ weapon: 'Acrid', mods: PISTOL, arcanes: ENERVATE }), Infinity);
});

void test('stacks that only raise keep their room bound, whatever the run starts with', () => {
  const chamber: Build = { weapon: 'Soma Prime', mods: mods('Serration', 'Galvanized Chamber') };
  for (const input of [chamber, { ...chamber, conditions: { onKill: 2 } }, { ...chamber, stackMode: 'max' as const }]) {
    assert.ok(most(input) < Infinity, JSON.stringify(input));
  }
});

/**
 * A melee weapon whose room can have a bound: no reach or follow-through, no crit chance and 10% status of its own. The
 * placeholder the export gives Dark Split-Sword was one until #463 gave that weapon its real stats.
 */
const skana = snapshot.weapons.Skana;
const stats = { ...skana.stats, critChance: 0, statusChance: 0.1 };
snapshot.weapons['Test Blade'] = { ...skana, id: 'Test Blade', name: 'Test Blade', stats, modes: [{ name: 'Normal Attack', stats, trigger: null }] };

/** That weapon, one on-kill mod and a riven with this negative (percent). */
const withNegative = (mod: string, malus: string, value: number): Build => ({ weapon: 'Test Blade', mods: mods(mod), riven: { stats: ['damage', 'crit-chance'], malus, values: { [malus]: value } } });

void test('no room bound where crits deal less than a normal hit until the on-kill stacks are up', () => {
  assert.ok(most(withNegative('Galvanized Steel', 'crit-damage', -10)) < Infinity);
  const weak = withNegative('Galvanized Steel', 'crit-damage', -90);
  assert.equal(most(weak), Infinity);
  assert.equal(most({ ...weak, conditions: { onKill: 2 } }), Infinity, 'also for a run that starts with stacks');
});

void test('no room bound where only the on-kill stacks give a status chance', () => {
  assert.ok(most(withNegative('Galvanized Elementalist', 'status-chance', -10)) < Infinity);
  const none = withNegative('Galvanized Elementalist', 'status-chance', -140);
  assert.equal(most(none), Infinity);
  assert.equal(most({ ...none, conditions: { onKill: 2 } }), Infinity, 'also for a run that starts with stacks');
});

/** Every damage falloff in the weapon data, wherever it sits. */
function falloffsIn(value: unknown): { start: number; end: number; reduction: number }[] {
  if (typeof value !== 'object' || value === null) return [];
  const here = 'reduction' in value ? [value as { start: number; end: number; reduction: number }] : [];
  return [...here, ...Object.values(value).flatMap(falloffsIn)];
}

// The room bound counts no target above full damage (docs/performance_research.md, appendix D, A5). A data update must not break that.
void test('no falloff in the weapon data raises damage', () => {
  const falloffs = falloffsIn(snapshot.weapons);
  assert.ok(falloffs.length > 800, String(falloffs.length));
  for (const { start, end, reduction } of falloffs) assert.ok(reduction >= 0 && reduction <= 1 && end >= start, JSON.stringify({ start, end, reduction }));
});
