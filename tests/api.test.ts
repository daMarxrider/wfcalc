/**
 * The JSON API as a function (src/api.ts handleApi): every endpoint's answer and its refusals,
 * without a server in between. tests/server.test.ts covers the HTTP layer around it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleApi, snapshot, type ApiIo, type ApiReply } from '../src/api.ts';

async function call(method: string, path: string, body: unknown, io: ApiIo = {}): Promise<ApiReply> {
  const reply = await handleApi(method, new URL(`https://x${path}`), body, io);
  assert.ok(reply, `${method} ${path} is not an endpoint`);
  return reply;
}
const get = (path: string) => call('GET', path, null);
const post = (path: string, body: unknown, io: ApiIo = {}) => call('POST', path, body, io);
const unanswered = (method: string, path: string) => handleApi(method, new URL(`https://x${path}`), null);

type Path = (string | number)[];
/** The value at `path` inside a JSON reply, undefined when the path leaves it. */
const at = (value: unknown, ...path: Path): unknown =>
  path.reduce<unknown>((node, key) => (node !== null && typeof node === 'object' ? (node as Record<string | number, unknown>)[key] : undefined), value);
function list(value: unknown, ...path: Path): unknown[] {
  const found = at(value, ...path);
  assert.ok(Array.isArray(found), `${path.join('.')} is not a list`);
  return found as unknown[];
}
function num(value: unknown, ...path: Path): number {
  const found = at(value, ...path);
  assert.equal(typeof found, 'number', `${path.join('.')} is not a number`);
  return found as number;
}
function text(value: unknown, ...path: Path): string {
  const found = at(value, ...path);
  assert.equal(typeof found, 'string', `${path.join('.')} is not a string`);
  return found as string;
}
/** The `field` of every row of a list, as strings. */
const column = (rows: unknown[], field: string): string[] => rows.map((row) => text(row, field));
const named = (rows: unknown[], name: string): unknown => rows.find((row) => at(row, 'name') === name);
const byName = (a: string, b: string): number => a.localeCompare(b);

/** A small, fast search space: six candidate mods, no fight simulation. */
const QUICK = { weapon: 'Braton', enemy: 'Butcher', level: 30, pool: 6, simulate: false, limit: 2, form: 'normal' };

// ------------------------------------------------------------- lists

void test('GET /api/weapons: every weapon once, sorted by name, with what the client needs', async () => {
  const reply = await get('/api/weapons');
  assert.equal(reply.status, 200);
  const rows = list(reply.body);
  assert.equal(rows.length, Object.keys(snapshot.weapons).length);
  assert.deepEqual(column(rows, 'name'), column(rows, 'name').sort(byName));
  const braton = named(rows, 'Braton');
  assert.equal(at(braton, 'category'), 'primary');
  assert.deepEqual(at(braton, 'modClasses'), ['Rifle']);
  assert.equal(at(braton, 'incarnonForm'), true);
  assert.equal(at(braton, 'exalted'), null);
  assert.equal(at(named(rows, 'Hek'), 'incarnonForm'), false);
});

void test('GET /api/weapons: an exalted weapon carries its frame, ability and augments', async () => {
  const blade = named(list((await get('/api/weapons')).body), 'Exalted Blade');
  assert.equal(at(blade, 'exalted', 'frame'), 'Excalibur');
  assert.equal(at(blade, 'exalted', 'ability'), 'Exalted Blade');
  assert.deepEqual(column(list(blade, 'exalted', 'augments'), 'name'), ['Chromatic Blade']);
});

void test('GET /api/weapon: one weapon by name, 404 with suggestions otherwise', async () => {
  const found = await get('/api/weapon?name=kuva%20bramma');
  assert.equal(found.status, 200);
  assert.equal(at(found.body, 'name'), 'Kuva Bramma');
  const missing = await get('/api/weapon?name=bramma');
  assert.equal(missing.status, 404);
  assert.equal(at(missing.body, 'error'), 'weapon not found: bramma');
  assert.ok(list(missing.body, 'suggestions').includes('Kuva Bramma'));
  const blank = await get('/api/weapon');
  assert.equal(blank.status, 404);
  assert.deepEqual(at(blank.body, 'suggestions'), []);
});

