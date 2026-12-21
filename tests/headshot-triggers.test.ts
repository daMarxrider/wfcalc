/**
 * Effects that head hits trigger (weapon traits, mods, arcanes, Incarnon perks) in the default
 * "custom" stack mode: with head hits on they count at their cap like in "max", without a switch
 * per source; with body hits they stay off. Kill triggers still need their switch.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';

const snapshot = loadSnapshot();
const resolve = (build: Partial<Build> & { weapon: string }) => resolveBuild(snapshot, { mods: [], ...build });

/** The stacks the build counts for one source, and its cap. */
function stacksOf(build: Partial<Build> & { weapon: string }, source: string): { stacks: number; cap: number } {
  const found = resolve(build).conditionalSources.find((entry) => entry.name === source);
  assert.ok(found, `${source} is not a conditional source of ${build.weapon}`);
  return { stacks: found.stacks, cap: found.cap };
}

// [label, build, source]: one of each kind and each head-hit condition name in the data.
const HEAD_HIT_SOURCES: [string, Partial<Build> & { weapon: string }, string][] = [
  ['weapon trait: Dual Toxocyst Frenzy', { weapon: 'Dual Toxocyst' }, 'Dual Toxocyst'],
  ['stacking weapon trait: Knell Death Knell (3x)', { weapon: 'Knell' }, 'Knell'],
  ['weapon trait: Tenet Spirex Bullseye Reload (2x)', { weapon: 'Tenet Spirex' }, 'Tenet Spirex'],
  ['warframe arcane: Arcane Rage', { weapon: 'Braton', warframeArcanes: ['Arcane Rage'] }, 'Arcane Rage'],
  ['warframe arcane: Arcane Precision', { weapon: 'Lex', warframeArcanes: ['Arcane Precision'] }, 'Arcane Precision'],
  ['stacking weapon arcane: Primary Crux (10x)', { weapon: 'Braton', arcanes: ['Primary Crux'] }, 'Primary Crux'],
  ['mod with Infinite Ammo: Brain Storm', { weapon: 'Grakata', mods: ['Brain Storm'] }, 'Brain Storm'],
  ['mod with aiming: Argon Scope', { weapon: 'Braton', mods: ['Argon Scope'], conditions: { aiming: true } }, 'Argon Scope'],
  ['mod "on weak point hits with primary fire": Pain Points', { weapon: 'Athodai', mods: ['Pain Points'] }, 'Pain Points'],
  ['Incarnon perk: Neurotoxin', { weapon: 'Dual Toxocyst', incarnon: ['EVO4:1'] }, 'Incarnon: Neurotoxin'],
  ['stacking Incarnon perk: Headcracker (10x)', { weapon: 'Furis', incarnon: ['EVO4:0'] }, 'Incarnon: Headcracker'],
  ['Incarnon perk "consecutive weak point hits": Sequential Skullbuster', { weapon: 'Onos', incarnon: ['EVO5:0'] }, 'Incarnon: Sequential Skullbuster'],
  ['Incarnon perk "burst headshots": Precision\'s Payoff', { weapon: 'Zylok', incarnon: ['EVO2:0'] }, 'Incarnon: Precision\'s Payoff'],
  ['Incarnon perk "2 headshots within 2 seconds": Lingering Judgement', { weapon: 'Phenmor', incarnon: ['EVO5:2'] }, 'Incarnon: Lingering Judgement'],
];

for (const [label, build, source] of HEAD_HIT_SOURCES) {
  void test(`custom, head hits: ${label} is on at its cap, as in max mode`, () => {
    const custom = stacksOf({ ...build, hit: 'head' }, source);
    assert.ok(custom.cap >= 1);
    assert.equal(custom.stacks, custom.cap);
    assert.equal(stacksOf({ ...build, hit: 'head', stackMode: 'max' }, source).stacks, custom.stacks);
  });

  void test(`custom, body hits: ${label} stays off`, () => {
    assert.equal(stacksOf({ ...build, hit: 'body' }, source).stacks, 0);
  });
}

void test('custom, head hits: Dual Toxocyst fires as in max mode (Frenzy x2.5 Fire Rate, +100% Toxin, Infinite Ammo)', () => {
  const body = resolve({ weapon: 'Dual Toxocyst', hit: 'body' });
  const custom = resolve({ weapon: 'Dual Toxocyst', hit: 'head' });
  const max = resolve({ weapon: 'Dual Toxocyst', hit: 'head', stackMode: 'max' });
  assert.ok(Math.abs(custom.fireRate - body.fireRate * 2.5) < 1e-9, `${String(custom.fireRate)} != 2.5 x ${String(body.fireRate)}`);
  assert.ok((custom.damage.perProjectile.toxin ?? 0) > 0);
  assert.equal(body.damage.perProjectile.toxin ?? 0, 0);
  assert.deepEqual(custom.ammo.buffs.map((buff) => buff.name), ['Dual Toxocyst']);
  assert.equal(custom.fireRate, max.fireRate);
  assert.equal(custom.burstDps, max.burstDps);
});

