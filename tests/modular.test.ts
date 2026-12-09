import test from 'node:test';
import assert from 'node:assert/strict';
import { findWeapon, loadSnapshot } from '../src/data.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { partSearch } from '../src/engine/part-search.ts';
import { handleApi } from '../src/api.ts';
import { search } from '../src/engine/search.ts';
import { hitProfile } from '../src/engine/hit.ts';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();
const close = (actual: number, expected: number, tolerance = 1e-6) => { assert.ok(Math.abs(actual - expected) <= tolerance, `${String(actual)} != ${String(expected)}`); };
const resolve = (weapon: string, extra: Partial<Build> = {}) => resolveBuild(snapshot, { weapon, mods: [], ...extra });

void test('zaw: (strike + grip + link) x hand multiplier, split by the strike\'s damage types (wiki Module:Modular)', () => {
  const zaw = snapshot.weapons['Balla / Kroostra / Vargeet Jai II'];
  // Balla 224 + Kroostra 14 + Vargeet Jai II -8 = 230, two-handed Balla multiplier 1.
  close(zaw.stats.impact, 11.5);
  close(zaw.stats.puncture, 138);
  close(zaw.stats.slash, 80.5);
  close(zaw.stats.fireRate, 1.1);
  close(zaw.stats.critChance, 0.25);
  close(zaw.stats.statusChance, 0.14);
  assert.equal(zaw.category, 'melee');
});

void test('kitgun: damage and fire rate from the chamber per grip, crit/status/magazine from the loader', () => {
  const kitgun = snapshot.weapons['Catchmoon / Gibber / Bashrack'];
  close(kitgun.stats.heat, 119);
  close(kitgun.stats.impact, 41);
  close(kitgun.stats.fireRate, 3.17);
  close(kitgun.stats.critChance, 0.28);
  close(kitgun.stats.critMultiplier, 2.1);
  assert.equal(kitgun.stats.magazineSize, 11);
  close(kitgun.stats.reloadTime, 1.7);
  assert.deepEqual(resolve(kitgun.name).forcedProcs.map((proc) => proc.type), ['impact']);
  assert.equal(snapshot.weapons['Tombfinger / Tremor / Zip'].type, 'Launcher');
});

void test('amp: prism shot with the brace, energy pool as magazine, recharge as reload', () => {
  const amp = snapshot.weapons['Raplak Prism / Propa Scaffold / Certus Brace'];
  close(amp.stats.void, 3000);
  close(amp.stats.critChance, 0.38 + 0.2);
  close(amp.stats.magazineSize, 100 / 10);
  close(amp.stats.reloadTime, 2 + 100 / 30);
  assert.deepEqual(amp.modes.map((mode) => mode.name), ['Normal Attack', 'Propa Scaffold']);
  // Clapkra +40 pool, Juttni -1 s delay.
  close(snapshot.weapons['Raplak Prism / Propa Scaffold / Clapkra Brace'].stats.magazineSize, 14);
  close(snapshot.weapons['Raplak Prism / Propa Scaffold / Juttni Brace'].stats.reloadTime, 1 + 100 / 30);
  assert.ok(snapshot.weapons['Mote Amp']);
});

void test('combinations are looked up, not listed: weapon lists stay free of ~3,300 entries', () => {
  assert.ok(!Object.keys(snapshot.weapons).includes('Balla / Kroostra / Vargeet Jai II'));
  assert.equal(findWeapon(snapshot, 'Balla/Kroostra/Vargeet Jai II').item?.name, 'Balla / Kroostra / Vargeet Jai II');
});

void test('arcane slots: kitguns add a Pax/Residual slot, amps take two amp arcanes plus Operator ones', () => {
  assert.deepEqual(resolve('Catchmoon / Gibber / Bashrack', { arcanes: ['Secondary Merciless', 'Pax Bolt'] }).warnings, []);
  assert.ok(resolve('Catchmoon / Gibber / Bashrack', { arcanes: ['Pax Bolt', 'Residual Boils'] }).warnings.some((line) => line.includes('one kitgun arcane')));
  assert.ok(resolve('Balla / Kroostra / Vargeet Jai II', { arcanes: ['Pax Bolt'] }).warnings.some((line) => line.includes('does not fit')));
  const amp = resolve('Raplak Prism / Propa Scaffold / Certus Brace', { arcanes: ['Virtuos Forge', 'Virtuos Strike', 'Magus Melt'], stackMode: 'max' });
  assert.deepEqual(amp.warnings, []);
  // 98% of the Void becomes Heat, and Magus Melt's 7 stacks multiply it by 1 + 7 x 30%.
  const heat = amp.damage.perProjectile.heat ?? 0;
  assert.ok(heat > 3000 * 0.98 * 3.1 * 0.98 && heat < 3000 * 0.98 * 3.1 * 1.02, `heat ${String(heat)}`);
});

