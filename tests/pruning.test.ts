import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, mergeTop, planBruteForce, runShard, scaleTarget, type BruteForcePlan, type BruteForceRequest } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { pricedOnce, secondsAllowed, SharedFloor } from '../src/engine/pruning.ts';

const snapshot = loadSnapshot();
const KEEP = 10;

/** A plan over exactly these mods, with no Exilus and no shortlist: small enough to walk twice. */
function planOf(weapon: string, mods: string[], request: Partial<BruteForceRequest> = {}): BruteForcePlan {
  const fixed = planBruteForce(snapshot, { weapon, enemy: 'Bombard', level: 150, pool: 8, ...request, maxEvaluations: 1 });
  return { ...fixed, exilus: null, candidates: mods };
}

const RIFLE = ['Galvanized Chamber', 'Galvanized Aptitude', 'Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Primed Cryo Rounds', 'Infected Clip', 'Malignant Force', 'Vile Acceleration', 'Hunter Munitions'];
const SHOTGUN = ['Galvanized Hell', 'Galvanized Savvy', 'Primed Point Blank', "Hell's Chamber", 'Primed Ravage', 'Toxic Barrage', 'Frigid Blast', 'Shotgun Barrage', 'Primed Charged Shell', 'Scattering Inferno'];
const MELEE = ['Primed Pressure Point', 'Condition Overload', 'Blood Rush', 'Weeping Wounds', 'Organ Shatter', 'Primed Fury', 'Virulent Scourge', 'Vicious Frost', 'Volcanic Edge', 'Galvanized Steel'];

const CASES: { label: string; weapon: string; mods: string[]; request?: Partial<BruteForceRequest> }[] = [
  { label: 'a rifle with on-kill mods', weapon: 'Soma Prime', mods: RIFLE },
  { label: 'a shotgun that reloads often', weapon: 'Hek', mods: SHOTGUN },
  { label: 'a melee weapon', weapon: 'Nikana Prime', mods: MELEE },
  { label: 'a charge weapon', weapon: 'Dread', mods: RIFLE },
  { label: 'a beam', weapon: 'Ignis Wraith', mods: RIFLE },
  { label: 'an on-kill arcane', weapon: 'Braton Prime', mods: RIFLE, request: { base: { arcanes: ['Primary Merciless'] } } },
  { label: 'an arcane that builds up on procs', weapon: 'Soma Prime', mods: RIFLE, request: { base: { arcanes: ['Primary Blight'], stackMode: 'max' } } },
];

for (const { label, weapon, mods, request } of CASES) {
  for (const objective of ['ttk', 'kpm'] as const) {
    void test(`pruning keeps the same builds with the same scores: ${label} (${weapon}), ${objective}`, () => {
      const plan = planOf(weapon, mods, { ...request, objective });
      const pruned = runShard(snapshot, plan, { limit: KEEP });
      const full = runShard(snapshot, plan, { limit: KEEP, prune: false });
      assert.deepEqual(pruned.top, full.top);
      assert.equal(pruned.evaluated, full.evaluated);
      assert.ok(pruned.givenUp > 0, 'nothing was given up: the test proves nothing');
      assert.equal(full.givenUp, 0);
    });
  }
}

void test('shards that share a floor keep together what one full walk keeps', () => {
  const plan = planOf('Hek', SHOTGUN);
  const shards = 3;
  const floor = SharedFloor.buffer(shards);
  const parts = Array.from({ length: shards }, (_, shard) => runShard(snapshot, plan, { shard, shards, limit: KEEP, floor }));
  assert.deepEqual(mergeTop(parts, KEEP), runShard(snapshot, plan, { limit: KEEP, prune: false }).top);
});

