// The room bound's proof, step by step (docs/performance_research.md, appendix D): each step is an inequality about what the room reads off one
// fight curve, checked here against the curves real rooms are priced from. A whole room is often 2x under its bound, so a
// broken step can hide there; these checks are tight (a plain fight reaches 99.9% of its ceiling).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build, type ResolvedBuild } from '../src/engine/build.ts';
import { hitEnemy, steadyRoomCeiling } from '../src/engine/damage.ts';
import { missionOptions, ROOM_SECONDS, type FightCurve, type RoomSetup } from '../src/engine/room.ts';
import { cloudLeft } from '../src/engine/room-burn.ts';
import { KnotCurve, TraceCurve } from '../src/engine/room-fight.ts';

const snapshot = loadSnapshot();
const named = (names: string[]): { name: string }[] => names.map((name) => ({ name }));
/** A kill's root may book this many pulls beyond the trigger's, per pull a second (room-bound.ts KILL_STEPS). */
const KILL_CREDIT = 4e-6 * (ROOM_SECONDS / 8);

interface Case { name: string; input: Build; enemy: string; level: number; change?: Partial<ResolvedBuild>; knots?: boolean }
const blastAndViral = { perProjectile: { blast: 8, viral: 4, electricity: 4 }, projectileTotal: 16 };
const CASES: Case[] = [
  { name: 'Soma Prime, plain', input: { weapon: 'Soma Prime', mods: named(['Serration', 'Split Chamber', 'Vital Sense', 'Point Strike']) }, enemy: 'Corrupted Heavy Gunner', level: 60 },
  { name: 'Hek, Heat and Toxin against shields', input: { weapon: 'Hek', mods: named(['Primed Point Blank', "Hell's Chamber", 'Toxic Barrage', 'Scattering Inferno']) }, enemy: 'Corpus Tech', level: 40, knots: true },
  { name: 'Amprex, Electricity', input: { weapon: 'Amprex', mods: named(['Serration', 'Split Chamber', 'Stormbringer', 'Rifle Aptitude']) }, enemy: 'Lancer', level: 20 },
  // The counterexample to the Blast step as first written (2026-12-24): between two knots the lower fight is asked past its own kill.
  { name: 'Baza Prime pushed: Blast, two pulls a magazine, read between knots', input: { weapon: 'Baza Prime', mods: [], stackMode: 'none' }, enemy: 'Heavy Gunner', level: 6, knots: true, change: { magazineSize: 2, reloadTime: 5, fireRate: 33.333336, multishot: 5, statusChance: 8, dotSeed: 80, damage: blastAndViral } },
  { name: 'Boar pushed: Gas and Blast', input: { weapon: 'Boar', mods: [] }, enemy: 'Runner', level: 18, knots: true, change: { magazineSize: 20, reloadTime: 5, fireRate: 20.8, multishot: 16, statusChance: 8, dotSeed: 660, spoolSeconds: 0.5, damage: { perProjectile: { gas: 15, blast: 7.5 }, projectileTotal: 22.5 } } },
  { name: 'Braton pushed: Gas with a seed under 1, Tau', input: { weapon: 'Braton', mods: [], stackMode: 'none' }, enemy: 'Butcher', level: 1, change: { statusChance: 1, dotSeed: 0.01, damage: { perProjectile: { gas: 0.5, tau: 0.5 }, projectileTotal: 1 } } },
  { name: 'Soma Prime, on-kill stacks (Galvanized)', input: { weapon: 'Soma Prime', mods: named(['Galvanized Chamber', 'Galvanized Scope', 'Galvanized Aptitude', 'Serration', 'Hellfire']) }, enemy: 'Heavy Gunner', level: 100 },
];

