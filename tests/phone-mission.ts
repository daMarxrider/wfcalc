import assert from 'node:assert/strict';

/**
 * The mission objective on the Find tab (#266): its fields, the requests they go into and the result chips. Records every
 * request body. One real quick search checks the page against the server; the brute force and the part search are answered
 * with a canned mission result in the page (the test needs the route, the request body, the note and the chips, not a
 * search that costs 3 GB), so every kind of search is checked for its fields and for what it marks on its result.
 * Ends on the canned mission brute-force result with no respawns (all-rounder off, its box overflows on main), so the scans
 * that follow cover the fields and every chip: ttk, room kills, not cleared, by spread, out of reach.
 */
export const MISSION = `(async () => {
  localStorage.setItem('wfcalc.gpu', '1');
  const bodies = [];
  const real = window.fetch;
  let refuse = false;
  const answers = new Map();
  const row = { killsPerMinute: 40.5, kills: 40.2, clearTime: null, cleared: false, spreadKills: 2, outOfReach: 1, moving: true, moved: 312.4, travelSeconds: 8.44, casts: { 'Slash Dash': 12 } };
  const build = { mods: [{ name: 'Serration', rank: 10 }], timeToKill: 1.22, killsPerMinute: 49, totalDps: 100, sustainedDps: 90, critChance: 0.1, critMultiplier: 2, statusChance: 0.1, multishot: 1, capacityUsed: 10, capacity: 60, formaNeeded: 0, mission: row, missionScore: 40.5 };
  const canned = (extra) => ({ objective: 'mission', weapon: 'Soma Prime', enemy: 'Bombard', level: 100, health: 1000, shield: 0, armor: 0, evaluated: 10, elapsedMs: 5, builds: [build], ...extra });
  window.fetch = (url, options) => {
    if (options?.body) bodies.push({ url: String(url), body: JSON.parse(options.body) });
    for (const [part, answer] of answers) if (String(url).includes(part)) return Promise.resolve(answer()).then((result) => new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } }));
    // A brute force of another objective is only watched, not run: its requests are answered with an error.
    if (refuse && String(url).includes('/api/bruteforce')) return Promise.resolve(new Response(JSON.stringify({ error: 'refused by the test' }), { status: 400, headers: { 'content-type': 'application/json' } }));
    return real(url, options);
  };
  const click = (id, checked) => { const box = document.getElementById(id); box.checked = checked; box.dispatchEvent(new Event('change', { bubbles: true })); };
  const choose = (objective) => { const select = document.getElementById('find-objective'); select.value = objective; select.dispatchEvent(new Event('change', { bubbles: true })); };
  const fieldsShown = () => ['find-mission-count', 'find-mission-respawn', 'find-mission-norespawn', 'find-mission-seed', 'find-mission-move'].map((id) => document.getElementById(id).checkVisibility());
  const chips = () => [...document.querySelectorAll('#find-out .build-card .chip')].map((chip) => chip.textContent.trim());
  const headline = () => document.querySelector('#find-out .build-head b').textContent;
  const summary = () => document.querySelector('[data-sum^="find-objective"]').textContent;
  const search = async (what) => {
    document.getElementById('find-out').innerHTML = '';
    document.getElementById('find-run').click();
    await until(() => document.querySelector('#find-out .build-card, #find-out .error'), what, 120000);
    if (document.querySelector('#find-out .error')) throw new Error(what + ': ' + document.querySelector('#find-out .error').textContent);
  };
  const method = (value) => { const radio = document.querySelector('input[name="find-method"][value="' + value + '"]'); radio.checked = true; radio.dispatchEvent(new Event('change', { bubbles: true })); };
  tab('find');
  method('search');
  const shown = { other: fieldsShown() };
  const summaries = { dps: summary() };
  choose('mission');
  shown.mission = fieldsShown();
  summaries.mission = summary();
  // the real quick search
  await search('mission quick search');
  const moveDefault = document.getElementById('find-mission-move').value;
  const quick = { headline: headline(), chips: chips(), request: bodies.at(-1) };
  // a quick search without respawns (canned): the mark on its result
  click('find-mission-norespawn', true);
  const respawnDisabled = document.getElementById('find-mission-respawn').disabled;
  answers.set('/api/search', () => canned({ headline: 'canned' }));
  await search('mission quick search without respawns');
  const noRespawnQuick = { chips: chips(), request: bodies.at(-1) };
  answers.delete('/api/search');
  choose('dps');
  summaries.dpsAgain = summary();
  answers.set('/api/search', () => canned({ objective: 'dps', builds: [{ ...build, mission: undefined }] }));
  await search('dps quick search');
  const dps = { request: bodies.at(-1), hidden: fieldsShown(), chips: chips() };
  answers.delete('/api/search');
  // the part search (canned): the fields, and the mark of the request, not of the form after the answer comes
  choose('mission');
  method('parts');
  let release = () => {};
  const gate = new Promise((resolve) => { release = resolve; });
  answers.set('/api/part-search', () => gate.then(() => canned({ combinations: 5, results: [{ weapon: 'Soma Prime', build }] })));
  document.getElementById('find-out').innerHTML = '';
  document.getElementById('find-run').click();
  await until(() => bodies.some((entry) => entry.url.includes('/api/part-search')), 'part search request');
  click('find-mission-norespawn', false);
  release();
  await until(() => document.querySelector('#find-out .build-card, #find-out .error'), 'part search result');
  const parts = { chips: chips(), request: bodies.findLast((entry) => entry.url.includes('/api/part-search')) };
  answers.delete('/api/part-search');
  click('find-mission-norespawn', true);
  // the brute force (canned): every objective asks for the GPU first, the mission too (the page pretends to have one)
  method('bruteforce');
  // an all-rounder (canned): every enemy's chip shows its room rate, not its time to kill
  click('find-all-rounder', true);
  document.getElementById('find-enemies').value = 'Bombard, Corpus Tech';
  const entries = ['Bombard', 'Corpus Tech'].map((enemy, index) => ({ enemy, timeToKill: 1.5, ratio: 1.25, mission: { ...row, killsPerMinute: 30 + index } }));
  answers.set('/api/bruteforce', () => canned({ set: { enemies: entries }, builds: [{ ...build, aggregateRatio: 1.25, enemies: entries }], candidates: ['Serration'], combinations: 10, plannedCombinations: 10, workers: 1, exhaustive: true, notes: [] }));
  await search('mission all-rounder');
  const allRounder = { enemyChips: [...document.querySelectorAll('#find-out .chip.subtle')].map((chip) => chip.textContent.trim()) };
  // switched off again: its box overflows at 320 px with 1.3x text (on main too, filed separately)
  click('find-all-rounder', false);
  answers.delete('/api/bruteforce');
  const beforeTtk = bodies.length;
  choose('ttk');
  refuse = true;
  document.getElementById('find-out').innerHTML = '';
  document.getElementById('find-run').click();
  await until(() => document.querySelector('#find-out .error'), 'ttk brute force refused');
  refuse = false;
  const ttkRequests = bodies.slice(beforeTtk).map((entry) => entry.url);
  choose('mission');
  answers.set('/api/bruteforce', () => canned({ candidates: ['Serration'], combinations: 10, plannedCombinations: 10, workers: 1, exhaustive: true, notes: [] }));
  const moveSelect = document.getElementById('find-mission-move');
  moveSelect.value = 'on';
  moveSelect.dispatchEvent(new Event('change', { bubbles: true }));
  const before = bodies.length;
  await search('mission brute force');
  const brute = { chips: chips(), requests: bodies.slice(before).map((entry) => entry.url), bodies: bodies.slice(before), request: bodies.slice(before).find((entry) => entry.url.includes('/api/bruteforce')), notes: document.getElementById('find-out').textContent };
  return { moveDefault, shown, summaries, allRounder, quick, respawnDisabled, noRespawnQuick, dps, parts, ttkRequests, brute };
})()`;

