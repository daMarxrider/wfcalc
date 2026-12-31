/**
 * Alternate fire modes (#188): an attack fires with its own explosion, the dropdown lists one entry
 * per attack, and the old part names still resolve.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attackModes, fireModeChoices, resolveBuild as resolveQuantized, type Build } from '../src/engine/build.ts';
import { search } from '../src/engine/search.ts';
import { bruteForce } from '../src/engine/bruteforce.ts';
import { rivenPicker } from '../src/engine/riven-picker.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { sustainedPulls } from '../src/engine/dot.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { loadSnapshot } from '../src/data.ts';
import type { EnemyData, Snapshot } from '../src/types.ts';
import { close, mod, snapshot, stats, weapon } from './builders.ts';

const resolveBuild = (snap: Snapshot, build: Build) => resolveQuantized(snap, { quantize: false, ...build });

/** Auto fire, and a grenade alt-fire whose impact sets off a separate explosion. */
function grenadeRifle() {
  const rifle = weapon({ impact: 20 });
  rifle.modes = [
    { name: 'Auto', stats: stats({ impact: 20 }), trigger: 'Projectile' },
    { name: 'Grenade Impact', stats: stats({ impact: 100, critChance: 0.1, statusChance: 0.2 }), trigger: 'Projectile' },
    { name: 'Grenade AoE', stats: stats({ blast: 300, critChance: 0.3, statusChance: 0.6 }), trigger: 'AoE', falloff: { start: 0, end: 6, reduction: 0.5 } },
  ];
  return snapshot([rifle], []);
}

void test('an alt-fire includes its own explosion', () => {
  const snap = grenadeRifle();
  const alt = resolveBuild(snap, { weapon: 'Test Weapon', mods: [], mode: 'Grenade Impact' });
  close(alt.damage.projectileTotal, 400);
  // Crit and status: weighted by the damage of each part (100 : 300).
  close(alt.critChance, 0.25);
  close(alt.statusChance, 0.5);
  // The explosion lands as a body hit: a headshot multiplies only the impact's quarter.
  close(alt.headShare, 0.25);
  // Its falloff applies to the explosion part only.
  close(resolveBuild(snap, { weapon: 'Test Weapon', mods: [], mode: 'Grenade Impact', aoeDistance: 6 }).damage.projectileTotal, 100 + 300 * 0.5);
});

void test('the explosion alone still resolves by its old name', () => {
  close(resolveBuild(grenadeRifle(), { weapon: 'Test Weapon', mods: [], mode: 'Grenade AoE' }).damage.projectileTotal, 300);
});

void test('the attack list hides explosions that go off with another attack', () => {
  assert.deepEqual(attackModes(grenadeRifle().weapons['Test Weapon']).map((mode) => mode.name), ['Auto', 'Grenade Impact']);
});

void test('the data\'s parent attack pairs what the name rule cannot (Lenz: both blasts go off with the charged shot)', () => {
  const lenz = weapon({ impact: 50 });
  lenz.modes = [
    { name: 'Charged Shot', stats: stats({ impact: 50 }), trigger: 'Projectile' },
    { name: 'Initial Blast', stats: stats({ cold: 10 }), trigger: 'AoE', falloff: { start: 0, end: 5, reduction: 0.5 }, parent: 'Charged Shot' },
    { name: 'Bubble Collapse', stats: stats({ blast: 660 }), trigger: 'AoE', falloff: { start: 0, end: 5, reduction: 0.5 }, parent: 'Charged Shot' },
  ];
  assert.deepEqual(attackModes(lenz).map((mode) => mode.name), ['Charged Shot']);
  close(resolveBuild(snapshot([lenz], []), { weapon: 'Test Weapon', mods: [], mode: 'Charged Shot' }).damage.projectileTotal, 720);
});

