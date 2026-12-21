/**
 * Update 45's new and reworked weapon mods (#185, #187): the shipped cards, the mechanics on
 * made-up weapons (mod text through the real parser, builders.ts mod), and the GPU proxy.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { gpuPlan, scoreCombinations } from '../src/engine/bruteforce.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { gpuModel } from '../src/engine/gpu-model.ts';
import { CH, STRIDE, proxyScore } from '../src/web/gpu-search.js';
import type { Effect, EnemyData, Snapshot } from '../src/types.ts';
import { loadSnapshot } from '../src/data.ts';
import { close, defined, mod, snapshot, weapon } from './builders.ts';

const bombard: EnemyData = {
  id: 'Bombard', name: 'Bombard', faction: 'grineer', healthClass: 'Grineer', kind: 'Grineer', baseLevel: 1,
  health: 300, shield: 0, armor: 500,
  pools: [
    { type: 'Alloy Armor', category: 'armor', amount: 500 },
    { type: 'Cloned Flesh', category: 'health', amount: 300 },
  ],
  toxinBypassesShields: true,
};

const build = (snap: Snapshot, mods: Build['mods'], extra: Partial<Build> = {}) =>
  resolveBuild(snap, { weapon: 'Test Weapon', mods, quantize: false, ...extra });

/** The shipped snapshot's parsed cards (DE's Public Export text), as target, value and condition. */
const SHIPPED: [string, string[]][] = [
  ['Piercing Caliber', ['element:puncture 1.8', 'punctureStacks 1']],
  ['Bore', ['element:puncture 1.8', 'punctureStacks 1']],
  ['Breach Loader', ['element:puncture 1.8', 'punctureStacks 1']],
  ['Auger Strike', ['element:puncture 1.8', 'punctureStacks 1']],
  ['Focus Fire', ['weakPointDamage 1.8', 'element:electricity 0.6']],
  ['Exploitation', ['weakPointDamage 3 mercyOpen']],
  ['Death Sender', ['weakPointDamage 3 mercyOpen']],
  ['Final Mercy', ['weakPointDamage 3 mercyOpen']],
  ['Point Attraction', []],
  ['Caustic Induction', ['element:corrosive 0.6', 'fireRate 0.4']],
  ['Kinbound Hornet Strike', ['baseDamage 2.2', 'factionDamage:sentient 0.33']],
  ['Elemental Focus', ['statusChance 0.12']],
];
const line = (effect: Effect): string => {
  const axis = [effect.target, effect.element, effect.faction].filter(Boolean).join(':');
  return [axis, String(Number(effect.value.toFixed(4))), effect.condition].filter(Boolean).join(' ');
};
void test('shipped snapshot: Update 45 mods parse fully', () => {
  const shipped = loadSnapshot();
  for (const [name, expected] of SHIPPED) {
    const card = defined(shipped.mods[name], name);
    assert.equal(card.partial, false, `${name} is partial`);
    assert.deepEqual(card.effects.map(line), expected, name);
  }
  // Point Attraction's Void status pulls bullets in: real, but nothing for kill speed.
  assert.equal(shipped.mods['Point Attraction'].outOfScopeLines.length, 1);
});

// #185: the reworked Puncture mods add a 6th Puncture stack, so +30% crit chance instead of +25%.
void test('Piercing Caliber raises the Puncture cap to 6 stacks in the simulation and the estimate', () => {
  const pierce = weapon({ puncture: 100, statusChance: 1, fireRate: 10, magazineSize: 1000, reloadTime: 0, critChance: 0.2, critMultiplier: 3 });
  const caliber = mod('Piercing Caliber', 5, ['+180% Puncture', 'Increase max stacks of Puncture Status by +1']);
  const plainPuncture = mod('Plain Puncture', 5, ['+180% Puncture']);
  const snap = snapshot([pierce], [caliber, plainPuncture], [bombard]);
  const scaled = scaleEnemy(snap, bombard, 200);
  assert.equal(build(snap, ['Piercing Caliber']).punctureCapBonus, 1);
  // "+1" at every rank: rank 0 still adds a whole stack.
  assert.equal(build(snap, [{ name: 'Piercing Caliber', rank: 0 }]).punctureCapBonus, 1);
  const fight = (name: string, options: Parameters<typeof hitEnemy>[3]) => hitEnemy(snap, build(snap, [name]), scaled, options);
  close(defined(fight('Plain Puncture', { simulate: true }).simulation).atEnd.puncture, 5);
  close(defined(fight('Piercing Caliber', { simulate: true }).simulation).atEnd.puncture, 6);
  for (const options of [{ simulate: true }, { steadyStatus: true }]) {
    assert.ok(defined(fight('Piercing Caliber', options).timeToKill) < defined(fight('Plain Puncture', options).timeToKill), JSON.stringify(options));
  }
});

