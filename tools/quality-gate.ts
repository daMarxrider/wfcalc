/**
 * Quality gate for staged performance deploys: a change may only ship when its search winners are
 * never worse than main's.
 *
 *   node tools/quality-gate.ts run <out.json> [--src <dir>] [--only <text>]
 *     Runs the fixed request set (quick search and brute force) with the engine in <dir>
 *     (default: this checkout's src) and writes each winner's build, its reported score and
 *     the time taken.
 *   node tools/quality-gate.ts list
 *     Prints the request labels as a JSON array (the CI workflow runs one job per label).
 *   node tools/quality-gate.ts judge <main.json> <branch.json> --src <main checkout>/src
 *     Scores both winners of every request with one referee, the fight simulation in --src
 *     (main's), and fails when the branch is worse beyond float noise. `run` also re-scores each
 *     winner with the engine that found it and prints REBUILD MISMATCH when that differs from
 *     the reported score: the file would then not hold the build that won.
 *
 * Run `run` once on a main checkout (with --src pointing at it) and once on the branch, on the
 * same machine and load, then `judge`. Timings go to docs/performance.md.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

type Objective = 'ttk' | 'kpm' | 'dps';
interface GateRequest { label: string; weapon: string; enemy: string; level: number; objective: Objective }
interface Winner { mods: { name: string; rank?: number }[]; arcanes: { name: string; rank?: number }[] }
interface Row {
  label: string;
  method: 'search' | 'bruteforce';
  request: GateRequest;
  build: Winner | null;
  score: number | null;
  /** The winner rebuilt from `build` and simulated by the same engine: must equal `score`. */
  rebuilt: number | null;
  ms: number;
  evaluated: number;
  error?: string;
}

const KILLS = 10;
/** Brute-force budget: the site's default is 2,000,000; a smaller one keeps the set to minutes per side. */
const MAX_EVALUATIONS = 200_000;
/** Relative difference treated as float noise. */
const NOISE = 1e-9;

/** Rifles, shotguns, a pistol, beams and an AoE launcher; the kpm four reload often in a fight. */
const WEAPONS = ['Soma Prime', 'Hek', 'Braton Prime', 'Tigris Prime', 'Lex Prime', 'Amprex', 'Ignis Wraith', 'Torid'];
const KPM_WEAPONS = new Set(['Soma Prime', 'Hek', 'Tigris Prime', 'Amprex']);
const TARGETS = [{ enemy: 'Bombard', level: 150 }, { enemy: 'Heavy Gunner', level: 100 }];

function requests(): GateRequest[] {
  const list: GateRequest[] = [];
  for (const weapon of WEAPONS) {
    for (const { enemy, level } of TARGETS) list.push({ label: `${weapon} vs ${enemy} ${String(level)} ttk`, weapon, enemy, level, objective: 'ttk' });
    if (KPM_WEAPONS.has(weapon)) list.push({ label: `${weapon} vs Bombard 150 kpm`, weapon, enemy: 'Bombard', level: 150, objective: 'kpm' });
  }
  return list;
}

/** The engine in `src`: this checkout's, or main's for the referee. Both export the same functions. */
async function engine(src: string) {
  const load = async <T>(file: string): Promise<T> => (await import(pathToFileURL(resolve(src, file)).href)) as T;
  const data = await load<typeof import('../src/data.ts')>('data.ts');
  const search = await load<typeof import('../src/engine/search.ts')>('engine/search.ts');
  const brute = await load<typeof import('../src/engine/bruteforce.ts')>('engine/bruteforce.ts');
  const build = await load<typeof import('../src/engine/build.ts')>('engine/build.ts');
  const damage = await load<typeof import('../src/engine/damage.ts')>('engine/damage.ts');
  const enemy = await load<typeof import('../src/engine/enemy.ts')>('engine/enemy.ts');
  const lookup = await load<typeof import('../src/lookup.ts')>('lookup.ts');
  return {
    snapshot: data.loadSnapshot(),
    search: search.search, bruteForce: brute.bruteForce, resolveBuild: build.resolveBuild,
    hitEnemy: damage.hitEnemy, scaleEnemy: enemy.scaleEnemy, lookup: lookup.lookup,
  };
}
type Engine = Awaited<ReturnType<typeof engine>>;

/** Higher is better for every objective. */
function scoreOf(objective: Objective, hit: { timeToKill: number | null; killsPerMinute: number; totalDps: number }): number {
  if (objective === 'ttk') return hit.timeToKill === null ? -Infinity : -hit.timeToKill;
  return objective === 'kpm' ? hit.killsPerMinute : hit.totalDps;
}

function winnerOf(build: { mods: { name: string; rank: number }[]; exilus?: { name: string; rank: number } | null; arcanes: { name: string; rank?: number }[] }): Winner {
  const mods = build.mods.map(({ name, rank }) => ({ name, rank }));
  return { mods: build.exilus ? [...mods, build.exilus] : mods, arcanes: build.arcanes };
}

