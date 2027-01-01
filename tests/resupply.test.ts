/**
 * Resupply's extra hit (#450; wiki: Resupply, Extra Hit): a share of every hit as a second one, of the element Cyte-09 picked,
 * with that element's status. And Covenant on a shot that hits the head and explodes (wiki: Covenant).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { runShard, scaleTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build, type ResolvedBuild } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { uncovered } from '../src/engine/leaf-ceiling.ts';
import { simulateKill } from '../src/engine/simulate.ts';
import type { WeaponStats } from '../src/types.ts';
import { planOf, scaledFor } from './leaf-ceiling-check.ts';
import { close, defined, snapshot, weapon } from './builders.ts';

const game = loadSnapshot();
const { abilities } = game;
/** 100 Impact, no crits and no status of its own. */
const PLAIN = { impact: 100, critChance: 0, statusChance: 0 };
const shot = (extra: Partial<Build> = {}, data: Parameters<typeof weapon>[1] = {}, own: Partial<WeaponStats> = PLAIN): ResolvedBuild =>
  resolveBuild({ ...snapshot([weapon(own, data)], []), abilities }, { weapon: 'Test Weapon', mods: [], quantize: false, buffs: ['resupply'], ...extra });
/** A Charger with so much health that it outlives every fight here: no armour, no shields. */
const plain = scaleTarget(game, {}, game.enemies.Charger, 1);
const target = { ...plain, health: 1e9 };
const hit = (build: ResolvedBuild) => hitEnemy(game, build, target);
const rawOf = (build: ResolvedBuild, type: string): number => hit(build).breakdown.find((entry) => entry.type === type)?.raw ?? 0;

void test('the extra hit is 25% of each hit, 50% from a sniper rifle, times Ability Strength', () => {
  assert.deepEqual(shot().extraHit, { type: 'heat', share: 0.25 });
  assert.deepEqual(shot({}, { type: 'Sniper' }).extraHit, { type: 'heat', share: 0.5 });
  assert.deepEqual(shot({ abilityStrength: 200, resupplyElement: 'viral' }).extraHit, { type: 'viral', share: 0.5 });
  assert.equal(shot({ buffs: [] }).extraHit, null);
  close(rawOf(shot(), 'heat'), 25);
  close(rawOf(shot(), 'impact'), 100);
});

void test('it is no part of the weapon: neither its damage nor its elements and status shares change', () => {
  const build = (buffs: string[]): ResolvedBuild => resolveBuild(game, { weapon: 'Soma Prime', mods: [{ name: 'Serration' }, { name: 'Infected Clip' }], buffs });
  assert.deepEqual(build(['resupply']).damage, build([]).damage);
  const share = (buffs: string[]): unknown => hit(build(buffs)).breakdown.filter((entry) => entry.type !== 'heat').map((entry) => [entry.type, entry.procShare]);
  assert.deepEqual(share(['resupply']), share([]));
  // A share of the whole hit, elements included.
  close(rawOf(build(['resupply']), 'heat'), 0.25 * build([]).damage.projectileTotal);
});

void test('a faction bonus counts twice in the extra hit and three times in its ticks', () => {
  const roar = shot({ buffs: ['resupply', 'roar'], frame: 'Rhino', resupplyElement: 'toxin' });
  // The second 1.5 comes with the target, as for every hit.
  close(rawOf(roar, 'toxin'), 25 * 1.5);
  const toxin = defined(hit(roar).dot.find((entry) => entry.type === 'toxin'));
  const taken = 1 + (game.modifiers.toxin[target.enemy.healthClass] ?? 0) / 100;
  close(toxin.damagePerProc / toxin.ticks, ((100 * 1.5) + 1) * 0.5 * 1.5 * taken);
  // One proc a pull, each tick seeded by the extra hit and not by the whole shot.
  close(toxin.dps / toxin.procsPerSecond / toxin.ticks, ((25 * 1.5 * 1.5) + 1) * 0.5 * 1.5 * taken);
});