void test('a score that is not one run of kills is never pruned: dps, one kill', () => {
  const givenUp = (request: Partial<BruteForceRequest>, weapon = 'Soma Prime'): number => runShard(snapshot, planOf(weapon, RIFLE.slice(0, 9), request), { limit: 1 }).givenUp;
  assert.equal(givenUp({ objective: 'dps' }), 0);
  assert.equal(givenUp({ kills: 1 }), 0);
});

void test('a build whose arcane builds up in the fight prices its run twice, so its first run proves nothing', () => {
  const once = (base: Partial<Build>): boolean => {
    const input: Build = { weapon: 'Soma Prime', mods: [{ name: 'Infected Clip' }], ...base };
    return pricedOnce(snapshot, input, resolveBuild(snapshot, input));
  };
  assert.equal(once({}), true);
  assert.equal(once({ arcanes: ['Primary Blight'], stackMode: 'max' }), false);
  assert.equal(once({ arcanes: ['Primary Merciless'], conditions: { onKill: 5 } }), true);
});

// The claim behind the cut: a run given up really takes longer than it was allowed, and any other run
// is priced exactly as without the limit. Tried at limits on both sides of each build's true time.
void test('a run is given up only when its full time is past the limit', () => {
  const mods = [RIFLE.slice(0, 8), RIFLE.slice(3, 11), RIFLE.slice(2, 6), ['Galvanized Chamber', 'Serration'], []];
  let gaveUp = 0;
  for (const weapon of ['Soma Prime', 'Dread', 'Braton Prime']) {
    for (const names of mods) {
      const input: Build = { weapon, mods: names.map((name) => ({ name })) };
      const resolved = resolveBuild(snapshot, input);
      const scaled = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 100);
      const options = { steadyStatus: true, kills: 10, input };
      const whole = hitEnemy(snapshot, resolved, scaled, options);
      assert.ok(whole.timeToKill !== null);
      const seconds = whole.timeToKill * 10;
      for (const share of [0.01, 0.2, 0.7, 0.999, 1.001, 3]) {
        const cut = hitEnemy(snapshot, resolved, scaled, { ...options, giveUpSeconds: share * seconds });
        if (cut.gaveUp) {
          gaveUp++;
          assert.ok(share < 1, `${weapon} ${names.join('+')}: given up at ${String(share)} of its time`);
        } else {
          assert.deepEqual(cut, whole);
        }
      }
    }
  }
  assert.ok(gaveUp > 0);
});

void test('the seconds allowed grow as the floor falls, and there is no limit without a floor or a run', () => {
  assert.ok(Math.abs(secondsAllowed('ttk', 10, 0.5) / 20 - 1) < 1.01e-4);
  assert.ok(Math.abs(secondsAllowed('kpm', 10, 60) / 10 - 1) < 1e-8);
  assert.equal(secondsAllowed('ttk', 10, 0), Infinity);
  assert.equal(secondsAllowed('ttk', 10, -Infinity), Infinity);
  assert.equal(secondsAllowed('ttk', 1, 0.5), Infinity);
  assert.equal(secondsAllowed('mission', 10, 0.5), Infinity);
});

void test('the shared floor is the lowest published score, and there is none until every shard has published', () => {
  const buffer = SharedFloor.buffer(2);
  const [first, second] = [0, 1].map((shard) => new SharedFloor(buffer, shard, 5));
  assert.equal(first.rank, 3);
  first.publish(0.8);
  assert.equal(first.value(), 0);
  second.publish(0.3);
  assert.equal(first.value(), 0.3);
  second.publish(0.9);
  assert.equal(second.value(), 0.8);
});

void test('verifyPruning passes on a simulated search across threads, and the result says how many builds were given up', async () => {
  const result = await bruteForce(snapshot, { weapon: 'Hek', enemy: 'Bombard', level: 100, pool: 14, limit: 2, rerank: 5, workers: 2, verifyPruning: true });
  assert.ok(result.builds.length === 2);
  assert.ok((result.givenUp ?? 0) > 0 && (result.givenUp ?? 0) < result.evaluated);
});
