/**
 * GPU mode against CPU mode, end to end: the real WGSL shader runs in a headless Chromium-family
 * browser (Brave, Chromium or Chrome; WFCALC_BROWSER picks one), the server does its exact pass, and
 * the winner must be the CPU brute force's. Headless browsers usually offer only the software
 * WebGPU adapter (SwiftShader), which runs the same shader, so the fallback is allowed here.
 * Skipped when no such browser is installed.
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce } from '../src/engine/bruteforce.ts';
import { rivenPicker } from '../src/engine/riven-picker.ts';
import { defined } from './builders.ts';
import { COPIES_ONLY, EFFECTS } from './gpu-effects-cases.ts';
import { browserName, launchBrowser, type Browser } from './browser.ts';

// Hek runs the default run of 10 kills (the shader's run-of-kills finish); the rest one kill at a time, which
// keeps the exact pass (a simulated fight per kill and build) within the time limit.
const REQUESTS = [
  // Street Thug: a per-type multiplier (P.typeMult) other than 1 in the shader.
  { weapon: 'Soma Prime', enemy: 'Bombard', level: 150, pool: 14, simulate: false, limit: 1, form: 'normal', base: { buffs: ['fornax-street-thug'] } },
  { weapon: 'Hek', enemy: 'Corpus Tech', level: 150, pool: 14, simulate: true, limit: 1 },
  { weapon: 'Acceltra', enemy: 'Bombard', level: 150, pool: 14, simulate: true, kills: 1, limit: 1, objective: 'kpm' as const, base: { arcanes: ['Primary Compression'] } },
  // Timed ammo buffs on hit (Chamber Cascade) and on kill (Pistoleer), Madurai, Encumber.
  { weapon: 'Magnus Prime', enemy: 'Heavy Gunner', level: 150, pool: 14, simulate: true, kills: 1, limit: 1, base: { hit: 'head' as const, stackMode: 'max' as const, arcanes: ['Secondary Encumber'], warframeArcanes: ['Arcane Pistoleer'], buffs: ['phoenix-talons'] } },
  // Necrophagic Vigor: a flat 360% at max stacks, and from the frame's health (Ash + Vitality) otherwise.
  { weapon: 'Coda Hema', enemy: 'Heavy Gunner', level: 150, pool: 14, simulate: false, kills: 1, limit: 1, base: { stackMode: 'max' as const } },
  { weapon: 'Coda Hema', enemy: 'Heavy Gunner', level: 150, pool: 14, simulate: false, kills: 1, limit: 1, base: { frame: 'Ash', frameMods: ['Vitality'] } },
  // Impact-proc mods (#120): Magnetic per Impact proc onto shields.
  { weapon: 'Hek', enemy: 'Corpus Tech', level: 150, pool: 14, simulate: true, kills: 1, limit: 1, fixed: ['Magnetic Welt'] },
  // Build-up arcane (#143): Primary Blight's stacks from the Toxin procs each order makes.
  { weapon: 'Hek', enemy: 'Corpus Tech', level: 150, pool: 14, simulate: true, kills: 1, limit: 1, base: { stackMode: 'max' as const, arcanes: ['Primary Blight'] } },
  // On-reload buff (#127): Spring-Loaded Chamber off until the first reload ends.
  { weapon: 'Braton Prime', enemy: 'Heavy Gunner', level: 30, pool: 14, simulate: true, kills: 1, limit: 1, form: 'normal', reloadTiming: true, fixed: ['Spring-Loaded Chamber'], base: { stackMode: 'max' as const, conditions: { aiming: 1 } } },
  // Update 45 Tau on real data (#181): Sensate's Tau pairs with Rupture's Impact into Bind in the shader too.
  { weapon: 'Soma Prime', enemy: 'Bombard', level: 150, pool: 14, simulate: false, kills: 1, limit: 1, form: 'normal', fixed: ['Sensate Rounds', 'Rupture'] },
  // Update 45 (#185): Piercing Caliber's 6th Puncture stack in the shader's build-up.
  { weapon: 'Tiberon Prime', enemy: 'Heavy Gunner', level: 150, pool: 14, simulate: true, kills: 1, limit: 1, fixed: ['Piercing Caliber'] },
  // The Kinbound Set's bonus once Kinbound Gunslinger joins the fixed Kinbound Hornet Strike (gpu-search.js SET_VECTOR).
  { weapon: 'Lex Prime', enemy: 'Battalyst', level: 150, pool: 14, simulate: false, kills: 1, limit: 1, form: 'normal', fixed: ['Kinbound Hornet Strike'] },
  // Arcane Thermodynamic (#186): its Cold then Heat pair after Infected Clip's Toxin (the shader's tail elements).
  { weapon: 'Soma Prime', enemy: 'Heavy Gunner', level: 150, pool: 14, simulate: false, kills: 1, limit: 1, form: 'normal', fixed: ['Infected Clip'], base: { stackMode: 'max' as const, warframeArcanes: ['Arcane Thermodynamic'] } },
  // Furis's Incarnon beam starts at full damage: no ramp to average in the shader's beamShare (#524).
  { weapon: 'Furis', enemy: 'Bombard', level: 100, pool: 14, simulate: true, kills: 10, limit: 1, form: 'incarnon', base: { incarnon: ['form'] } },
  // Melee Scourge (#186): random procs per hit in the shader's arcaneExtra; 1 hit (1x), as the API reads 0 as unset (12x).
  { weapon: 'Nikana Prime', enemy: 'Heavy Gunner', level: 150, pool: 14, simulate: true, kills: 1, limit: 1, base: { arcanes: ['Melee Scourge'], comboHits: 1 } },
  // The group objective (#565): Electricity, Gas and Blast that spread, in the shader's clearWork.
  { weapon: 'Latron Prime', enemy: 'Bombard', level: 150, pool: 14, simulate: true, kills: 1, limit: 1, form: 'normal', objective: 'group' as const },
];

/** What the page sends back from a GPU search and its exact pass. */
interface GpuAnswer { drift: number; build: { mods: { name: string }[]; timeToKill: number }; error?: string }
/** What the page sends back from the GPU riven picker. */
interface GpuRivenAnswer { drift: number; pick: { score: number; replaces: string }; error?: string }

