// #127: on-reload buffs (Spring-Loaded Chamber, Deadly Efficiency, Arcane Awakening...) start when a
// reload ends. A fight starts on a full magazine, so a kill inside it gets none of them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findEnemy, loadSnapshot } from '../src/data.ts';
import { reloadUptimeIn } from '../src/engine/arcanes.ts';
import { BATTERY } from '../src/engine/traits.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { hitEnemy, type HitOptions } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();
const MODS = ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Hellfire', 'Infected Clip', 'Stormbringer'];
const braton = (mods: string[]): Build => ({ weapon: 'Braton Prime', mods, stackMode: 'max', conditions: { aiming: 1 } });
const timeToKill = (build: Build, enemy: string, level: number, options: HitOptions): number => {
  const scaled = scaleEnemy(snapshot, defined(findEnemy(snapshot, enemy).item), level, {});
  return defined(hitEnemy(snapshot, resolveBuild(snapshot, build), scaled, { ...options, input: build }).timeToKill);
};

void test('reloadUptimeIn: nothing before the first reload ends, then the buff seconds per cycle', () => {
  assert.equal(reloadUptimeIn(9.9, 10, 8, 9), 0);
  // First reload at 10 s, buff 9 s of each 8 s cycle (capped at the cycle): up from 10 to 14 of 14 s.
  assert.equal(reloadUptimeIn(14, 10, 8, 9), 4 / 14);
  // A long fight tends to the buff's share of the cycle: 3 of 8 s.
  assert.ok(Math.abs(reloadUptimeIn(1e6, 10, 8, 3) - 3 / 8) < 1e-4);
});

void test('a kill inside the first magazine scores the same with and without Spring-Loaded Chamber', () => {
  for (const options of [{ simulate: true }, { steadyStatus: true }]) {
    const without = timeToKill(braton(MODS), 'Lancer', 30, options);
    assert.equal(timeToKill(braton([...MODS, 'Spring-Loaded Chamber']), 'Lancer', 30, options), without, JSON.stringify(options));
  }
});

// 100 Lancers: 0.197 s a kill with the buff carried from kill to kill, 0.254 s without the mod (and
// without the carry, since each kill alone ends inside a magazine).
void test('a kill run carries the reload over: later kills get Spring-Loaded Chamber after the first reload', () => {
  const run = { simulate: true, kills: 100 };
  const ratio = timeToKill(braton([...MODS, 'Spring-Loaded Chamber']), 'Lancer', 30, run) / timeToKill(braton(MODS), 'Lancer', 30, run);
  assert.ok(ratio < 0.9, `with / without ${String(ratio)}`);
});

// Before #127 the estimate and the simulation both gave Spring-Loaded Chamber its long-fight share from
// the first shot: 0.751 s simulated at level 30, where the buff-free first magazine takes 1.249 s.
void test('the estimate follows the simulation on a reload buff, short fight and long', () => {
  for (const level of [30, 100, 200]) {
    const build = braton([...MODS, 'Spring-Loaded Chamber']);
    const ratio = timeToKill(build, 'Heavy Gunner', level, { steadyStatus: true }) / timeToKill(build, 'Heavy Gunner', level, { simulate: true });
    assert.ok(Math.abs(ratio - 1) < 0.03, `level ${String(level)}: estimate / simulation ${String(ratio)}`);
  }
  assert.ok(timeToKill(braton([...MODS, 'Spring-Loaded Chamber']), 'Heavy Gunner', 30, { simulate: true }) > 1.1);
});

const resolved = (weapon: string, build: Partial<Build> = {}) => resolveBuild(snapshot, { weapon, mods: [], stackMode: 'max', conditions: { aiming: 1 }, ...build });

// Wiki Fulmin: "Does not receive benefit from reload-triggered mods such as Spring-Loaded Chamber".
void test('every built-in battery weapon ignores its class on-reload mod, other guns do not (#205)', () => {
  const reloadMod: Record<string, string> = { Rifle: 'Spring-Loaded Chamber', Shotgun: 'Repeater Clip', Pistol: 'Pressurized Magazine' };
  for (const weapon of BATTERY) {
    const mod = defined(reloadMod[defined(snapshot.weapons[weapon], weapon).type ?? ''], weapon);
    const on = resolved(weapon, { mods: [mod] });
    assert.deepEqual(on.modsThatDoNotFit, [], weapon);
    assert.equal(on.fireRate, resolved(weapon).fireRate, weapon);
    assert.deepEqual(on.reloadBuffSeconds, [], weapon);
    assert.ok(on.inactiveConditions.some((line) => line.includes('never reloads')), weapon);
  }
  assert.ok(resolved('Braton Prime', { mods: ['Spring-Loaded Chamber'] }).fireRate > resolved('Braton Prime').fireRate);
  // shortcut in batteryCycle: the recharge delay stays the listed reload time.
  assert.equal(resolved('Fulmin').reloadTime, 3);
});

// Wiki Arcane Awakening: a battery "cannot activate the buff. However, they can benefit from it once
// it has been activated by reloading a different weapon."
void test('a battery gets Arcane Awakening only when the build says another weapon reloaded (#205)', () => {
  const awakening = { warframeArcanes: ['Arcane Awakening'] };
  for (const weapon of ['Cycron', 'Plinx']) {
    const plain = resolved(weapon).averageShotDamage;
    const off = resolved(weapon, awakening);
    assert.equal(off.averageShotDamage, plain, weapon);
    assert.deepEqual(off.reloadBuffSeconds, [], weapon);
    assert.ok(off.inactiveConditions.some((line) => line.includes('reload another weapon')), weapon);
    assert.ok(resolved(weapon, { ...awakening, reloadedAgo: 0 }).averageShotDamage > plain * 2, weapon);
  }
  assert.ok(resolved('Lex Prime', awakening).averageShotDamage > resolved('Lex Prime').averageShotDamage * 2);
});
