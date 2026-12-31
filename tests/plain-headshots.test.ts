/** Shots without a headshot bonus (#475): 1x on the head, no doubled crits, no weak point damage; headshot multipliers count. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { gpuPlan, runShard, scoreCombinations } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build, type ResolvedBuild } from '../src/engine/build.ts';
import { gpuModel } from '../src/engine/gpu-model.ts';
import { hitProfile } from '../src/engine/hit.ts';
import { proxyScore } from '../src/web/gpu-search.js';
import { close } from './builders.ts';
import { checkShape, planOf } from './leaf-ceiling-check.ts';

const snapshot = loadSnapshot();
const resolve = (weapon: string, extra: Partial<Build> = {}): ResolvedBuild => resolveBuild(snapshot, { weapon, mods: [], hit: 'head', ...extra });
const FORM = { incarnon: ['form'] };
const location = (weapon: string, extra?: Partial<Build>): number => hitProfile(resolve(weapon, extra), 'grineer').location;

/** Every shot the wiki gives a headshot multiplier of 1x. */
const PLAIN: [string, Partial<Build>?][] = [
  ['Arca Plasmor'], ['Arca Plasmor', { mode: 'Normal Attack' }], ['Tenet Arca Plasmor'], ['Alternox'], ['Alternox Prime', { mode: 'Normal Attack' }],
  ['Fulmin'], ['Fulmin Prime', { mode: 'Semi-Auto Mode' }], ['Nataruk'], ['Nataruk', { mode: 'Charged Shot' }], ['Nataruk', { mode: 'Perfect Shot' }],
  ['Nunchasa', { mode: 'Alt-Fire' }], ['Stropha', { mode: 'Ranged Attack' }], ['Stropha', { heavyAttack: true }],
  ['Lex', FORM], ['Lex Prime', FORM], ['Paris', FORM], ['Paris Prime', FORM], ['Mk1-Paris', FORM], ['Dread', FORM],
  ['Catchmoon / Gibber / Bashrack'], ['Catchmoon / Brash / Bashrack'], ['Sporelacer / Gibber / Bashrack'], ['Sporelacer / Brash / Bashrack'],
];
/** Other attacks of the same weapons, and others of their kind. */
const NORMAL: [string, Partial<Build>?][] = [
  ['Fulmin', { mode: 'Full Auto Mode' }], ['Nataruk', { mode: 'Quick Shot' }], ['Nunchasa'], ['Stropha'], ['Redeemer', { heavyAttack: true }],
  ['Lex'], ['Lex Prime'], ['Paris'], ['Paris Prime', { mode: 'Charged Shot' }], ['Mk1-Paris'], ['Dread'], ['Boar Prime', FORM],
  ['Gaze / Gibber / Bashrack'], ['Boar Prime'],
];

void test('the shots the wiki gives 1x on the head get 1x and no doubled crits, against every faction', () => {
  for (const [weapon, extra] of PLAIN) {
    const build = resolve(weapon, extra);
    const body = resolve(weapon, { ...extra, hit: 'body' });
    const label = `${weapon} ${JSON.stringify(extra ?? {})}`;
    for (const faction of ['grineer', 'corpus', 'techrot']) assert.ok(Math.abs(hitProfile(build, faction).location - 1) < 1e-9, `${label}: ${faction}`);
    close(hitProfile(build, 'grineer').averageCrit, hitProfile(body, 'grineer').averageCrit);
    close(build.averageShotDamage, body.averageShotDamage);
  }
});

void test('other attacks of the same weapons keep 3x and the doubled crits', () => {
  for (const [weapon, extra] of NORMAL) {
    const hit = hitProfile(resolve(weapon, extra), 'grineer');
    assert.ok(Math.abs(hit.location - 3) < 1e-9 && hit.critHeadshot, `${weapon} ${JSON.stringify(extra ?? {})}: ${String(hit.location)}`);
  }
});

void test('Lex Prime, Incarnon form: 1,200 on the head and on the body', () => {
  close(resolve('Lex Prime', FORM).shotDamage, 1200);
  close(resolve('Lex Prime', { ...FORM, hit: 'body' }).shotDamage, 1200);
});

void test('Deadhead raises the 1x to 1.3x, still without the crit bonus', () => {
  const arca = resolve('Arca Plasmor', { arcanes: ['Primary Deadhead'] });
  const hit = hitProfile(arca, 'grineer');
  close(hit.location, 1.3);
  close(hit.averageCrit, 1 + arca.critChance * (arca.critMultiplier - 1));
  close(location('Catchmoon / Gibber / Bashrack', { arcanes: ['Secondary Deadhead'] }), 1.3);
});