const sortedNames = (mods: { name: string }[]): string[] => mods.map((mod) => mod.name).sort((a, b) => a.localeCompare(b));

/** Starts a process and resolves once a stdout line matches. */
function started(child: ChildProcess, ready: RegExp): Promise<void> {
  return new Promise((resolve, reject) => {
    let seen = '';
    child.stdout?.on('data', (chunk) => { seen += String(chunk); if (ready.test(seen)) resolve(); });
    child.on('exit', (code) => { reject(new Error(`exited with code ${String(code)} before it was ready: ${seen}`)); });
  });
}

/**
 * Ties at the TopList's last place (#247): the shader hands back ties at the bar, and the TopList keeps
 * the name-ordered ones, whatever order the batches arrive in. Float32 scores tie exactly, as in the shader.
 * Kuva Bramma also guards the bar handed to later batches (justBelow(top.threshold)). Lex Prime does not: it was
 * tried at ten keeps from 32 to 132 and at 312, and none catches a plain top.threshold, so it only covers the name-order rule.
 */
async function expectTieOrder(browser: Browser, appPort: number): Promise<void> {
  const requests = [
    { body: { weapon: 'Kuva Bramma', enemy: 'Charger', level: 150, pool: 14, simulate: false, kills: 1, limit: 1 }, keep: 9 },
    { body: { weapon: 'Lex Prime', enemy: 'Heavy Gunner', level: 150, pool: 14, simulate: false, kills: 1, limit: 1, form: 'normal' }, keep: 312 },
  ];
  for (const { body, keep } of requests) {
    const ties = await browser.evaluate(`http://127.0.0.1:${String(appPort)}/`, `(async () => {
      const { gpuSearch } = await import('/gpu-search.js');
      const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
      const model = await post('/api/bruteforce/gpu-model', { ...${JSON.stringify(body)}, keep: ${String(keep)} });
      const names = (winners) => winners.map(({ combo }) => combo.map((i) => model.candidates[i]).sort());
      const found = await gpuSearch({ ...model, keep: ${String(keep)} }, { allowFallback: true });
      // The reference keeps every combination, so the shader's own float32 scores order it (no JS rescoring that
      // another adapter's rounding could disagree with); its top slice is what the small keep must return.
      const every = await gpuSearch({ ...model, keep: model.combinations }, { allowFallback: true });
      // Ordered here by score, then name element by element (code units), not by the TopList under test.
      const byName = (a, b) => { for (let i = 0; i < a.length; i++) { if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; } return 0; };
      const ranked = every.winners.map(({ score, combo }) => ({ score, names: combo.map((i) => model.candidates[i]).sort() }))
        .sort((a, b) => b.score - a.score || byName(a.names, b.names));
      return { gpu: names(found.winners), expected: ranked.slice(0, ${String(keep)}).map(({ names }) => names), winners: ranked.length, tied: ranked.length > ${String(keep)} && ranked[${String(keep)} - 1].score === ranked[${String(keep)}].score };
    })()`) as { gpu: string[][]; expected: string[][]; winners: number; tied: boolean };
    assert.ok(ties.winners > keep, `${body.weapon}: keep ${String(keep)} is not below the ${String(ties.winners)} combinations scored`);
    // Without an exact float32 tie across the cut the test would pass whatever the tie rule does.
    assert.ok(ties.tied, `${body.weapon}: no score tie straddles the cut at keep ${String(keep)}; pick a keep where places ${String(keep - 1)} and ${String(keep)} tie`);
    assert.equal(ties.gpu.length, keep, `${body.weapon}: keeps ${String(keep)} combinations`);
    // Element by element, as TopList orders them: a '|'-joined name string would hide which mod differs.
    ties.expected.forEach((names, place) => { assert.deepEqual(ties.gpu[place], names, `${body.weapon}: place ${String(place)} of the ${String(keep)} kept combinations`); });
  }
}

