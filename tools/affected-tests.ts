/**
 * Picks the tests a change can affect, so CI runs only those (#322).
 *
 *   node tools/affected-tests.ts select <base> [<head>]   the selection for git diff base..head, as JSON
 *   node tools/affected-tests.ts wants <job>              true or false: has the CI job anything to run? (AFFECTED: the JSON)
 *   node tools/affected-tests.ts run <job>                runs the CI job's part of the selection (AFFECTED: the JSON)
 *   node tools/affected-tests.ts                          locally: the tests your branch and working tree affect against origin/main, run
 *
 * A test is affected by a file it reaches: a file whose path it names (an import, a spawned CLI, a
 * file it reads, a folder the server serves), and on through the files those name. A few rules add
 * what paths do not show. A changed file that no test reaches and no rule covers runs everything:
 * a wrong selection lets a bug onto main, so an unknown file must run more tests, never fewer.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { shardArgs } from './test-shard.ts';

const ROOT = new URL('..', import.meta.url).pathname;

/** Everything runs when one of these changes: they shape every test run. */
const RUN_ALL = [/^package(-lock)?\.json$/, /^tsconfig\.json$/, /^\.github\//, /^tools\/test-shard\.ts$/, /^tools\/affected-tests\.ts$/, /^tests\/fixtures\//];

/** Files no test needs; the `checks` job (type check, eval, validate) runs on every change anyway. */
const CHECKS_ONLY = [/\.md$/, /^docs\//, /^\.(mockups|vscode)\//, /\.d\.ts$/, /^LICENSE$/, /^\.gitignore$/, /^eslint\.config\.\w+$/];

/** What paths do not show: the slow searches depend on the whole engine, the browser tests on the whole UI. */
const RULES: { changed: RegExp; tests: RegExp }[] = [
  { changed: /^src\/(engine|mods)\//, tests: /^tests\/(bruteforce|gpu|gpu-browser)\.test\.ts$/ },
  { changed: /^src\/(web|pages)\//, tests: /-browser\.test\.ts$/ },
  // The Pages build copies data files by name lists the paths do not show (its code it follows by imports).
  { changed: /^data\//, tests: /^tests\/pages-browser\.test\.ts$/ },
];

/** Test files with a CI job of their own; every other test file runs in the `unit` jobs. */
const OWN_JOB: Record<string, string> = {
  bruteforce: 'tests/bruteforce.test.ts',
  gpu: 'tests/gpu.test.ts',
  'gpu-browser': 'tests/gpu-browser.test.ts',
  'phone-layout-browser': 'tests/phone-layout-browser.test.ts',
  'pages-browser': 'tests/pages-browser.test.ts',
};

export type Selection = { all: true; reason: string } | { all: false; tests: string[] };

/** The test files, repo-relative. */
export function testFiles(root = ROOT): string[] {
  return readdirSync(join(root, 'tests')).filter((name) => name.endsWith('.test.ts')).map((name) => `tests/${name}`).sort((a, b) => a.localeCompare(b));
}

/** A path as written, without the full stop or dash of the sentence it ends. */
function withoutEnd(token: string): string {
  let end = token.length;
  while (end > 0 && '.-'.includes(token[end - 1])) end--;
  return token.slice(0, end);
}

/** A code file's text without its comments: a path mentioned in a comment is no dependency. */
function codeOf(file: string, text: string): string {
  // A script names repo files from its own root folder: "$DIR/src/cli.ts".
  if (!/\.(ts|js|mjs)$/.test(file)) return text.replace(/\$\{?\w+\}?\//g, '');
  // Line comments start a line or follow a space, so a URL's // stays.
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
}

/**
 * Paths named in a file: relative to it (./, ../) or to the repo root (src/, tools/, ...). A path
 * cut short by a template (`wfcd-${file}.json`) or ending in / names a folder.
 */
function pathsIn(file: string, root: string): { path: string; folder: boolean }[] {
  const text = codeOf(file, readFileSync(join(root, file), 'utf8'));
  const named = [...text.matchAll(/(?<![\w/.])(?:\.{1,2}\/|(?:src|tools|data|tests|bin|skills)\/)[\w.@/-]*/g)].map((match) => {
    const token = withoutEnd(match[0]);
    const folder = token.endsWith('/') || text.startsWith('${', match.index + match[0].length);
    return { path: normalize(token.startsWith('.') ? join(dirname(file), token) : token).replace(/\/$/, ''), folder };
  });
  return named.filter(({ path }) => path !== '.' && !path.startsWith('..'));
}

/** A named path as the repo has it, or null: a folder path stands for its nearest existing folder. */
function existing({ path, folder }: { path: string; folder: boolean }, root: string): string | null {
  if (existsSync(join(root, path))) return path;
  if (!folder) return null;
  for (let candidate = dirname(path); candidate !== '.'; candidate = dirname(candidate)) {
    if (existsSync(join(root, candidate))) return candidate;
  }
  return null;
}

const isText = (path: string) => /\.(ts|js|mjs|sh)$/.test(path) || !/\.\w+$/.test(path);

/** Every file and folder a test reaches, itself included. */
export function reached(test: string, root = ROOT): Set<string> {
  const seen = new Set([test]);
  const queue = [test];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    for (const named of pathsIn(file, root)) {
      const found = existing(named, root);
      if (!found || seen.has(found)) continue;
      seen.add(found);
      if (statSync(join(root, found)).isFile() && isText(found)) queue.push(found);
    }
  }
  return seen;
}

/** Whether `file` is, or lies in, one of the reached paths. */
const reaches = (paths: Set<string>, file: string) => [...paths].some((path) => file === path || file.startsWith(`${path}/`));

/** The tests the `changed` files (repo-relative) affect. `reach`: each test's reached paths. */
export function select(changed: string[], reach: Map<string, Set<string>>): Selection {
  const tests = new Set<string>();
  for (const file of changed) {
    if (RUN_ALL.some((pattern) => pattern.test(file))) return { all: true, reason: `${file} shapes every test run` };
    const affected = [...reach].filter(([test, paths]) => reaches(paths, file) || RULES.some((rule) => rule.changed.test(file) && rule.tests.test(test))).map(([test]) => test);
    if (!affected.length && !CHECKS_ONLY.some((pattern) => pattern.test(file))) return { all: true, reason: `no test is known to cover ${file}` };
    for (const test of affected) tests.add(test);
  }
  return { all: false, tests: [...tests].sort((a, b) => a.localeCompare(b)) };
}

/** Each test's reached paths. */
export function reachOf(root = ROOT): Map<string, Set<string>> {
  return new Map(testFiles(root).map((test) => [test, reached(test, root)]));
}

/** The `node` arguments for a CI job's part of the selection, or null when it has nothing to run. */
export function jobArgs(job: string, selection: Selection, all = testFiles()): string[] | null {
  const chosen = selection.all ? all : selection.tests;
  const [name, part] = job.split(' ');
  if (name === 'unit') {
    // Every other file to each half, as node's --test-shard does; split here, a half with none has nothing to run.
    const [index, count] = part.split('/').map(Number);
    const files = chosen.filter((file) => !Object.values(OWN_JOB).includes(file)).filter((_, i) => i % count === index - 1);
    return files.length ? ['--test', ...files] : null;
  }
  const file = OWN_JOB[name];
  if (!file) throw new Error(`no test job ${job}`);
  if (!chosen.includes(file)) return null;
  return part ? shardArgs(file, Number(part.split('/')[0])) : ['--test', file];
}

/** Git by its full path (GIT overrides it), as tools/shot.ts does with magick. */
const GIT = process.env.GIT ?? '/usr/bin/git';
const git = (...args: string[]) => execFileSync(GIT, args, { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);

/** Changed files between two commits; renames count as a delete and an add, so the old path is weighed too. */
export const changedBetween = (base: string, head = 'HEAD') => git('diff', '--name-only', '--no-renames', base, head);

function selectionFromEnv(): Selection {
  const json = process.env.AFFECTED;
  if (!json) throw new Error('AFFECTED (the selection JSON) is not set');
  return JSON.parse(json) as Selection;
}

function runNode(args: string[]): number {
  console.log(`node ${args.join(' ')}`);
  return spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' }).status ?? 1;
}

/** Locally: what the branch and the working tree change against origin/main, then those tests. */
function runLocal(): number {
  const base = git('merge-base', 'origin/main', 'HEAD')[0];
  const changed = [...new Set([...git('diff', '--name-only', '--no-renames', base), ...git('ls-files', '--others', '--exclude-standard')])];
  const selection = select(changed, reachOf());
  const tests = selection.all ? testFiles() : selection.tests;
  console.log(selection.all ? `everything: ${selection.reason}` : `${String(tests.length)} test files for ${String(changed.length)} changed files`);
  // Browser tests one at a time, as in `npm test`: side by side they flaked (#17, #71).
  const browser = tests.filter((file) => file.endsWith('-browser.test.ts'));
  const others = tests.filter((file) => !browser.includes(file));
  const status = others.length ? runNode(['--test', ...others]) : 0;
  return status || (browser.length ? runNode(['--test', '--test-concurrency=1', ...browser]) : 0);
}

function main(): number {
  const [command = '', ...args] = process.argv.slice(2);
  if (command === 'select') {
    const changed = changedBetween(args[0], args[1]);
    const selection = select(changed, reachOf());
    console.error(selection.all ? `everything: ${selection.reason}` : `${String(selection.tests.length)} test files for ${String(changed.length)} changed files:\n  ${selection.tests.join('\n  ')}`);
    console.log(JSON.stringify(selection));
    return 0;
  }
  if (command === 'wants') {
    console.log(String(jobArgs(args[0], selectionFromEnv()) !== null));
    return 0;
  }
  if (command === 'run') {
    const nodeArgs = jobArgs(args[0], selectionFromEnv());
    if (!nodeArgs) console.log(`${args[0]}: nothing in this job is affected`);
    return nodeArgs ? runNode(nodeArgs) : 0;
  }
  if (command === '') return runLocal();
  throw new Error(`unknown command ${command}: select, wants, run or none`);
}

if (import.meta.main) process.exit(main());