interface Sent { url: string; body: Record<string, unknown> }
interface Seen { chips: string[]; request?: Sent }
export interface MissionRun {
  moveDefault: string;
  shown: { other: boolean[]; mission: boolean[] };
  summaries: { dps: string; mission: string; dpsAgain: string };
  quick: Seen & { headline: string };
  respawnDisabled: boolean;
  noRespawnQuick: Seen;
  dps: Seen & { hidden: boolean[] };
  parts: Seen;
  allRounder: { enemyChips: string[] };
  ttkRequests: string[];
  brute: Seen & { requests: string[]; bodies: Sent[]; notes: string };
}

const missionKeys = (sent?: Sent): unknown[] => [sent?.body.missionCount, sent?.body.missionRespawn, sent?.body.missionSeed];

/** What the mission run saw: the fields only with the objective, the request fields, the chips, the CPU route. */
export function assertMission(run: MissionRun | undefined): void {
  assert.ok(run, 'the mission run did not happen');
  assert.deepEqual(run.shown.mission, [true, true, true, true, true], 'the mission fields show for the mission objective');
  assert.ok(run.shown.other.every((shown) => !shown), 'the mission fields are hidden for another objective');
  assert.ok(run.dps.hidden.every((shown) => !shown), 'the mission fields are hidden again after leaving the mission objective');
  // the Goal summary names the room only for the mission
  assert.match(run.summaries.mission, /room 50/);
  assert.ok(!run.summaries.dps.includes('room') && !run.summaries.dpsAgain.includes('room'), `no room in the summary of another objective: ${run.summaries.dps} / ${run.summaries.dpsAgain}`);
  // the real quick search
  assert.equal(run.quick.request?.body.objective, 'mission');
  assert.deepEqual(missionKeys(run.quick.request), [50, 3, 1]);
  assert.match(run.quick.headline, /^1\. [\d.,]+ room kills\/min$/, 'the card headline is the room result');
  assert.ok(run.quick.chips.some((chip) => /^ttk [\d.]+s$/.test(chip)), `labelled time to kill in ${run.quick.chips.join(' | ')}`);
  assert.ok(!run.quick.chips.some((chip) => chip.endsWith('kills/min')), 'no chip repeats the room rate or shows the unlabelled weapon rate');
  assert.ok(run.quick.chips.some((chip) => chip.endsWith('room kills')));
  assert.ok(!run.quick.chips.includes('not cleared'), 'a room with respawns is never "not cleared"');
  assert.equal(run.moveDefault, 'auto', 'the Movement field starts on Auto');
  assert.ok(!('missionMove' in (run.quick.request?.body ?? {})), 'Auto leaves missionMove out of the request');
  assert.ok(!('missionMove' in (run.noRespawnQuick.request?.body ?? {})));
  assert.ok(!('missionMove' in (run.dps.request?.body ?? {})), 'no missionMove for another objective');
  assert.ok(run.respawnDisabled, 'the respawn field is disabled with "no respawns"');
  // no respawns: sent as null, and the result says "not cleared" in every kind of search
  assert.equal(run.noRespawnQuick.request?.body.missionRespawn, null);
  assert.ok(run.noRespawnQuick.chips.includes('not cleared'), `quick search: ${run.noRespawnQuick.chips.join(' | ')}`);
  assert.deepEqual(run.noRespawnQuick.chips.filter((chip) => chip.endsWith('by spread') || chip.endsWith('out of reach')), ['2 by spread', '1 out of reach']);
  assert.ok(!Object.keys(run.dps.request?.body ?? {}).some((key) => key.startsWith('mission')), 'no mission field for another objective');
  assert.ok(!run.dps.chips.includes('not cleared'));
  // the part search: the fields are sent, and the mark is the request's ("No respawns" was switched off while it ran)
  assert.equal(run.parts.request?.body.objective, 'mission');
  assert.deepEqual(missionKeys(run.parts.request), [50, null, 1], 'part search sends the mission fields as they were when it started');
  assert.ok(run.parts.chips.includes('not cleared'), `part search, started without respawns: ${run.parts.chips.join(' | ')}`);
  // the all-rounder's per-enemy chips show the room rate
  assert.deepEqual(run.allRounder.enemyChips.filter((chip) => chip.includes('Bombard') || chip.includes('Corpus')).map((chip) => chip.split(' · ')[0]), ['Bombard 30 room kills/min', 'Corpus Tech 31 room kills/min']);
  // the brute force: GPU first for another objective and for the mission, with no note that it is left out
  assert.ok(run.ttkRequests.some((url) => url.includes('/gpu-model')), `the stub GPU is used by another objective: ${run.ttkRequests.join(', ')}`);
  assert.ok(!/mission sim runs on the CPU|does not support it yet/i.test(run.brute.notes), `no note that the GPU is left out: ${run.brute.notes}`);
  assert.ok(run.brute.request, 'the brute force went to /api/bruteforce');
  assert.equal(run.brute.request.body.missionRespawn, null);
  const model = run.brute.bodies.find((sent) => sent.url.includes('/gpu-model'));
  assert.ok(model, `the mission asks the GPU route first: ${run.brute.requests.join(', ')}`);
  assert.deepEqual([model.body.objective, model.body.missionRespawn, model.body.missionMove], ['mission', null, 'on'], 'the GPU model request carries the mission fields');
  assert.equal(run.brute.request.body.missionMove, 'on', 'Move is sent as missionMove');
  for (const chip of ['moved 312 m', 'travel 8.4 s', 'Slash Dash ×12']) assert.ok(run.brute.chips.includes(chip), `${chip} in ${run.brute.chips.join(' | ')}`);
  assert.ok(run.brute.chips.includes('not cleared'), `brute force: ${run.brute.chips.join(' | ')}`);
}