/**
 * The shader gives a fight up once it is too slow for the shortlist (scoreAmmo's kStop). That may never change
 * the shortlist: a small keep, whose bar rises early, must return the top slice of a search that keeps
 * everything and so never has a bar. One request per way a score comes about: a run of kills, kills per minute,
 * two passes (an ammo buff on kill, a build-up arcane), reload buffs timed over several passes, a timed trait buff.
 */
const STOPS = [
  { weapon: 'Soma Prime', enemy: 'Bombard', form: 'normal' },
  { weapon: 'Acceltra', enemy: 'Bombard', objective: 'kpm', kills: 1 },
  { weapon: 'Lex Prime', enemy: 'Heavy Gunner', form: 'normal', base: { hit: 'head', stackMode: 'max', warframeArcanes: ['Arcane Pistoleer'] } },
  { weapon: 'Hek', enemy: 'Corpus Tech', base: { stackMode: 'max', arcanes: ['Primary Blight'] } },
  { weapon: 'Braton Prime', enemy: 'Heavy Gunner', form: 'normal', reloadTiming: true, fixed: ['Spring-Loaded Chamber'], base: { stackMode: 'max', conditions: { aiming: 1 } } },
  { weapon: 'Athodai', enemy: 'Bombard', base: { stackMode: 'max', hit: 'head' } },
  // Reload buffs whose first pass limits the later ones (src/engine/gpu-limits.ts); with Plated Round it often is the last.
  { weapon: 'Latron Prime', enemy: 'Bombard', form: 'normal', kills: 1, base: { stackMode: 'max', arcanes: ['Primary Plated Round'] } },
  { weapon: 'Lex Prime', enemy: 'Bombard', form: 'normal', kills: 1, reloadTiming: true, base: { stackMode: 'max', conditions: { aiming: 1 }, warframeArcanes: ['Arcane Awakening'] } },
  // The group objective (#565), whose limits differ: one fight, and a first fight that limits the later ones.
  { weapon: 'Hek', enemy: 'Bombard', kills: 1, objective: 'group' },
  { weapon: 'Latron Prime', enemy: 'Bombard', form: 'normal', kills: 1, objective: 'group', base: { stackMode: 'max', arcanes: ['Primary Plated Round'] } },
];

