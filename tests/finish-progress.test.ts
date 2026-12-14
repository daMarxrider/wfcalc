/** The GPU exact pass reports its progress (#300): builds scored of the total, then the simulation step. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleApi, snapshot, type ApiIo, type ApiReply } from '../src/api.ts';
import { bruteForce, bruteForceFromCombinations, scoreCombinations, planBruteForce, runShard } from '../src/engine/bruteforce.ts';

const QUICK = { weapon: 'Braton', enemy: 'Butcher', level: 30, pool: 6, simulate: false, limit: 2, form: 'normal' };
const gpu = { combinations: 1234, elapsedMs: 5 };
type Call = [number, number, string | undefined];
const recorder = () => {
  const calls: Call[] = [];
  return { calls, onProgress: (done: number, total: number, phase?: string) => { calls.push([done, total, phase]); } };
};
const repeated = (count: number): string[][] => Array.from({ length: count }, () => ['Serration', 'Split Chamber']);
const finishUrl = new URL('https://x/api/bruteforce/gpu-finish');
async function api(url: URL, body: unknown, io: ApiIo = {}): Promise<ApiReply> {
  const reply = await handleApi('POST', url, body, io);
  assert.ok(reply, 'an endpoint');
  return reply;
}
const strip = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, field: unknown) => (key === 'elapsedMs' ? 0 : field)));

void test('gpu-finish with stream: true sends progress lines, then {result}, and the result equals the plain reply', async () => {
  const body = { ...QUICK, combinations: [['Serration', 'Split Chamber'], ['Serration']], gpu };
  const plain = await api(finishUrl, body);
  const lines: unknown[] = [];
  const streamed = await api(finishUrl, { ...body, stream: true }, { progress: (line) => lines.push(line) });
  assert.equal(streamed.stream, true);
  assert.ok(lines.length >= 1, 'at least one progress line');
  assert.deepEqual(lines.at(-1), { progress: 2, total: 2, phase: 'simulating' });
  assert.equal(plain.stream, undefined);
  assert.deepEqual(strip((streamed.body as { result: unknown }).result), strip(plain.body));
});

void test('gpu-finish with stream: a bad combination ends with an {error} line, not an exception', async () => {
  const reply = await api(finishUrl, { ...QUICK, stream: true, combinations: [['Not A Mod']], gpu });
  assert.equal(reply.stream, true);
  assert.match((reply.body as { error: string }).error, /not a candidate/);
});

void test('the exact pass in this thread counts the builds scored, then announces the simulation once', async () => {
  const { calls, onProgress } = recorder();
  await bruteForceFromCombinations(snapshot, { ...QUICK, workers: 1, onProgress }, repeated(1300), gpu);
  const counts = calls.filter(([, , phase]) => phase === undefined);
  assert.deepEqual(counts.map(([done]) => done), [0, 512, 1024], 'every 512 builds, from the first');
  assert.ok(counts.every(([, total]) => total === 1300));
  assert.deepEqual(calls.at(-1), [1300, 1300, 'simulating']);
  assert.equal(calls.filter(([, , phase]) => phase === 'simulating').length, 1);
});

void test('the exact pass on worker threads sums their counts and never passes the total', async () => {
  const { calls, onProgress } = recorder();
  await bruteForceFromCombinations(snapshot, { ...QUICK, workers: 2, onProgress }, repeated(4000), gpu);
  const counts = calls.filter(([, , phase]) => phase === undefined);
  assert.ok(counts.length >= 2, 'progress came from the threads');
  assert.ok(counts.every(([done, total]) => done <= total && total === 4000));
  // Each thread has 2000 builds: only the sum of both can pass that, and neither thread alone reaches the total.
  assert.ok(Math.max(...counts.map(([done]) => done)) > 2000, 'the two threads add up');
  assert.deepEqual(calls.at(-1), [4000, 4000, 'simulating']);
});

void test('a progress callback changes nothing about the exact pass result', async () => {
  const quiet = await bruteForceFromCombinations(snapshot, { ...QUICK, workers: 2 }, repeated(4000), gpu);
  const loud = await bruteForceFromCombinations(snapshot, { ...QUICK, workers: 2, onProgress: () => undefined }, repeated(4000), gpu);
  assert.deepEqual(strip(loud), strip(quiet));
  const plan = planBruteForce(snapshot, QUICK);
  const names = repeated(1100);
  assert.deepEqual(scoreCombinations(snapshot, plan, names, 2, () => undefined), scoreCombinations(snapshot, plan, names, 2));
});

void test('the CPU brute force announces the simulation once after its walk', async () => {
  const { calls, onProgress } = recorder();
  await bruteForce(snapshot, { ...QUICK, workers: 1, onProgress });
  assert.equal(calls.filter(([, , phase]) => phase === 'simulating').length, 1);
  assert.equal(calls.at(-1)?.[2], 'simulating');
  assert.ok(calls.some(([done, total, phase]) => phase === undefined && done === total), 'the walk reached its total first');
});

void test('the stream sends a phase change even right after the finished count', async () => {
  const lines: { progress: number; total: number; phase?: string }[] = [];
  await api(new URL('https://x/api/bruteforce'), { ...QUICK, stream: true }, { progress: (line) => lines.push(line as { progress: number; total: number }) });
  const last = lines[lines.length - 1];
  assert.equal(last.phase, 'simulating');
  assert.equal(last.progress, last.total);
});

/** A simulated search whose winner is far down the estimate order, so the re-rank walks again and again (bruteforce-rerank-margin.test.ts). */
const far = { weapon: 'Amprex', enemy: 'Bombard', level: 200, pool: 11, objective: 'group' as const, simulate: true, limit: 1, rerank: 5, workers: 1 };