void test('GET /api/enemies: name, faction, health class and the three pools, sorted', async () => {
  const rows = list((await get('/api/enemies')).body);
  assert.equal(rows.length, Object.keys(snapshot.enemies).length);
  assert.deepEqual(Object.keys(named(rows, 'Bombard') as object), ['name', 'faction', 'healthClass', 'health', 'shield', 'armor']);
  // The picker labels a sub-faction by its class (#191): the Drowners are faction sentient.
  assert.equal(at(named(rows, 'Fornax Drowner (proxy: Battalyst stats)'), 'healthClass'), 'Fornax Drowners');
  // A stand-in names the enemy it borrows from; a real unit has no such field.
  assert.equal(at(named(rows, 'Fornax Drowner (proxy: Battalyst stats)'), 'proxyOf'), 'Battalyst');
  assert.equal(at(named(rows, 'Bombard'), 'proxyOf'), undefined);
  assert.deepEqual(column(rows, 'name'), column(rows, 'name').sort(byName));
});

void test('GET /api/mods: only mods the weapon takes, never Conclave ones; 404 without a weapon', async () => {
  const rifle = list((await get('/api/mods?weapon=Braton')).body);
  const names = column(rifle, 'name');
  assert.ok(names.includes('Serration'));
  assert.ok(names.includes('Internal Bleeding'));
  assert.ok(!names.includes('Point Blank'), 'a shotgun mod');
  assert.ok(!names.includes('Hemorrhage'), 'a pistol mod');
  assert.ok(rifle.every((mod) => at(mod, 'conclave') === false));
  const shotgun = column(list((await get('/api/mods?weapon=Hek')).body), 'name');
  assert.ok(shotgun.includes('Point Blank'));
  assert.ok(shotgun.includes('Magnetic Welt'));
  assert.ok(!shotgun.includes('Serration'));
  assert.equal((await get('/api/mods?weapon=zzzz')).status, 404);
  assert.equal((await get('/api/mods')).status, 404);
});

void test('GET /api/incarnons: the perk tiers of a weapon that has them, an empty list otherwise', async () => {
  assert.ok(list((await get('/api/incarnons?weapon=Braton')).body).length > 0);
  assert.deepEqual((await get('/api/incarnons?weapon=Hek')).body, []);
  assert.equal((await get('/api/incarnons?weapon=zzzz')).status, 404);
});

void test('GET /api/arcanes: the weapon\'s slot only; every weapon slot without a weapon; an exalted weapon like any other', async () => {
  const slots = async (query: string) => [...new Set(column(list((await get(`/api/arcanes${query}`)).body), 'slot'))].sort(byName);
  assert.deepEqual(await slots('?weapon=Lex'), ['secondary']);
  assert.deepEqual(await slots('?weapon=Skana'), ['melee']);
  assert.deepEqual(await slots('?weapon=Exalted%20Blade'), ['melee']);
  assert.deepEqual(await slots('?weapon=Regulators'), ['secondary']);
  const all = await slots('');
  assert.ok(all.includes('primary') && all.includes('secondary') && all.includes('melee'), all.join(', '));
});

void test('GET /api/warframes, /api/buffs, /api/shards, /api/snipers, /api/abilities answer with their lists', async () => {
  assert.ok(named(list((await get('/api/warframes')).body), 'Excalibur'));
  assert.ok(list((await get('/api/buffs')).body).length > 0);
  assert.ok(Object.keys((await get('/api/shards')).body as object).length > 0);
  const vectis = at((await get('/api/snipers')).body, 'Vectis');
  assert.ok(list(vectis, 'zooms').length > 0);
  assert.deepEqual(Object.keys(vectis as object), ['minimumCombo', 'zooms']);
  const abilities = list((await get('/api/abilities')).body);
  assert.deepEqual(column(abilities, 'frame'), column(abilities, 'frame').sort(byName));
  assert.equal(at(abilities.find((ability) => at(ability, 'ability') === 'Terrify'), 'armorStrip', 'value'), 60);
});

void test('a path that is not an endpoint, or the wrong method for one, is not the API\'s to answer', async () => {
  assert.equal(await unanswered('GET', '/api/nope'), null);
  assert.equal(await unanswered('GET', '/index.html'), null);
  assert.equal(await unanswered('GET', '/api/calc'), null);
  assert.equal(await unanswered('GET', '/api/search'), null);
  assert.equal(await unanswered('GET', '/api/bruteforce'), null);
});

// ------------------------------------------------------------- /api/ability

void test('GET /api/ability: name is required; an unknown ability or mode is 404', async () => {
  assert.equal((await get('/api/ability')).status, 400);
  assert.equal((await get('/api/ability?name=Nope')).status, 404);
  const mode = await get('/api/ability?name=Thermal%20Sunder&mode=plasma');
  assert.equal(mode.status, 404);
  assert.match(text(mode.body, 'error'), /unknown mode/);
});