/** The referee: the build's simulated fight with `engine`, as the brute force's final report runs it. */
function referee(engine: Engine, request: GateRequest, winner: Winner): number {
  const { snapshot } = engine;
  const input = { weapon: request.weapon, mods: winner.mods, arcanes: winner.arcanes };
  const target = engine.lookup(snapshot.enemies, request.enemy);
  if (!target) throw new Error(`enemy not found: ${request.enemy}`);
  const scaled = engine.scaleEnemy(snapshot, target, request.level, {});
  const hit = engine.hitEnemy(snapshot, engine.resolveBuild(snapshot, input), scaled, { simulate: true, input, kills: KILLS });
  return scoreOf(request.objective, hit);
}

async function runOne(gate: Engine, request: GateRequest, method: Row['method']): Promise<Row> {
  const base = { weapon: request.weapon, enemy: request.enemy, level: request.level, objective: request.objective, simulate: true, kills: KILLS };
  const started = performance.now();
  try {
    const result = method === 'search' ? gate.search(gate.snapshot, base) : await gate.bruteForce(gate.snapshot, { ...base, maxEvaluations: MAX_EVALUATIONS });
    const top = result.builds.at(0);
    const ms = Math.round(performance.now() - started);
    const build = top ? winnerOf(top) : null;
    const rebuilt = build ? referee(gate, request, build) : null;
    return { label: request.label, method, request, build, score: top ? scoreOf(request.objective, top) : null, rebuilt, ms, evaluated: result.evaluated };
  } catch (error) {
    return { label: request.label, method, request, build: null, score: null, rebuilt: null, ms: Math.round(performance.now() - started), evaluated: 0, error: String(error) };
  }
}

async function run(out: string, src: string, only: string | undefined): Promise<void> {
  const gate = await engine(src);
  const rows: Row[] = [];
  for (const request of requests().filter((entry) => !only || entry.label.includes(only))) {
    for (const method of ['search', 'bruteforce'] as const) {
      const row = await runOne(gate, request, method);
      rows.push(row);
      const drift = row.score !== null && row.rebuilt !== null && Math.abs(row.rebuilt - row.score) > NOISE * Math.abs(row.score) ? `  REBUILD MISMATCH ${String(row.rebuilt)}` : '';
      console.log(`${method.padEnd(10)} ${request.label.padEnd(40)} ${String(row.ms).padStart(7)} ms  ${row.error ?? String(row.score)}${drift}`);
      writeFileSync(out, `${JSON.stringify(rows, null, 1)}\n`);
    }
  }
  process.exit(0);
}

async function judge(mainFile: string, branchFile: string, src: string): Promise<void> {
  const gate = await engine(src);
  const read = (file: string): Row[] => JSON.parse(readFileSync(file, 'utf8')) as Row[];
  const main = read(mainFile);
  const branch = new Map(read(branchFile).map((row) => [`${row.method} ${row.label}`, row]));
  let worse = 0;
  let better = 0;
  let missing = 0;
  const time = { main: 0, branch: 0 };
  for (const before of main) {
    const after = branch.get(`${before.method} ${before.label}`);
    if (!after?.build || !before.build) {
      missing++;
      console.log(`MISSING  ${before.method} ${before.label}: ${after?.error ?? before.error ?? 'no build'}`);
      continue;
    }
    time.main += before.ms;
    time.branch += after.ms;
    const a = referee(gate, before.request, before.build);
    const b = referee(gate, after.request, after.build);
    const scale = Math.max(Math.abs(a), Math.abs(b), 1e-12);
    const delta = (b - a) / scale;
    let verdict = 'same';
    if (delta < -NOISE) verdict = 'WORSE';
    else if (delta > NOISE) verdict = 'better';
    if (verdict === 'WORSE') worse++;
    if (verdict === 'better') better++;
    const changed = before.build.mods.map((mod) => mod.name).join(',') !== after.build.mods.map((mod) => mod.name).join(',');
    console.log(`${verdict.padEnd(7)} ${before.method.padEnd(10)} ${before.label.padEnd(40)} main ${a.toPrecision(8)}  branch ${b.toPrecision(8)}  ${(delta * 100).toFixed(3)}%${changed ? '  (other build)' : ''}  ${String(before.ms)} -> ${String(after.ms)} ms`);
  }
  console.log(`\n${String(main.length)} rows: ${String(worse)} worse, ${String(better)} better, ${String(missing)} missing. Time main ${String(time.main)} ms, branch ${String(time.branch)} ms.`);
  process.exit(worse > 0 || missing > 0 ? 1 : 0);
}

const [command, ...rest] = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const index = rest.indexOf(`--${name}`);
  return index === -1 ? undefined : rest.splice(index, 2)[1];
};
const src = option('src') ?? resolve(import.meta.dirname, '../src');
const only = option('only');
if (command === 'list') console.log(JSON.stringify(requests().map((request) => request.label)));
else if (command === 'run' && rest[0]) await run(rest[0], src, only);
else if (command === 'judge' && rest[0] && rest[1]) await judge(rest[0], rest[1], src);
else {
  console.error('usage: quality-gate.ts list | run <out.json> [--src <dir>] [--only <text>] | judge <main.json> <branch.json> --src <main src>');
  process.exit(2);
}
