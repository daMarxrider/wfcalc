/** A run's later kill that would be step for step an earlier fight takes its result (simulate.ts RunFights, #509): the same as stepping it, to the bit. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import type { BuildUpSource } from '../src/engine/arcanes.ts';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build, type ResolvedBuild } from '../src/engine/build.ts';
import { RunFights, simulateKill, type SimulationOptions, type SimulationResult } from '../src/engine/simulate.ts';

const snapshot = loadSnapshot();

interface Run { build: ResolvedBuild; enemy?: string; level?: number; options?: Partial<SimulationOptions>; stacks?: (kill: number) => BuildUpSource[]; kills?: number }

/** Fights a run kill by kill, each once through RunFights and once stepped on its own; fails where they differ. Returns how many were not stepped again. */
function reusedIn({ build, enemy = 'Bombard', level = 60, options = {}, stacks, kills = 12 }: Run): number {
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies[enemy], level);
  const fights = new RunFights(snapshot, build, scaled);
  const timelines = new Set<SimulationResult['timeline']>();
  let trigger: SimulationOptions['trigger'];
  for (let kill = 0; kill < kills; kill++) {
    const fight: SimulationOptions = {
      factionMultiplier: 1, debuffs: {}, estimate: 2, ...options, trigger,
      ...(stacks ? { buildUp: { sources: stacks(kill), resolveAt: (counts: { earned?: number }) => ({ ...build, multishot: build.multishot * (1 + (counts.earned ?? 0)) }) } } : {}),
    };
    const result = fights.next(fight);
    assert.deepEqual(result, simulateKill(snapshot, build, scaled, fight), `kill ${String(kill + 1)}`);
    timelines.add(result.timeline);
    trigger = result.trigger;
  }
  // A fight that is reused shares its samples with the one it repeats.
  return kills - timelines.size;
}

const built = (weapon: string, mods: string[], rest: Partial<Build> = {}): ResolvedBuild => resolveBuild(snapshot, { weapon, mods, ...rest });
const RIFLE = ['Serration', 'Split Chamber', 'Infected Clip', 'Hellfire', 'Stormbringer', 'Vital Sense', 'Point Strike', 'Hunter Munitions'];
const SHOTGUN = ['Primed Point Blank', "Hell's Chamber", 'Toxic Barrage', 'Frigid Blast', 'Scattering Inferno', 'Primed Ravage'];

for (const [label, run] of Object.entries<Run>({
  'a rifle, several kills a magazine': { build: built('Soma Prime', RIFLE), level: 30 },
  'a shotgun with few shots': { build: built('Hek', SHOTGUN), level: 30 },
  'shields, and a recorded trace': { build: built('Braton Prime', RIFLE), enemy: 'Corpus Tech', options: { trace: true } },
  'a beam that ramps up': { build: built('Ignis Wraith', RIFLE) },
  'melee, which never waits': { build: built('Nikana Prime', ['Primed Pressure Point', 'Organ Shatter', 'True Steel']), level: 30 },
  'a gun that spools up': { build: built('Gorgon Wraith', RIFLE), level: 20 },
})) {
  void test(`a repeated fight has the stepped one's result: ${label}`, () => {
    const reused = reusedIn(run);
    assert.ok(reused > 0, 'no fight was reused: the test proves nothing');
  });
}

const RIFLE_BUILD = built('Soma Prime', RIFLE);
const source = (stacks: number): BuildUpSource => ({ name: 'earned', trigger: 'kill', chance: 1, seconds: 20, stacks, cap: 3, gains: true });

void test('a fight at other stacks is not the same fight', () => {
  // One stack more each kill, then at the cap: the first kills all differ, the last ones repeat.
  assert.equal(reusedIn({ build: RIFLE_BUILD, stacks: (kill) => [source(kill * 0.1)], kills: 5 }), 0);
  assert.ok(reusedIn({ build: RIFLE_BUILD, stacks: (kill) => [source(Math.min(3, kill))] }) > 0);
});

