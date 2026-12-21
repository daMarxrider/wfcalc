/**
 * Slow test files run in parts on separate CI runners (tools/test-shard.ts, #312). These keep the
 * parts and the workflow in step: no part dropped, none run twice, and the required checks still report.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { SHARDS, shardArgs } from '../tools/test-shard.ts';
import { jobArgs, type Selection } from '../tools/affected-tests.ts';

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

/** The test jobs of the workflow's matrix, by name (`checks` aside). */
const jobs = (): string[] => {
  const matrix = workflow.slice(workflow.indexOf('      matrix:\n        name:\n'), workflow.indexOf('    env:\n      JOB:'));
  return [...matrix.matchAll(/^ {10}- (.+)$/gm)].map(([, name]) => name).filter((name) => name !== 'checks');
};
const everything: Selection = { all: true, reason: 'test' };

void test('the workflow runs every part of every split file, once', () => {
  const runs = jobs().map((job) => JSON.stringify(jobArgs(job, everything)));
  for (const { file, parts } of sharded) {
    for (let part = 1; part <= parts; part++) {
      assert.equal(runs.filter((run) => run === JSON.stringify(shardArgs(file, part))).length, 1, `${file} part ${String(part)}`);
    }
  }
});

void test('the unit jobs leave out every file with a job of its own, so none runs twice', () => {
  const unit = jobs().filter((job) => job.startsWith('unit ')).map((job) => jobArgs(job, everything) ?? []);
  assert.equal(unit.length, 2, 'two unit halves');
  const ownJob = new Set([...sharded.map((s) => s.file), 'tests/pages-browser.test.ts', 'tests/phone-layout-browser.test.ts']);
  const inUnit = unit.flat().filter((arg) => arg !== '--test');
  const others = readdirSync(new URL('.', import.meta.url)).filter((name) => name.endsWith('.test.ts')).map((name) => `tests/${name}`).filter((file) => !ownJob.has(file));
  const byName = (a: string, b: string): number => a.localeCompare(b);
  assert.deepEqual(inUnit.toSorted(byName), others.toSorted(byName), 'every other test file, in one half only');
});

void test('the checks the ruleset requires by name still report: a gate for each split file, red unless every test job passed', () => {
  const gate = workflow.slice(workflow.indexOf('\n  gate:\n'), workflow.indexOf('\n  record:'));
  assert.match(gate, /name: test \(\$\{\{ matrix\.name \}\}\)/);
  assert.match(gate, /name: \[unit, bruteforce, gpu, gpu-browser\]/);
  assert.match(gate, /needs: \[tested, test\]\n\s+if: always\(\)/);
  assert.match(gate, /\[ "\$TESTED" = success \] && \{ \[ "\$TESTS" = success \] \|\| \[ "\$TESTS" = skipped \]; \}/);
});