// #187: Exploitation's weak point bonus needs a target open to a Mercy Kill; "max" stacks never assume it.
void test('mercyOpen: the mercy mods count only with the switch on, even at max stacks', () => {
  const snap = snapshot([weapon({ impact: 100 })], [mod('Exploitation', 3, ['+300% Weakpoint Damage to enemies open to Mercy Kills'])]);
  assert.equal(defined(snap.mods.Exploitation.effects[0]).condition, 'mercyOpen');
  const bonus = (extra: Partial<Build>) => build(snap, ['Exploitation'], { hit: 'head', ...extra }).weakPointDamageBonus;
  close(bonus({}), 0);
  close(bonus({ stackMode: 'max' }), 0);
  close(bonus({ conditions: { mercyOpen: true } }), 3);
  close(bonus({ stackMode: 'max', conditions: { mercyOpen: true } }), 3);
});

// #187: Caustic mods add Corrosive outright, like Atomic Fallout's Radiation: it never pairs.
void test('Caustic Induction adds Corrosive beside the elements the other mods combine', () => {
  const snap = snapshot([weapon({ impact: 100 })], [
    mod('Caustic Induction', 3, ['+60% Corrosive', '+40% Fire Rate']),
    mod('Hellfire', 5, ['+90% Heat']), mod('Infected Clip', 5, ['+90% Toxin']), mod('Stormbringer', 5, ['+90% Electricity']),
  ]);
  const types = (mods: string[]) => build(snap, mods).damage.perProjectile;
  // Toxin + Electricity make Corrosive too: one Corrosive total.
  close(types(['Caustic Induction', 'Infected Clip', 'Stormbringer']).corrosive ?? 0, 100 * (0.6 + 0.9 + 0.9));
  // Heat has nothing to pair with: it stays Heat, the Corrosive stays Corrosive.
  const heat = types(['Caustic Induction', 'Hellfire']);
  close(heat.corrosive ?? 0, 60);
  close(heat.heat ?? 0, 90);
  // Heat and Toxin pair into Gas wherever the Caustic mod sits: its Corrosive takes no place in the order.
  for (const order of [['Caustic Induction', 'Hellfire', 'Infected Clip'], ['Hellfire', 'Caustic Induction', 'Infected Clip'], ['Hellfire', 'Infected Clip', 'Caustic Induction']]) {
    const mixed = types(order);
    close(mixed.gas ?? 0, 180);
    close(mixed.corrosive ?? 0, 60);
    assert.equal(mixed.heat ?? 0, 0, order.join(', '));
  }
});

const aura = { category: 'Aura', classes: ['Aura'] };

// #187: an aura among the frame mods buffs the weapon like a mod; class-scoped ones are left out.
// Assumption: Elemental Focus adds to the status chance mods (same bucket as Rifle Aptitude).
void test('Elemental Focus in the frame mods adds +12% Status Chance; Rifle Amp is ignored with a warning', () => {
  const snap = snapshot([weapon({ impact: 100, statusChance: 0.2 })], [
    mod('Elemental Focus', 5, ['Squad Receives +12% Status Chance'], aura),
    mod('Rifle Amp', 5, ['Squad receives +27% Rifle Damage'], aura),
  ]);
  close(build(snap, [], { frameMods: ['Elemental Focus'] }).statusChance, 0.2 * 1.12);
  close(build(snap, [], { frameMods: [{ name: 'Elemental Focus', rank: 2 }] }).statusChance, 0.2 * (1 + (0.12 * 3) / 6));
  const amp = build(snap, [], { frameMods: ['Rifle Amp'] });
  close(amp.damage.projectileTotal, 100);
  assert.ok(amp.warnings.some((line) => line.includes('Rifle Amp')));
});

void test('melee auras (Steel Charge) buff melee weapons only', () => {
  const steelCharge = mod('Steel Charge', 5, ['Squad receives +60% Melee Damage'], aura);
  const sword = weapon({ slash: 100 }, { category: 'melee', type: 'Sword', modClasses: ['Melee'] });
  const onSword = build(snapshot([sword], [steelCharge]), [], { frameMods: ['Steel Charge'] });
  close(onSword.damage.projectileTotal, 160);
  const onRifle = build(snapshot([weapon({ impact: 100 })], [steelCharge]), [], { frameMods: ['Steel Charge'] });
  close(onRifle.damage.projectileTotal, 100);
  assert.ok(onRifle.inactiveConditions.some((line) => line.includes('only buffs melee weapons')));
});