void test('GET /api/ability: the query flags reach the cast (eximus, steelPath, overguard)', async () => {
  const casts = async (query: string) => num((await get(`/api/ability?name=Miasma&enemy=Butcher&level=50${query}`)).body, 'target', 'castsToKill');
  const plain = await casts('');
  assert.ok(await casts('&steelPath=true') > plain);
  assert.ok(await casts('&eximus=1') > plain);
  assert.ok(await casts('&overguard=5000') > plain);
  // "eximus=0" and "steelPath=no" are off, not truthy strings.
  assert.equal(await casts('&eximus=0&steelPath=no'), plain);
});

// ------------------------------------------------------------- /api/calc

void test('POST /api/calc: an unknown weapon or enemy is 404 with suggestions', async () => {
  const weapon = await post('/api/calc', { weapon: 'bramma' });
  assert.equal(weapon.status, 404);
  assert.ok(list(weapon.body, 'suggestions').includes('Kuva Bramma'));
  const none = await post('/api/calc', {});
  assert.equal(none.status, 404);
  assert.equal(at(none.body, 'error'), 'weapon not found: ');
  const enemy = await post('/api/calc', { weapon: 'Braton', enemy: 'ombard' });
  assert.equal(enemy.status, 404);
  assert.equal(at(enemy.body, 'error'), 'enemy not found: ombard');
  assert.ok(list(enemy.body, 'suggestions').includes('Bombard'));
});

void test('POST /api/calc: a result against an all-rounder proxy warns that its stats are borrowed (#191)', async () => {
  const proxy = await post('/api/calc', { weapon: 'Braton', enemy: 'Fornax Drowner (proxy: Battalyst stats)' });
  assert.equal(proxy.status, 200);
  assert.ok(list(proxy.body, 'warnings').some((warning) => /borrowed from Battalyst.*assumed/.test(String(warning))), JSON.stringify(at(proxy.body, 'warnings')));
  const real = await post('/api/calc', { weapon: 'Braton', enemy: 'Battalyst' });
  assert.ok(!list(real.body, 'warnings').some((warning) => String(warning).includes('borrowed')));
});

void test('POST /api/calc: without an enemy there is no target, only the arsenal figures', async () => {
  const reply = await post('/api/calc', { weapon: 'Braton', mods: ['Serration'] });
  assert.equal(reply.status, 200);
  assert.equal(at(reply.body, 'target'), null);
  assert.equal(at(reply.body, 'contributions'), null);
  assert.ok(num(reply.body, 'burstDps') > 0);
  assert.equal(at(reply.body, 'weapon', 'name'), 'Braton');
  assert.equal(at(reply.body, 'capacity'), 60);
});

void test('POST /api/calc: contributions measure each mod by removing it; a conditional-only mod is flagged', async () => {
  const reply = await post('/api/calc', { weapon: 'Braton', mods: ['Serration', 'Bladed Rounds'], contributions: true });
  const serration = named(list(reply.body, 'contributions'), 'Serration');
  const bladed = named(list(reply.body, 'contributions'), 'Bladed Rounds');
  assert.ok(num(serration, 'deltaDps') > 0);
  assert.equal(at(serration, 'conditional'), false);
  // 1 - 1 / 2.65: Serration is +165% on an otherwise unmodded damage bucket.
  assert.ok(Math.abs(num(serration, 'deltaPct') - (1 - 1 / 2.65)) < 0.01);
  assert.equal(at(bladed, 'deltaDps'), 0);
  assert.equal(at(bladed, 'conditional'), true);
});

void test('POST /api/calc: capacity follows the request, and a build that does not fit says so', async () => {
  const mods = ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Hellfire', 'Stormbringer', 'Infected Clip', 'Cryo Rounds'];
  const tight = (await post('/api/calc', { weapon: 'Braton', mods, capacity: 30 })).body;
  assert.equal(at(tight, 'capacity'), 30);
  assert.equal(at(tight, 'fits'), false);
  assert.ok(num(tight, 'formaNeeded') > 0);
});

void test('POST /api/calc: mdpt and mdps make a custom damage attenuation on the target', async () => {
  const body = { weapon: 'Braton', mods: ['Serration'], enemy: 'Bombard', level: 100, simulate: false };
  const plain = num((await post('/api/calc', body)).body, 'target', 'timeToKill');
  const capped = num((await post('/api/calc', { ...body, mdpt: 5, mdps: 10 })).body, 'target', 'timeToKill');
  assert.ok(capped > plain, `${String(capped)} s is not above ${String(plain)} s`);
});

void test('POST /api/calc: a level that is not a number is the caller\'s mistake (400), not a crash', async () => {
  const reply = await post('/api/calc', { weapon: 'Braton', enemy: 'Bombard', level: 'abc' });
  assert.equal(reply.status, 400);
  assert.ok(text(reply.body, 'code'));
});

