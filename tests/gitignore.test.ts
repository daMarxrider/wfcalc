/**
 * What git must never pick up (#90): agent worktrees under .claude/ are full copies of the repo, so
 * a wide `git add` would commit them and tsc and grep would read them twice. Asks git itself, so any
 * spelling of the rule and any negation (nested .gitignore files included) is judged the way git does.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const root = new URL('..', import.meta.url);

/** True when git would ignore `path` (exit 0 of `git check-ignore`); exit 1 means not ignored. */
const ignored = (path: string): boolean => {
  try {
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- a test asks the developer's own git
    execFileSync('git', ['check-ignore', '-q', '--no-index', path], { cwd: root });
    return true;
  } catch (error) {
    if ((error as { status?: number }).status === 1) return false;
    throw error;
  }
};

void test('git ignores agent worktrees and anything else under .claude/', () => {
  for (const path of ['.claude/worktrees/agent-x/src/server.ts', '.claude/settings.local.json']) {
    assert.ok(ignored(path), path);
  }
});