void test('an attack that spends several rounds a shot holds fewer shots (wiki AmmoCost)', () => {
  const snap = grenadeRifle();
  const rifle = snap.weapons['Test Weapon'];
  rifle.modes[1] = { ...rifle.modes[1], ammoCost: 5 };
  // 10 rounds, 5 a grenade: 2 shots before the reload; the auto fire keeps its 10.
  close(resolveBuild(snap, { weapon: 'Test Weapon', mods: [], mode: 'Grenade Impact' }).magazineSize, 2);
  close(resolveBuild(snap, { weapon: 'Test Weapon', mods: [], mode: 'Auto' }).magazineSize, 10);
});

void test('a wiki parent never folds a melee slam or a DoT tick into another attack', () => {
  const axe = weapon({ slash: 100 }, { category: 'melee', type: 'Sword', modClasses: ['Melee'] });
  axe.modes = [
    { name: 'Normal Attack', stats: stats({ slash: 100 }), trigger: null },
    { name: 'Spectral Axe', stats: stats({ impact: 50 }), trigger: 'Projectile' },
    { name: 'Slam Attack', stats: stats({ impact: 200 }), trigger: 'AoE', falloff: { start: 0, end: 5, reduction: 0.5 }, parent: 'Spectral Axe' },
  ];
  assert.deepEqual(attackModes(axe).map((mode) => mode.name), ['Normal Attack', 'Spectral Axe', 'Slam Attack']);
  const rifle = weapon({ impact: 20 });
  rifle.modes = [
    { name: 'Normal Attack', stats: stats({ impact: 20 }), trigger: 'Projectile' },
    { name: 'Corrosive DoT', stats: stats({ corrosive: 50 }), trigger: 'DoT', parent: 'Normal Attack' },
  ];
  close(resolveBuild(snapshot([rifle], []), { weapon: 'Test Weapon', mods: [], mode: 'Normal Attack' }).damage.projectileTotal, 20);
});

void test('melee slams stay their own attack', () => {
  const sword = weapon({ slash: 100 }, { category: 'melee', type: 'Sword', modClasses: ['Melee'] });
  sword.modes = [
    { name: 'Normal Attack', stats: stats({ slash: 100 }), trigger: null },
    { name: 'Slam Attack', stats: stats({ impact: 200 }), trigger: 'AoE', falloff: { start: 0, end: 5, reduction: 0.5 } },
  ];
  assert.deepEqual(attackModes(sword).map((mode) => mode.name), ['Normal Attack', 'Slam Attack']);
  close(resolveBuild(snapshot([sword], []), { weapon: 'Test Weapon', mods: [], mode: 'Normal Attack' }).damage.projectileTotal, 100);
});

void test('Stahlta alt-fire is its projectile plus its AoE', () => {
  const real = loadSnapshot();
  const projectile = resolveBuild(real, { weapon: 'Stahlta', mods: [], mode: 'Alt-Fire' });
  assert.equal(projectile.mode?.name, 'Alt-Fire');
  close(projectile.damage.projectileTotal, 120 + 180 + 300 + 1200);
  // Crit 40% on both parts; status weighted by damage: (600 x 32% + 1200 x 50%) / 1800 = 44%.
  close(projectile.critChance, 0.4);
  close(projectile.statusChance, 0.44);
  close(resolveBuild(real, { weapon: 'Stahlta', mods: [], mode: 'Alt-Fire AoE' }).damage.projectileTotal, 1200);
  assert.deepEqual(attackModes(real.weapons.Stahlta).map((mode) => mode.name), ['Auto', 'Alt-Fire']);
  assert.deepEqual(attackModes(real.weapons['Corinth Prime']).map((mode) => mode.name), ['Buckshot', 'Air Burst Projectile']);
});

const dummy: EnemyData = {
  id: 'Dummy', name: 'Dummy', faction: 'grineer', healthClass: 'Grineer', kind: 'Grineer', baseLevel: 1,
  health: 50_000, shield: 0, armor: 0,
  pools: [{ type: 'Neutral Flesh', category: 'health', amount: 50_000 }],
  toxinBypassesShields: true,
};
const serration = mod('Serration', 10, ['+165% Damage']);
const hellfire = mod('Hellfire', 5, ['+90% Heat']);