// The search endpoints read `form` for a weapon with an Incarnon form; /api/calc must read it the same
// way (#142).
const BOAR_PRIME_FORM = 'Incarnon form profile';

void test('POST /api/calc: form "incarnon" gives the same result as asking for the form in the incarnon list', async () => {
  const byForm = (await post('/api/calc', { weapon: 'Boar Prime', form: 'incarnon', mods: [] })).body;
  const byPerk = (await post('/api/calc', { weapon: 'Boar Prime', incarnon: ['form'], mods: [] })).body;
  assert.deepEqual(byForm, byPerk);
});

void test('POST /api/calc: form "incarnon" switches Boar Prime to its Incarnon form', async () => {
  const reply = await post('/api/calc', { weapon: 'Boar Prime', form: 'incarnon', mods: [] });
  assert.ok(list(reply.body, 'incarnon').includes(BOAR_PRIME_FORM));
});

void test('POST /api/calc: form "normal" keeps Boar Prime in its normal form even with "form" in the incarnon list', async () => {
  const reply = await post('/api/calc', { weapon: 'Boar Prime', form: 'normal', incarnon: ['form'], mods: [] });
  assert.deepEqual(list(reply.body, 'incarnon'), []);
});

void test('POST /api/calc: a form that is neither "normal" nor "incarnon" is the caller\'s mistake', async () => {
  const reply = await post('/api/calc', { weapon: 'Boar Prime', form: 'charged', mods: [] });
  assert.equal(reply.status, 400);
  assert.equal(text(reply.body, 'code'), 'choose_form');
});

// A mod for another weapon class cannot go on the weapon, so it must not count (#144).
void test('POST /api/calc: a rifle mod on a shotgun leaves the damage as it is with no mods', async () => {
  const unmodded = (await post('/api/calc', { weapon: 'Hek', mods: [] })).body;
  const withSerration = (await post('/api/calc', { weapon: 'Hek', mods: ['Serration'] })).body;
  assert.deepEqual(at(withSerration, 'damage'), at(unmodded, 'damage'));
});

void test('POST /api/calc: a build with a rifle mod on a shotgun does not fit', async () => {
  const reply = await post('/api/calc', { weapon: 'Hek', mods: ['Serration'] });
  assert.equal(at(reply.body, 'fits'), false);
  assert.deepEqual(list(reply.body, 'modsThatDoNotFit'), ['Serration']);
});

// ------------------------------------------------------------- /api/search

void test('POST /api/search: an unknown weapon is 404', async () => {
  const reply = await post('/api/search', { weapon: 'zzzz' });
  assert.equal(reply.status, 404);
  assert.deepEqual(at(reply.body, 'suggestions'), []);
});

const SEARCH = { weapon: 'Hek', enemy: 'Butcher', level: 30, budget: 200, simulate: false, limit: 1 };
const bestMods = (reply: ApiReply): string[] => column(list(reply.body, 'builds', 0, 'mods'), 'name');

void test('POST /api/search: the objective falls back to time to kill on anything it does not know', async () => {
  const odd = await post('/api/search', { ...SEARCH, objective: 'fastest' });
  assert.equal(at(odd.body, 'objective'), 'ttk');
  assert.deepEqual(bestMods(odd), bestMods(await post('/api/search', { ...SEARCH, objective: 'ttk' })));
});

void test('POST /api/search: exclude and mustInclude take a list or a comma-separated string', async () => {
  const listed = bestMods(await post('/api/search', { ...SEARCH, exclude: ['Primed Point Blank', 'Point Blank'], mustInclude: ['Seeking Fury'] }));
  const joined = bestMods(await post('/api/search', { ...SEARCH, exclude: 'Primed Point Blank, Point Blank', must: 'Seeking Fury' }));
  assert.deepEqual(listed, joined);
  assert.ok(listed.includes('Seeking Fury'));
  assert.ok(!listed.includes('Primed Point Blank') && !listed.includes('Point Blank'));
});

// ------------------------------------------------------------- /api/part-search

void test('POST /api/part-search: the kind is required, and "top" is held inside 1..20', async () => {
  assert.equal((await post('/api/part-search', {})).status, 400);
  const body = { kind: 'kitgun-secondary', parts: [['Catchmoon'], ['Gibber', 'Haymaker'], ['Bashrack']], simulate: false };
  assert.equal(list((await post('/api/part-search', { ...body, top: 999 })).body, 'results').length, 2);
  assert.ok(list((await post('/api/part-search', { ...body, top: 0 })).body, 'results').length >= 1);
});

