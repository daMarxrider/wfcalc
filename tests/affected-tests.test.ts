/** CI runs only the tests a change can affect; an unknown file runs everything (#322). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { jobArgs, reached, reachOf, select, type Selection } from '../tools/affected-tests.ts';

const reach = reachOf();
const tests = (selection: Selection): string[] => {
  if (selection.all) assert.fail(`everything runs: ${selection.reason}`);
  return selection.tests;
};
const SLOW_JOBS = ['bruteforce 1/3', 'bruteforce 2/3', 'bruteforce 3/3', 'gpu 1/3', 'gpu 2/3', 'gpu 3/3'];

void test('a UI-only change runs the browser tests and skips the brute force and GPU search jobs', () => {
  const selection = select(['src/web/style.css', 'src/web/index.html'], reach);
  const chosen = tests(selection);
  for (const file of ['tests/phone-layout-browser.test.ts', 'tests/pages-browser.test.ts', 'tests/gpu-browser.test.ts']) assert.ok(chosen.includes(file), file);
  for (const job of SLOW_JOBS) assert.equal(jobArgs(job, selection), null, job);
});

void test('an engine change runs the tests that import it and the brute force and GPU jobs', () => {
  const selection = select(['src/engine/damage.ts'], reach);
  const chosen = tests(selection);
  assert.ok(chosen.includes('tests/engine.test.ts'));
  for (const job of SLOW_JOBS) assert.notEqual(jobArgs(job, selection), null, job);
  assert.ok(!chosen.includes('tests/portau.test.ts'), 'the Portau game does not use the damage formula');
});

void test('a changed test file runs itself', () => {
  assert.ok(tests(select(['tests/test-shard.test.ts'], reach)).includes('tests/test-shard.test.ts'));
});

void test('a file no test reaches runs everything; so do the files every run depends on', () => {
  for (const file of ['src/no-test-reaches-this.ts', 'package.json', 'package-lock.json', 'tsconfig.json', '.github/workflows/test.yml', 'tools/test-shard.ts', 'tools/affected-tests.ts', 'tests/fixtures/worldstate-de.json']) {
    assert.equal(select([file], reach).all, true, file);
  }
  // One unknown file among known ones is enough.
  assert.equal(select(['src/web/style.css', 'src/no-test-reaches-this.ts'], reach).all, true);
});

void test('docs only: no test job runs (the checks job always does)', () => {
  const selection = select(['README.md', 'docs/formulas.md'], reach);
  assert.deepEqual(tests(selection), []);
  for (const job of ['unit 1/2', 'unit 2/2', ...SLOW_JOBS, 'gpu-browser 1/3', 'phone-layout-browser', 'pages-browser']) assert.equal(jobArgs(job, selection), null, job);
});

void test('everything: each job runs its usual part', () => {
  const all: Selection = { all: true, reason: 'test' };
  const files = ['tests/a.test.ts', 'tests/b.test.ts', 'tests/bruteforce.test.ts', 'tests/c.test.ts', 'tests/pages-browser.test.ts'];
  assert.deepEqual(jobArgs('unit 1/2', all, files), ['--test', 'tests/a.test.ts', 'tests/c.test.ts']);
  assert.deepEqual(jobArgs('unit 2/2', all, files), ['--test', 'tests/b.test.ts']);
  assert.equal(jobArgs('unit 2/2', { all: false, tests: ['tests/a.test.ts'] }, files), null, 'a half with no file has nothing to run');
  assert.deepEqual(jobArgs('pages-browser', all, files), ['--test', 'tests/pages-browser.test.ts']);
  assert.deepEqual(jobArgs('bruteforce 3/3', all, files)?.slice(0, 2), ['--test', '--test-skip-pattern=^real weapon: arcanes brute forced']);
});

/** A small repo in a temporary folder: { path: text }. */
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'affected-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

void test('reached: imports and named files on through, a script\'s $DIR paths, a template\'s folder; not paths in comments', () => {
  const root = repo({
    'tests/a.test.ts': "import { x } from '../src/a.ts';\n// see src/commented.ts\nspawnSync('bin/tool');\n",
    'src/a.ts': "/* Mirrored in src/also-commented.ts. */\nexport const x = readFileSync(new URL(`../data/raw/wfcd-${name}.json`, import.meta.url));\nimport './b.ts';\n",
    'src/b.ts': "export const WEB = new URL('./web/', import.meta.url);\n",
    'src/web/app.js': '',
    'src/commented.ts': '',
    'src/also-commented.ts': '',
    'data/raw/wfcd-x.json': '{}',
    'bin/tool': '#!/bin/sh\nexec node "$DIR/src/cli.ts"\n',
    'src/cli.ts': '',
  });
  const paths = reached('tests/a.test.ts', root);
  for (const path of ['tests/a.test.ts', 'src/a.ts', 'src/b.ts', 'src/web', 'data/raw', 'bin/tool', 'src/cli.ts']) assert.ok(paths.has(path), path);
  for (const path of ['src/commented.ts', 'src/also-commented.ts']) assert.ok(!paths.has(path), path);
  const selection = select(['src/web/app.js', 'data/raw/wfcd-y.json'], new Map([['tests/a.test.ts', paths]]));
  assert.deepEqual(tests(selection), ['tests/a.test.ts']);
  assert.equal(select(['src/commented.ts'], new Map([['tests/a.test.ts', paths]])).all, true);
});
