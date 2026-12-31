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
const CHANCES = { critChance: 0.3, critMultiplier: 2.2, statusChance: 0.45, multishot: 1.5 };
const made = snapshot([
  // Every status that ticks: Slash, Gas and Blast from the weapon, the others from the mods. All shares differ.
  weapon({ impact: 12, slash: 31, gas: 17, blast: 9, ...CHANCES }, { name: 'Mixed' }),
  // Its own Toxin goes last in the element order.
  weapon({ slash: 25, toxin: 20, ...CHANCES }, { name: 'Toxic' }),
  // Two statuses that tick together and as hard, each with its largest share: together over all rolls, so the cap on them binds.
  weapon({ gas: 500, electricity: 500, ...CHANCES }, { name: 'Halves' }),
], MODS, [enemy('Shielded', false), enemy('Bypassed', true)]);
// Every type that ticks does something else to the target, so a tick taken for another type shows.
const world = { ...made, modifiers: { ...made.modifiers, heat: { Corpus: -25 }, toxin: { Corpus: 30 }, electricity: { Corpus: 10 }, gas: { Corpus: 12 }, blast: { Corpus: -40 } } };

function numbersOf({ direct, dot, parts, heatPerSecond, spread }: PullCeiling): number[] {
  const { chain, tick, burst, blastProcs } = defined(spread);
  return [direct.health, direct.shield, direct.bypass, dot.health, dot.shield, defined(parts).length, heatPerSecond.health, heatPerSecond.shield, chain, tick, burst, blastProcs];
}

const PINNED: [string, string, string, number[]][] = [
  ['Mixed', '', 'Shielded', [118.31121300084753, 145.8770541980937, 0, 110.07081211542936, 124.75322372265848, 3, 0, 0, 43.959279345963495, 7.403736493587482, 12.990034321880488, 0.10177068723702666]],
  ['Mixed', 'Heat', 'Shielded', [210.061672868457, 242.61769255596957, 0, 59.693538055149865, 65.21669368300864, 3, 18.775044784306925, 22.792493595880977, 25.07092760839186, 4.222511024384773, 7.408497476751647, 0.05320221423858055]],
  ['Mixed', 'Toxin', 'Shielded', [233.1349743126863, 295.2472412052713, 0, 219.4159146755407, 278.97877688915645, 3, 0, 0, 24.291223881013693, 4.091191288791657, 7.178093832055171, 0.05623692164612881]],
  ['Mixed', 'Electricity', 'Shielded', [204.0835252454609, 256.7711010802276, 0, 182.42899202985305, 229.2899541805541, 3, 0, 0, 143.68688397969345, 23.99304817456896, 7.612307447604821, 0.05963877701980768]],
  ['Mixed', 'Heat + Cold', 'Shielded', [214.04138841687632, 272.66341982752823, 0, 48.42720928323487, 55.886924492678105, 3, 0, 0, 17.249843793985672, 2.9052636873571127, 57.446008125958734, 0.45006191524490924]],
  ['Mixed', 'Cold + Toxin + Heat', 'Shielded', [907.8840525348774, 442.042080160601, 0, 84.58959597357872, 37.32963258110437, 3, 26.433447964057766, 13.046282531233029, 35.297442320937144, 5.9448873077537865, 10.43044822493599, 0.03045261876783616]],
  ['Mixed', 'Heat + Electricity + Toxin', 'Shielded', [407.02558344198445, 522.8463767275548, 0, 115.25498888855648, 146.542222691776, 3, 0, 0, 12.759715915026854, 2.1490246376517965, 3.7705155803211143, 0.02954018075232047]],
  ['Mixed', 'Toxin + Viral + Impact', 'Shielded', [643.8983218024692, 397.28500013801823, 0, 331.1210339843403, 199.9368561542316, 3, 0, 0, 36.657938783156915, 6.17402567072511, 10.832477011621611, 0.04030354365696512]],
  ['Mixed', 'Toxin', 'Bypassed', [233.1349743126863, 145.8770541980937, 114.8237613118388, 219.4159146755407, 68.93671899113036, 1, 0, 0, 24.291223881013693, 4.091191288791657, 7.178093832055171, 0.05623692164612881]],
  ['Mixed', 'Toxin + Viral + Impact', 'Bypassed', [643.8983218024692, 247.91481313084066, 239.52719225059786, 331.1210339843403, 49.40515913922211, 1, 0, 0, 36.657938783156915, 6.17402567072511, 10.832477011621611, 0.04030354365696512]],
  ['Toxic', '', 'Shielded', [85.19525475896856, 107.42579666292293, 0, 107.94782193625122, 126.52222736770658, 3, 0, 0, 0, 0, 0, 0]],
  ['Toxic', 'Cold', 'Shielded', [328.62895144776036, 149.86975285001097, 0, 90.86769893497348, 31.68283420622697, 3, 0, 0, 0, 0, 0, 0]],
  ['Toxic', 'Heat + Cold', 'Bypassed', [150.3199671218065, 136.0248246386647, 43.53098695511107, 46.87860551295891, 24.944513454109988, 1, 0, 0, 0, 0, 34.27909890820062, 0.41179245283018867]],
  ['Toxic', 'Electricity + Heat', 'Shielded', [199.31231233019082, 255.86001548180354, 0, 41.769411148247144, 48.956605511083566, 3, 0, 0, 0, 0, 0, 0]],
  ['Halves', '', 'Shielded', [1768.6748454556252, 2337.0494026802476, 0, 2332.534118029647, 3089.240380542755, 3, 0, 0, 2332.534118029647, 389.0410956259973, 0, 0]],
  ['Halves', '', 'Bypassed', [1768.6748454556252, 2337.0494026802476, 0, 2332.534118029647, 3089.240380542755, 3, 0, 0, 2332.534118029647, 389.0410956259973, 0, 0]],
];

for (const [name, mods, target, expected] of PINNED) {
  void test(`the ceiling of ${name} with ${mods || 'no mods'} against ${target}`, () => {
    const scaled = scaleTarget(world, {}, world.enemies[target], 1);
    const order = mods ? mods.split(' + ').map((one) => ({ name: one })) : [];
    const [{ most }] = defined(defined(orderCeilings(world, { weapon: name, base: {}, kills: 5, attenuation: null }, scaled))([order], null, 100));
    numbersOf(most).forEach((number, i) => { close(number, expected[i], 1e-12); });
  });
}
