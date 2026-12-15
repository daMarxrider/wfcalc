/**
 * Slow test files run in parts on separate CI runners (tools/test-shard.ts, #312). These keep the
 * parts and the workflow in step: no part dropped, none run twice, and the required checks still report.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SHARDS, shardArgs } from '../tools/test-shard.ts';

const workflow = readFileSync(new URL('../.github/workflows/test.yml', import.meta.url), 'utf8');
const sharded = Object.entries(SHARDS).map(([file, groups]) => ({ file, parts: (groups ?? []).length + 1 }));

void test('a part runs the tests named for it; the last part runs every test the others do not take', () => {
  assert.deepEqual(shardArgs('tests/bruteforce.test.ts', 1), [
    '--test', '--test-name-pattern=^real weapon: arcanes brute forced', '--test-name-pattern=^a riven with its card values', 'tests/bruteforce.test.ts',
  ]);
  const last = shardArgs('tests/bruteforce.test.ts', 3);
  assert.equal(last.filter((arg) => arg.startsWith('--test-skip-pattern=')).length, 4);
  assert.ok(!last.some((arg) => arg.startsWith('--test-name-pattern=')));
});

void test('an unknown file or a part out of range is refused, not run as a whole file', () => {
  assert.throws(() => shardArgs('tests/unit.test.ts', 1), /not split into parts/);
  assert.throws(() => shardArgs('tests/gpu.test.ts', 0), /parts 1 to 3/);
  assert.throws(() => shardArgs('tests/gpu.test.ts', 4), /parts 1 to 3/);
});

void test('the workflow runs every part of every split file, once', () => {
  const runs = [...workflow.matchAll(/node tools\/test-shard\.ts (\S+) (\d+)/g)].map(([, file, part]) => `${file} ${part}`);
  const expected = sharded.flatMap(({ file, parts }) => Array.from({ length: parts }, (_, i) => `${file} ${String(i + 1)}`));
  const byName = (a: string, b: string): number => a.localeCompare(b);
  assert.deepEqual(runs.toSorted(byName), expected.toSorted(byName));
});

void test('the unit jobs leave out every split file, so none runs twice', () => {
  const unit = [...workflow.matchAll(/--test-shard=\d\/\d 'tests\/!\(([^)]*)\)\.test\.ts'/g)];
  assert.equal(unit.length, 2, 'two unit halves');
  for (const [, excluded] of unit) {
    for (const { file } of sharded) assert.ok(excluded.split('|').includes(file.replace(/^tests\/|\.test\.ts$/g, '')), `${file} left out of unit`);
  }
});

void test('the checks the ruleset requires by name still report: a gate for each split file, red unless every test job passed', () => {
  const gate = workflow.slice(workflow.indexOf('\n  gate:\n'), workflow.indexOf('\n  record:'));
  assert.match(gate, /name: test \(\$\{\{ matrix\.name \}\}\)/);
  assert.match(gate, /name: \[unit, bruteforce, gpu, gpu-browser\]/);
  assert.match(gate, /needs: \[tested, test\]\n\s+if: always\(\)/);
  assert.match(gate, /\[ "\$TESTED" = success \] && \{ \[ "\$TESTS" = success \] \|\| \[ "\$TESTS" = skipped \]; \}/);
});
