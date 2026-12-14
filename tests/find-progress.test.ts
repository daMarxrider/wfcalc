/**
 * The Find tab's status line (#300, src/web/find-progress.js): its text, its paint throttle, its
 * stall hint and its off-by-default setting. A fake clock and a fake timer drive it: no real time.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createStatusLine, formatCount, PAINT_MS, STALL_MS, STATUS_KEY, statusLineEnabled, statusText, type StatusUpdate,
} from '../src/web/find-progress.js';

/** A clock the test moves, and an interval it fires by hand. */
function fakeTime() {
  let clock = 0;
  const timers = new Map<number, () => void>();
  let next = 1;
  return {
    advance: (ms: number) => { clock += ms; },
    now: () => clock,
    every: (fn: () => void) => { const id = next++; timers.set(id, fn); return id; },
    cancel: (id: number) => { timers.delete(id); },
    tick: () => { for (const fn of [...timers.values()]) fn(); },
    running: () => timers.size,
  };
}

function lineOn(time: ReturnType<typeof fakeTime>) {
  const painted: string[] = [];
  const line = createStatusLine({ paint: (text) => painted.push(text), now: time.now, every: time.every, cancel: time.cancel });
  return { line, painted };
}

const scoring: StatusUpdate = { label: 'Scoring the shortlists on the whole set', done: 12_300, total: 29_985, unit: 'builds' };

void test('the setting is off by default, and for anything but "1"', () => {
  const stored = (value: string | null) => ({ getItem: (key: string) => (key === STATUS_KEY ? value : 'wrong key') });
  assert.equal(statusLineEnabled(stored(null)), false, 'nothing saved');
  assert.equal(statusLineEnabled(stored('0')), false);
  assert.equal(statusLineEnabled(stored('true')), false);
  assert.equal(statusLineEnabled(stored('1')), true);
  assert.equal(statusLineEnabled(null), false, 'no storage');
  assert.equal(statusLineEnabled({ getItem: () => { throw new Error('blocked'); } }), false, 'storage that throws');
});

void test('numbers read "done of total unit", with thousands separators, never past the total', () => {
  assert.equal(formatCount(scoring), '12,300 of 29,985 builds');
  assert.equal(formatCount({ done: 40, total: 30, unit: 'builds' }), '30 of 30 builds');
  assert.equal(formatCount({ done: 5, total: 10 }), '5 of 10');
  assert.equal(formatCount({ label: 'Simulating' }), '', 'a phase without numbers');
  assert.equal(formatCount({ done: 0, total: 0 }), '', 'an empty total is no fraction');
});

void test('the text is the phase, the numbers and how long ago the last update came', () => {
  assert.equal(statusText(scoring, 2400), 'Scoring the shortlists on the whole set · 12,300 of 29,985 builds · last update 2s ago');
  assert.equal(statusText({ label: 'Simulating the best builds' }, 0), 'Simulating the best builds · last update 0s ago');
});

void test('the stall hint appears at the threshold and not a moment before', () => {
  assert.doesNotMatch(statusText(scoring, STALL_MS - 1), /No news/);
  assert.match(statusText(scoring, STALL_MS), /last update 15s ago\. No news for 15s/);
  assert.match(statusText(scoring, 61_000), /last update 61s ago\. No news for 61s/);
});

void test('the first update paints at once and a new phase paints at once', () => {
  const time = fakeTime();
  const { line, painted } = lineOn(time);
  line.update({ label: 'Scanning on the GPU', done: 1, total: 10, unit: 'combinations' });
  assert.equal(painted.length, 1);
  line.update({ label: 'Scoring the shortlist exactly', done: 0, total: 5, unit: 'builds' });
  assert.equal(painted.length, 2);
  assert.match(painted[1], /^Scoring the shortlist exactly · 0 of 5 builds/);
});

void test('between paints only the newest numbers are kept, and the tick paints them', () => {
  const time = fakeTime();
  const { line, painted } = lineOn(time);
  line.update({ ...scoring, done: 100 });
  for (let done = 200; done <= 5000; done += 100) { time.advance(10); line.update({ ...scoring, done }); }
  assert.equal(painted.length, 1, 'same phase: no paint of its own');
  time.advance(PAINT_MS);
  time.tick();
  assert.equal(painted.length, 2);
  assert.match(painted[1], /5,000 of 29,985 builds/);
});

void test('without news the tick keeps counting and the hint shows after the stall time', () => {
  const time = fakeTime();
  const { line, painted } = lineOn(time);
  line.update(scoring);
  time.advance(PAINT_MS);
  time.tick();
  assert.match(painted[1], /last update 1s ago$/);
  time.advance(STALL_MS);
  time.tick();
  assert.match(painted[2], /last update 16s ago\. No news for 16s/);
  line.update({ ...scoring, done: 13_000 });
  time.advance(PAINT_MS);
  time.tick();
  assert.doesNotMatch(painted[3], /No news/, 'a new update clears the hint');
});

void test('one timer runs while updates come, and stop ends it', () => {
  const time = fakeTime();
  const { line } = lineOn(time);
  assert.equal(time.running(), 0, 'nothing runs before the first update');
  line.update(scoring);
  line.update({ ...scoring, done: 5 });
  assert.equal(time.running(), 1);
  line.stop();
  assert.equal(time.running(), 0);
  line.stop();
});