/** The grenade rifle with mods and a target: its alt-fire out-damages the auto fire 400 to 40 per second. */
function grenadeRange(): Snapshot {
  const snap = grenadeRifle();
  snap.mods = { Serration: serration, Hellfire: hellfire };
  snap.enemies = { Dummy: dummy };
  return snap;
}

void test('best fire mode tries the arsenal profile and every other gun attack, not a picked one', () => {
  const rifle = grenadeRifle().weapons['Test Weapon'];
  assert.deepEqual(fireModeChoices(rifle), [undefined, 'Grenade Impact']);
  assert.deepEqual(fireModeChoices(rifle, { mode: 'Auto' }), ['Auto']);
});

void test('best fire mode skips what is not a way to fire the gun', () => {
  const gun = weapon({ impact: 50 });
  const mode = (name: string, trigger: string | null) => ({ name, stats: stats({ impact: 50 }), trigger });
  gun.modes = [
    mode('Normal Attack', 'Projectile'), mode('Headshot Explosion', 'AoE'), mode('Reload From Empty Impact', 'Projectile'),
    mode('Turret Expiry', 'AoE'), mode('Cube (shot by player)', null), mode('Beacon', 'Projectile'), mode('Embedded Detonation', 'Projectile'),
    mode('2nd Attack', 'Projectile'), mode('Third Attack', 'Projectile'), mode('Alt-Fire Damage over Time', null),
    mode('Alt-Fire', 'Projectile'),
  ];
  assert.deepEqual(fireModeChoices(gun), [undefined, 'Alt-Fire']);
});

void test('a lone AoE attack is a fire mode of its own (Glory, Balefire Charger)', () => {
  const real = loadSnapshot();
  // Glory's is an attack of its own, but gated by Judgments and energy, so best fire mode skips it.
  assert.deepEqual(attackModes(real.weapons.Glory).map((mode) => mode.name), ['Normal Attack', 'Alternate Fire']);
  assert.deepEqual(fireModeChoices(real.weapons.Glory), [undefined]);
  assert.deepEqual(fireModeChoices(real.weapons['Balefire Charger']), [undefined, 'Charged Shot', 'Alt Fire Shot']);
});

void test('an explosion or cloud right after a hit goes off with it, even with no shared name (Astilla, Pox)', () => {
  const real = loadSnapshot();
  assert.deepEqual(attackModes(real.weapons.Astilla).map((mode) => mode.name), ['Slug Impact']);
  assert.deepEqual(attackModes(real.weapons.Pox).map((mode) => mode.name), ['Spore Impact']);
  assert.deepEqual(fireModeChoices(real.weapons.Astilla), [undefined]);
});

void test('a Corecracker-shaped alt-fire (one lone AoE burst) stays selectable and leaves the primary alone', () => {
  const pistol = weapon({ impact: 50 }, { category: 'secondary', type: 'Pistol', modClasses: ['Pistol'] });
  pistol.modes = [
    { name: 'Normal Attack', stats: stats({ impact: 50 }), trigger: 'Projectile' },
    { name: 'Fan the Hammer', stats: stats({ blast: 400 }), trigger: 'AoE', falloff: { start: 0, end: 4, reduction: 0.5 } },
  ];
  assert.deepEqual(fireModeChoices(pistol), [undefined, 'Fan the Hammer']);
  const snap = snapshot([pistol], []);
  close(resolveBuild(snap, { weapon: 'Test Weapon', mods: [], mode: 'Normal Attack' }).damage.projectileTotal, 50);
  close(resolveBuild(snap, { weapon: 'Test Weapon', mods: [], mode: 'Fan the Hammer' }).damage.projectileTotal, 400);
});

void test('a lone "Alt-Fire Explosion" is an attack of its own, not part of the primary', () => {
  const gun = weapon({ impact: 50 });
  gun.modes = [
    { name: 'Normal Attack', stats: stats({ impact: 50 }), trigger: 'Projectile' },
    { name: 'Alt-Fire Explosion', stats: stats({ blast: 400 }), trigger: 'AoE', falloff: { start: 0, end: 4, reduction: 0.5 } },
  ];
  assert.deepEqual(fireModeChoices(gun), [undefined, 'Alt-Fire Explosion']);
  close(resolveBuild(snapshot([gun], []), { weapon: 'Test Weapon', mods: [], mode: 'Normal Attack' }).damage.projectileTotal, 50);
});