void test('part search ranks owned parts and picks the amp scaffold by its own alt-fire', () => {
  const result = partSearch(snapshot, {
    kind: 'amp',
    parts: [['Raplak Prism', 'Shwaak Prism'], null, ['Certus Brace', 'Plaga Brace']],
    simulate: false,
    top: 4,
  });
  assert.equal(result.combinations, 4);
  assert.equal(result.results.length, 4);
  const times = result.results.map(({ build }) => build.timeToKill ?? Infinity);
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
  for (const { parts } of result.results) assert.ok(parts[1].endsWith(" Scaffold"));
});

void test('GET /api/modular and POST /api/part-search', async () => {
  const parts = defined((await handleApi('GET', new URL('http://x/api/modular'), null))).body as Record<string, string[][]>;
  assert.equal(parts.zaw[0].length, 11);
  const reply = defined((await handleApi('POST', new URL('http://x/api/part-search'), {
    kind: 'kitgun-secondary', parts: [['Catchmoon'], ['Gibber', 'Haymaker'], ['Bashrack']], top: 1, simulate: false,
  })));
  assert.equal(reply.status, 200);
  assert.match((reply.body as any).results[0].weapon, /^Catchmoon \/ (Gibber|Haymaker) \/ Bashrack$/);
  const bad = defined((await handleApi('POST', new URL('http://x/api/part-search'), { kind: 'sword' })));
  assert.equal(bad.status, 400);
});

void test('Virtuos Null raises the amp\'s energy regeneration only: the recharge delay stays (#23)', () => {
  const name = 'Raplak Prism / Propa Scaffold / Certus Brace';
  const arcane = resolve(name, { arcanes: ['Virtuos Null'], conditions: { onKill: 1 } });
  const refill = arcane.reloadTime - 2;
  // The 2 s delay is untouched; only the 100 / 30 s refill shrinks (it used to shrink with the delay: reload / (1 + bonus)).
  assert.ok(refill < 100 / 30 - 0.1 && refill > 0, `refill ${String(refill)}`);
  assert.ok(arcane.reloadTime > 2 + (100 / 30) / 1.5);
});

void test('Eternal Onslaught is up for the share of the amp\'s energy cycle spent depleted (#23)', () => {
  const name = 'Raplak Prism / Propa Scaffold / Certus Brace';
  const stats = snapshot.weapons[name].stats;
  const plain = resolve(name);
  const on = resolve(name, { arcanes: ['Eternal Onslaught'], conditions: { on_energy_depleted: true } });
  // 100 energy, 10 per shot: shots 8-10 start at or below 25; the buff then runs through the 2 s delay and the refill to 25, plus 8 s.
  const fire = stats.magazineSize / stats.fireRate;
  const below = fire * 0.25 + 2 + (100 / 30) * 0.25;
  const uptime = Math.min(1, (below + 8) / (fire + 2 + 100 / 30));
  assert.ok(uptime > 0.5 && uptime <= 1, `uptime ${String(uptime)}`);
  // +180% crit chance at max rank, multiplicative on the base (wiki: 36% base reaches 100%).
  close(on.critChance / plain.critChance, 1 + 1.8 * uptime, 1e-6);
});

void test('amp arcane auto-pick finds Virtuos Forge with Magus Melt, which does nothing alone (#25)', () => {
  const amp = 'Raplak Prism / Propa Scaffold / Certus Brace';
  const picked = search(snapshot, { weapon: amp, enemy: 'Bombard', level: 150, objective: 'dps', chooseArcane: true, base: { stackMode: 'max' } }).builds[0].arcanes.map((arcane) => arcane.name);
  assert.ok(picked.includes('Virtuos Forge') && picked.includes('Magus Melt'), picked.join(', '));
});

void test('kitgun explosions: Tombfinger quick/charged AoE modes with falloff, Gaze field as a second hit (#22)', () => {
  const tomb = snapshot.weapons['Tombfinger / Brash / Zip'];
  const [direct, quick, charged] = tomb.modes;
  assert.equal(direct.name, 'Normal Attack');
  close(quick.stats.radiation, 30);
  close(charged.stats.radiation, 412);
  close(charged.stats.fireRate, 2);
  assert.deepEqual(quick.falloff, { start: 0, end: 1.7, reduction: 0.25 });
  assert.deepEqual(charged.falloff, { start: 0, end: 6.2, reduction: 0.7 });
  close(tomb.stats.radiation, 8); // the arsenal block stays the chamber's table
  const atEdge = resolveBuild(snapshot, { weapon: tomb.name, mods: [], mode: 'Charged Explosion', aoeDistance: 6.2 });
  const atCentre = resolveBuild(snapshot, { weapon: tomb.name, mods: [], mode: 'Charged Explosion', aoeDistance: 0 });
  close(atEdge.shotDamage / atCentre.shotDamage, 0.3);

  const gaze = snapshot.weapons['Gaze / Brash / Zip'];
  close(gaze.stats.radiation, 58);
  assert.equal(gaze.modes[0].stats.radiation, 29);
  assert.equal(gaze.modes[1].trigger, 'AoE');
  close(gaze.modes[1].stats.radiation, 29);
  assert.equal(snapshot.weapons['Sporelacer / Brash / Zip'].modes.length, 1);
});