// ------------------------------------------------------------- brute force

void test('POST /api/bruteforce and its GPU endpoints: an unknown weapon is 404', async () => {
  for (const path of ['/api/bruteforce', '/api/bruteforce/arcane-sets', '/api/bruteforce/gpu-model']) {
    const reply = await post(path, { weapon: 'zzzz' });
    assert.equal(reply.status, 404, path);
    assert.equal(at(reply.body, 'error'), 'weapon not found: zzzz');
  }
  assert.equal((await post('/api/bruteforce/gpu-finish', { weapon: 'zzzz', combinations: [] })).status, 404);
});

void test('a weapon with an Incarnon form needs the form named: 400 choose_form', async () => {
  for (const path of ['/api/bruteforce', '/api/bruteforce/arcane-sets', '/api/bruteforce/gpu-model', '/api/riven-picker']) {
    const reply = await post(path, { ...QUICK, form: undefined });
    assert.equal(reply.status, 400, path);
    assert.equal(at(reply.body, 'code'), 'choose_form', path);
  }
  assert.equal((await post('/api/bruteforce', { ...QUICK, form: 'both' })).status, 400);
});

void test('GET /api/bruteforce/all-rounder: the default set, one known enemy per faction', async () => {
  const names = list((await get('/api/bruteforce/all-rounder')).body, 'enemies').map(String);
  assert.equal(names.length, 9);
  const known = new Set(list((await get('/api/enemies')).body).map((enemy) => String(at(enemy, 'name'))));
  for (const name of names) assert.ok(known.has(name), name);
  assert.equal(new Set(names.map((name) => snapshot.enemies[name].healthClass)).size, 9);
});

void test('POST /api/bruteforce with enemies: one build scored on each, with its ratio to the best there', async () => {
  const reply = await post('/api/bruteforce', { ...QUICK, enemies: ['Butcher', { enemy: 'Corpus Tech', weight: 2 }] });
  assert.equal(reply.status, 200);
  assert.deepEqual(list(reply.body, 'set', 'enemies').map((entry) => at(entry, 'weight')), [1, 2]);
  const perEnemy = list(reply.body, 'builds', 0, 'enemies');
  assert.deepEqual(perEnemy.map((entry) => at(entry, 'enemy')), ['Butcher', 'Corpus Tech']);
  for (const entry of perEnemy) assert.ok(num(entry, 'ratio') >= 1 - 1e-9);
  // The GPU path's set pass needs each enemy's best: without it the request is refused.
  const finish = await post('/api/bruteforce/gpu-finish', { ...QUICK, enemies: ['Butcher', 'Corpus Tech'], combinations: [], gpu: {} });
  assert.equal(finish.status, 400);
});

void test('POST /api/bruteforce/arcane-sets: a few sets of named arcanes for the weapon\'s slot', async () => {
  const sets = list((await post('/api/bruteforce/arcane-sets', QUICK)).body, 'sets');
  assert.ok(sets.length >= 1);
  for (const set of sets) {
    for (const name of column(list(set), 'name')) assert.equal(snapshot.arcanes[name].slot, 'primary', name);
  }
});

void test('POST /api/bruteforce/gpu-finish: combinations must be lists of mod names, at most 100,000', async () => {
  const bad = async (combinations: unknown) => (await post('/api/bruteforce/gpu-finish', { ...QUICK, combinations })).status;
  assert.equal(await bad(undefined), 400);
  assert.equal(await bad('Serration'), 400);
  assert.equal(await bad([['Serration', 7]]), 400);
  assert.equal(await bad(['Serration']), 400);
  assert.equal(await bad(Array.from({ length: 100_001 }, () => [])), 400);
});

void test('POST /api/bruteforce/gpu-finish: scores the given combinations exactly and credits the GPU', async () => {
  const reply = await post('/api/bruteforce/gpu-finish', {
    ...QUICK, combinations: [['Serration', 'Split Chamber'], ['Serration']],
    gpu: { combinations: 1234, elapsedMs: 5, adapter: 'x'.repeat(200) },
  });
  assert.equal(reply.status, 200);
  assert.deepEqual(column(list(reply.body, 'builds', 0, 'mods'), 'name').sort(byName), ['Serration', 'Split Chamber']);
  // The adapter name is the browser's: cut to 80 characters before it is echoed.
  assert.equal(at(reply.body, 'device'), `GPU: ${'x'.repeat(80)}`);
});