void test('a blast named only "Radial Attack" goes off with the hit before it (Kuva Bramma)', () => {
  const real = loadSnapshot();
  close(resolveBuild(real, { weapon: 'Kuva Bramma', mods: [], mode: 'Charged Shot', elementBonus: { type: 'heat', value: 0 } }).damage.projectileTotal, 187 + 839, 0.01);
});

void test('best fire mode keeps the Incarnon form and an all-rounder on one attack', async () => {
  const rifle = grenadeRifle().weapons['Test Weapon'];
  assert.deepEqual(fireModeChoices({ ...rifle, incarnonForm: rifle.stats }, { incarnon: ['form'] }), [undefined]);
  const result = await bruteForce(grenadeRange(), { weapon: 'Test Weapon', enemies: ['Dummy'], level: 1, objective: 'dps', simulate: false, bestMode: true });
  assert.equal(result.mode, undefined);
});

void test('best fire mode works on the time to kill too', () => {
  const best = search(grenadeRange(), { weapon: 'Test Weapon', enemy: 'Dummy', level: 1, objective: 'ttk', base: {}, bestMode: true });
  assert.equal(best.mode, 'Grenade Impact');
});

void test('group damage spreads the attack\'s own explosion, not a shotgun\'s falloff', () => {
  const snap = grenadeRange();
  const enemy = scaleEnemy(snap, dummy, 1);
  const group = (build: Build) => hitEnemy(snap, resolveBuild(snap, build), enemy, { targets: 3 }).multiTargetFactor;
  // Grenade: the 300 of 400 that explodes reaches both other targets (its Blast procs spread a little more).
  const grenade = group({ weapon: 'Test Weapon', mods: [], mode: 'Grenade Impact' });
  assert.ok(grenade >= 1 + 2 * 0.75 && grenade < 2.6, String(grenade));
  const shotgun = weapon({ impact: 100 }, { type: 'Shotgun', modClasses: ['Shotgun'] });
  shotgun.modes = [{ name: 'Buckshot', stats: stats({ impact: 100 }), trigger: 'Hit-Scan', falloff: { start: 10, end: 20, reduction: 0.5 } }];
  close(hitEnemy(snapshot([shotgun], [], [dummy]), resolveBuild(snapshot([shotgun], [], [dummy]), { weapon: 'Test Weapon', mods: [] }), enemy, { targets: 3 }).multiTargetFactor, 1);
});

void test('quick search with best fire mode picks the alt-fire and says so', () => {
  const request = { weapon: 'Test Weapon', enemy: 'Dummy', level: 1, objective: 'dps' as const, base: {} };
  const plain = search(grenadeRange(), request);
  const best = search(grenadeRange(), { ...request, bestMode: true });
  assert.equal(best.mode, 'Grenade Impact');
  assert.ok(best.builds[0].totalDps > plain.builds[0].totalDps);
  assert.match(best.notes[0], /Best fire mode: Grenade Impact \(tried arsenal, Grenade Impact\)/);
  assert.equal(plain.mode, undefined);
});

void test('brute force with best fire mode picks the alt-fire', async () => {
  const result = await bruteForce(grenadeRange(), { weapon: 'Test Weapon', enemy: 'Dummy', level: 1, objective: 'dps', simulate: false, bestMode: true });
  assert.equal(result.mode, 'Grenade Impact');
  close(result.builds[0].damagePerShot, resolveBuild(grenadeRange(), { weapon: 'Test Weapon', mods: result.builds[0].mods.map((entry) => entry.name), mode: 'Grenade Impact' }).averageShotDamage, 0.02);
});

