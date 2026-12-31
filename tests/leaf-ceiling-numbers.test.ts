/**
 * The numbers of the cheap ceiling (leaf-ceiling-case.ts) themselves, on a made-up weapon, mods and enemies: that they are never below a
 * build's own is tested elsewhere, and a ceiling that got looser, so slower, would pass there. Written down from the code of 2026-12-31.
 */
import test from 'node:test';
import { orderCeilings } from '../src/engine/leaf-ceiling.ts';
import type { PullCeiling } from '../src/engine/run-bound.ts';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import type { EnemyData } from '../src/types.ts';
import { close, defined, mod, snapshot, weapon } from './builders.ts';

const MODS = [mod('Heat', 5, ['+90% Heat']), mod('Cold', 5, ['+60% Cold']), mod('Toxin', 5, ['+80% Toxin']), mod('Electricity', 5, ['+70% Electricity']), mod('Impact', 5, ['+120% Impact']), mod('Viral', 5, ['+50% Viral'])];
const enemy = (name: string, toxinBypassesShields: boolean): EnemyData => ({
  id: name, name, faction: 'corpus', healthClass: 'Corpus', kind: 'Corpus', baseLevel: 1, health: 5000, shield: 3000, armor: 200, toxinBypassesShields,
  pools: [{ type: 'Flesh', category: 'health', amount: 5000 }, { type: 'Shield', category: 'shield', amount: 3000 }, { type: 'Ferrite Armor', category: 'armor', amount: 200 }],
});
// Every status that ticks: Slash, Gas and Blast from the weapon, the others from the mods. All shares differ.
const world = snapshot([weapon({ impact: 12, slash: 31, gas: 17, blast: 9, critChance: 0.3, critMultiplier: 2.2, statusChance: 0.45, multishot: 1.5 })], MODS, [enemy('Shielded', false), enemy('Bypassed', true)]);

function numbersOf({ direct, dot, parts, heatPerSecond, spread }: PullCeiling): number[] {
  const { chain, tick, burst, blastProcs } = defined(spread);
  return [direct.health, direct.shield, direct.bypass, dot.health, dot.shield, defined(parts).length, heatPerSecond.health, heatPerSecond.shield, chain, tick, burst, blastProcs];
}

const PINNED: [string, string, number[]][] = [
  ['Shielded', '', [121.18138402102014, 149.67834831252694, 0, 106.22689161648721, 119.66228235843992, 3, 0, 0, 39.24935655889597, 6.610479012131679, 21.650057203134146, 0.10177068723702666]],
  ['Shielded', 'Heat', [239.75592594642225, 278.665866123028, 0, 57.50126707174847, 62.55532467304617, 3, 25.033393045742567, 30.38999146117464, 22.384756793207014, 3.7700991289149757, 12.347495794586079, 0.05320221423858055]],
  ['Shielded', 'Toxin', [209.97850389162608, 264.578492164202, 0, 180.69356053563635, 227.694356603927, 3, 0, 0, 21.68859275090508, 3.6528493649925498, 11.963489720091953, 0.05623692164612881]],
  ['Bypassed', 'Toxin', [209.97850389162608, 149.67834831252694, 88.79711987060597, 180.69356053563635, 66.12354283621458, 1, 0, 0, 21.68859275090508, 3.6528493649925498, 11.963489720091953, 0.05623692164612881]],
  ['Shielded', 'Electricity', [199.34181773428955, 250.49111820537593, 0, 169.45584304731275, 212.10813660717824, 3, 0, 0, 130.20624783397952, 21.7414289645502, 12.687179079341371, 0.05963877701980768]],
  ['Shielded', 'Heat + Cold', [280.73167638106816, 360.9889576949179, 0, 50.40874560894318, 58.511298552450214, 3, 0, 0, 15.401646244630063, 2.593985435140279, 95.74334687659788, 0.45006191524490924]],
  ['Shielded', 'Cold + Toxin + Heat', [980.9222929610644, 478.0902537276595, 0, 81.50309036847405, 35.80628140069149, 3, 35.24459728541035, 17.395043374977373, 31.51557350083673, 5.307935096208737, 17.384080374893315, 0.03045261876783616]],
  ['Shielded', 'Heat + Electricity + Toxin', [383.86911302092426, 492.17762768648555, 0, 94.91487589933705, 119.60349630599535, 3, 0, 0, 11.39260349555969, 1.9187719979033895, 6.284192633868524, 0.02954018075232047]],
  ['Bypassed', 'Heat + Electricity + Toxin', [383.86911302092426, 377.27748383481054, 88.79711987060597, 94.91487589933705, 34.733434017899235, 1, 0, 0, 11.39260349555969, 1.9187719979033895, 6.284192633868524, 0.02954018075232047]],
  ['Shielded', 'Toxin + Viral + Impact', [595.1376909753079, 366.616251096949, 0, 272.68504514518503, 163.1826418162891, 3, 0, 0, 32.73030248496153, 5.512522920290276, 18.054128352702683, 0.04030354365696512]],
  ['Bypassed', 'Toxin + Viral + Impact', [595.1376909753079, 251.71610724527386, 184.72283597734372, 272.68504514518503, 47.389028727820296, 1, 0, 0, 32.73030248496153, 5.512522920290276, 18.054128352702683, 0.04030354365696512]],
];

for (const [name, mods, expected] of PINNED) {
  void test(`the ceiling of ${mods || 'no mods'} against ${name}`, () => {
    const scaled = scaleTarget(world, {}, world.enemies[name], 1);
    const order = mods ? mods.split(' + ').map((one) => ({ name: one })) : [];
    const [{ most }] = defined(defined(orderCeilings(world, { weapon: 'Test Weapon', base: {}, kills: 5, attenuation: null }, scaled))([order], null, 100));
    const numbers = numbersOf(most);
    numbers.forEach((number, i) => { close(number, expected[i], 1e-12); });
  });
}
