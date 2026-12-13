import assert from 'node:assert/strict';

/**
 * The mission objective on the Find tab (#266): its fields, the requests they go into and the result chips. Records every
 * request body, runs a quick search (defaults, then no respawns, then another objective) and a brute force, and returns what
 * it saw. Ends on a mission brute-force result with no respawns, so the scans that follow cover the fields and the chips.
 */
export const MISSION = `(async () => {
  localStorage.setItem('wfcalc.gpu', '1');
  const bodies = [];
  const real = window.fetch;
  let refuse = false;
  window.fetch = (url, options) => {
    if (options?.body) bodies.push({ url: String(url), body: JSON.parse(options.body) });
    // A brute force of another objective is only watched, not run: its requests are answered with an error.
    if (refuse && String(url).includes('/api/bruteforce')) return Promise.resolve(new Response(JSON.stringify({ error: 'refused by the test' }), { status: 400, headers: { 'content-type': 'application/json' } }));
    return real(url, options);
  };
  const choose = (objective) => { const select = document.getElementById('find-objective'); select.value = objective; select.dispatchEvent(new Event('change', { bubbles: true })); };
  const fieldsShown = () => ['find-mission-count', 'find-mission-respawn', 'find-mission-norespawn', 'find-mission-seed'].map((id) => document.getElementById(id).checkVisibility());
  const chips = () => [...document.querySelectorAll('#find-out .build-card .chip')].map((chip) => chip.textContent.trim());
  const search = async (what) => {
    document.getElementById('find-out').innerHTML = '';
    document.getElementById('find-run').click();
    await until(() => document.querySelector('#find-out .build-card, #find-out .error'), what, 120000);
    if (document.querySelector('#find-out .error')) throw new Error(what + ': ' + document.querySelector('#find-out .error').textContent);
  };
  tab('find');
  const method = (value) => { const radio = document.querySelector('input[name="find-method"][value="' + value + '"]'); radio.checked = true; radio.dispatchEvent(new Event('change', { bubbles: true })); };
  method('search');
  const shown = { other: fieldsShown() };
  choose('mission');
  shown.mission = fieldsShown();
  await search('mission quick search');
  const withRespawn = { headline: document.querySelector('#find-out .build-head b').textContent, chips: chips(), request: bodies.at(-1) };
  const norespawn = document.getElementById('find-mission-norespawn');
  norespawn.checked = true; norespawn.dispatchEvent(new Event('change', { bubbles: true }));
  const respawnDisabled = document.getElementById('find-mission-respawn').disabled;
  await search('mission quick search without respawns');
  const without = { chips: chips(), request: bodies.at(-1) };
  choose('dps');
  await search('dps quick search');
  const dps = { request: bodies.at(-1), hidden: fieldsShown() };
  // The page pretends to have a GPU (the test's script): another objective's brute force asks for the GPU model first.
  method('bruteforce');
  setValue('find-max-evals', '300');
  const beforeTtk = bodies.length;
  choose('ttk');
  refuse = true;
  document.getElementById('find-out').innerHTML = '';
  document.getElementById('find-run').click();
  await until(() => document.querySelector('#find-out .error'), 'ttk brute force refused');
  refuse = false;
  const ttkRequests = bodies.slice(beforeTtk).map((entry) => entry.url);
  choose('mission');
  const before = bodies.length;
  await search('mission brute force');
  const brute = { chips: chips(), requests: bodies.slice(before).map((entry) => entry.url), request: bodies.slice(before).find((entry) => entry.url.includes('/api/bruteforce')), notes: document.getElementById('find-out').textContent };
  return { shown, withRespawn, without, respawnDisabled, dps, ttkRequests, brute };
})()`;

interface Sent { url: string; body: Record<string, unknown> }
export interface MissionRun {
  shown: { other: boolean[]; mission: boolean[] };
  withRespawn: { headline: string; chips: string[]; request: Sent };
  without: { chips: string[]; request: Sent };
  respawnDisabled: boolean;
  dps: { request: Sent; hidden: boolean[] };
  ttkRequests: string[];
  brute: { chips: string[]; request?: Sent; requests: string[]; notes: string };
}

/** What the mission run saw: the fields only with the objective, the request fields, the chips, the CPU route. */
export function assertMission(run: MissionRun | undefined): void {
  assert.ok(run, 'the mission run did not happen');
  assert.deepEqual(run.shown.mission, [true, true, true, true], 'the mission fields show for the mission objective');
  assert.ok(run.shown.other.every((shown) => !shown), 'the mission fields are hidden for another objective');
  assert.ok(run.dps.hidden.every((shown) => !shown), 'the mission fields are hidden again after leaving the mission objective');
  assert.equal(run.withRespawn.request.body.objective, 'mission');
  assert.deepEqual([run.withRespawn.request.body.missionCount, run.withRespawn.request.body.missionRespawn, run.withRespawn.request.body.missionSeed], [50, 3, 1]);
  assert.match(run.withRespawn.headline, /^1\. [\d.,]+ room kills\/min$/, 'the card headline is the room result');
  assert.ok(run.withRespawn.chips.some((chip) => chip.endsWith('room kills/min')), `room chip in ${run.withRespawn.chips.join(' | ')}`);
  assert.ok(run.withRespawn.chips.some((chip) => chip.endsWith('room kills')));
  assert.ok(!run.withRespawn.chips.includes('not cleared'), 'a room with respawns is never "not cleared"');
  assert.ok(run.respawnDisabled, 'the respawn field is disabled with "no respawns"');
  assert.equal(run.without.request.body.missionRespawn, null);
  assert.ok(run.without.chips.some((chip) => chip.startsWith('cleared in') || chip === 'not cleared'), `clear chip in ${run.without.chips.join(' | ')}`);
  assert.ok(!Object.keys(run.dps.request.body).some((key) => key.startsWith('mission')), 'no mission field for another objective');
  assert.ok(run.ttkRequests.some((url) => url.includes('/gpu-model')), `the stub GPU is used by another objective: ${run.ttkRequests.join(', ')}`);
  assert.match(run.brute.notes, /mission sim runs on the CPU/i, 'the GPU note');
  assert.ok(run.brute.request, 'the brute force went to /api/bruteforce');
  assert.equal(run.brute.request.body.missionRespawn, null);
  assert.ok(!run.brute.requests.some((url) => url.includes('/gpu-')), `no GPU route for the mission: ${run.brute.requests.join(', ')}`);
  assert.ok(run.brute.chips.some((chip) => chip.endsWith('room kills/min')));
}