void test('riven finder with best fire mode picks the alt-fire', async () => {
  const result = await rivenPicker(grenadeRange(), { weapon: 'Test Weapon', mods: [{ name: 'Serration' }, { name: 'Hellfire' }], enemy: 'Dummy', level: 1, objective: 'dps', bestMode: true });
  assert.equal(result.mode, 'Grenade Impact');
  assert.match(result.assumptions[0], /Best fire mode: Grenade Impact/);
});

/** A rifle firing 2/s whose alt-fire charges 1 s and whose other mode fires 3-round bursts (#196). */
function timedRifle(type = 'Rifle') {
  const rifle = weapon({ impact: 20 }, { type });
  rifle.modes = [
    { name: 'Auto', stats: stats({ impact: 20 }), trigger: 'Hit-Scan' },
    { name: 'Charged Shot', stats: stats({ impact: 200 }), trigger: 'Hit-Scan', chargeTime: 1 },
    { name: 'Burst', stats: stats({ impact: 20, fireRate: 5 }), trigger: 'Hit-Scan', burstCount: 3, burstDelay: 0.1 },
  ];
  return snapshot([rifle], [mod('Speed Trigger', 5, ['+60% Fire Rate'])]);
}
const rate = (snap: Snapshot, build: Partial<Build>) => resolveBuild(snap, { weapon: 'Test Weapon', mods: [], ...build }).fireRate;

void test('a charged shot waits its charge time plus the shot delay, and fire rate mods shorten both (wiki Fire Rate)', () => {
  // 1 s charge + 1 / 2 s shot delay.
  close(rate(timedRifle(), { mode: 'Charged Shot' }), 1 / 1.5);
  close(rate(timedRifle(), { mode: 'Charged Shot', mods: ['Speed Trigger'] }), 1.6 / 1.5);
  close(rate(timedRifle(), { mode: 'Auto' }), 2);
});

void test('a bow reloads instead of the shot delay: one arrow per charge time, an uncharged one at the semi-auto cap', () => {
  close(rate(timedRifle('Bow'), { mode: 'Charged Shot' }), 1);
  // Uncharged: no shot delay either, held to 10 a second (wiki Fire Rate); the reload sets the pace.
  close(rate(timedRifle('Bow'), { mode: 'Auto' }), 10);
});

void test('a burst fires N shots in the shot delay plus N burst delays, DE\'s arsenal rate (Burston 7.83)', () => {
  // 3 shots in 1/5 + 3 x 0.1 s.
  close(rate(timedRifle(), { mode: 'Burst' }), 3 / 0.5);
  close(rate(timedRifle(), { mode: 'Burst', mods: ['Speed Trigger'] }), (1.6 * 3) / 0.5);
  const real = loadSnapshot();
  close(resolveBuild(real, { weapon: 'Burston', mods: [], mode: 'Normal Attack' }).fireRate, real.weapons.Burston.stats.fireRate, 1e-3);
});

void test('the arsenal block takes the charge and ammo cost of the attack it shows, at that attack\'s rate', () => {
  const charged = timedRifle();
  charged.weapons['Test Weapon'].stats = stats({ impact: 200 });
  charged.weapons['Test Weapon'].modes[1].ammoCost = 5;
  close(rate(charged, {}), 1 / 1.5);
  // Staticor: 5 rounds a charged shot, so 10 rounds hold 2.
  close(resolveBuild(charged, { weapon: 'Test Weapon', mods: [] }).magazineSize, 2);
  // Same damage at another rate (Phantasma's beam and its plasma bomb): not that attack.
  const beam = timedRifle();
  beam.weapons['Test Weapon'].stats = stats({ impact: 200, fireRate: 12 });
  close(rate(beam, {}), 12);
});

void test('the Incarnon form fires with its own charge (Ballistica: 1 / (0.4 + 1 / 3.33))', () => {
  const snap = timedRifle();
  const rifle = snap.weapons['Test Weapon'];
  rifle.incarnonForm = stats({ impact: 300, fireRate: 2 });
  rifle.modes.push({ name: 'Incarnon Form', stats: stats({ impact: 300 }), trigger: 'Hit-Scan', chargeTime: 1 });
  close(rate(snap, { incarnon: ['form'] }), 1 / 1.5);
});

