/**
 * `missionMove` (#270): parsed, defaulted and refused in the engine, the API and the CLI, and the report line that carries the movement.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { handleApi } from '../src/api.ts';
import { InputError } from '../src/errors.ts';
import { missionAsked, missionFieldsOf, missionFrom, missionRow, missionAssumption } from '../src/engine/mission.ts';
import { missionOptions } from '../src/engine/room.ts';
import { defined } from './builders.ts';

const BIN = fileURLToPath(new URL('../bin/wfcalc', import.meta.url));
const cli = (args: string[]) => spawnSync(BIN, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const post = async (path: string, body: unknown) => {
  const reply = await handleApi('POST', new URL(`https://x${path}`), body);
  assert.ok(reply, `${path} is not an endpoint`);
  return reply;
};

void test('missionMove defaults to auto, takes auto, on and off, and carries through the request fields', () => {
  // Mutation: the default changed to off, a value dropped on the way (missionFrom, missionAsked or missionFieldsOf).
  assert.equal(missionOptions({}).move, 'auto');
  assert.equal(defined(missionFrom({}, 'mission')).move, 'auto');
  for (const move of ['auto', 'on', 'off'] as const) {
    assert.equal(defined(missionFrom({ missionMove: move }, 'mission')).move, move);
    assert.equal(defined(missionAsked({ missionMove: move })).move, move);
    assert.equal(missionFieldsOf({ missionMove: move }).missionMove, move);
  }
  // Giving it alone is asking for a room report.
  assert.equal(missionAsked({}), undefined);
  assert.equal(missionFrom({ missionMove: 'on' }, 'ttk'), undefined);
});

void test('missionMove refuses anything but auto, on and off, with any objective', () => {
  for (const bad of ['move', 'ON', '', 'true'] as const) {
    assert.throws(() => missionOptions({ move: bad as 'on' }), InputError);
    for (const objective of ['mission', 'ttk'] as const) {
      assert.throws(() => missionFrom({ missionMove: bad as 'on' }, objective), (error: unknown) => error instanceof InputError && error.code === 'invalid_argument');
    }
  }
});

void test('the API refuses a bad missionMove with 400 invalid_argument and reads a good one', async () => {
  for (const bad of ['sprint', 7, true, null]) {
    const reply = await post('/api/calc', { weapon: 'Skana', enemy: 'Crewman', level: 10, missionMove: bad });
    assert.equal(reply.status, 400, JSON.stringify(bad));
    assert.equal((reply.body as { code: string }).code, 'invalid_argument');
  }
  const room = async (missionMove?: string): Promise<{ moving: boolean; kills: number }> => {
    const reply = await post('/api/calc', { weapon: 'Skana', mods: ['Pressure Point'], frame: 'Excalibur', enemy: 'Crewman', level: 10, missionCount: 50, ...(missionMove ? { missionMove } : {}) });
    assert.equal(reply.status, 200);
    return defined((reply.body as { target: { mission: { moving: boolean; kills: number } | null } }).target.mission);
  };
  assert.equal((await room('off')).moving, false);
  assert.equal((await room('on')).moving, true);
  // Default is auto: a melee weapon moves.
  assert.equal((await room()).moving, true);
  assert.ok((await room('on')).kills > (await room('off')).kills);
});

void test('the CLI --mission-move: parsed, refused when not auto, on or off, and the calc line reports the movement', () => {
  const calc = (extra: string[]): { status: number | null; stdout: string; stderr: string } =>
    cli(['calc', 'Skana', '--mod', 'Pressure Point', '--frame', 'Excalibur', '--enemy', 'Crewman', '--level', '10', '--mission-count', '50', ...extra]);
  const line = (text: string): string => text.split('\n').find((row) => row.startsWith('  mission ')) ?? '';
  const on = calc(['--mission-move', 'on']);
  assert.equal(on.status, 0, on.stderr);
  assert.match(line(on.stdout), /moved \d+ m in [\d.]+ s, casts Slash Dash [\d.]+/);
  const off = calc(['--mission-move', 'off']);
  assert.equal(off.status, 0, off.stderr);
  assert.doesNotMatch(line(off.stdout), /moved/);
  // The default is auto, which moves a melee weapon.
  assert.match(line(calc([]).stdout), /moved/);
  for (const bad of ['sprint', '', 'ON']) {
    const run = calc(['--mission-move', bad, '--json']);
    assert.equal(run.status, 2, `${bad}: ${run.stdout}`);
    assert.equal((JSON.parse(run.stderr) as { error: { code: string } }).error.code, 'invalid_argument');
  }
});

void test('the objective text names the movement, and off keeps the text of the standing room', () => {
  const standing = missionAssumption('Bombard', 100, missionOptions({ move: 'off' }));
  assert.match(standing, /player in the centre, nearest first/);
  assert.doesNotMatch(standing, /moves to the targets/);
  assert.match(missionAssumption('Bombard', 100, missionOptions({ move: 'on' })), /moves to the targets \(movement on\)/);
  assert.match(missionAssumption('Bombard', 100, missionOptions({})), /\(movement auto\)/);
});

void test('a mission row carries moving, moved, travelSeconds and casts', () => {
  const base = { count: 1, respawn: null, seed: 1, layouts: 1, seconds: 60, kills: 1, progress: 0, elapsed: 1, cleared: true, clearTime: 1, killsPerMinute: 60, score: 60, idle: 0, spreadKills: 0, outOfReach: 0, capped: false };
  assert.deepEqual(missionRow({ ...base, moving: true, moved: 12.5, travelSeconds: 1.5, casts: { 'Slash Dash': 2 } }), {
    killsPerMinute: 60, kills: 1, clearTime: 1, cleared: true, spreadKills: 0, outOfReach: 0, moving: true, moved: 12.5, travelSeconds: 1.5, casts: { 'Slash Dash': 2 },
  });
});
