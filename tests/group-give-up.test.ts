/** A run that is priced for a group is given up by its group seconds (damage.ts fightRun, HitOptions.giveUpSeconds). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { GROUP_SIZE, hitEnemy, type HitOptions } from '../src/engine/damage.ts';
import { game, planOf, scaledFor } from './leaf-ceiling-check.ts';
import { defined } from './builders.ts';

const KILLS = 6;
const SETS: [string, string[], string][] = [
  ['Soma Prime', ['Serration', 'Split Chamber', 'Stormbringer', 'Vital Sense'], 'Bombard'],
  ['Hek', ['Point Blank', "Hell's Chamber", 'Incendiary Coat', 'Chilling Grasp'], 'Corpus Tech'],
  ['Braton Prime', ['Serration', 'Split Chamber', 'Hellfire'], 'Bombard'],
];

for (const [weapon, names, enemy] of SETS) {
  const plan = planOf(weapon, names, { objective: 'group', enemy, level: 60, kills: KILLS });
  const scaled = scaledFor(plan);
  const input: Build = { weapon, mods: names.map((name) => ({ name })) };
  const build = resolveBuild(game, input);
  const priced = (options: HitOptions) => hitEnemy(game, build, scaled, { attenuation: plan.attenuation, steadyStatus: true, kills: KILLS, input, ...options });
  const whole = priced({ targets: GROUP_SIZE });
  const kill = defined(whole.timeToKill) * KILLS;
  const group = defined(whole.groupTimeToKill) * KILLS;

  void test(`a run whose kills fit and whose groups do not is given up, with targets only: ${weapon}`, () => {
    assert.ok(group > 1.5 * kill);
    // Above the kill seconds, so no limit on the kills alone can give the run up.
    for (const giveUpSeconds of [1.01 * kill, (kill + group) / 2]) {
      assert.equal(priced({ targets: GROUP_SIZE, giveUpSeconds }).gaveUp, true, `${String(giveUpSeconds)} s for ${String(group)} s of groups`);
      const alone = priced({ giveUpSeconds });
      assert.ok(!alone.gaveUp);
      assert.equal(alone.timeToKill, whole.timeToKill);
      // One target is no group: its seconds are the kill's.
      assert.ok(!priced({ targets: 1, giveUpSeconds }).gaveUp);
    }
  });

  void test(`a run whose groups fit is priced to its end, to the same bits: ${weapon}`, () => {
    for (const giveUpSeconds of [group, 1.0001 * group, 3 * group]) assert.deepEqual(priced({ targets: GROUP_SIZE, giveUpSeconds: giveUpSeconds * (1 + 1e-9) }), whole);
  });
}
