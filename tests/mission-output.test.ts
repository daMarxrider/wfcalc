/**
 * What the mission objective reports (#263): the room's fields in the API rows and the CLI output, and nothing of it for the
 * other objectives.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { handleApi } from '../src/api.ts';
import { byCodeUnit } from '../src/sort.ts';

const BIN = fileURLToPath(new URL('../bin/wfcalc', import.meta.url));
const cli = (args: string[]) => spawnSync(BIN, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
async function post(path: string, body: unknown): Promise<Record<string, unknown>> {
  const reply = await handleApi('POST', new URL(`https://x${path}`), body);
  assert.ok(reply, `${path} is not an endpoint`);
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return reply.body as Record<string, unknown>;
}

const ROW_FIELDS = ['killsPerMinute', 'kills', 'clearTime', 'cleared', 'spreadKills', 'outOfReach', 'moving', 'moved', 'travelSeconds', 'casts'];
const search = { weapon: 'Soma Prime', form: 'normal', enemy: 'Crewman', level: 40, simulate: false, limit: 2 };
const brute = { ...search, pool: 10, workers: 1, fixed: ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Speed Trigger'] };

/** Asserts that a row has exactly the room's fields, numbers where a number belongs. */
function checkRow(build: unknown, withRoom: boolean): void {
  const row = build as { mission?: Record<string, unknown>; missionScore?: unknown };
  if (!withRoom) {
    assert.ok(!('mission' in row) && !('missionScore' in row), 'no room fields without the mission objective');
    return;
  }
  assert.deepEqual(Object.keys(row.mission ?? {}).toSorted(byCodeUnit), [...ROW_FIELDS].toSorted(byCodeUnit));
  const room = row.mission ?? {};
  for (const field of ['killsPerMinute', 'kills', 'spreadKills', 'outOfReach']) assert.equal(typeof room[field], 'number', field);
  assert.equal(typeof room.cleared, 'boolean');
  assert.equal(typeof row.missionScore, 'number');
  assert.ok((row.missionScore as number) >= (room.killsPerMinute as number), 'the score is the rate plus the idle nudge');
}

void test('/api/search rows carry the room and its score for the mission only', async () => {
  const mission = await post('/api/search', { ...search, objective: 'mission', missionCount: 20 });
  for (const build of mission.builds as unknown[]) checkRow(build, true);
  for (const objective of ['ttk', 'group']) {
    const other = await post('/api/search', { ...search, objective, missionCount: 20 });
    for (const build of other.builds as unknown[]) checkRow(build, false);
  }
});

void test('/api/bruteforce rows carry the room and its score for the mission only', async () => {
  const mission = await post('/api/bruteforce', { ...brute, objective: 'mission', missionCount: 20 });
  assert.equal(mission.objective, 'mission');
  for (const build of mission.builds as unknown[]) checkRow(build, true);
  const other = await post('/api/bruteforce', { ...brute, objective: 'kpm', missionCount: 20 });
  for (const build of other.builds as unknown[]) checkRow(build, false);
});

void test('/api/calc reports the room only when asked, with its own fields', async () => {
  const body = { weapon: 'Soma Prime', mods: ['Serration', 'Split Chamber'], enemy: 'Crewman', level: 40, simulate: false };
  const plain = await post('/api/calc', body);
  assert.ok(!('mission' in (plain.target as object)), 'no room unless asked');
  const asked = await post('/api/calc', { ...body, missionCount: 15, missionRespawn: null });
  const room = (asked.target as { mission: Record<string, unknown> }).mission;
  for (const field of [...ROW_FIELDS, 'score', 'count', 'respawn', 'seed', 'layouts']) assert.ok(field in room, field);
  assert.equal(room.count, 15);
  assert.equal(room.respawn, null);
  assert.equal(room.layouts, 8);
});

void test('CLI search and bruteforce print the room, in JSON and in text', () => {
  const json = cli(['search', 'Soma Prime', '--objective', 'mission', '--enemy', 'Crewman', '--level', '40', '--no-sim', '--top', '1', '--budget', '200', '--mission-count', '20', '--json']);
  assert.equal(json.status, 0, json.stderr);
  checkRow((JSON.parse(json.stdout) as { builds: unknown[] }).builds[0], true);

  const text = cli(['search', 'Soma Prime', '--objective', 'mission', '--enemy', 'Crewman', '--level', '40', '--no-sim', '--top', '1', '--budget', '200', '--mission-count', '20']);
  assert.match(text.stdout, /Mission: [\d.,]+ kills\/min over 60 s \(/);

  const cleared = cli(['search', 'Soma Prime', '--objective', 'mission', '--enemy', 'Crewman', '--level', '40', '--no-sim', '--top', '1', '--budget', '200', '--mission-count', '12', '--mission-respawn', 'off']);
  assert.match(cleared.stdout, /Mission: cleared in [\d.]+ s \(/);

  const brief = cli(['search', 'Soma Prime', '--objective', 'mission', '--enemy', 'Crewman', '--level', '40', '--no-sim', '--top', '1', '--budget', '200', '--brief']);
  assert.match(brief.stdout, /mission [\d.,]+ kills\/min/);

  const other = cli(['search', 'Soma Prime', '--objective', 'ttk', '--enemy', 'Crewman', '--level', '40', '--no-sim', '--top', '1', '--budget', '200']);
  assert.ok(!other.stdout.includes('Mission:'));

  const forced = cli(['bruteforce', 'Soma Prime', '--objective', 'mission', '--enemy', 'Crewman', '--level', '40', '--no-sim', '--pool', '10', '--workers', '1', '--top', '1',
    '--fixed', 'Serration,Split Chamber,Point Strike,Vital Sense,Speed Trigger', '--mission-count', '20']);
  assert.equal(forced.status, 0, forced.stderr);
  assert.match(forced.stdout, /mission [\d.,]+ kills\/min over 60 s \(/);
});

void test('CLI calc prints a room line only with a mission flag', () => {
  const args = ['calc', 'Soma Prime', '--mod', 'Serration,Split Chamber', '--enemy', 'Crewman', '--level', '40', '--no-sim'];
  const asked = cli([...args, '--mission-count', '15', '--mission-respawn', 'off']);
  assert.equal(asked.status, 0, asked.stderr);
  assert.match(asked.stdout, /\n {2}mission {7}.*kills\/min.*15 enemies, no respawns, 8 layouts/);
  const plain = cli(args);
  assert.equal(plain.status, 0, plain.stderr);
  assert.ok(!plain.stdout.includes(' mission '));
});