// One server and one browser for every test of the file. Each case is its own test, so CI can split
// the file over runners by name (tools/test-shard.ts, #312). 15 minutes each: the slowest case alone
// is far below that, but a whole part of the file ran past 10 minutes on CI before the split.
const skip = !browserName && 'no Chromium-family browser installed';
const TIMEOUT = 900_000;
const appPort = 20_000 + Math.floor(Math.random() * 20_000);
const page = `http://127.0.0.1:${String(appPort)}/`;
let server: ChildProcess | undefined;
let browser: Browser | undefined;
const opened = (): Browser => defined(browser);

before(async () => {
  if (skip) return;
  server = spawn(process.execPath, ['src/server.ts', '--port', String(appPort)], { stdio: ['ignore', 'pipe', 'inherit'] });
  await started(server, /wfcalc web UI/);
  browser = await launchBrowser();
}, { timeout: 120_000 });

after(async () => {
  server?.kill();
  await browser?.close();
});

const snapshot = loadSnapshot();

REQUESTS.forEach((request, index) => {
  const number = String(index + 1).padStart(2, '0');
  void test(`GPU mode, case ${number}: ${request.weapon} vs ${request.enemy} finds the CPU brute force's winner (WGSL in a browser + exact pass)`, { skip, timeout: TIMEOUT }, async () => {
    const gpu = await opened().evaluate(page, `(async () => {
      const { gpuSearch } = await import('/gpu-search.js');
      const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
      const body = ${JSON.stringify(request)};
      const model = await post('/api/bruteforce/gpu-model', { ...body, keep: 400 });
      const found = await gpuSearch(model, { allowFallback: true });
      const result = await post('/api/bruteforce/gpu-finish', { ...body, combinations: found.winners.map(({ combo }) => combo.map((i) => model.candidates[i])),
        gpu: { combinations: model.combinations, elapsedMs: 0, adapter: found.adapter, drift: found.drift } });
      return { drift: found.drift, build: result.builds[0], error: result.error };
    })()`) as GpuAnswer;
    const cpu = await bruteForce(snapshot, { ...request, workers: 1 });
    assert.equal(gpu.error, undefined);
    // The shader and the JS model agree to float32 precision.
    assert.ok(gpu.drift < 1e-4, `shader drift ${String(gpu.drift)}`);
    assert.deepEqual(sortedNames(gpu.build.mods), sortedNames(cpu.builds[0].mods), request.weapon);
    assert.ok(Math.abs(gpu.build.timeToKill - defined(cpu.builds[0].timeToKill)) < 1e-9, request.weapon);
  });
});

// A riven already in the build (#358): its slot is the only one, the build mods are fixed in the model.
for (const replaceRiven of [false, true]) void test(`GPU riven picker${replaceRiven ? ', riven in the build' : ''}: the riven shader on every riven x slot, then the exact pass, picks what the CPU picker does`, { skip, timeout: TIMEOUT }, async () => {
  const riven = { weapon: 'Soma Prime', form: 'normal', mods: [{ name: 'Serration' }, { name: 'Split Chamber' }, { name: 'Point Strike' }], replaceRiven, enemy: 'Bombard', level: 150, stats: [], limit: 1 };
  const gpuRiven = await opened().evaluate(page, `(async () => {
    const { gpuRivenSearch, rivenAt } = await import('/gpu-search.js');
    const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
    const body = ${JSON.stringify(riven)};
    const model = await post('/api/riven-picker/gpu-model', body);
    const found = await gpuRivenSearch(model, { allowFallback: true });
    const count = model.rivenIndex.length / 4;
    const order = Array.from({ length: count }, (_, r) => r).sort((a, b) => found.bestScore[b] - found.bestScore[a]).slice(0, 500);
    const rivens = order.map((r) => rivenAt(model, r));
    const result = await post('/api/riven-picker/gpu-finish', { ...body, rivens, gpu: { rivens: count, replacedCounts: {}, elapsedMs: 0 } });
    return { drift: found.drift, pick: result.picks?.[0], error: result.error };
  })()`) as GpuRivenAnswer;
  const cpuRiven = await rivenPicker(snapshot, { ...riven, limit: 1, workers: 1, base: { mods: [] } });
  assert.equal(gpuRiven.error, undefined);
  assert.ok(gpuRiven.drift < 1e-4, `riven shader drift ${String(gpuRiven.drift)}`);
  assert.ok(Math.abs(gpuRiven.pick.score - cpuRiven.picks[0].score) < 1e-9 * cpuRiven.picks[0].score, 'GPU riven pick matches the CPU one');
  if (replaceRiven) assert.equal(gpuRiven.pick.replaces, 'Riven');
});