void test('POST /api/bruteforce: a plain reply without "stream"; progress lines and a {result} with it', async () => {
  const plain = await post('/api/bruteforce', QUICK);
  assert.equal(plain.status, 200);
  assert.equal(plain.stream, undefined);
  assert.equal(list(plain.body, 'builds').length, 2);

  const lines: unknown[] = [];
  const streamed = await post('/api/bruteforce', { ...QUICK, stream: true }, { progress: (line) => lines.push(line) });
  assert.equal(streamed.stream, true);
  assert.deepEqual(at(streamed.body, 'result', 'builds', 0, 'mods'), at(plain.body, 'builds', 0, 'mods'));
  // The planning's first line counts 0 of 0 searches (#300): only the walk's end is a finish.
  const finished = lines.filter((line) => at(line, 'phase') === undefined && at(line, 'progress') === at(line, 'total'));
  assert.equal(finished.length, 1, 'the finished line is sent once');
  assert.equal(lines.at(-1), finished[0]);
});

void test('POST /api/bruteforce: a simulated stream goes on after the walk with lines that count the builds simulated', async () => {
  const lines: { progress: number; total: number; phase?: string }[] = [];
  const reply = await post('/api/bruteforce', { ...QUICK, simulate: true, stream: true }, { progress: (line) => lines.push(line as typeof lines[number]) });
  assert.equal(reply.status, 200);
  const walked = lines.findIndex((line) => !line.phase && line.progress === line.total);
  assert.ok(walked >= 0, 'the walk ends with its full count');
  const after = lines.slice(walked + 1);
  assert.deepEqual([...new Set(after.map((line) => line.phase))], ['simulating']);
  assert.equal(after[0].progress, 0, 'the new phase is sent at once');
});

void test('POST /api/bruteforce: "pool", "limit" and "maxEvaluations" are clamped, not trusted', async () => {
  const reply = await post('/api/bruteforce', { ...QUICK, pool: -5, limit: 0, maxEvaluations: 'lots' });
  assert.equal(reply.status, 200);
  assert.equal(list(reply.body, 'builds').length, 1);
});

void test('POST /api/bruteforce: an aborted request sends nothing (status 0)', async () => {
  const stop = new AbortController();
  stop.abort();
  assert.deepEqual(await post('/api/bruteforce', { ...QUICK, pool: 12 }, { signal: stop.signal }), { status: 0, body: null });
});

void test('POST /api/bruteforce with stream: a search that cannot run ends with an {error} line, not an exception', async () => {
  const reply = await post('/api/bruteforce', { ...QUICK, stream: true, fixed: ['Not A Mod'] });
  assert.equal(reply.status, 200);
  assert.equal(reply.stream, true);
  assert.match(text(reply.body, 'error'), /Not A Mod/);
});

// ------------------------------------------------------------- riven picker

const RIVEN = { weapon: 'Hek', enemy: 'Butcher', level: 30, mods: ['Primed Point Blank', 'Hell\'s Chamber'] };

void test('POST /api/riven-picker: unknown weapon 404, unknown sub-path 404', async () => {
  assert.equal((await post('/api/riven-picker', { weapon: 'zzzz' })).status, 404);
  assert.equal((await post('/api/riven-picker/nope', RIVEN)).status, 404);
});

void test('POST /api/riven-picker/gpu-model: a riven in the build is the only slot, the mods stay (#358)', async () => {
  const free = await post('/api/riven-picker/gpu-model', RIVEN);
  assert.equal(num(free.body, 'slots'), 2);
  for (const withRiven of [{ ...RIVEN, mods: [...RIVEN.mods, 'Riven'] }, { ...RIVEN, replaceRiven: true }]) {
    const reply = await post('/api/riven-picker/gpu-model', withRiven);
    assert.equal(reply.status, 200);
    assert.equal(num(reply.body, 'slots'), 1);
    assert.equal(list(reply.body, 'candidates')[0], 'Riven');
  }
});

void test('POST /api/riven-picker/gpu-finish: rivens must be a list of at most 20,000', async () => {
  assert.equal((await post('/api/riven-picker/gpu-finish', RIVEN)).status, 400);
  assert.equal((await post('/api/riven-picker/gpu-finish', { ...RIVEN, rivens: 'all' })).status, 400);
  assert.equal((await post('/api/riven-picker/gpu-finish', { ...RIVEN, rivens: Array.from({ length: 20_001 }, () => ({})) })).status, 400);
});