void test('Weak Point Damage does nothing for these shots, weak point critical chance counts', () => {
  const lex = resolve('Lex', { mods: [{ name: 'Pistol Acuity' }] });
  const form = resolve('Lex', { ...FORM, mods: [{ name: 'Pistol Acuity' }] });
  assert.ok(lex.weakPointDamageBonus > 0 && form.weakPointDamageBonus === 0);
  close(hitProfile(form, 'grineer').location, 1);
  assert.ok(form.weakPointCritChance > 0);
  assert.ok(form.inactiveConditions.some((line) => line.startsWith('Pistol Acuity') && line.includes('no extra damage on weak points')));
});

void test('a headshot with these shots still triggers what a headshot triggers', () => {
  const crux = (hit: 'head' | 'body'): number => resolve('Arca Plasmor', { hit, arcanes: ['Primary Crux'] }).statusChance;
  assert.ok(crux('head') > crux('body'));
});

void test('a Sonar mark replaces the 1x, and is not added to it', () => {
  const sonar = (weapon: string, extra: Partial<Build> = {}): number => resolve(weapon, { ...extra, buffs: ['sonar'] }).weakPointOverride;
  assert.ok(sonar('Boar Prime') > 1);
  assert.equal(sonar('Stropha', { mode: 'Ranged Attack' }), sonar('Boar Prime'));
  close(location('Arca Plasmor', { buffs: ['sonar'] }), sonar('Boar Prime'));
});

const SHOTGUN = ['Primed Point Blank', "Hell's Chamber", 'Blunderbuss', 'Primed Ravage', 'Accelerated Blast', 'Incendiary Coat', 'Toxic Barrage', 'Primed Charged Shell', 'Critical Deceleration', 'Frigid Blast', 'Shotgun Barrage'];
const PISTOL = ['Hornet Strike', 'Barrel Diffusion', 'Lethal Torrent', 'Primed Pistol Gambit', 'Primed Target Cracker', 'Scorch', 'Pistol Pestilence', 'Convulsion', 'Gunslinger', 'Pistol Acuity'];
const CASES = [
  { label: 'a whole weapon', weapon: 'Arca Plasmor', mods: SHOTGUN, base: { hit: 'head' as const } },
  { label: 'an Incarnon form', weapon: 'Lex Prime', mods: PISTOL, base: { hit: 'head' as const, ...FORM } },
];
for (const [index, { label, weapon, mods, base }] of CASES.entries()) {
  void test(`no number of the ceiling is below the build's own: ${label}`, () => {
    checkShape({ weapon, request: { enemy: 'Bombard', level: 100, base }, always: [mods[0]] }, 60 + index);
  });

  for (const objective of ['ttk', 'group'] as const) {
    void test(`giving builds up early keeps the best ones: ${label}, ${objective}`, (t) => {
      const plan = planOf(weapon, mods, { objective, kills: 10, base });
      const pruned = runShard(snapshot, plan, { limit: 20 });
      t.diagnostic(`${String(pruned.givenUp)} of ${String(pruned.evaluated)} given up`);
      assert.deepEqual(pruned.top, runShard(snapshot, plan, { limit: 20, prune: false }).top);
      assert.ok(pruned.givenUp > 0, 'nothing was given up');
    });
  }

  void test(`the GPU model scores the head like the exact ranking: ${label}`, () => {
    const request = { weapon, enemy: 'Bombard', level: 150, pool: 80, limit: 1, workers: 1, simulate: false, base };
    const model = gpuModel(snapshot, request, 1);
    const known = mods.filter((name) => model.candidates.includes(name));
    assert.ok(known.length >= 6, `only ${known.join(', ')} are candidates`);
    for (const names of [known.slice(0, 4), known.slice(2, 6), known.slice(-4)]) {
      const combo = names.map((name) => model.candidates.indexOf(name)).sort((a, b) => a - b);
      const ratio = proxyScore(model, combo) / scoreCombinations(snapshot, gpuPlan(snapshot, request), [names], 1).top[0].score;
      assert.ok(Math.abs(ratio - 1) < 0.01, `${names.join(', ')}: proxy/exact ${String(ratio)}`);
    }
  });
}