void test('GPU tie order: the kept combinations at the cut are the name-ordered ties, whatever order the batches arrive in (#247)', { skip, timeout: TIMEOUT }, async () => {
  await expectTieOrder(opened(), appPort);
});

for (const request of STOPS) void test(`GPU early stop: ${request.weapon} vs ${request.enemy} keeps what a search without a bar ranks first`, { skip, timeout: TIMEOUT }, async () => {
  const keep = 40;
  const lists = await opened().evaluate(page, `(async () => {
    const { gpuSearch } = await import('/gpu-search.js');
    const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
    const model = await post('/api/bruteforce/gpu-model', ${JSON.stringify({ level: 150, pool: 13, simulate: true, limit: 1, ...request, keep })});
    const list = async (keep) => (await gpuSearch({ ...model, keep }, { allowFallback: true })).winners.map(({ score, combo }) => [score, combo.join()]);
    return { small: await list(${String(keep)}), every: await list(model.combinations) };
  })()`) as Record<'small' | 'every', [number, string][]>;
  assert.ok(lists.every.length > 4 * keep, `only ${String(lists.every.length)} builds: the bar would drop next to nothing`);
  // Same places, same builds, up to rounding: the second pass of a build-up arcane adds its bonus and takes it off
  // again, so a score can move in its last bits with the orders that ran before it.
  const close = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-6 * b;
  const scoreOf = new Map(lists.every.map(([score, combo]) => [combo, score]));
  assert.equal(lists.small.length, keep);
  lists.small.forEach(([score, combo], place) => {
    assert.ok(close(score, lists.every[place][0]), `place ${String(place)}: ${String(score)}, without a bar ${String(lists.every[place][0])}`);
    assert.ok(close(score, defined(scoreOf.get(combo))), `place ${String(place)}: ${combo} scores ${String(score)}, without a bar ${String(scoreOf.get(combo))}`);
  });
});

// Many of these builds kill during a reload, on exactly whole magazines, where rounding once added a reload (up to 4% of the score).
void test('GPU drift: the shader scores every build as its JS copy does, kills during a reload included', { skip, timeout: TIMEOUT }, async () => {
  const { gaps } = await opened().evaluate(page, `(async () => {
    const { gpuSearch, proxyScore } = await import('/gpu-search.js');
    const body = ${JSON.stringify({ weapon: 'Soma Prime', enemy: 'Bombard', level: 150, pool: 14, simulate: true, limit: 1, form: 'normal' })};
    const model = await fetch('/api/bruteforce/gpu-model', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
    const found = await gpuSearch({ ...model, keep: model.combinations }, { allowFallback: true });
    return { gaps: found.winners.map(({ score, combo }) => Math.abs(score / proxyScore(model, combo) - 1)) };
  })()`) as { gaps: number[] };
  assert.ok(gaps.length > 1000, `only ${String(gaps.length)} builds`);
  assert.ok(Math.max(...gaps) < 1e-3, `worst gap ${String(Math.max(...gaps))}`);
  // A Cold freeze that ends exactly on a grid step is a tie double precision settles by luck: a few builds in 10,000.
  const apart = gaps.filter((gap) => gap >= 1e-4).length;
  assert.ok(apart < gaps.length / 1000, `${String(apart)} of ${String(gaps.length)} builds over 1e-4`);
});