const assertQuietRewalks = (calls: Call[]): void => {
  const phases = calls.filter(([, , phase]) => phase !== undefined);
  assert.deepEqual(phases.map(([, , phase]) => phase), ['simulating'], 'the simulation is announced once, not per re-walk');
  const counts = calls.filter(([, , phase]) => phase === undefined).map(([done]) => done);
  assert.ok(counts.length >= 1);
  assert.deepEqual(counts, counts.toSorted((a, b) => a - b), 'progress never goes backwards');
  assert.equal(calls.at(-1)?.[2], 'simulating');
};

void test('a GPU exact pass that re-walks for the simulation reports the first walk only, once', async () => {
  const plan = planBruteForce(snapshot, far);
  const candidates = new Set(plan.candidates);
  const combinations = runShard(snapshot, plan, { limit: 1500 }).top.map((top) => top.mods.map((mod) => mod.name).filter((name) => candidates.has(name)));
  const { calls, onProgress } = recorder();
  const result = await bruteForceFromCombinations(snapshot, { ...far, onProgress }, combinations, { combinations: combinations.length, elapsedMs: 0 });
  assert.ok(Number(/the best (\d+) were simulated/.exec(result.notes.join('\n'))?.[1]) > 5, 'the search did re-walk past the first chunk');
  assertQuietRewalks(calls);
});

void test('a CPU brute force that re-walks for the simulation reports the first walk only, once', async () => {
  const { calls, onProgress } = recorder();
  const result = await bruteForce(snapshot, { ...far, onProgress });
  assert.ok(Number(/the best (\d+) were simulated/.exec(result.notes.join('\n'))?.[1]) > 5, 'the search did re-walk past the first chunk');
  assertQuietRewalks(calls);
});

void test('the build count never passes the total, even when a thread reports more than it was given', () => {
  const plan = planBruteForce(snapshot, QUICK);
  const seen: number[] = [];
  scoreCombinations(snapshot, plan, repeated(1100), 2, (done) => seen.push(done));
  assert.deepEqual(seen, [0, 512, 1024]);
});

void test('a stopped streamed exact pass sends nothing more and no {error}', async () => {
  const stop = new AbortController();
  stop.abort();
  const reply = await api(finishUrl, { ...QUICK, stream: true, combinations: repeated(10), gpu }, { signal: stop.signal });
  assert.deepEqual(reply, { status: 0, body: null });
});

void test('a streamed error keeps its code', async () => {
  const reply = await api(finishUrl, { ...QUICK, stream: true, combinations: [['Not A Mod']], gpu });
  assert.equal((reply.body as { code: string }).code, 'invalid_argument');
});
