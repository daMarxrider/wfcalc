/**
 * What git must never pick up (#90): agent worktrees under .claude/ are full copies of the repo, so
 * a wide `git add` would commit them and tsc and grep would read them twice.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/** The patterns of the repo's .gitignore, one per line, without comments and blank lines. */
const ignorePatterns = (): string[] =>
  readFileSync(new URL('../.gitignore', import.meta.url), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));

void test('.gitignore ignores the whole .claude/ folder, agent worktrees included', () => {
  assert.ok(ignorePatterns().includes('.claude/'));
});

void test('.gitignore does not take anything under .claude/ back in', () => {
  assert.deepEqual(ignorePatterns().filter((pattern) => pattern.startsWith('!.claude')), []);
});