void test('POST /api/riven-picker/gpu-finish: scores only the rivens sent, drops ones the weapon cannot roll, and credits the GPU', async () => {
  const reply = await post('/api/riven-picker/gpu-finish', {
    ...RIVEN,
    rivens: [{ stats: ['damage', 'multishot', 'crit-chance'], malus: 'zoom' }, { stats: ['nonsense'], malus: 'zoom' }, null, { stats: 'damage' }],
    gpu: { rivens: 5000, elapsedMs: 40, adapter: 'Test GPU', replacedCounts: { 'Hell\'s Chamber': '12', 'Primed Point Blank': 'x' } },
  });
  assert.equal(reply.status, 200);
  assert.equal(at(reply.body, 'rivens'), 5000);
  assert.equal(list(reply.body, 'picks').length, 1);
  assert.deepEqual(at(reply.body, 'picks', 0, 'stats'), ['damage', 'multishot', 'crit-chance']);
  assert.equal(at(reply.body, 'picks', 0, 'layout'), '+3 -1');
  // Shotgun bases x 1.2 x 0.9375 x 1.1, and the harmless zoom at x 0.75 x 0.9 (wiki: Riven Mods).
  assert.ok(Math.abs(num(reply.body, 'picks', 0, 'values', 'multishot') - 119.7 * 1.2 * 0.9375 * 1.1) < 1e-5);
  assert.ok(Math.abs(num(reply.body, 'picks', 0, 'values', 'zoom') - 41.994 * 1.2 * 0.75 * 0.9) < 1e-5);
  assert.equal(at(reply.body, 'device'), 'GPU: Test GPU');
  assert.deepEqual(at(reply.body, 'replacedCounts'), { 'Hell\'s Chamber': 12, 'Primed Point Blank': 0 });
  assert.match(text(reply.body, 'assumptions', 0), /^GPU pre-filter on Test GPU: all 5,000 rivens/);
});

void test('POST /api/riven-picker/gpu-model: the model without the riven specs the browser rebuilds itself', async () => {
  const reply = await post('/api/riven-picker/gpu-model', RIVEN);
  assert.equal(reply.status, 200);
  assert.equal(at(reply.body, 'rivenSpecs'), undefined);
  assert.equal(at(reply.body, 'slots'), 2);
  // Four indices a riven: three positive stats and the negative one.
  const index = list(reply.body, 'rivenIndex');
  assert.ok(index.length > 0);
  assert.equal(index.length % 4, 0);
});

void test('POST /api/riven-picker/gpu-finish: a riven without a negative stat is a riven too', async () => {
  const reply = await post('/api/riven-picker/gpu-finish', { ...RIVEN, rivens: [{ stats: ['damage', 'multishot'] }], gpu: { rivens: 1 } });
  assert.equal(list(reply.body, 'picks').length, 1);
  assert.equal(at(reply.body, 'picks', 0, 'layout'), '+2');
  assert.equal(at(reply.body, 'picks', 0, 'malus'), undefined);
});

// ------------------------------------------------------------- drop tables and Baro Ki'Teer

void test('GET /api/drops: where the tables come from and how much they hold', async () => {
  const { status, body } = await get('/api/drops');
  assert.equal(status, 200);
  assert.equal(text(body, 'source'), 'https://www.warframe.com/droptables');
  assert.ok(num(body, 'lines') > 30_000 && num(body, 'items') > 2000 && num(body, 'sources') > 2000);
  assert.ok(text(body, 'updated').length > 0);
});

void test('GET /api/drops/search: items and sources by name; an empty query finds nothing', async () => {
  const found = list((await get('/api/drops/search?q=hydron')).body);
  assert.deepEqual(found, [{ name: 'Sedna/Hydron (Defense)', kind: 'source' }]);
  assert.deepEqual((await get('/api/drops/search')).body, []);
});

void test('GET /api/drops/item: every place it drops, best chance first, with the chance per kill or roll', async () => {
  const { status, body } = await get('/api/drops/item?name=serration');
  assert.equal(status, 200);
  const drops = list(body, 'drops');
  assert.equal(num(body, 'total'), drops.length);
  assert.ok(drops.length > 0 && drops.length < 300);
  const chances = drops.map((drop) => num(drop, 'effectiveChance'));
  assert.deepEqual(chances, [...chances].sort((a, b) => b - a));
  assert.ok(column(drops, 'sectionLabel').includes('Mission'));
});

void test('GET /api/drops/item: a long list is cut to 300 lines and says how many there are', async () => {
  const { body } = await get('/api/drops/item?name=Forma%20Blueprint');
  assert.ok(num(body, 'total') > 300, `Forma Blueprint drops in ${String(num(body, 'total'))} places`);
  assert.equal(list(body, 'drops').length, 300);
});

