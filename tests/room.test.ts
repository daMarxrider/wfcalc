import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearWork, roomEnemies, roomPositions, type Falloff, type RoomHit } from '../src/engine/room.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { gasRadius, hitEnemy, roomAreaHit } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { bruteForce } from '../src/engine/bruteforce.ts';
import { loadSnapshot } from '../src/data.ts';
import { InputError } from '../src/errors.ts';
import { close, defined } from './builders.ts';

const fifty = roomPositions(roomEnemies(0.5));
const aoe = (centre: number, radius: number, falloff: Falloff | null = null): RoomHit => ({ aoe: { centre, radius, falloff }, chain: null, spread: [] });

void test('the room holds 100 m² x density enemies on distinct, evenly spaced spots inside it', () => {
  assert.equal(fifty.length, 50);
  assert.equal(new Set(fifty.map(([x, y]) => `${String(x)},${String(y)}`)).size, 50);
  assert.ok(fifty.every(([x, y]) => x > 0 && x < 10 && y > 0 && y < 10));
  assert.deepEqual(roomPositions(2), [[2.5, 5], [7.5, 5]]);
});

void test('a blast of radius 0 hits only its target: the room is fifty kills', () => {
  assert.equal(clearWork(aoe(0.9, 0), fifty), 50);
});

void test('a blast covering the whole room hits all 50 enemies at density 0.5', () => {
  // Full damage on everyone: the first kill clears the room.
  assert.equal(clearWork(aoe(1, 15), fifty), 1);
  // Half damage on the others: each kill leaves them half of what they had, 1 + 1/2 + 1/4 + ... = 2.
  close(clearWork(aoe(0.5, 15), fifty), 2, 1e-6);
});

void test('falloff at a known distance: two enemies 5 m apart (density 0.02)', () => {
  const two = roomPositions(roomEnemies(0.02));
  // Falloff 0-7 m, -70%: 1 - 0.7 x 5/7 = 0.5 at 5 m, so 0.9 x 0.5 = 0.45 of the second enemy goes with the first.
  close(clearWork(aoe(0.9, 7, { start: 0, end: 7, reduction: 0.7 }), two), 1.55);
  // A 4 m blast does not reach 5 m.
  assert.equal(clearWork(aoe(0.9, 4, { start: 0, end: 4, reduction: 0.7 }), two), 2);
  // A chain link at 75% reaches the nearest enemy wherever it stands.
  close(clearWork({ aoe: null, chain: { links: 1, falloff: 0.75 }, spread: [] }, two), 1.25);
});

void test('a burst at death (Blast) takes its full share off the others, however worn down the target was', () => {
  // Each kill takes 30% off the others: 1 + 0.7 + 0.4 + 0.1 + 0 (#9's sum of max(0, 1 - j c)).
  const together: [number, number][] = Array.from({ length: 5 }, () => [5, 5]);
  close(clearWork({ aoe: null, chain: null, spread: [{ radius: 3, share: 0.3, byTime: false }] }, together), 2.2);
});

void test('DoT spread scales with the health the target had left: 5% per kill over 50 enemies in range', () => {
  const room = (byTime: boolean) => clearWork({ aoe: null, chain: null, spread: [{ radius: 20, share: 0.05, byTime }] }, fifty);
  // A full 5% per kill: 1 + 0.95 + 0.9 + ... + 0.05, 20 kills, 10.5.
  close(room(false), 10.5, 1e-6);
  // 5% of what the target had left: each kill leaves the others 0.95 of theirs, sum of 0.95^k for k < 50.
  close(room(true), (1 - 0.95 ** 50) / 0.05, 1e-6);
  close(room(true), 18.46, 1e-3);
});

void test('the radial hit and the spread add up on a neighbour', () => {
  const two = roomPositions(roomEnemies(0.02));
  // 0.45 from the blast at 5 m (as above) and 0.2 from a 6 m DoT spread: 0.35 of the second is left.
  const hit: RoomHit = { aoe: { centre: 0.9, radius: 7, falloff: { start: 0, end: 7, reduction: 0.7 } }, chain: null, spread: [{ radius: 6, share: 0.2, byTime: true }] };
  close(clearWork(hit, two), 1.35);
});

void test('targets go by radial value; a worn-down target blasts with what it had left', () => {
  // Four in a row 3 m apart, a 3.5 m blast at half a kill: the inner two (two neighbours) go first.
  const row: [number, number][] = [[1, 5], [4, 5], [7, 5], [10, 5]];
  // B dies (1): A and C drop to 0.5. C dies (0.5): D loses 0.5 x 0.5, 0.75 left. A (0.5), D (0.75).
  close(clearWork(aoe(0.5, 3.5), row), 1 + 0.5 + 0.5 + 0.75);
});

