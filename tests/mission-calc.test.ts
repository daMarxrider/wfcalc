/**
 * calc and the room's 10-kill floor (#263, #282 review): the room is priced over at least 10 kills, and nothing else in the
 * reply moves with it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { handleApi, snapshot } from '../src/api.ts';
import { findEnemy } from '../src/data.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { missionOptions } from '../src/engine/room.ts';
import { defined } from './builders.ts';

const MODS = ['Hunter Munitions', 'Serration', 'Point Strike', 'Vital Sense', 'Split Chamber', 'Continuous Misery', 'Rifle Elementalist', 'Heavy Caliber'];
const BIN = fileURLToPath(new URL('../bin/wfcalc', import.meta.url));
const cli = (args: string[]) => spawnSync(BIN, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const body = { weapon: 'Soma Prime', mods: MODS, enemy: 'Bombard', level: 100, simulate: true };

async function calc(extra: object): Promise<Record<string, unknown>> {
  const reply = defined(await handleApi('POST', new URL('https://x/api/calc'), { ...body, ...extra }));
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return (reply.body as { target: Record<string, unknown> }).target;
}

void test('the premise: priced from one kill, the room scores differently from ten', () => {
  const input = { weapon: 'Soma Prime', mods: MODS.map((name) => ({ name })) };
  const target = scaleEnemy(snapshot, defined(findEnemy(snapshot, 'Bombard').item), 100, {});
  const score = (kills: number): number => defined(hitEnemy(snapshot, resolveBuild(snapshot, input), target, { input, simulate: true, kills, mission: missionOptions({ count: 30 }) }).mission).score;
  assert.notEqual(score(1), score(10));
});

void test('API calc with a mission field and kills 1: the room is the 10-kill room, every other number is the 1-kill one', async () => {
  const withRoom = await calc({ kills: 1, missionCount: 30 });
  const without = await calc({ kills: 1 });
  assert.deepEqual((await calc({ kills: 10, missionCount: 30 })).mission, withRoom.mission);
  const { mission, warnings, ...rest } = withRoom;
  const { warnings: plainWarnings, ...plain } = without;
  assert.ok(mission);
  assert.deepEqual(rest, plain);
  assert.deepEqual((warnings as string[]).filter((warning) => (plainWarnings as string[]).includes(warning)), plainWarnings);
  // The premise: the 10-kill reply differs from the 1-kill one outside the room, so a floor on the whole hit would show.
  const { mission: noRoom, warnings: ignored, ...ten } = await calc({ kills: 10, missionCount: 30 });
  assert.ok(noRoom && ignored);
  assert.notDeepEqual(ten, plain);
});

void test('CLI calc with a mission flag and --kills 1 prices the room over 10 kills and leaves the rest alone', () => {
  const args = ['calc', 'Soma Prime', '--mod', MODS.join(','), '--enemy', 'Bombard', '--level', '100'];
  const out = (kills: string, extra: string[]): string => {
    const run = cli([...args, '--kills', kills, ...extra]);
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  };
  const room = (text: string): string => text.split('\n').find((row) => row.startsWith('  mission ')) ?? '';
  const asked = out('1', ['--mission-count', '30']);
  assert.ok(room(asked).length > 0);
  assert.equal(room(asked), room(out('10', ['--mission-count', '30'])));
  // Everything else is the reply without the mission field.
  const strip = (text: string): string => text.split('\n').filter((row) => !row.startsWith('  mission ')).join('\n');
  assert.equal(strip(asked), strip(out('1', [])));
  // The premise: kills 10 changes the rest of the reply.
  assert.notEqual(strip(out('10', [])), strip(out('1', [])));
});

void test('API calc without kills is calc with kills 10 and not kills 1, with and without a mission field', async () => {
  for (const extra of [{}, { missionCount: 30 }]) {
    const unasked = await calc(extra);
    assert.deepEqual(unasked, await calc({ ...extra, kills: 10 }), JSON.stringify(extra));
    assert.notDeepEqual(unasked, await calc({ ...extra, kills: 1 }), JSON.stringify(extra));
  }
  // The Crewman case of the review: the default is the 10-kill figure.
  const hek = { weapon: 'Hek', enemy: 'Crewman', level: 40, mods: [] };
  const unasked = await calc(hek);
  assert.equal(unasked.timeToKill, (await calc({ ...hek, kills: 10 })).timeToKill);
  assert.notEqual(unasked.timeToKill, (await calc({ ...hek, kills: 1 })).timeToKill);
});

void test('CLI calc without --kills is calc with --kills 10 and not --kills 1, with and without a mission flag', () => {
  const args = ['calc', 'Soma Prime', '--mod', MODS.join(','), '--enemy', 'Bombard', '--level', '100'];
  const out = (extra: string[]): string => {
    const run = cli([...args, ...extra]);
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  };
  for (const room of [[], ['--mission-count', '30']]) {
    const unasked = out(room);
    assert.equal(unasked, out([...room, '--kills', '10']), room.join(' '));
    assert.notEqual(unasked, out([...room, '--kills', '1']), room.join(' '));
  }
});
