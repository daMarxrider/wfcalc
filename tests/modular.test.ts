import test from 'node:test';
import assert from 'node:assert/strict';
import { findWeapon, loadSnapshot } from '../src/data.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { partSearch } from '../src/engine/part-search.ts';
import { handleApi } from '../src/api.ts';
import { search } from '../src/engine/search.ts';
import { hitProfile } from '../src/engine/hit.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { clearWork, roomPositions } from '../src/engine/room.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { energyDepletedUptime } from '../src/engine/arcanes.ts';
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

void test('zaw: Slam and Heavy Slam radial hits from the melee class template (#24)', () => {
  // Balla two-handed is a Staff: 230 total -> slam 2x Impact to 50% at 6 m, heavy slam 3x Blast to 70% at 7 m.
  const staff = snapshot.weapons['Balla / Kroostra / Vargeet Jai II'];
  const [slam, heavy] = ['Slam Attack', 'Heavy Slam Attack'].map((name) => defined(staff.modes.find((mode) => mode.name === name)));
  close(slam.stats.impact, 460);
  assert.deepEqual([slam.trigger, slam.falloff, slam.stats.statusChance, slam.stats.fireRate], ['AoE', { start: 0, end: 6, reduction: 0.5 }, 0.1, 1.1]);
  close(heavy.stats.blast, 690);
  assert.deepEqual(heavy.falloff, { start: 0, end: 7, reduction: 0.3 });
  assert.deepEqual(resolve(staff.name, { mode: 'Slam Attack' }).forcedProcs.map((proc) => proc.type), ['impact']);
  // Dehtat two-handed is a Polearm, whose slam is Blast: (224 + 28 + 28) x 1.09 = 305.2.
  const polearm = defined(snapshot.weapons['Dehtat / Shtung / Ruhang II'].modes.find((mode) => mode.name === 'Slam Attack'));
  close(polearm.stats.blast, 610.4);
  assert.equal(polearm.falloff?.end, 7);
  // Hammer slams knock down instead of forcing Impact.
  assert.deepEqual(resolve('Rabvee / Kroostra / Vargeet Jai II', { mode: 'Slam Attack' }).forcedProcs, []);
});