void test('the Gas cloud grows 0.3 m per stack the build keeps up, at most 10 stacks', () => {
  const gas = (procsPerSecond: number, statusDurationBonus = 0) => gasRadius({ statusDurationBonus } as never, [{ type: 'gas', procsPerSecond } as never]);
  // 0.5 procs/s x 6 s = 3 stacks: 3 + 0.3 x 2.
  close(gas(0.5), 3.6);
  // Twice the duration, twice the stacks: 6.
  close(gas(0.5, 1), 4.5);
  close(gas(10), 5.7);
  close(gasRadius({ statusDurationBonus: 0 } as never, []), 3);
});

void test('density 0, below 0, not a number or above 2 is refused', () => {
  for (const density of [0, -0.5, Number.NaN, 2.5]) assert.throws(() => roomEnemies(density), InputError, String(density));
  assert.equal(roomEnemies(2), 200);
});

const snapshot = loadSnapshot();
const bombard = scaleEnemy(snapshot, snapshot.enemies.Bombard, 100);
const zarr = (mods: string[], extra: object = {}) => {
  const build = { weapon: 'Kuva Zarr', mods: mods.map((name) => ({ name })), ...extra };
  return { resolved: resolveBuild(snapshot, build), hit: hitEnemy(snapshot, resolveBuild(snapshot, build), bombard, { density: 0.5 }) };
};

void test('Firestorm widens Kuva Zarr\'s blast in the room; Primary Compression shrinks it to 20% while aiming', () => {
  const plain = zarr(['Serration']);
  const firestorm = zarr(['Serration', 'Firestorm']);
  const compressed = zarr(['Serration'], { arcanes: ['Primary Compression'], conditions: { aiming: 1 } });
  close(firestorm.resolved.blastRadiusMultiplier, 1.24);
  close(compressed.resolved.blastRadiusMultiplier, 0.2);
  const work = (hit: ReturnType<typeof hitEnemy>) => defined(hit.room).work;
  assert.ok(work(firestorm.hit) < work(plain.hit), 'a wider blast clears the room in fewer kills');
  assert.ok(work(compressed.hit) > work(plain.hit), 'a narrower blast needs more kills');
  // Same single-target kill time with Firestorm: only the room gets faster.
  assert.equal(firestorm.hit.timeToKill, plain.hit.timeToKill);
  close(defined(plain.hit.groupTimeToKill), work(plain.hit) * defined(plain.hit.timeToKill));
});

void test('the group objective refuses density 0 before it searches', async () => {
  await assert.rejects(bruteForce(snapshot, { weapon: 'Kuva Zarr', enemy: 'Bombard', objective: 'group', density: 0, pool: 4, workers: 1 }), /density must be above 0/);
});

void test('the blast is the attack fired: a glaive swing has none, its throw\'s explosion is all radial', () => {
  const glaive = (mode?: string) => roomAreaHit(resolveBuild(snapshot, { weapon: 'Glaive Prime', mods: [], mode })).aoe;
  assert.equal(glaive(), null);
  const explosion = defined(glaive('Throw Bounce Explosion'));
  assert.equal(explosion.centre, 1);
  assert.equal(explosion.radius, 4.8);
});

void test('a gun whose explosion is a mode of its own: the radial share is explosion / (impact + explosion)', () => {
  const area = (weapon: string) => defined(roomAreaHit(resolveBuild(snapshot, { weapon, mods: [] })).aoe);
  // Acceltra: Rocket Impact 35, Rocket Explosion 44 (0-4 m, -50%).
  close(area('Acceltra').centre, 44 / 79);
  assert.equal(area('Acceltra').radius, 4);
  // Opticor: Charged Shot 1000, Charged Shot AoE 400.
  close(area('Opticor').centre, 400 / 1400);
  const room = defined(hitEnemy(snapshot, resolveBuild(snapshot, { weapon: 'Acceltra', mods: [] }), bombard, { density: 0.5 }).room);
  assert.ok(room.work < 50, `Acceltra's rocket clears part of the room: ${String(room.work)}`);
  // A melee weapon's slam is not its swing's blast.
  assert.equal(roomAreaHit(resolveBuild(snapshot, { weapon: 'Skana', mods: [] })).aoe, null);
});

void test('Volatile Quick Return adds 3 m to the throw\'s 4.8 m explosion (#176)', () => {
  const explosion = (mods: string[]) => defined(roomAreaHit(resolveBuild(snapshot, { weapon: 'Glaive Prime', mode: 'Throw Bounce Explosion', mods: mods.map((name) => ({ name })) })).aoe);
  close(explosion(['Volatile Quick Return']).radius, 7.8);
  // The falloff stretches with the blast, as Firestorm's does.
  close(defined(explosion(['Volatile Quick Return']).falloff).end, 7.8);
  close(explosion([]).radius, 4.8);
});

void test('Primary Compression gives Torid\'s Incarnon form no damage bonus: the form has no explosion row (wiki)', () => {
  const ttk = (arcanes: string[]) => hitEnemy(snapshot, resolveBuild(snapshot, { weapon: 'Torid', mods: [{ name: 'Serration' }], incarnon: ['form'], arcanes, conditions: { aiming: 1 } }), bombard).timeToKill;
  assert.equal(ttk(['Primary Compression']), ttk([]));
});
