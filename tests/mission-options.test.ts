/**
 * The mission objective's options (#263): defaults, the kills floor, and the refusals, in the engine, the API and the CLI.
 * Every refusal happens before any scoring, with the code `invalid_argument`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { handleApi, snapshot } from '../src/api.ts';
import { InputError } from '../src/errors.ts';
import { killsFor, MISSION_MIN_KILLS, missionAsked, missionFieldsOf, missionFrom } from '../src/engine/mission.ts';
import { rivenPicker, type RivenPickerRequest } from '../src/engine/riven-picker.ts';

const BIN = fileURLToPath(new URL('../bin/wfcalc', import.meta.url));
const cli = (args: string[]) => spawnSync(BIN, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const post = async (path: string, body: unknown) => {
  const reply = await handleApi('POST', new URL(`https://x${path}`), body);
  assert.ok(reply, `${path} is not an endpoint`);
  return reply;
};

void test('the mission runs the fights over at least 10 kills, whatever the request asks', () => {
  assert.equal(MISSION_MIN_KILLS, 10);
  assert.equal(killsFor('mission', 1, 10), 10);
  assert.equal(killsFor('mission', 9, 10), 10);
  assert.equal(killsFor('mission', 25, 10), 25);
  assert.equal(killsFor('mission', undefined, 10), 10);
  // The other objectives keep the kills they were given, one kill included.
  assert.equal(killsFor('ttk', 1, 10), 1);
  assert.equal(killsFor('group', 3, 10), 3);
  assert.equal(killsFor(undefined, undefined, 10), 10);
});

void test('mission options: defaults, null for no respawns, and only the mission objective carries them', () => {
  assert.deepEqual(missionFrom({}, 'mission'), { count: 50, respawn: 3, seed: 1, layouts: 8, move: 'auto', pack: 6, packRadius: 6 });
  assert.equal(missionFrom({ missionRespawn: null }, 'mission')?.respawn, null);
  assert.deepEqual(
    missionFrom({ missionCount: 20, missionRespawn: 2.5, missionSeed: 9 }, 'mission'),
    { count: 20, respawn: 2.5, seed: 9, layouts: 8, move: 'auto', pack: 6, packRadius: 6 },
  );
  assert.equal(missionFrom({}, 'ttk'), undefined);
  assert.equal(missionFrom({ missionCount: 20 }, 'kpm'), undefined);
  assert.equal(missionAsked({}), undefined);
  assert.equal(missionAsked({ missionSeed: 3 })?.seed, 3);
  assert.deepEqual([missionAsked({ missionPack: 1 })?.pack, missionAsked({ missionPackRadius: 2.5 })?.packRadius], [1, 2.5]);
});

void test('the fields handed on to the searches a request starts are the ones it was given, null respawn included', () => {
  assert.deepEqual(missionFieldsOf({ missionCount: 3, missionRespawn: null, missionSeed: 2, missionPack: 4 }), { missionCount: 3, missionRespawn: null, missionSeed: 2, missionMove: undefined, missionPack: 4, missionPackRadius: undefined });
  assert.deepEqual(missionFieldsOf({}), { missionCount: undefined, missionRespawn: undefined, missionSeed: undefined, missionMove: undefined, missionPack: undefined, missionPackRadius: undefined });
});

void test('the riven picker engine refuses the mission objective', async () => {
  const request = { weapon: 'Soma Prime', objective: 'mission', mods: [{ name: 'Serration' }] } as unknown as RivenPickerRequest;
  await assert.rejects(() => rivenPicker(snapshot, request), (error: unknown) => error instanceof InputError && error.code === 'invalid_argument' && error.message.includes('mission'));
});

const bad: [string, Parameters<typeof missionFrom>[0]][] = [
  ['count 0', { missionCount: 0 }], ['count 501', { missionCount: 501 }], ['count 2.5', { missionCount: 2.5 }], ['count NaN', { missionCount: NaN }],
  ['respawn -1', { missionRespawn: -1 }], ['respawn NaN', { missionRespawn: NaN }], ['respawn Infinity', { missionRespawn: Infinity }],
  ['seed -1', { missionSeed: -1 }], ['seed 1.5', { missionSeed: 1.5 }],
  ['pack 0', { missionPack: 0 }], ['pack 2.5', { missionPack: 2.5 }], ['pack radius -1', { missionPackRadius: -1 }], ['pack radius 60', { missionPackRadius: 60 }],
];
for (const [name, fields] of bad) {
  void test(`mission options refuse ${name}, with any objective`, () => {
    for (const objective of ['mission', 'ttk'] as const) {
      assert.throws(() => missionFrom(fields, objective), (error: unknown) => error instanceof InputError && error.code === 'invalid_argument' && error.message.startsWith('mission'));
    }
    assert.throws(() => missionAsked(fields), (error: unknown) => error instanceof InputError && error.code === 'invalid_argument');
  });
}

void test('the API refuses bad mission fields with 400 invalid_argument before searching, on every route that scores', async () => {
  const body = { weapon: 'Soma Prime', form: 'normal', objective: 'mission', enemy: 'Bombard', level: 100, missionCount: 0 };
  for (const path of ['/api/search', '/api/bruteforce', '/api/bruteforce/gpu-model', '/api/part-search']) {
    const reply = await post(path, path === '/api/part-search' ? { ...body, kind: 'zaw' } : body);
    assert.equal(reply.status, 400, path);
    assert.equal((reply.body as { code: string }).code, 'invalid_argument', path);
  }
  const calc = await post('/api/calc', { weapon: 'Soma Prime', enemy: 'Bombard', missionRespawn: -3 });
  assert.equal(calc.status, 400);
  assert.equal((calc.body as { code: string }).code, 'invalid_argument');
});

void test('the API reads missionCount, missionRespawn (null: none) and missionSeed into the objective', async () => {
  const reply = await post('/api/search', { weapon: 'Soma Prime', objective: 'mission', enemy: 'Bombard', level: 100, simulate: false, limit: 1, budget: 200, missionCount: 37, missionRespawn: null, missionSeed: 5 });
  assert.equal(reply.status, 200);
  const text = (reply.body as { assumptions: string[] }).assumptions.find((line) => line.startsWith('Objective:')) ?? '';
  assert.match(text, /room of 37 Bombard/);
  assert.match(text, /no respawns/);
  assert.match(text, /seed 5/);
  const timed = await post('/api/search', { weapon: 'Soma Prime', objective: 'mission', enemy: 'Bombard', level: 100, simulate: false, limit: 1, budget: 200, missionRespawn: 4 });
  const timedText = (timed.body as { assumptions: string[] }).assumptions.find((line) => line.startsWith('Objective:')) ?? '';
  assert.match(timedText, /room of 50 Bombard/);
  assert.match(timedText, /respawn 4 s/);
});

void test('the riven picker refuses the mission objective', async () => {
  const reply = await post('/api/riven-picker', { weapon: 'Soma Prime', form: 'normal', objective: 'mission', mods: [{ name: 'Serration' }] });
  assert.equal(reply.status, 400);
  assert.equal((reply.body as { code: string }).code, 'invalid_argument');
});

void test('the CLI reads --mission-count, --mission-respawn off and --mission-seed into the search', () => {
  const run = cli(['search', 'Soma Prime', '--objective', 'mission', '--enemy', 'Bombard', '--level', '100', '--no-sim', '--top', '1', '--budget', '200',
    '--mission-count', '12', '--mission-respawn', 'off', '--mission-seed', '4']);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /room of 12 Bombard/);
  assert.match(run.stdout, /no respawns/);
  assert.match(run.stdout, /seed 4/);
});

const badFlags: string[][] = [
  ['--mission-count', '0'], ['--mission-count', '501'], ['--mission-count', 'many'], ['--mission-respawn', 'soon'], ['--mission-respawn', '-1'], ['--mission-seed', '-2'], ['--mission-seed', ''],
];
for (const flags of badFlags) {
  void test(`the CLI refuses ${flags.join(' ')} with invalid_argument`, () => {
    for (const command of [['search', 'Soma Prime'], ['bruteforce', 'Soma Prime', '--pool', '9']]) {
      const run = cli([...command, '--objective', 'mission', '--json', ...flags]);
      assert.equal(run.status, 2, `${command[0]}: ${run.stdout}${run.stderr}`);
      assert.equal((JSON.parse(run.stderr) as { error: { code: string } }).error.code, 'invalid_argument');
    }
  });
}

void test('the CLI names mission among the objectives', () => {
  const run = cli(['search', 'Soma Prime', '--objective', 'nonsense', '--json']);
  assert.equal(run.status, 2);
  assert.match((JSON.parse(run.stderr) as { error: { message: string } }).error.message, /mission/);
});