void test('zaw heavy attack: the class default, a Balla staff 5x its 230 total after a 0.5 s wind-up', () => {
  const heavy = resolve('Balla / Kroostra / Vargeet Jai II', { heavyAttack: true, quantize: false });
  close(heavy.damage.projectileTotal, 230 * 5);
  close(heavy.fireRate, 1 / (0.5 + 1 / 1.1));
  assert.ok(!heavy.warnings.some((line) => line.includes('heavy attack')), JSON.stringify(heavy.warnings));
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

/**
 * Eternal Onslaught's share of shots, walked shot by shot over nonstop fire with Raplak/Propa/Certus
 * numbers (100 energy, 10 per shot x cost, 2 shots/s, 2 s delay, 30/s refill): a shot is buffed when
 * it starts at or below 25 energy, or less than 8 s after the refill climbed back over 25.
 */
function onslaughtShotShare(cost: number): number {
  const perShot = 10 * cost;
  const shots = Math.round(100 / perShot);
  let start = 0;
  let buffEnd = -Infinity;
  let buffed = 0;
  for (let cycle = 0; cycle < 4; cycle++) {
    buffed = 0;
    for (let k = 0; k < shots; k++) {
      if (100 - k * perShot <= 25 + 1e-9 || start + k / 2 < buffEnd - 1e-9) buffed++;
    }
    const empty = start + shots / 2;
    buffEnd = empty + 2 + 25 / 30 + 8;
    start = empty + 2 + 100 / 30;
  }
  return buffed / shots;
}

void test('Eternal Onslaught counts for the share of the amp\'s shots fired while it is up (#23, #14)', () => {
  const name = 'Raplak Prism / Propa Scaffold / Certus Brace';
  const plain = resolve(name);
  const on = resolve(name, { arcanes: ['Eternal Onslaught'], conditions: { on_energy_depleted: true } });
  // 10 shots in 5 s, the last quarter at or below 25; the buff outlasts the 2.5 s refill past 25 by
  // 5.5 s, which covers the whole next magazine: every shot.
  close(onslaughtShotShare(1), 1);
  // +180% crit chance at max rank, multiplicative on the base (wiki: 36% base reaches 100%).
  close(on.critChance / plain.critChance, 2.8);
  // Infinite ammo (cost 0): the pool never drains, so the buff never starts.
  close(energyDepletedUptime(snapshot.weapons[name].stats, 0), 0);
});

void test('Eternal Onslaught with Ammo Efficiency: a slower drain leaves fewer shots buffed (#14)', () => {
  const name = 'Raplak Prism / Propa Scaffold / Certus Brace';
  const plain = resolve(name);
  const factor = (build: Partial<Build>) => resolve(name, { ...build, arcanes: ['Eternal Onslaught', ...(build.arcanes ?? [])], conditions: { on_energy_depleted: true, onVoidSling: 1 } }).critChance / plain.critChance;
  // Closed form = (fire below 25 + 5.5 s carried into the next magazine) / fire, checked shot by shot.
  // Logistics (cost 0.25): 20 s of fire, (5 + 5.5) / 20 = 52.5%. At cost 0.5: (2.5 + 5.5) / 10 = 80%.
  close(onslaughtShotShare(0.25), 0.525);
  close(onslaughtShotShare(0.5), 0.8);
  close(factor({ arcanes: ['Eternal Logistics'] }), 1 + 1.8 * 0.525);
  close(factor({ arcanes: [{ name: 'Eternal Logistics', rank: 3 }] }), 1 + 1.8 * 0.8);
  // Void Fuel alone, a buff collected after the arcanes: cost 0.6, 8.33 s of fire, 25% + 5.5 / 8.33 = 91%.
  close(factor({ buffs: ['void-fuel'] }), 1 + 1.8 * (0.25 + 5.5 / (10 / 0.6 / 2)));
});

void test('Eternal Logistics: amp Ammo Efficiency after a Void Sling, under the 75% cap with Void Fuel (#14)', () => {
  const name = 'Raplak Prism / Propa Scaffold / Certus Brace';
  // Wiki table: 12.5% per rank, 75% at rank 5; off until the player says they Void Sling.
  close(resolve(name, { arcanes: ['Eternal Logistics'] }).ammo.cost, 1);
  close(resolve(name, { arcanes: [{ name: 'Eternal Logistics', rank: 2 }], conditions: { onVoidSling: 1 } }).ammo.efficiency, 0.375);
  const on = resolve(name, { arcanes: ['Eternal Logistics'], conditions: { onVoidSling: 1 } });
  close(on.ammo.cost, 0.25);
  // 10 shots of 10 energy become 40 at 2/s: 20 s of fire, then the 2 s delay and the 100 / 30 s refill.
  close(on.sustainedDps / on.burstDps, 20 / (20 + 2 + 100 / 30));
  // Void Fuel's +40% adds on top: 115%, capped at 75%.
  const fuel = resolve(name, { arcanes: ['Eternal Logistics'], conditions: { onVoidSling: 1 }, buffs: ['void-fuel'] });
  close(fuel.ammo.efficiency, 1.15);
  close(fuel.ammo.cost, 0.25);
});

void test('Zid-An Haras, Vikla-Safor and Astral Bond: picked buffs, amp-only where the wiki says so (#14)', () => {
  const amp = 'Raplak Prism / Propa Scaffold / Certus Brace';
  // Zid-An Haras at max rank: 18% on amps (always), 48% on Warframe weapons (after Tauron Strike).
  close(resolve(amp, { buffs: ['zid-an-haras'] }).ammo.efficiency, 0.18);
  close(resolve('Hek', { buffs: ['zid-an-haras'] }).ammo.efficiency, 0.48);
  // Vikla-Safor: +30% Amp Ammo Efficiency and +30% Amp Fire Rate (2/s -> 2.6/s).
  const vikla = resolve(amp, { buffs: ['vikla-safor'] });
  close(vikla.ammo.efficiency, 0.3);
  close(vikla.fireRate, 2.6);
  const hek = resolve('Hek', { buffs: ['vikla-safor', 'astral-bond'] });
  close(hek.ammo.efficiency, 0);
  assert.ok(hek.warnings.includes('Vikla-Safor: works on amps only, buff ignored'), hek.warnings.join('; '));
  // All four on an amp: 18 + 30 + 30 + 40 = 118%, capped at 75%.
  const all = resolve(amp, { buffs: ['zid-an-haras', 'vikla-safor', 'astral-bond', 'void-fuel'] });
  close(all.ammo.efficiency, 1.18);
  close(all.ammo.cost, 0.25);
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
  // Without Theorem a Residual arcane does no single-target damage, so it is not picked. Pax Charge
  // is: this chamber's battery (1.7 / 1.5 + 11 / 50 = 1.35 s) cycles faster than its 1.7 s reload.
  const plain = search(snapshot, { weapon: kitgun, objective: 'dps', enemy: 'Bombard', level: 100, limit: 1, chooseArcane: true }).builds[0];
  assert.deepEqual(plain.arcanes.map((arcane) => snapshot.arcanes[arcane.name].slot).sort(), ['kitgun', 'secondary']);
  assert.ok(plain.arcanes.some((arcane) => arcane.name === 'Pax Charge'));

  const zaw = search(snapshot, { weapon: 'Balla / Kroostra / Vargeet Jai II', objective: 'group', enemy: 'Bombard', level: 100, limit: 1, chooseArcane: true }).builds[0];
  assert.ok(zaw.arcanes.some((arcane) => arcane.name === 'Exodia Force'));
});

void test('a Residual arcane on the weapon sets the Theorem Demulcent element', () => {
  const total = (arcane: string) => resolve('Catchmoon / Gibber / Bashrack', { mods: [{ name: 'Deep Freeze' }], arcanes: [arcane], warframeArcanes: ['Theorem Demulcent'], conditions: { inResidualZone: 15 } }).damage.perProjectile;
  assert.ok(total('Residual Boils').blast && total('Residual Shock').magnetic && total('Residual Viremia').viral);
});

void test('radial attacks aimed at the head: slams and launcher explosions are body hits, the Incarnon form is not (#22)', () => {
  const same = (weapon: string, mode?: string): void => {
    close(resolve(weapon, { mode, hit: 'head' }).averageShotDamage, resolve(weapon, { mode }).averageShotDamage);
  };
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

void test('Pax Charge: the kitgun becomes a battery, reload-triggered effects never fire (#26)', () => {
  const kitgun = 'Catchmoon / Gibber / Bashrack'; // secondary Catchmoon: 11 rounds, 1.7 s reload, refills at 50/s
  // Delay 1.7 / (1 + 50%) at rank 3, 1.7 / (1 + 12.5%) at rank 0, then 11 rounds / 50 per second.
  close(resolve(kitgun, { arcanes: ['Pax Charge'] }).reloadTime, 1.7 / 1.5 + 11 / 50);
  close(resolve(kitgun, { arcanes: [{ name: 'Pax Charge', rank: 0 }] }).reloadTime, 1.7 / 1.125 + 11 / 50);
  close(resolve(kitgun).reloadTime, 1.7);
  // Arcane Awakening (On Reload: +150% pistol damage) does nothing on a battery.
  const awakening = { warframeArcanes: ['Arcane Awakening'], stackMode: 'max' as const };
  close(resolve(kitgun, { arcanes: ['Pax Charge'], ...awakening }).averageShotDamage, resolve(kitgun, { arcanes: ['Pax Charge'] }).averageShotDamage);
  assert.ok(resolve(kitgun, awakening).averageShotDamage > resolve(kitgun).averageShotDamage * 2);
  // Arcane names match without case, as the arcane lookup does.
  close(resolve(kitgun, { arcanes: ['pax charge'] }).reloadTime, 1.7 / 1.5 + 11 / 50);
});

void test('Pax Charge: the recharge delay never drops below 0.5 s (wiki Reload) (#26)', () => {
  // Tombfinger secondary: 0.9 s reload, 9 rounds at 50/s. 0.9 / (1 + 50% + 48% Quickdraw) = 0.455 s -> 0.5 s.
  close(resolve('Tombfinger / Gibber / Zip', { mods: ['Quickdraw'], arcanes: ['Pax Charge'] }).reloadTime, 0.5 + 9 / 50);
});

void test('Residual Malodor: 20% of kills leave a 40 Cold/s zone on the group (#26)', () => {
  const kitgun = 'Catchmoon / Gibber / Bashrack';
  const charger = scaleEnemy(snapshot, defined(snapshot.enemies.Charger), 30); // Infested, no armour: Cold at 1x
  const zone = resolve(kitgun, { arcanes: ['Residual Malodor'] });
  assert.deepEqual(zone.residualZone, { type: 'cold', dps: 40, seconds: 12 });
  const plain = hitEnemy(snapshot, resolve(kitgun), charger, { density: 0.5 });
  const withZone = hitEnemy(snapshot, zone, charger, { density: 0.5 });
  const ttk = defined(plain.timeToKill);
  close(defined(withZone.timeToKill), ttk); // a single target never stands in its own zone
  // Each kill: 0.2 x 40 x min(12 s, kill time) on each enemy within 9 m of it (#119: the room).
  const carried = (0.2 * 40 * Math.min(12, ttk)) / charger.health;
  assert.equal(defined(plain.room).work, 50);
  close(defined(withZone.room).work, clearWork({ aoe: null, chain: null, spread: [{ radius: 9, share: carried, byTime: false }] }, roomPositions(50)), 1e-9);
  close(defined(withZone.groupTimeToKill), ttk * defined(withZone.room).work, 1e-9);
  assert.equal(resolve(kitgun, { arcanes: ['Residual Shock'] }).residualZone, null); // no damage rate known
  assert.deepEqual(resolve(kitgun, { arcanes: ['residual malodor'] }).residualZone, zone.residualZone);
});