void test('a fight that starts in a reload, or whose magazine runs dry, is stepped', () => {
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 60);
  const base: SimulationOptions = { factionMultiplier: 1, debuffs: {}, estimate: 2 };
  const first = simulateKill(snapshot, RIFLE_BUILD, scaled, base);
  const fights = new RunFights(snapshot, RIFLE_BUILD, scaled);
  fights.next(base);
  const spent = RIFLE_BUILD.magazineSize - first.trigger.ammoLeft;
  assert.ok(spent > 5 && first.trigger.waitLeft === 0);
  const isReused = (trigger: NonNullable<SimulationOptions['trigger']>): boolean => {
    const result = fights.next({ ...base, trigger });
    assert.deepEqual(result, simulateKill(snapshot, RIFLE_BUILD, scaled, { ...base, trigger }));
    return result.trigger.waitLeft === 0 && result.timeToKill === first.timeToKill;
  };
  assert.ok(isReused({ ammoLeft: spent + 1, waitLeft: 0, reloadedAgo: 3 }));
  assert.ok(isReused({ ammoLeft: spent + 1e-6, waitLeft: 0, reloadedAgo: 3 }));
  for (const trigger of [{ ammoLeft: spent, waitLeft: 0 }, { ammoLeft: spent - 1, waitLeft: 0 }, { ammoLeft: 0, waitLeft: 0.4 }, { ammoLeft: 50, waitLeft: 1e-9 }]) isReused(trigger);
  // More than the magazine holds counts as a full one.
  assert.ok(isReused({ ammoLeft: 1e6, waitLeft: 0 }));
  isReused({ ammoLeft: 200, waitLeft: 0.2 });
  // Nor is a fight that started in a reload the pattern for one that does not.
  const late = new RunFights(snapshot, RIFLE_BUILD, scaled);
  late.next({ ...base, trigger: { ammoLeft: 0, waitLeft: 0.4 } });
  assert.deepEqual(late.next(base), first);
  assert.deepEqual(late.next({ ...base, trigger: { ammoLeft: 200, waitLeft: 0 } }).timeToKill, first.timeToKill);
});

void test('a fight with a reload in it is the same fight only from the same trigger', () => {
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 60);
  const base: SimulationOptions = { factionMultiplier: 1, debuffs: {}, estimate: 2 };
  const fights = new RunFights(snapshot, RIFLE_BUILD, scaled);
  const next = (trigger: SimulationOptions['trigger']): SimulationResult => {
    const result = fights.next({ ...base, trigger });
    assert.deepEqual(result, simulateKill(snapshot, RIFLE_BUILD, scaled, { ...base, trigger }));
    return result;
  };
  for (const trigger of [{ ammoLeft: 3, waitLeft: 0 }, { ammoLeft: 0, waitLeft: 0.2 }]) {
    const reloading = next(trigger);
    assert.notEqual(next({ ammoLeft: 200, waitLeft: 0 }).timeline, reloading.timeline);
    assert.equal(next(trigger).timeline, reloading.timeline);
  }
});

void test('stacks that run out in the fight change what the trigger fires with', () => {
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 60);
  const lost: BuildUpSource = { name: 'lost', trigger: 'kill', chance: 1, seconds: 0.2, stacks: 3, cap: 3 };
  const options: SimulationOptions = {
    factionMultiplier: 1, debuffs: {}, estimate: 2,
    buildUp: { sources: [lost], resolveAt: (counts) => ({ ...RIFLE_BUILD, fireRate: RIFLE_BUILD.fireRate * (1 + counts.lost) }) },
  };
  const fights = new RunFights(snapshot, RIFLE_BUILD, scaled);
  const first = fights.next(options);
  const later = { ...options, trigger: { ammoLeft: 190, waitLeft: 0 } };
  const second = fights.next(later);
  assert.equal(second.timeline, first.timeline);
  assert.deepEqual(second, simulateKill(snapshot, RIFLE_BUILD, scaled, later));
});

void test('a weapon that never waits repeats its fight at any ammunition, unless a step rounds differently', () => {
  const instant = { ...RIFLE_BUILD, reloadTime: 0, spoolSeconds: 0 };
  const scaled = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 60);
  const base: SimulationOptions = { factionMultiplier: 1, debuffs: {}, estimate: 2 };
  // Steps of 1 ms split by a reload add up to the same float; about 1 in 50 of the 10 ms ones do not, and that fight is stepped.
  for (const [step, all] of [[0.001, true], [0.01, false]] as const) {
    const fights = new RunFights(snapshot, instant, scaled);
    const first = fights.next({ ...base, step });
    let reused = 0;
    for (let i = 1; i <= 200; i++) {
      const fight: SimulationOptions = { ...base, step, trigger: { ammoLeft: i * 0.0137, waitLeft: 0 } };
      const result = fights.next(fight);
      if (result.timeline === first.timeline) reused++;
      if (i % 10 === 0 || result.timeline !== first.timeline) assert.deepEqual(result, simulateKill(snapshot, instant, scaled, fight));
    }
    assert.ok(all ? reused === 200 : reused > 100 && reused < 200, `${String(reused)} of 200 at ${String(step)} s`);
  }
});

void test('a build with an on-reload buff is stepped every time', () => {
  const build = { ...RIFLE_BUILD, reloadBuffSeconds: [0.4] };
  assert.ok(reusedIn({ build: RIFLE_BUILD, level: 30, stacks: () => [] }) > 0);
  assert.equal(reusedIn({ build, level: 30, stacks: () => [] }), 0);
});