void test('radial damage gets no headshot bonus (Update 32): a kitgun explosion aimed at the head is a body hit (#22)', () => {
  const tomb = 'Tombfinger / Brash / Zip';
  const head = resolve(tomb, { mode: 'Quick-shot Explosion', hit: 'head' });
  const body = resolve(tomb, { mode: 'Quick-shot Explosion' });
  assert.equal(head.hitZone, 'body');
  close(head.averageShotDamage, body.averageShotDamage);
  assert.ok(head.warnings.some((line) => line.includes('no headshot bonus')));
  // The direct hit still gets the 3x head multiplier.
  const direct = resolve(tomb, { hit: 'head' });
  assert.equal(direct.hitZone, 'head');
  close(direct.shotDamage, resolve(tomb).shotDamage * 3);
});

void test('arcane auto fills the weapon and the modular slot: a Residual arcane for Theorem Demulcent, Exodia Force for a group (#26)', () => {
  const kitgun = 'Catchmoon / Gibber / Bashrack';
  const withTheorem = search(snapshot, {
    weapon: kitgun, objective: 'dps', enemy: 'Bombard', level: 100, limit: 1, chooseArcane: true,
    base: { warframeArcanes: ['Theorem Demulcent'], conditions: { inResidualZone: 15 } },
  }).builds[0];
  assert.deepEqual(withTheorem.arcanes.map((arcane) => snapshot.arcanes[arcane.name].slot).sort(), ['kitgun', 'secondary']);
  // Without Theorem a Residual arcane does no damage, so it is not picked.
  const plain = search(snapshot, { weapon: kitgun, objective: 'dps', enemy: 'Bombard', level: 100, limit: 1, chooseArcane: true }).builds[0];
  assert.deepEqual(plain.arcanes.map((arcane) => snapshot.arcanes[arcane.name].slot), ['secondary']);

  const zaw = search(snapshot, { weapon: 'Balla / Kroostra / Vargeet Jai II', objective: 'group', enemy: 'Bombard', level: 100, limit: 1, chooseArcane: true }).builds[0];
  assert.ok(zaw.arcanes.some((arcane) => arcane.name === 'Exodia Force'));
});

void test('a Residual arcane on the weapon sets the Theorem Demulcent element', () => {
  const total = (arcane: string) => resolve('Catchmoon / Gibber / Bashrack', { mods: [{ name: 'Deep Freeze' }], arcanes: [arcane], warframeArcanes: ['Theorem Demulcent'], conditions: { inResidualZone: 15 } }).damage.perProjectile;
  assert.ok(total('Residual Boils').blast && total('Residual Shock').magnetic && total('Residual Viremia').viral);
});

void test('radial attacks aimed at the head: slams and launcher explosions are body hits, the Incarnon form is not (#22)', () => {
  const same = (weapon: string, mode?: string) => close(resolve(weapon, { mode, hit: 'head' }).averageShotDamage, resolve(weapon, { mode }).averageShotDamage);
  same('Skana', 'Slam Attack');
  same('Ogris', 'Rocket Explosion');
  // The default profile that is the radial first attack, and that attack named, agree.
  same('Talons');
  same('Talons', 'Mid-Flight Detonation');
  same('Glory');
  same('Glory', 'Normal Attack');
  // An Incarnon AoE mode fires the whole form, direct hit included: still a headshot.
  close(resolve('Braton Prime', { mode: 'Incarnon Form AoE', hit: 'head' }).averageShotDamage, resolve('Braton Prime', { mode: 'Incarnon Form', hit: 'head' }).averageShotDamage);
  assert.equal(resolve('Braton Prime', { mode: 'Incarnon Form AoE', hit: 'head' }).hitZone, 'head');
});

void test('a launcher head shot is a headshot on the direct hit only: Ogris 100 Blast rocket + 600 Blast explosion (#22)', () => {
  const head = resolve('Ogris', { hit: 'head' });
  const body = resolve('Ogris');
  close(head.headShare, 100 / 700);
  // 100 x 3 (head) + 600 x 1 (body) = 900, not 700 x 3.
  close(head.shotDamage, 900);
  close(body.shotDamage, 700);
  // Crits: the head third of the damage (300 of 900) doubles its tiers, the rest does not.
  const cd = head.critMultiplier;
  close(head.averageShotDamage, 300 * (1 + 0.05 * (2 * cd - 1)) + 600 * (1 + 0.05 * (cd - 1)), 1e-3);
  // The enemy-side profile splits the same way.
  const hit = hitProfile(head, 'grineer');
  close(hit.location, 9 / 7);
  close(hit.averageCrit, (1 / 3) * (1 + 0.05 * (2 * cd - 1)) + (2 / 3) * (1 + 0.05 * (cd - 1)));
});
