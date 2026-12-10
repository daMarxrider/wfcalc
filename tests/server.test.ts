/**
 * JSON API tests.
 *
 * `wfcalc serve` is the interface an agent is most likely to drive, so the endpoints that
 * mirror the CLI's `search` and `ability` commands must exist and answer on their own.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const PORT = 7913;

async function withServer(run: (base: string) => Promise<void>): Promise<void> {
  const child = spawn(process.execPath, [join(ROOT, 'src/server.ts'), '--port', String(PORT)], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error('server did not start')); }, 15_000);
      child.stdout.on('data', (chunk) => {
        if (String(chunk).includes('wfcalc web UI')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.on('error', reject);
    });
    await run(`http://127.0.0.1:${String(PORT)}`);
  } finally {
    child.kill();
  }
}

void test('GET /api/ability answers a cast on a target', async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/ability?name=Miasma&enemy=Bombard&level=150&strength=200`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as any;
    assert.equal(body.ability, 'Miasma');
    assert.equal(body.strength, 200);
    // 150 Viral per second at 100% strength, doubled at 200%.
    assert.equal(body.scaledDamage, 300);
    assert.equal(body.target.enemy, 'Bombard');
    assert.ok(body.target.castsToKill > 0);

    const missing = await fetch(`${base}/api/ability?name=NotAnAbility`);
    assert.equal(missing.status, 404);

    const abilities = (await (await fetch(`${base}/api/abilities`)).json()) as any[];
    assert.ok(abilities.some((ability) => ability.ability === 'Avalanche' && ability.armorStrip), 'the strip picker needs abilities');
  });
});

void test('POST /api/calc resolves the armour-strip fields the same way the CLI does', async () => {
  await withServer(async (base) => {
    const calc = async (extra: object) => {
      const response = await fetch(`${base}/api/calc`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ weapon: 'Kuva Bramma', enemy: 'Bombard', level: 150, ...extra }),
      });
      return (await response.json()) as any;
    };
    const plain = await calc({});
    assert.equal(plain.target.armor, 2700);
    // 60% + one Corrosive Projection (18%) is additive: 22% of the armour is left.
    const stripped = await calc({ armorStripPercent: 60, corrosiveProjections: 1 });
    assert.ok(Math.abs(stripped.target.armor - 2700 * 0.22) < 1e-6,
      `expected 594 armour, got ${String(stripped.target.armor)}`);
    assert.ok(stripped.target.timeToKill < plain.target.timeToKill);

    const invalid = await calc({ corrosiveProjections: 9 });
    assert.match(String(invalid.error), /0 to 4/);

    // A build the player sent must come back with its fit and its arcane, not just damage.
    const eximus = await calc({ eximus: true });
    assert.equal(eximus.target.overguard, 281865);
    assert.ok(eximus.target.timeToKill > plain.target.timeToKill);

    const attenuated = await calc({ attenuation: 'archon' });
    assert.equal(attenuated.target.attenuation.id, 'archon');
    assert.equal(attenuated.target.attenuation.mdpi, 460000);

    const fitted = await calc({ mods: [{ name: 'Serration' }], arcanes: [{ name: 'Primary Merciless' }] });
    assert.equal(fitted.capacity, 60);
    assert.ok(fitted.capacityUsed > 0);
    assert.equal(fitted.fits, true);
    assert.deepEqual(fitted.arcanes.map((arcane: any) => arcane.name), ['Primary Merciless']);
  });
});

void test('POST /api/search returns a build and accepts the /api/calc shape', async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        weapon: 'Soma Prime',
        objective: 'dps',
        enemy: 'Bombard',
        level: 150,
        limit: 1,
        base: { arcanes: [{ name: 'Primary Merciless' }], conditions: { onKill: 12 } },
      }),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as any;
    assert.equal(body.weapon, 'Soma Prime');
    assert.equal(body.objective, 'dps');
    assert.equal(body.builds.length, 1);
    assert.equal(body.builds[0].mods.length, 8);
    assert.ok(body.builds[0].totalDps > 0);

    // The arcane in `base` reaches the result instead of being dropped by the search.
    const plain = await fetch(`${base}/api/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ weapon: 'Soma Prime', objective: 'dps', enemy: 'Bombard', level: 150, limit: 1 }),
    });
    const withoutBase = (await plain.json()) as any;
    assert.ok(body.builds[0].totalDps > withoutBase.builds[0].totalDps,
      `Primary Merciless at 12 stacks should help: ${String(body.builds[0].totalDps)} vs ${String(withoutBase.builds[0].totalDps)}`);

    const unknown = await fetch(`${base}/api/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ weapon: 'NotAWeapon' }),
    });
    assert.equal(unknown.status, 404);
  });
});

void test('POST /api/calc rejects a duplicate mod with 400 and a code', async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/calc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        weapon: 'Soma Prime',
        mods: [{ name: 'Serration' }, { name: 'Serration' }],
        enemy: 'Bombard',
        level: 150,
      }),
    });
    assert.equal(response.status, 400);
    const body = (await response.json()) as any;
    assert.equal(body.code, 'duplicate_mod');
    assert.match(body.error, /duplicate mod/);
  });
});

void test('GET /api/riven-stats and /api/frame-mods list what the UI autocompletes', async () => {
  await withServer(async (base) => {
    const stats = (await (await fetch(`${base}/api/riven-stats`)).json()) as any[];
    assert.ok(stats.some((stat) => stat.id === 'crit-chance' && stat.label === 'Critical Chance'));
    const frameMods = (await (await fetch(`${base}/api/frame-mods`)).json()) as { name: string; strength: boolean }[];
    const names = frameMods.map((mod) => mod.name);
    assert.ok(names.includes('Intensify') && names.includes('Blind Rage'), 'the frame-mods field suggests strength mods');
    assert.ok(names.includes('Elemental Focus') && names.includes('Worthy Comradery'), 'and auras that buff the weapon');
    assert.equal(frameMods.find((mod) => mod.name === 'Elemental Focus')?.strength, false);
    assert.equal(frameMods.find((mod) => mod.name === 'Intensify')?.strength, true);
  });
});

void test('a body that is not JSON is the caller\'s mistake: 400, not 500', async () => {
  await withServer(async (base) => {
    for (const route of ['/api/calc', '/api/bruteforce', '/api/riven-picker']) {
      const response = await fetch(`${base}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"weapon": "Lex",' });
      assert.equal(response.status, 400, route);
      assert.equal(((await response.json()) as any).code, 'invalid_json');
    }
  });
});

void test('the server hides internals, caps bodies, refuses foreign origins and checks card/img names', async () => {
  await withServer(async (base) => {
    const post = (body: string, headers: Record<string, string> = {}) =>
      fetch(`${base}/api/calc`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
    // A JSON null body is treated as empty: a normal 4xx for the missing weapon, never a 500 with a stack.
    const empty = await post('null');
    assert.ok(empty.status < 500, `null body gave ${String(empty.status)}`);
    assert.equal((await post('{}', { origin: 'http://evil.example' })).status, 403);
    assert.ok((await post('{}', { origin: base })).status < 500);
    // A directory is not found, not an internal error that names a path.
    assert.equal((await fetch(`${base}/..`)).status < 500, true);
    assert.equal((await fetch(`${base}/card/..%2f..`)).status, 400);
    assert.equal((await fetch(`${base}/img/a/b.png`)).status, 400);
    assert.equal((await fetch(`${base}/img/..%2f..%2fpackage.png`)).status, 400);
    // Last: a refused oversize upload can leave a reset socket that a following request would reuse.
    // The server may answer 400 or cut the connection while the body is still arriving; both refuse it.
    const big = await post('x'.repeat(1_100_000), { connection: 'close' }).then((response) => response.status, () => 'reset');
    assert.ok(big === 400 || big === 'reset', `oversize body gave ${String(big)}`);
  });
});

void test('the GPU exact pass takes its shortlist past the 1 MB cap (20,000 combinations of mod names)', async () => {
  await withServer(async (base) => {
    const names = ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Hammer Shot', 'Heavy Caliber', 'Hellfire', 'Malignant Force'];
    const body = JSON.stringify({ weapon: 'zzzz', combinations: Array.from({ length: 20_000 }, () => names), gpu: {} });
    assert.ok(body.length > 2_000_000);
    const response = await fetch(`${base}/api/bruteforce/gpu-finish`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    // Read in full: refused only for the unknown weapon, not for its size.
    assert.equal(response.status, 404);
  });
});

void test('search budget, limits and pool are clamped', async () => {
  await withServer(async (base) => {
    const started = Date.now();
    const response = await fetch(`${base}/api/search`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ weapon: 'Lex', budget: 1e12, limit: 1e9 }) });
    assert.equal(response.status, 200);
    assert.ok(Date.now() - started < 60_000);
  });
});

void test('Calc and Search read the target the same way: flatDr reaches the search, and level defaults agree', async () => {
  await withServer(async (base) => {
    const search = async (extra: object) => {
      const response = await fetch(`${base}/api/search`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ weapon: 'Lex', form: 'normal', enemy: 'Bombard', budget: 300, simulate: false, mdpt: 1000, mdps: 100, ...extra }) });
      assert.equal(response.status, 200);
      return JSON.stringify(await response.json());
    };
    // The same mdpt/mdps with a flat damage reduction must change the answer (Search used to drop flatDr).
    assert.notEqual(await search({ flatDr: 0 }), await search({ flatDr: 50 }));
    // No level: both default to 150.
    const calc = await (await fetch(`${base}/api/calc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ weapon: 'Lex', form: 'normal', enemy: 'Bombard', mods: [] }) })).json() as any;
    const level150 = await (await fetch(`${base}/api/calc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ weapon: 'Lex', form: 'normal', enemy: 'Bombard', level: 150, mods: [] }) })).json() as any;
    assert.equal(calc.target.timeToKill, level150.target.timeToKill);
  });
});