// Effects the model once lacked in both copies (#457), where the drift check could not see them. Builds of four mods
// keep it short and the fights long; one page, so the shader compiles once.
void test('GPU drift: the shader scores each effect of #457 as its JS copy does', { skip, timeout: TIMEOUT }, async () => {
  const cases = [...EFFECTS, ...COPIES_ONLY];
  const found = await opened().evaluate(page, `(async () => {
    const { gpuSearch, proxyScore } = await import('/gpu-search.js');
    const out = [];
    for (const [name, body] of ${JSON.stringify(cases)}) {
      const model = await fetch('/api/bruteforce/gpu-model', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
      if (model.error) { out.push({ name, error: model.error, gaps: [] }); continue; }
      const { winners } = await gpuSearch({ ...model, slots: 4, keep: 20000 }, { allowFallback: true });
      out.push({ name, gaps: winners.map(({ score, combo }) => Math.abs(score / proxyScore(model, combo) - 1)) });
    }
    return out;
  })()`) as { name: string; error?: string; gaps: number[] }[];
  assert.equal(found.length, cases.length);
  const wrong = found.flatMap(({ name, error, gaps }) => {
    // As above: a few builds sit on a tie that single precision settles the other way.
    const apart = gaps.filter((gap) => gap >= 1e-4).length;
    return gaps.length < 100 || apart > gaps.length / 100 || Math.max(...gaps) > 5e-3 ? [`${name}: ${error ?? ''} ${String(apart)} of ${String(gaps.length)} builds apart, worst ${String(Math.max(...gaps))}`] : [];
  });
  assert.deepEqual(wrong, []);
});

// What spreads is counted only for the group objective, so the checks above do not run that code.
void test('GPU drift: the shader scores a group search as its JS copy does', { skip, timeout: TIMEOUT }, async () => {
  const fight = { enemy: 'Bombard', level: 150, pool: 11, simulate: true, kills: 1, limit: 1, objective: 'group' };
  const cases = [
    { ...fight, weapon: 'Latron Prime', form: 'normal' }, { ...fight, weapon: 'Hek', kills: 10 }, { ...fight, weapon: 'Kuva Nukor', level: 30 },
    { ...fight, weapon: 'Lex Prime', form: 'normal', level: 30, base: { buffs: ['resupply'], resupplyElement: 'blast' } },
    { ...fight, weapon: 'Latron Prime', form: 'normal', enemy: 'Corpus Tech' }, { ...fight, weapon: 'Soma Prime', form: 'normal', simulate: false, level: 5 },
  ];
  const found = await opened().evaluate(page, `(async () => {
    const { P, gpuSearch, proxyScore } = await import('/gpu-search.js');
    const out = [];
    for (const body of ${JSON.stringify(cases)}) {
      const model = await fetch('/api/bruteforce/gpu-model', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
      const { winners } = await gpuSearch({ ...model, slots: 4, keep: 20000 }, { allowFallback: true });
      const alone = { ...model, slots: 4, params: model.params.map((value, i) => (i === P.group ? 0 : value)) };
      out.push({ name: body.weapon + ' vs ' + body.enemy, gaps: winners.map(({ score, combo }) => Math.abs(score / proxyScore(model, combo) - 1)),
        spread: winners.filter(({ score, combo }) => proxyScore(alone, combo) / score < 4.9).length });
    }
    return out;
  })()`) as { name: string; gaps: number[]; spread: number }[];
  assert.equal(found.length, cases.length);
  for (const { name, gaps, spread } of found) {
    assert.ok(gaps.length > 100 && spread > 20, `${name}: ${String(spread)} of ${String(gaps.length)} builds spread`);
    // As above: a few builds sit on a tie that single precision settles the other way.
    assert.ok(gaps.filter((gap) => gap >= 1e-4).length <= gaps.length / 100 && Math.max(...gaps) < 5e-3, `${name}: worst gap ${String(Math.max(...gaps))}`);
  }
});