/** Every step's worst ratio of what the room reads over what the bound allows, for one build. */
function worstOf({ input, enemy, level, change = {} }: Case): { worst: Record<string, number>; knots: number } {
  const resolved = { ...resolveBuild(snapshot, input), ...change };
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies[enemy], level);
  let curves: FightCurve[] = [];
  let setup: RoomSetup | undefined;
  const options = { steadyStatus: true, kills: 10, input, mission: missionOptions({ layouts: 1, move: 'off' }), missionHook: { curves: (found: FightCurve[]) => { curves = found; }, setup: (found: RoomSetup) => { setup = found; } } };
  const ceiling = steadyRoomCeiling(snapshot, resolved, scaled, options);
  hitEnemy(snapshot, resolved, scaled, options);
  assert.ok(ceiling && setup, 'a ceiling and a room');
  const { fireRate, sustained, idle } = ceiling.trigger;
  const { health, minSeconds, gas, cycle } = setup;
  const envelope = (seconds: number): number => Math.min(fireRate * seconds, sustained * (seconds + idle)) + KILL_CREDIT * fireRate;
  const allowed = (source: string): number => ceiling.spreads.filter((spread) => spread.source === source).reduce((sum, spread) => sum + spread.perPull, 0);
  const once = ceiling.spreads.reduce((sum, spread) => sum + (spread.perFight ?? 0), 0);
  const worst: Record<string, number> = { direct: 0, electricity: 0, gas: 0, blast: 0, early: 0 };
  const say = (step: string, value: number, limit: number): void => { if (value > 0) worst[step] = Math.max(worst[step], value / limit); };
  let seed = 7;
  const random = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  let knots = 1;
  for (const curve of curves) {
    assert.ok(curve instanceof KnotCurve || curve instanceof TraceCurve, 'a fight that kills (killsAtAnyStacks)');
    const top = curve instanceof KnotCurve ? curve.knots[curve.knots.length - 1].scale : 1;
    if (curve instanceof KnotCurve) knots = curve.knots.length;
    for (let k = 0; k < 400; k++) {
      // A target as the room asks for it: any pool scale and magazine phase, any health left.
      const at = { scale: top ** random(), phase: Number.isFinite(cycle) ? cycle * random() : 0 };
      const x = (random() < 0.3 ? 1 : random()) * at.scale;
      const needed = curve.timeFor(x, at);
      const seconds = needed === null ? ROOM_SECONDS : Math.max(needed, minSeconds);
      const spent = Math.min(ROOM_SECONDS, seconds) * random();
      say('direct', curve.dealtBy(spent, at), envelope(spent) * ceiling.perPull(spent));
      // A burn can end a fight before its first pull is over (room.ts diesAt): Blast then bursts one whole pull's stacks.
      if (gas) say('early', curve.spreadAt(minSeconds * random(), at)[2] / health, once);
      if (needed === null || seconds > ROOM_SECONDS) continue;
      const pulls = envelope(seconds);
      say('direct', x, pulls * ceiling.perPull(seconds));
      const spread = curve.spreadAt(seconds, at);
      const cloud = gas ? cloudLeft(gas, seconds) : { stacks: 0, seconds: 0 };
      const linger = (cloud.stacks * curve.pullAt(seconds, at).gasTick * cloud.seconds) / health;
      say('electricity', spread[0] / health, pulls * allowed('electricity'));
      say('gas', spread[1] / health + linger, pulls * allowed('gas'));
      say('blast', spread[2] / health, pulls * allowed('blast'));
    }
  }
  return { worst, knots };
}

for (const entry of CASES) {
  void test(`every step holds: ${entry.name}`, () => {
    const { worst, knots } = worstOf(entry);
    for (const [step, ratio] of Object.entries(worst)) assert.ok(ratio <= 1 + 1e-9, `${step}: the room reads ${String(ratio)} times what the bound allows`);
    if (entry.knots) assert.ok(knots > 1, 'read between knots');
  });
}

void test('the checks have teeth: a plain fight comes within 10% of its ceiling, an early Blast burst within 1%', () => {
  assert.ok(worstOf(CASES[0]).worst.direct > 0.9);
  assert.ok(worstOf(CASES[4]).worst.early > 0.99);
});