void test('GET /api/drops/source: what a mission drops; a relic lists its refinements', async () => {
  const mission = await get('/api/drops/source?name=Sedna/Hydron%20(Defense)');
  assert.equal(mission.status, 200);
  assert.ok(column(list(mission.body, 'drops'), 'detail').includes('Rotation A'));
  assert.deepEqual([...new Set(column(list((await get('/api/drops/source?name=Axi%20A1%20Relic')).body, 'drops'), 'detail'))], ['Intact', 'Exceptional', 'Flawless', 'Radiant']);
});

void test('GET /api/drops/item and /source: an unknown name is a 404 with a code', async () => {
  for (const path of ['/api/drops/item?name=Nope', '/api/drops/source?name=Nope', '/api/drops/item']) {
    const { status, body } = await get(path);
    assert.deepEqual([status, at(body, 'code')], [404, 'unknown_drop'], path);
  }
});

void test('GET /api/baro: the history since his first visit, and a forecast with the most likely item first', async () => {
  const { status, body } = await get('/api/baro');
  assert.equal(status, 200);
  assert.equal(text(body, 'firstVisit'), '2014-12-12');
  assert.ok(text(body, 'nextVisit') > text(body, 'lastVisit'));
  const forecast = list(body, 'forecast');
  const chances = forecast.map((entry) => num(entry, 'chance'));
  assert.deepEqual(chances, [...chances].sort((a, b) => b - a));
  const continuity = named(list(body, 'history'), 'Primed Continuity');
  assert.equal(text(continuity, 'firstOffered'), '2014-12-12');
  assert.ok(named(forecast, 'Primed Continuity'), 'still sold, so it is in the forecast');
});

void test('GET /api/baro/backtest: 60 replayed visits, the forecast ahead of ranking by frequency', async () => {
  const { status, body } = await get('/api/baro/backtest');
  assert.equal(status, 200);
  assert.equal(num(body, 'visits'), 60);
  assert.ok(num(body, 'hitRate') > num(body, 'frequencyHitRate'));
});

// ------------------------------------------------------------- Prime releases

void test('GET /api/primes: the history, the forecast in rotation order, and how the rules have done', async () => {
  const { status, body } = await get('/api/primes');
  assert.equal(status, 200);
  assert.equal(text(list(body, 'history')[0], 'frame'), 'Excalibur');
  const forecast = list(body, 'forecast');
  assert.deepEqual(forecast.map((row) => num(row, 'position')), forecast.map((_, index) => index + 1));
  assert.ok(text(forecast[0], 'expected') > text(list(body, 'history').at(-1), 'primed'));
  assert.ok(num(body, 'pace', 'days') > 60 && num(body, 'pace', 'days') < 150);
  assert.ok(['alternating', 'pairs', 'none'].includes(text(body, 'backtest', 'rhythm')));
  assert.ok(num(body, 'backtest', 'topThree') >= num(body, 'backtest', 'oldest'));
  assert.ok(list(body, 'standalone').length > 0);
});

void test('GET /api/drops/best: the best drop of an item, Baro for what only he sells, null for neither', async () => {
  const best = async (name: string) => at((await get(`/api/drops/best?name=${encodeURIComponent(name)}`)).body, 'source');
  const serration = await best('serration');
  assert.equal(at(serration, 'kind'), 'drop');
  assert.ok(num(serration, 'places') > 1 && num(serration, 'chance') > 0);
  // The best line is the one /api/drops/item lists first.
  const first = list((await get('/api/drops/item?name=Serration')).body, 'drops')[0];
  assert.deepEqual([at(serration, 'source'), at(serration, 'chance')], [at(first, 'source'), at(first, 'effectiveChance')]);
  const continuity = await best('Primed Continuity');
  assert.equal(at(continuity, 'kind'), 'baro');
  assert.equal(num(continuity, 'ducats'), 350);
  // A syndicate augment is in neither source.
  assert.equal(await best('Archon Vitality'), null);
  assert.equal(await best(''), null);
});

void test('GET /api/recipe: a weapon\'s Foundry recipe with where each ingredient comes from; null for a weapon that is not built', async () => {
  const { status, body } = await get('/api/recipe?weapon=Soma%20Prime');
  assert.equal(status, 200);
  assert.equal(num(body, 'recipe', 'credits'), 15_000);
  const ingredients = list(body, 'recipe', 'ingredients');
  assert.deepEqual(column(ingredients, 'name'), ['Soma Prime Barrel', 'Soma Prime Receiver', 'Soma Prime Stock', 'Orokin Cell']);
  assert.equal(at(named(ingredients, 'Soma Prime Barrel'), 'source', 'sectionLabel'), 'Relic');
  assert.equal(at((await get('/api/recipe?weapon=Kuva%20Bramma')).body, 'recipe'), null);
  assert.equal(at((await get('/api/recipe')).body, 'recipe'), null);
});