void test('gated attacks (a kill gauge, charges, a meter) are not ranked by best fire mode, but stay selectable', () => {
  const real = loadSnapshot();
  for (const [name, gated] of [['Trumna', 'Grenade Impact'], ['Sepulcrum', 'Lock-On Mode'], ['Grimoire', 'Active Attack'], ['Nunchasa', 'Alt-Fire']]) {
    assert.ok(!fireModeChoices(real.weapons[name]).includes(gated), `${name} ${gated}`);
    assert.equal(resolveBuild(real, { weapon: name, mods: [], mode: gated }).mode?.name, gated);
  }
  // A steady alt-fire is still tried.
  assert.ok(fireModeChoices(real.weapons.Stahlta).includes('Alt-Fire'));
});

/** The grenade rifle whose arsenal block shows its charged grenade, not the first attack (Nataruk, Staticor). */
function chargedArsenal(): Snapshot {
  const snap = grenadeRange();
  const rifle = snap.weapons['Test Weapon'];
  rifle.stats = stats({ impact: 100, critChance: 0.1, statusChance: 0.2 });
  rifle.modes = [
    { name: 'Uncharged', stats: stats({ impact: 100, blast: 300 }), trigger: 'Projectile' },
    { name: 'Charged', stats: stats({ impact: 100, critChance: 0.1, statusChance: 0.2 }), trigger: 'Projectile', chargeTime: 2 },
  ];
  return snap;
}

void test('best fire mode tries the first attack when the arsenal block shows another one (#196 review)', () => {
  assert.deepEqual(fireModeChoices(chargedArsenal().weapons['Test Weapon']), [undefined, 'Uncharged', 'Charged']);
  const request = { weapon: 'Test Weapon', enemy: 'Dummy', level: 1, objective: 'dps' as const, base: {} };
  const best = search(chargedArsenal(), { ...request, bestMode: true });
  assert.equal(best.mode, 'Uncharged');
  const real = loadSnapshot();
  for (const [name, first] of [['Staticor', 'Uncharged Projectile'], ['Opticor', 'Charged Shot'], ['Nataruk', 'Quick Shot'], ['Lenz', 'Charged Shot']]) {
    assert.ok(fireModeChoices(real.weapons[name]).includes(first), `${name} ${first}`);
  }
  // A first attack that resolves to the arsenal block itself is not searched twice.
  assert.ok(!fireModeChoices(real.weapons.Stahlta).includes('Auto'));
  assert.ok(!fireModeChoices(real.weapons.Epitaph).includes('Charged Shot'));
});

void test('shots per magazine divide the wiki magazine by the ammo cost once (Ballistica Prime 32 / 4, Staticor 48 / 5)', () => {
  const real = loadSnapshot();
  const magazine = (weapon: string, mode?: string) => resolveBuild(real, { weapon, mods: [], mode }).magazineSize;
  close(magazine('Ballistica Prime'), 8);
  close(magazine('Ballistica Prime', 'Normal Shot'), 8);
  close(magazine('Ballistica Prime', 'Charged Shot'), 8);
  close(magazine('Staticor', 'Uncharged Projectile'), 48);
  close(magazine('Staticor', 'Fully Charged Projectile'), 9);
  // The arsenal block shows the charged attack.
  close(magazine('Staticor'), 9);
});

void test('the Epitaph fires once per charge plus its 1.5 fire rate and never reloads (wiki Epitaph)', () => {
  const real = loadSnapshot();
  const charged = (mods: string[]) => resolveBuild(real, { weapon: 'Epitaph', mods, mode: 'Charged Shot' });
  const plain = charged([]);
  close(plain.fireRate, 1 / (0.36 + 1 / 1.5));
  close(resolveBuild(real, { weapon: 'Epitaph', mods: [], mode: 'Uncharged Direct Hit' }).fireRate, 1.5);
  // Reload speed does nothing: the sustained rate is the fire rate.
  close(sustainedPulls(charged(['Primed Quickdraw'])), sustainedPulls(plain));
  close(sustainedPulls(plain), plain.fireRate);
});