void test('custom, head hits: "headshot: true" turns the head-hit triggers on too', () => {
  assert.equal(stacksOf({ weapon: 'Knell', headshot: true }, 'Knell').stacks, 3);
});

void test('custom, head hits: the player can still turn a head-hit trigger off or pick fewer stacks', () => {
  assert.equal(stacksOf({ weapon: 'Knell', hit: 'head', sourceStacks: { Knell: 0 } }, 'Knell').stacks, 0);
  assert.equal(stacksOf({ weapon: 'Knell', hit: 'head', sourceStacks: { Knell: 1 } }, 'Knell').stacks, 1);
  assert.equal(stacksOf({ weapon: 'Knell', hit: 'head', conditions: { onWeakPointHit: 0 } }, 'Knell').stacks, 0);
  assert.equal(stacksOf({ weapon: 'Knell', hit: 'head', conditions: { onWeakPointHit: false } }, 'Knell').stacks, 0);
  assert.equal(stacksOf({ weapon: 'Knell', hit: 'head', conditions: { onWeakPointHit: 2 } }, 'Knell').stacks, 2);
});

void test('custom, head hits: an aiming head-hit mod still needs the aiming switch (Argon Scope)', () => {
  assert.equal(stacksOf({ weapon: 'Braton', mods: ['Argon Scope'], hit: 'head' }, 'Argon Scope').stacks, 0);
});

void test('custom, head hits: kill triggers still need their switch (Athodai Overdrive, Primary Deadhead)', () => {
  assert.equal(stacksOf({ weapon: 'Athodai', hit: 'head' }, 'Athodai').stacks, 0);
  assert.equal(stacksOf({ weapon: 'Braton', arcanes: ['Primary Deadhead'], hit: 'head' }, 'Primary Deadhead').stacks, 0);
  assert.equal(stacksOf({ weapon: 'Braton', arcanes: ['Primary Deadhead'], hit: 'head', conditions: { onWeakPointKill: 2 } }, 'Primary Deadhead').stacks, 2);
});

void test('custom, head hits: the head-hit part of a mod counts, its kill part needs its switch (Galvanized Scope)', () => {
  const crit = (conditions: Build['conditions']) => resolve({ weapon: 'Braton', mods: ['Galvanized Scope'], hit: 'head', quantize: false, conditions }).critChance;
  const base = resolve({ weapon: 'Braton', hit: 'head', quantize: false }).critChance;
  // +120% while aiming after a head hit; each weak-point kill adds +40%, up to 5x.
  assert.ok(Math.abs(crit({ aiming: true }) - base * 2.2) < 1e-9);
  assert.ok(Math.abs(crit({ aiming: true, onWeakPointKill: 2 }) - base * 3) < 1e-9);
});

/**
 * Frenzy's +100% Toxin joins the elements like a ninth elemental mod, after the eight slots (wiki:
 * Dual Toxocyst, "additive with elemental mods, and will combine with elemental mods"; a combined
 * element holding Toxin takes it in).
 */
void test('Dual Toxocyst Frenzy: its Toxin combines after the modded elements (wiki)', () => {
  const elements = (mods: string[]) => Object.entries(resolve({ weapon: 'Dual Toxocyst', mods, hit: 'head' }).damage.perProjectile)
    .filter(([type, amount]) => (amount ?? 0) > 0 && !['impact', 'puncture', 'slash'].includes(type)).map(([type]) => type).sort();
  assert.deepEqual(elements([]), ['toxin']);
  assert.deepEqual(elements(['Heated Charge']), ['gas']);
  assert.deepEqual(elements(['Deep Freeze', 'Pathogen Rounds']), ['viral']);
  assert.deepEqual(elements(['Heated Charge', 'Deep Freeze']), ['blast', 'toxin']);
  assert.deepEqual(elements(['Heated Charge', 'Deep Freeze', 'Convulsion']), ['blast', 'corrosive']);
  assert.deepEqual(elements(['Deep Freeze', 'Pathogen Rounds', 'Heated Charge']), ['heat', 'viral']);
});