// An aura alone in the frame mods must not reset a typed-in Ability Strength to 100%.
void test('frame mods decide Ability Strength only when one carries Ability Strength', () => {
  const shipped = loadSnapshot();
  const strength = (frameMods: string[]) => resolveBuild(shipped, { weapon: 'Soma Prime', mods: [], buffs: ['roar'], abilityStrength: 200, frameMods });
  assert.equal(strength([]).abilityStrength, 200);
  assert.equal(strength(['Elemental Focus']).abilityStrength, 200);
  assert.equal(strength(['Elemental Focus']).strengthFromFrame, false);
  close(strength(['Elemental Focus', 'Intensify']).abilityStrength, 130);
  assert.equal(strength(['Intensify']).strengthFromFrame, true);
});

// Kinbound Set (wiki): both equipped raise the first stat 25% and Sentient Faction Damage to x1.70 in all.
void test('Kinbound Set: both mods +25% first stat and x1.70 against Sentients; each excludes its plain family', () => {
  const shipped = loadSnapshot();
  const lex = (mods: string[]) => resolveBuild(shipped, { weapon: 'Lex Prime', mods });
  const alone = lex(['Kinbound Hornet Strike']);
  close(alone.bonusTotals.baseDamage, 2.2);
  close(alone.factionBonus.sentient, 0.33);
  const pair = lex(['Kinbound Hornet Strike', 'Kinbound Gunslinger']);
  close(pair.bonusTotals.baseDamage, 2.75);
  close(pair.bonusTotals.fireRate, 1.65);
  close(pair.factionBonus.sentient, 0.7);
  for (const [kinbound, plain] of [['Kinbound Hornet Strike', 'Hornet Strike'], ['Kinbound Gunslinger', 'Gunslinger']]) {
    assert.ok(shipped.mods[kinbound].incompatible.includes(plain), `${kinbound} excludes ${plain}`);
    assert.ok(shipped.mods[plain].incompatible.includes(kinbound), `${plain} excludes ${kinbound}`);
    assert.ok(lex([kinbound, plain]).warnings.some((line) => line.includes('cannot be equipped with')));
  }
});

// The GPU proxy (src/web/gpu-search.js) against the exact ranking on real data, simulated. Without
// the punctureStacks channel the Piercing Caliber builds come out 1-5% slow.
const proxyCases: [string, string, string[][]][] = [
  ['Tiberon Prime', 'Heavy Gunner', [['Piercing Caliber', 'Rifle Aptitude', 'Serration'], ['Piercing Caliber', 'Galvanized Aptitude', 'Split Chamber']]],
  ['Hek', 'Heavy Gunner', [['Breach Loader', 'Shotgun Savvy', 'Primed Point Blank'], ['Caustic Ruinate', 'Primed Point Blank', 'Hell\'s Chamber']]],
  ['Soma Prime', 'Bombard', [['Caustic Induction', 'Infected Clip', 'Stormbringer'], ['Caustic Induction', 'Hellfire', 'Piercing Caliber']]],
  // The Kinbound Set's bonus is the set vector (gpu-search.js SET_VECTOR): one piece alone, then both.
  ['Lex Prime', 'Battalyst', [['Kinbound Hornet Strike', 'Barrel Diffusion', 'Lethal Torrent'], ['Kinbound Hornet Strike', 'Kinbound Gunslinger', 'Barrel Diffusion']]],
];
for (const [weaponName, enemy, builds] of proxyCases) {
  void test(`GPU pre-filter matches the exact score with Update 45 mods: ${weaponName}`, () => {
    const shipped = loadSnapshot();
    const request = { weapon: weaponName, enemy, level: 150, pool: 80, limit: 1, workers: 1, simulate: true, kills: 1 };
    const model = gpuModel(shipped, request, 5);
    for (const mods of builds) {
      const combo = mods.map((entry) => model.candidates.indexOf(entry)).sort((a, b) => a - b);
      assert.ok(combo.every((i) => i >= 0), `${mods.join(', ')} not all in the pool`);
      const exact = defined(scoreCombinations(shipped, gpuPlan(shipped, request), [mods], 1).top[0]).score;
      const ratio = proxyScore(model, combo) / exact;
      assert.ok(Math.abs(ratio - 1) < 0.005, `${mods.join(', ')}: proxy/exact ${String(ratio)}`);
      const stacks = combo.reduce((sum, i) => sum + model.vectors[i * STRIDE + CH.punctureStacks], 0);
      assert.equal(stacks, mods.some((name) => /Piercing Caliber|Breach Loader/.test(name)) ? 1 : 0);
    }
  });
}
