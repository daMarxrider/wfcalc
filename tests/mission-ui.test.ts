/** The Find tab's mission objective (#266): request fields, result chips and the GPU route (src/web/mission.js). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { bruteRoute, enemyRoomText, missionChips, missionRequestFields, resultScore, withMissionAsked } from '../src/web/mission.js';
import type { MissionRow } from '../src/engine/mission.ts';

const row: MissionRow = { killsPerMinute: 87.44, kills: 87.4, clearTime: null, cleared: false, spreadKills: 0, outOfReach: 0, moving: false, moved: 0, travelSeconds: 0, casts: {} };
const texts = (value: MissionRow | null, noRespawn?: boolean, timeToKill?: number | null): string[] => missionChips(value, noRespawn, timeToKill).map((chip) => chip.text);

void test('request fields: sent only for the mission objective', () => {
  const form = { count: '80', respawn: '2.5', noRespawn: false, seed: '7' };
  assert.deepEqual(missionRequestFields({ objective: 'mission', ...form }), { missionCount: 80, missionRespawn: 2.5, missionSeed: 7 });
  for (const objective of ['ttk', 'dps', 'kpm', 'group']) assert.deepEqual(missionRequestFields({ objective, ...form }), {}, objective);
});

void test('request fields: "no respawns" sends null, and wins over the respawn field', () => {
  const sent = missionRequestFields({ objective: 'mission', count: '50', respawn: '3', noRespawn: true, seed: '1' });
  assert.equal(sent.missionRespawn, null);
  assert.ok('missionRespawn' in sent);
});

void test('request fields: an empty field is left to the server default; 0 respawn seconds is a value', () => {
  assert.deepEqual(missionRequestFields({ objective: 'mission', count: '', respawn: '  ', noRespawn: false, seed: '' }), {});
  assert.deepEqual(missionRequestFields({ objective: 'mission', count: '50', respawn: '0', noRespawn: false, seed: '0' }), { missionCount: 50, missionRespawn: 0, missionSeed: 0 });
});

void test('request fields: Move and Stand are sent as missionMove; Auto, empty or unknown are left out; never for another objective', () => {
  const base = { objective: 'mission', count: '', respawn: '', noRespawn: false, seed: '' };
  assert.deepEqual(missionRequestFields({ ...base, move: 'on' }), { missionMove: 'on' });
  assert.deepEqual(missionRequestFields({ ...base, move: 'off' }), { missionMove: 'off' });
  for (const move of ['auto', '', undefined, 'sideways']) assert.deepEqual(missionRequestFields({ ...base, move }), {}, String(move));
  for (const objective of ['ttk', 'dps', 'kpm', 'group']) assert.deepEqual(missionRequestFields({ ...base, objective, move: 'on' }), {}, objective);
});

void test('chips: a moving row shows the metres, the travel time and every cast', () => {
  const moving = { ...row, moving: true, moved: 312.4, travelSeconds: 8.44, casts: { 'Slash Dash': 12, 'Wrathful Advance': 3 } };
  const all = texts(moving);
  assert.deepEqual(all.slice(-4), ['moved 312 m', 'travel 8.4 s', 'Slash Dash ×12', 'Wrathful Advance ×3']);
  assert.equal(texts({ ...moving, travelSeconds: 8, casts: {} }).at(-1), 'travel 8 s');
});

void test('chips: a cast that rounds to 0 is hidden; 0.6 shows as x1', () => {
  const moving = { ...row, moving: true, moved: 10, travelSeconds: 1, casts: { None: 0, Few: 0.4, Some: 0.6 } };
  const all = texts(moving);
  assert.ok(!all.some((text) => text.startsWith('None') || text.startsWith('Few')), all.join(' | '));
  assert.ok(all.includes('Some ×1'));
});

void test('chips: a standing row has no movement chips, even with stale movement fields', () => {
  assert.ok(!texts(row).some((text) => /moved|travel|×/.test(text)));
  assert.ok(!texts({ ...row, moved: 50, travelSeconds: 2, casts: { 'Slash Dash': 4 } }).some((text) => /moved|travel|×/.test(text)));
});

void test('chips: room kills only (the headline is the room rate), nothing for a row without a room', () => {
  assert.deepEqual(texts(row), ['87 room kills']);
  assert.ok(!texts(row, false, 1.22).some((text) => text.includes('kills/min')), 'no chip repeats the headline');
  assert.deepEqual(missionChips(null), []);
  assert.deepEqual(missionChips(undefined), []);
});

void test('chips: the labelled time to kill, "no kill" for null, none when not given', () => {
  assert.equal(texts(row, false, 1.2234)[0], 'ttk 1.22s');
  assert.equal(texts(row, false, null)[0], 'ttk: no kill');
  assert.ok(!texts(row).some((text) => text.startsWith('ttk')));
});

void test('chips: cleared in t s only for a cleared room; "not cleared" only without respawns', () => {
  const cleared = { ...row, cleared: true, clearTime: 42.31 };
  assert.ok(texts(cleared, true).includes('cleared in 42.3 s'));
  assert.ok(!texts(cleared, true).includes('not cleared'));
  assert.ok(texts(row, true).includes('not cleared'));
  assert.ok(missionChips(row, true).find((chip) => chip.text === 'not cleared')?.warn);
  // with respawns a room is never emptied: no "not cleared" there
  assert.ok(!texts(row, false).includes('not cleared'));
  assert.ok(!texts(row).includes('not cleared'));
});

void test('chips: spread kills and out of reach appear only when above 0', () => {
  assert.ok(!texts(row).some((text) => text.includes('spread') || text.includes('reach')));
  const both = texts({ ...row, spreadKills: 12.5, outOfReach: 3 });
  assert.ok(both.includes('12.5 by spread'));
  assert.ok(both.includes('3 out of reach'));
  assert.ok(missionChips({ ...row, outOfReach: 3 }).find((chip) => chip.text.includes('reach'))?.warn);
});

void test('the noRespawn mark follows the request, not a default', () => {
  assert.equal(withMissionAsked({ a: 1 }, { missionRespawn: null }).missionNoRespawn, true);
  assert.equal(withMissionAsked({ a: 1 }, { missionRespawn: 3 }).missionNoRespawn, undefined);
  assert.equal(withMissionAsked({ a: 1 }, {}).missionNoRespawn, undefined);
});

void test('GPU route: the mission objective never uses the GPU, and says so when the GPU was wanted', () => {
  const wanted = bruteRoute('mission', true);
  assert.equal(wanted.gpu, false);
  assert.match(wanted.note ?? '', /CPU/);
  assert.deepEqual(bruteRoute('mission', false), { gpu: false, note: null });
  for (const objective of ['ttk', 'dps', 'kpm', 'group']) {
    assert.deepEqual(bruteRoute(objective, true), { gpu: true, note: null }, objective);
    assert.deepEqual(bruteRoute(objective, false), { gpu: false, note: null }, objective);
  }
});

void test('resultScore: a mission result is ranked by its mission score, not by the time to kill', () => {
  const build = (missionScore: number | null, timeToKill: number) => ({ missionScore, timeToKill, totalDps: 1, killsPerMinute: 1 });
  const slowKiller = { objective: 'mission', builds: [build(90, 5)] };
  const fastKiller = { objective: 'mission', builds: [build(60, 1)] };
  assert.ok(resultScore(slowKiller) > resultScore(fastKiller));
  assert.equal(resultScore({ objective: 'mission', builds: [build(null, 1)] }), -Infinity);
  assert.equal(resultScore({ objective: 'mission', builds: [] }), -Infinity);
});

void test('resultScore: the other objectives keep their score', () => {
  const builds = [{ totalDps: 500, timeToKill: 2, killsPerMinute: 30, groupTimeToKill: 4 }];
  assert.equal(resultScore({ objective: 'dps', builds }), 500);
  assert.equal(resultScore({ objective: 'kpm', builds }), 30);
  assert.equal(resultScore({ objective: 'group', builds }), -4);
  assert.equal(resultScore({ objective: 'ttk', builds }), -2);
  assert.equal(resultScore({ objective: 'ttk', builds: [{ ...builds[0], timeToKill: null }] }), -Infinity);
});

void test('chips: room kills are whole kills, the partial progress stays in the rate', () => {
  assert.deepEqual(texts({ ...row, kills: 40.9, killsPerMinute: 40.9 }), ['40 room kills']);
  assert.deepEqual(texts({ ...row, kills: 41, killsPerMinute: 41 }), ['41 room kills']);
});

void test('all-rounder per-enemy result: the room rate when priced in the room, else nothing (the card shows the time to kill)', () => {
  assert.equal(enemyRoomText({ mission: row }), '87.4 room kills/min');
  assert.equal(enemyRoomText({ mission: null }), null);
  assert.equal(enemyRoomText({}), null);
});
