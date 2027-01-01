/**
 * Inputs that used to be misread without a word (#456, #462, Kills of #458): the API, `wfcalc batch` and the CLI flags read
 * them the same way, and what cannot be read is refused by name.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { handleApi } from '../src/api.ts';

interface Hit { timeToKill: number | null; overguard: number; health: number; pools: object[]; attenuation: { id: string; mdpi: number; mdps: number; flatDr: number; statusDr: number } | null; level?: number }
interface Reply { error?: string; code?: string; target: Hit; hitZone: string; builds: unknown[]; baseline: { timeToKill: number }; rivenSearch?: object; level: number; capacity: number }

const api = async (path: string, body: object): Promise<{ status: number; body: Reply }> => {
  const reply = await handleApi('POST', new URL(`https://x${path}`), body);
  assert.ok(reply);
  return { status: reply.status, body: reply.body as Reply };
};
const RIFLE = { weapon: 'Soma Prime', mods: ['Serration', 'Split Chamber', 'Vital Sense', 'Point Strike'], enemy: 'Heavy Gunner', level: 60, form: 'normal' };
const calc = async (more: object = {}): Promise<Reply> => {
  const { status, body } = await api('/api/calc', { ...RIFLE, ...more });
  assert.equal(status, 200, body.error);
  return body;
};
const refused = async (path: string, more: object, field: string): Promise<void> => {
  const { status, body } = await api(path, { ...RIFLE, ...more });
  assert.deepEqual([status, body.code], [400, 'invalid_argument'], `${path} ${JSON.stringify(more)}: ${String(body.error)}`);
  assert.match(String(body.error), new RegExp(field));
};

const BIN = fileURLToPath(new URL('../bin/wfcalc', import.meta.url));
const cli = (args: string[], input?: string): unknown => {
  const { stdout, stderr } = spawnSync(BIN, args, { encoding: 'utf8', input });
  assert.ok(stdout, stderr);
  return JSON.parse(stdout);
};
interface Line { totalDps: number; timeToKill: number | null; overguard: number; level: number; error?: { code: string; message: string }; attenuation: object | null }
const batch = (record: object): Line => cli(['batch', '-', '--json'], JSON.stringify({ ...RIFLE, ...record })) as Line;
const CALC = ['calc', 'Soma Prime', '--mod', RIFLE.mods.join(','), '--enemy', 'Heavy Gunner', '--level', '60', '--json'];

void test('"false" is not true: a yes/no field takes text and 1/0, and refuses anything else', async () => {
  const [plain, steel] = [(await calc()).target, (await calc({ steelPath: true })).target];
  assert.ok(steel.health > plain.health);
  for (const no of ['false', '0', 0, '', null]) assert.deepEqual((await calc({ steelPath: no, eximus: no })).target.pools, plain.pools, JSON.stringify(no));
  for (const yes of ['true', '1', 1]) assert.deepEqual((await calc({ steelPath: yes })).target.pools, steel.pools, JSON.stringify(yes));
  assert.equal((await calc({ headshot: 'false' })).hitZone, (await calc()).hitZone);
  for (const field of ['steelPath', 'eximus', 'headshot', 'heavyAttack', 'simulate']) await refused('/api/calc', { [field]: 'no idea' }, field);
  await refused('/api/calc', { steelPath: [] }, 'steelPath');
});

void test('null and "" are "not set": level 150 and capacity 60, not 0', async () => {
  const usual = await calc({ level: undefined });
  for (const empty of [null, '']) {
    const { target, capacity } = await calc({ level: empty, capacity: empty, overguard: empty });
    assert.deepEqual([target.pools, capacity], [usual.target.pools, 60]);
  }
  assert.ok(usual.target.health > (await calc({ level: 100 })).target.health);
});

void test('a number field that is not a number is refused by name', async () => {
  for (const field of ['level', 'capacity', 'overguard', 'kills', 'targets', 'mdpt', 'mdps', 'flatDr', 'statusDr', 'comboHits', 'zoom', 'aoeDistance', 'abilityStrength', 'strength']) {
    for (const bad of ['many', true, [5]]) await refused('/api/calc', { [field]: bad }, field);
  }
  assert.equal((await calc({ level: '60' })).target.timeToKill, (await calc()).target.timeToKill);
});

void test('a value outside a fixed list is refused by name, with the list', async () => {
  await refused('/api/calc', { hit: 'weakpoint' }, 'hit must be one of head, body');
  await refused('/api/calc', { stackMode: 'all' }, 'stackMode must be one of none, max, custom');
  await refused('/api/calc', { residualElement: 'viral' }, 'residualElement');
  await refused('/api/calc', { resupplyElement: 'void' }, 'resupplyElement');
  await refused('/api/calc', { chromaticElement: 'fire' }, 'chromaticElement');
  await refused('/api/search', { hit: 'weakpoint' }, 'hit');
  await refused('/api/bruteforce', { stackMode: 'all' }, 'stackMode');
});

void test('attenuation: caps and reductions sent beside a profile change it, and work alone', async () => {
  const of = async (more: object) => (await calc(more)).target.attenuation;
  assert.deepEqual(await of({ attenuation: 'archon', mdpt: 1000, flatDr: 30 }), { id: 'archon', mdpi: 1000, mdps: 935_000, flatDr: 0.3, statusDr: 0.5 });
  assert.deepEqual(await of({ flatDr: 20 }), { id: 'custom', mdpi: 0, mdps: 0, flatDr: 0.2, statusDr: 0 });
  assert.deepEqual(await of({ attenuation: { id: 'mine', mdps: 5000, flatDr: 0.1 }, statusDr: 40 }), { id: 'mine', mdpi: 0, mdps: 5000, flatDr: 0.1, statusDr: 0.4 });
  assert.equal(await of({ attenuation: 'none', mdpt: 1000 }), null);
  await refused('/api/calc', { attenuation: 'archons' }, 'archons');
  await refused('/api/calc', { attenuation: 5 }, 'attenuation');
  // An Eidolon keeps its own caps unless told otherwise.
  assert.equal((await of({ enemy: 'Eidolon Teralyst' }))?.id, 'eidolon');
  assert.equal(await of({ enemy: 'Eidolon Teralyst', attenuation: null }), null);
});

void test('the CLI flags change a profile the same way', () => {
  const { attenuation } = cli([...CALC, '--attenuation', 'archon', '--mdpt', '1000', '--flat-dr', '30']) as { attenuation: object };
  assert.deepEqual(attenuation, { id: 'archon', mdpi: 1000, mdps: 935_000, flatDr: 0.3, statusDr: 0.5 });
});

void test('the riven search works with the build at the top level, as with "base"', async () => {
  const search = { weapon: 'Soma Prime', enemy: 'Heavy Gunner', level: 60, form: 'normal', riven: 'search', rivenRuns: 1, rivenRounds: 1, pool: 8, limit: 1, simulate: false };
  const top = await api('/api/bruteforce', { ...search, hit: 'head' });
  assert.equal(top.status, 200, top.body.error);
  assert.ok(top.body.rivenSearch);
  assert.deepEqual(top.body.builds, (await api('/api/bruteforce', { ...search, base: { hit: 'head' } })).body.builds);
});

void test('a riven that is not an object is refused by name', async () => {
  for (const riven of ['search', 'damage', ['damage'], 5]) await refused('/api/calc', { riven }, 'riven');
});

// The picker ranks by the steady estimate and the Build tab simulates, so their times are close, not equal.
void test('the Riven tab ranks for the kills asked for: its "now" is about the Build tab\'s, for one kill and for ten', async () => {
  const now: number[] = [];
  for (const kills of [1, 10]) {
    // One riven is enough: every riven route reads the request the same way.
    const { status, body } = await api('/api/riven-picker/gpu-finish', { ...RIFLE, kills, rivens: [{ stats: ['damage', 'multishot'] }] });
    assert.equal(status, 200, body.error);
    const built = (await calc({ kills })).target.timeToKill;
    assert.ok(built !== null && Math.abs(body.baseline.timeToKill / built - 1) < 0.01, `${String(kills)} kills: ${String(body.baseline.timeToKill)} s and ${String(built)} s`);
    now.push(body.baseline.timeToKill);
  }
  assert.ok(Math.abs(now[0] / now[1] - 1) > 0.03, `one kill ${String(now[0])} s, ten ${String(now[1])} s`);
});

void test('batch reads flatDr and statusDr in percent, as the API does', async () => {
  const line = batch({ flatDr: 20, statusDr: 50, mdps: 1e9 });
  const { target } = await calc({ flatDr: 20, statusDr: 50, mdps: 1e9 });
  assert.ok(line.totalDps > 0 && target.timeToKill !== null);
  assert.equal(line.timeToKill, Math.round(target.timeToKill * 100) / 100);
  assert.ok(line.timeToKill > Number(batch({}).timeToKill));
});

void test('batch refuses what the API refuses, and defaults to level 100 as the CLI does', () => {
  const { error } = batch({ hit: 'weakpoint' });
  assert.equal(error?.code, 'invalid_argument');
  assert.match(error.message, /hit must be one of/);
  assert.match(String(batch({ steelPath: 'perhaps' }).error?.message), /steelPath/);
  assert.equal(batch({ level: null }).level, 100);
  assert.equal(batch({ steelPath: 'false' }).timeToKill, batch({}).timeToKill);
});

void test('--eximus --overguard N: the health and shields of the Eximus, with N Overguard', async () => {
  const both = cli([...CALC, '--eximus', '--overguard', '500']) as { timeToKill: number };
  assert.equal(both.timeToKill, (await calc({ eximus: true, overguard: 500 })).target.timeToKill);
  assert.notEqual(both.timeToKill, (await calc({ overguard: 500 })).target.timeToKill);
  assert.notEqual(both.timeToKill, (await calc({ eximus: true })).target.timeToKill);
});

void test('--flag=key=value keeps the whole value', () => {
  const dps = (args: string[]): number => (cli([...CALC, ...args]) as { burstDps: number }).burstDps;
  const mod = ['--mod', 'Galvanized Chamber', '--mod', 'Galvanized Aptitude'];
  assert.equal(dps([...mod, '--stacks=onKill=5']), dps([...mod, '--stacks', 'onKill=5']));
  assert.notEqual(dps([...mod, '--stacks=onKill=5']), dps([...mod, '--stacks', 'onKill=1']));
  assert.equal(dps(['--riven=crit-chance=142.3']), dps(['--riven', 'crit-chance=142.3']));
  assert.notEqual(dps(['--riven=crit-chance=142.3']), dps(['--riven', 'crit-chance']));
});

void test('search --faction picks that faction\'s enemy, and --enemy wins over it', () => {
  const search = (args: string[]): string => (cli(['search', 'Soma Prime', '--budget', '50', '--no-sim', '--json', ...args]) as { enemy: string }).enemy;
  assert.deepEqual([search(['--faction', 'corpus']), search(['--faction', 'corpus', '--enemy', 'Charger']), search([])], ['Corpus Tech', 'Charger', 'Bombard']);
});
