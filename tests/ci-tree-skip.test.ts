/** The push run on main skips the suite only for a tree a green same-repo pull_request run tested (#297). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const workflow = readFileSync(new URL('../.github/workflows/test.yml', import.meta.url), 'utf8');
const job = (name: string): string => {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `job ${name}`);
  const next = workflow.slice(start + 1).search(/\n {2}(?:# .*\n {2})*[a-z-]+:\n/);
  return next < 0 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);
};

void test('the suite is skipped only when the tested job says so', () => {
  assert.match(job('test'), /needs: tested\n\s+if: needs\.tested\.outputs\.skip != 'true'/);
});

void test('only a push looks for a recorded tree, by its own tree hash', () => {
  const tested = job('tested');
  assert.match(tested, /if \[ "\$GITHUB_EVENT_NAME" = push \]/);
  assert.match(tested, /git\/commits\/\$GITHUB_SHA" --jq \.tree\.sha/);
  assert.match(tested, /artifacts\?name=tested-tree-\$tree/);
});

void test('a fork run or an expired artifact never counts', () => {
  const tested = job('tested');
  assert.match(tested, /\.expired \| not/);
  assert.match(tested, /\.workflow_run != null and \.workflow_run\.head_repository_id == \.workflow_run\.repository_id/);
});

void test('the workflow may list artifacts, or every push run on main fails', () => {
  assert.match(workflow, /^permissions:\n {2}contents: read\n {2}actions: read\n/m);
});

void test('the tree is recorded only by a pull_request run after every test job passed', () => {
  const record = job('record');
  assert.match(record, /needs: test\n/);
  assert.match(record, /if: success\(\) && github\.event_name == 'pull_request'/);
  assert.match(record, /git rev-parse 'HEAD\^\{tree\}'/);
  assert.match(record, /name: tested-tree-\$\{\{ env\.TREE \}\}/);
  assert.match(record, /overwrite: true/);
});
