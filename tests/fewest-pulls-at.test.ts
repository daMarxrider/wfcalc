/** `fewestPullsAt` answers as `fewestPulls` does, to the bit, and works it out once where the seconds do not matter (run-bound.ts). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fewestPulls, fewestPullsAt, type PullCeiling } from '../src/engine/run-bound.ts';

const KILLS = 10;
const HEAT_SECONDS = 6;
/** On both sides of the Heat's own seconds in each of ten kills, and right at them. */
const SECONDS = [0.001, 1, 30, 59.999, 60, 60.001, 61, 90, 400, 16384];
const plain: PullCeiling = {
  pools: { overguard: 300, shield: 700, health: 1900 }, direct: { overguard: 13, shield: 17, health: 11, bypass: 0 },
  dot: { shield: 3, health: 7 }, heatPerSecond: { shield: 0, health: 0 }, heatSeconds: HEAT_SECONDS,
};
const stepped = { parts: [{ shield: 3, health: 7 }], free: { shield: 1, health: 2 }, perSecond: { shield: 0.3, health: 0.7 }, bypass: false };

/** The ceiling, with a count of how often it is worked through. */
function counted(most: PullCeiling): { most: PullCeiling; count: () => number } {
  let reads = 0;
  return { most: Object.defineProperty({ ...most }, 'direct', { get: () => { reads++; return most.direct; } }), count: () => reads };
}

const CASES: { what: string; most: PullCeiling; moves: boolean }[] = [
  { what: 'no Heat', most: plain, moves: false },
  { what: 'Heat on the health', most: { ...plain, heatPerSecond: { shield: 0, health: 2 } }, moves: true },
  { what: 'Heat on the shields only', most: { ...plain, heatPerSecond: { shield: 2, health: 0 } }, moves: true },
  { what: "the step simulation's damage a second, without Heat", most: { ...plain, stepped }, moves: true },
  { what: 'Toxin past the shields', most: { ...plain, direct: { ...plain.direct, bypass: 5 } }, moves: false },
  { what: 'a layer nothing hurts', most: { ...plain, direct: { ...plain.direct, overguard: 0 } }, moves: false },
];
for (const { what, most, moves } of CASES) {
  void test(`the same fewest pulls at any time: ${what}`, () => {
    const at = fewestPullsAt(most, KILLS);
    const answers = SECONDS.map((seconds) => {
      const pulls = fewestPulls(most, KILLS, seconds);
      assert.ok(Object.is(at(seconds), pulls), `${String(seconds)} s: ${String(at(seconds))}, not ${String(pulls)}`);
      return pulls;
    });
    // The case does what its name says: past 60 s the pulls fall, or never move.
    assert.equal(new Set(answers).size > 1, moves);
  });
}

void test('it is worked out once for all the times that give the same answer', () => {
  const short = counted({ ...plain, heatPerSecond: { shield: 0, health: 2 } });
  fewestPulls(short.most, KILLS, 1);
  const each = short.count();
  assert.ok(each > 0);
  const at = fewestPullsAt(short.most, KILLS);
  for (const seconds of SECONDS.filter((value) => value <= 60)) at(seconds);
  assert.equal(short.count(), 2 * each);

  const cold = counted(plain);
  const always = fewestPullsAt(cold.most, KILLS);
  const once = cold.count();
  for (const seconds of SECONDS) always(seconds);
  assert.equal(cold.count(), once);
});
