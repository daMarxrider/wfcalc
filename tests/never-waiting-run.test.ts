/** A run of kills with a trigger that never waits (no reload, spool-up or beam ramp: melee): fights at the same stacks are one fight, walked once. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { hitEnemy, type CollectedFight, type EnemyHit } from '../src/engine/damage.ts';

const snapshot = loadSnapshot();
interface Run { build: Build; enemy: string; level: number; kills: number }

/** The run, with the record of each fight. */
function run({ build, enemy, level, kills }: Run): { hit: EnemyHit; fights: CollectedFight[] } {
  const fights: CollectedFight[] = [];
  const hit = hitEnemy(snapshot, resolveBuild(snapshot, build), scaleEnemy(snapshot, snapshot.enemies[enemy], level), { kills, input: build, collect: fights, steadyStatus: true });
  return { hit, fights };
}
const walked = (fights: CollectedFight[]): number => new Set(fights).size;
const against = { enemy: 'Bombard', level: 150, kills: 10 };

void test('melee without on-kill stacks: ten kills are one fight, ten times', () => {
  const melee: Run = { ...against, build: { weapon: 'Nikana Prime', mods: ['Primed Pressure Point', 'Organ Shatter', 'Primed Fever Strike', 'Molten Impact'] } };
  const { hit, fights } = run(melee);
  assert.equal(fights.length, 10);
  assert.equal(walked(fights), 1);
  // To the bit: the mean of ten equal fights, added up as the run does.
  const one = run({ ...melee, kills: 1 }).hit.timeToKill ?? 0;
  assert.equal(hit.timeToKill, Array.from({ length: 10 }, () => one).reduce((sum, seconds) => sum + seconds, 0) / 10);
});

void test('melee with on-kill stacks: one fight for each stack count, and fights at other stacks differ', () => {
  const { fights } = run({ enemy: 'Lancer', level: 30, kills: 10, build: { weapon: 'Nikana Prime', mods: ['Primed Pressure Point', 'Berserker Fury'] } });
  const seconds = new Set(fights.map((fight) => fight.hit.timeToKill));
  assert.equal(fights.length, 10);
  assert.ok(seconds.size > 1, 'the stacks change the fight');
  assert.equal(walked(fights), seconds.size);
  assert.ok(seconds.size < 10, 'the capped stacks repeat');
});

void test('a gun that reloads and a beam that ramps up walk every fight: the magazine phase and the ramp differ', () => {
  const guns: Build[] = [{ weapon: 'Hek', mods: ['Primed Point Blank', "Hell's Chamber"] }, { weapon: 'Amprex', mods: ['Serration'] }];
  for (const build of guns) assert.equal(walked(run({ ...against, build }).fights), 10, build.weapon);
  // The ramp alone is enough: a beam without a reload.
  const beam = { ...resolveBuild(snapshot, guns[1]), reloadTime: 0, spoolSeconds: 0 };
  const fights: CollectedFight[] = [];
  hitEnemy(snapshot, beam, scaleEnemy(snapshot, snapshot.enemies.Bombard, 150), { kills: 10, steadyStatus: true, collect: fights });
  assert.equal(walked(fights), 10);
});