void test('every hit gives one status of the element, whatever the status chance', () => {
  const rate = (build: ResolvedBuild): number => hit(build).dot.find((entry) => entry.type === 'heat')?.procsPerSecond ?? 0;
  const two = shot({}, {}, { ...PLAIN, multishot: 2 });
  close(rate(two) / rate(shot()), 2);
  assert.equal(rate(shot({ buffs: [] })), 0);
});

void test('the fight step by step deals the extra hit and its ticks', () => {
  const build = shot({ resupplyElement: 'toxin' });
  const fight = simulateKill(game, build, target, { factionMultiplier: 1, debuffs: {}, maxSeconds: 300, step: 0.05 });
  const mod = (type: 'toxin' | 'impact'): number => 1 + (game.modifiers[type][target.enemy.healthClass] ?? 0) / 100;
  const direct = 100 * mod('impact') + 25 * mod('toxin');
  // A Toxin proc ticks six times.
  const ticks = 6 * (25 + 1) * 0.5 * mod('toxin');
  const ratio = fight.damageBySource.toxin / fight.damageBySource.direct;
  assert.ok(Math.abs(ratio / (ticks / direct) - 1) < 0.04, `${String(ratio)} instead of ${String(ticks / direct)}`);
});

void test('not on archguns, melee weapons, battery weapons and Incarnon forms, with a warning', () => {
  const refused = (build: ResolvedBuild, why: string): void => {
    assert.equal(build.extraHit, null);
    assert.deepEqual(build.forcedProcs.filter((proc) => proc.extraHit), []);
    assert.ok(build.warnings.some((warning) => warning.startsWith('Resupply: ') && warning.includes(why)), build.warnings.join('; '));
  };
  refused(shot({}, { category: 'archgun' }), 'does not work on');
  refused(shot({}, { category: 'melee' }), 'does not work on');
  const real = (name: string, extra: Partial<Build> = {}): ResolvedBuild => resolveBuild(game, { weapon: name, mods: [], buffs: ['resupply'], ...extra });
  refused(real('Cycron'), 'battery');
  refused(real('Braton Prime', { incarnon: ['form'] }), 'Incarnon');
  assert.ok(real('Braton Prime').extraHit);
});

for (const objective of ['ttk', 'group'] as const) {
  void test(`a search with Resupply has no limits per build and keeps the builds of a full walk: ${objective}`, () => {
    const mods = ['Serration', 'Galvanized Chamber', 'Point Strike', 'Vital Sense', 'Vile Acceleration', 'Hellfire', 'Stormbringer', 'Infected Clip', 'Cryo Rounds', 'Primed Bane of Grineer'];
    const plan = planOf('Soma Prime', mods, { objective, kills: 10, base: { buffs: ['resupply'], resupplyElement: 'viral' } });
    assert.match(String(uncovered(game, plan, scaledFor(plan))), /extra hit/);
    const pruned = runShard(game, plan, { limit: 20 });
    const full = runShard(game, plan, { limit: 20, prune: false });
    assert.deepEqual(pruned.top, full.top);
    assert.equal(pruned.evaluated, full.evaluated);
  });
}

void test('Covenant on a shot that hits the head and explodes: the head value for the direct hit, the body value for the explosion', () => {
  const crit = (buffs: string[], covenantDamage: number): { head: number; body: number } => {
    const build = resolveBuild(game, { weapon: 'Kuva Bramma', mods: [{ name: 'Point Strike' }], hit: 'head', buffs, conditions: { covenantDamage } });
    assert.ok(build.headShare > 0 && build.headShare < 1);
    return { head: build.critChance + build.weakPointCritChance, body: build.critChance };
  };
  const without = crit([], 0);
  const some = crit(['covenant'], 1000);
  close(some.head - without.head, 0.8);
  close(some.body - without.body, 0.2);
  const capped = crit(['covenant'], 20_000);
  close(capped.head - without.head, 2);
  close(capped.body - without.body, 0.5);
});
