import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { bruteForce, bruteForceFromCombinations, gpuPlan, scoreCombinations } from '../src/engine/bruteforce.ts';
import { gpuModel } from '../src/engine/gpu-model.ts';
import { P, cpuSearch, proxyScore } from '../src/web/gpu-search.js';
import { defined, mod } from './builders.ts';
import { byCodeUnit } from '../src/sort.ts';

const snapshot = loadSnapshot();

// The GPU path scores everything with a reduced model and only the best `keep` exactly. On a
// candidate set small enough for the exact search, it must still land on the same winner.
const cases: [string, string, boolean][] = [
  ['Soma Prime', 'Bombard', false], ['Hek', 'Corpus Tech', false], ['Lex Prime', 'Heavy Gunner', false],
  ['Kronen Prime', 'Bombard', false], ['Soma Prime', 'Bombard', true], ['Kuva Bramma', 'Charger', true],
];
for (const [weapon, enemy, simulate] of cases) {
  void test(`GPU pre-filter + exact pass finds the exhaustive winner: ${weapon} vs ${enemy}${simulate ? ', simulated' : ''}`, async () => {
    const request = { weapon, enemy, level: 150, pool: 14, simulate, limit: 1, workers: 1 };
    const exact = await bruteForce(snapshot, request);
    // 150 of the 3,003 combinations (5%) go to the exact pass; with the simulation it re-ranks 200.
    const model = gpuModel(snapshot, request, simulate ? 400 : 150);
    const shortlist = cpuSearch(model).map(({ combo }) => combo.map((i: number) => model.candidates[i]));
    const filtered = await bruteForceFromCombinations(snapshot, request, shortlist, { combinations: model.combinations, elapsedMs: 0 });
    assert.deepEqual(new Set(model.candidates), new Set(exact.candidates));
    assert.deepEqual(
      filtered.builds[0].mods.map((mod) => mod.name).sort(),
      exact.builds[0].mods.map((mod) => mod.name).sort(),
    );
  });
}

void test('GPU pre-filter blends Athodai Overdrive by uptime, like the exact pass', async () => {
  const request = { weapon: 'Athodai', enemy: 'Bombard', level: 150, pool: 14, limit: 1, workers: 1, simulate: false, base: { stackMode: 'max' as const, hit: 'head' as const } };
  const model = gpuModel(snapshot, request, 150);
  assert.ok(model.params.some((value) => value === 8), 'Overdrive seconds reach the model');
  const exact = await bruteForce(snapshot, request);
  const shortlist = cpuSearch(model).map(({ combo }) => combo.map((i: number) => model.candidates[i]));
  const filtered = await bruteForceFromCombinations(snapshot, request, shortlist, { combinations: model.combinations, elapsedMs: 0 });
  assert.deepEqual(filtered.builds[0].mods.map((mod) => mod.name).sort(), exact.builds[0].mods.map((mod) => mod.name).sort());
  // Static mode uses the same formulas: within 3% (always-on Overdrive is ~7% fast here).
  const best = cpuSearch(model)[0];
  const exactTtk = defined(exact.builds[0].timeToKill);
  const ratio = 1 / proxyScore(model, best.combo) / exactTtk;
  assert.ok(ratio > 0.97 && ratio < 1.03, `proxy/exact kill time ${String(ratio)}`);
});

void test('GPU pre-filter scores kills per minute like the exact ranking, not 1 / kill time', () => {
  // Acceltra kills inside its first magazine, so 1 / kill time would skip the reloads (~40% high).
  const request = { weapon: 'Acceltra', enemy: 'Bombard', level: 150, pool: 14, limit: 1, workers: 1, simulate: true, kills: 1, objective: 'kpm' as const, base: { arcanes: ['Primary Compression'] } };
  const model = gpuModel(snapshot, request, 150);
  const best = cpuSearch(model)[0];
  const exact = scoreCombinations(snapshot, gpuPlan(snapshot, request), [best.combo.map((i: number) => model.candidates[i])], 1).top[0];
  const ratio = (60 * best.score) / exact.score;
  assert.ok(ratio > 0.99 && ratio < 1.01, `proxy/exact kills per minute ${String(ratio)}`);
});

void test('the reduced model refuses incompatible pairs and builds over the drain bound', () => {
  const model = gpuModel(snapshot, { weapon: 'Soma Prime', enemy: 'Bombard', capacity: 10 }, 10);
  const at = (name: string) => model.candidates.indexOf(name);
  assert.equal(proxyScore(model, [at('Serration'), at('Amalgam Serration')].sort((a, b) => a - b)), 0);
  // 10 capacity cannot hold eight max-rank mods even at half drain.
  assert.equal(proxyScore(model, model.candidates.slice(0, 8).map((_, i) => i)), 0);
});

void test('exact passes started together each get their own builds', async () => {
  // Two requests on the warm pool at once: before the queue, both listened for the first answer.
  const exactPass = (weapon: string) => {
    const request = { weapon, enemy: 'Bombard', level: 150, pool: 14, simulate: false, limit: 1, workers: 2 };
    const model = gpuModel(snapshot, request, 3000);
    const shortlist = cpuSearch(model).map(({ combo }) => combo.map((i: number) => model.candidates[i]));
    return () => bruteForceFromCombinations(snapshot, request, shortlist, { combinations: model.combinations, elapsedMs: 0 });
  };
  const soma = exactPass('Soma Prime');
  const hek = exactPass('Hek');
  const names = (result: Awaited<ReturnType<typeof soma>>) => result.builds[0].mods.map((mod) => mod.name).sort();
  const [together, alsoTogether] = await Promise.all([soma(), hek()]);
  assert.equal(together.workers, 2);
  assert.deepEqual(names(together), names(await soma()));
  assert.deepEqual(names(alsoTogether), names(await hek()));
});

void test('GPU pre-filter reloads shell by shell like the exact ranking (Strun with Primed Ammo Stock)', () => {
  // Pool 40: Update 45's new shotgun mods (Overkill, Caustic Ruinate, Sensate Shell) pushed Primed Ammo Stock out of the top 30.
  const request = { weapon: 'Strun', enemy: 'Bombard', level: 150, pool: 40, limit: 1, workers: 1, simulate: false, objective: 'kpm' as const };
  const model = gpuModel(snapshot, request, 150);
  const mods = ['Primed Ammo Stock', 'Primed Tactical Pump', 'Primed Point Blank', "Hell's Chamber", 'Blaze', 'Toxic Barrage', 'Incendiary Coat', 'Shell Shock'];
  const combo = mods.map((name) => model.candidates.indexOf(name)).sort((a, b) => a - b);
  assert.ok(!combo.includes(-1), 'all mods are candidates');
  const exact = scoreCombinations(snapshot, gpuPlan(snapshot, request), [combo.map((i) => model.candidates[i])], 1).top[0];
  const ratio = (60 * proxyScore(model, combo)) / exact.score;
  assert.ok(ratio > 0.99 && ratio < 1.01, `proxy/exact kills per minute ${String(ratio)}`);
});

void test('GPU pre-filter holds a Pax Charge recharge delay at 0.5 s like the exact ranking (#26)', () => {
  // Pool 40: Update 45's Kinbound and Caustic pistol mods pushed Galvanized Shot out of the top 30.
  const request = { weapon: 'Tombfinger / Gibber / Zip', enemy: 'Bombard', level: 150, pool: 40, limit: 1, workers: 1, simulate: false, objective: 'kpm' as const, fixed: ['Quickdraw'], base: { arcanes: ['Pax Charge'] } };
  const model = gpuModel(snapshot, request, 150);
  const combo = ['Galvanized Shot', 'Hornet Strike', 'Lethal Torrent', 'Barrel Diffusion'].map((name) => model.candidates.indexOf(name)).sort((a, b) => a - b);
  assert.ok(!combo.includes(-1), 'all mods are candidates');
  const exact = scoreCombinations(snapshot, gpuPlan(snapshot, request), [combo.map((i) => model.candidates[i])], 1).top[0];
  const ratio = (60 * proxyScore(model, combo)) / exact.score;
  assert.ok(ratio > 0.99 && ratio < 1.01, `proxy/exact kills per minute ${String(ratio)}`);
});

void test('GPU pre-filter refills a Pax Charge battery like the exact ranking: per round, not sped up by reload mods (#26)', () => {
  // Pool 40 since Update 45's new pistol mods crowd the top 30.
  const request = { weapon: 'Catchmoon / Gibber / Bashrack', enemy: 'Bombard', level: 150, pool: 40, limit: 1, workers: 1, simulate: false, objective: 'kpm' as const, base: { arcanes: ['Pax Charge'] } };
  const model = gpuModel(snapshot, request, 150);
  const mods = ['Hornet Strike', 'Lethal Torrent', 'Barrel Diffusion', 'Slip Magazine', 'Quickdraw', 'Hollow Point'];
  const combo = mods.map((name) => model.candidates.indexOf(name)).filter((i) => i >= 0).sort((a, b) => a - b);
  assert.ok(combo.length >= 4, `candidates: ${mods.filter((name) => model.candidates.includes(name)).join(', ')}`);
  const exact = scoreCombinations(snapshot, gpuPlan(snapshot, request), [combo.map((i) => model.candidates[i])], 1).top[0];
  const ratio = (60 * proxyScore(model, combo)) / exact.score;
  assert.ok(ratio > 0.99 && ratio < 1.01, `proxy/exact kills per minute ${String(ratio)}`);
});

// Mechanics the proxy mirrors from the exact ranking: its 20 best builds score within 1% of it (one kill
// at a time: a run of kills is the proxy's own approximation, tested below).
const mirrored: [string, Record<string, unknown>][] = [
  ['Cold freeze', { weapon: 'Glaxion Vandal', enemy: 'Heavy Gunner', requireStatus: ['cold'] }],
  ['Cold on Overguard', { weapon: 'Glaxion Vandal', enemy: 'Heavy Gunner', overguard: 50_000, requireStatus: ['cold'] }],
  ['Cold on a boss', { weapon: 'Glaxion Vandal', enemy: 'Phorid', requireStatus: ['cold'] }],
  ['Treasurer shields', { weapon: 'Hek', enemy: 'Treasurer' }],
  ['steps against the magazine cycle (#62)', { weapon: 'Acceltra', enemy: 'Kela De Thaym' }],
  ['beam ramp in a short fight', { weapon: 'Glaxion', enemy: 'Charger', requireStatus: ['cold'] }],
  ['Heat ramp steps (Soma Prime)', { weapon: 'Soma Prime', enemy: 'Bombard' }],
  ['Secondary Cryogenic', { weapon: 'Lex Prime', enemy: 'Heavy Gunner', base: { arcanes: ['Secondary Cryogenic'] } }],
  ['Secondary Encumber', { weapon: 'Lex Prime', enemy: 'Heavy Gunner', base: { arcanes: ['Secondary Encumber'] } }],
  ['Primary Debilitate', { weapon: 'Soma Prime', enemy: 'Bombard', base: { arcanes: ['Primary Debilitate'] } }],
  ['Archon Continuity (exalted)', { weapon: 'Dex Pixia', enemy: 'Heavy Gunner', base: { frameMods: ['Archon Continuity'] }, requireStatus: ['toxin'] }],
  ['Artemis Bow with an arcane (#451)', { weapon: 'Artemis Bow', enemy: 'Bombard', base: { arcanes: ['Primary Merciless'], stackMode: 'max' } }],
  ['ability combo (Whipclaw at 12x)', { weapon: 'Whipclaw', enemy: 'Bombard' }],
  ['ability combo from a fixed Initial Combo mod', { weapon: 'Whipclaw', enemy: 'Bombard', fixed: ['Corrupt Charge'], base: { comboHits: 0 } }],
  ['Archon Vitality (exalted)', { weapon: 'Dex Pixia', enemy: 'Bombard', base: { frameMods: ['Archon Vitality'] }, requireStatus: ['heat'] }],
  // Impact-proc mods (#120): doubled below 2.5 fire rate, overlap with Hunter Munitions, Magnetic on shields.
  ['Internal Bleeding, Fulmin semi-auto', { weapon: 'Fulmin', enemy: 'Heavy Gunner', fixed: ['Internal Bleeding'], requireStatus: ['impact'] }],
  ['Internal Bleeding + Hunter Munitions', { weapon: 'Soma Prime', enemy: 'Heavy Gunner', fixed: ['Internal Bleeding', 'Hunter Munitions'] }],
  // One roll per hit: Daikyu's guaranteed Impact proc plus the ones its status chance adds.
  ['Internal Bleeding, guaranteed Impact proc', { weapon: 'Daikyu', enemy: 'Heavy Gunner', fixed: ['Internal Bleeding'] }],
  ['Internal Bleeding, a guaranteed Impact proc on the hit and on its explosion', { weapon: 'Kuva Chakkhurr', enemy: 'Heavy Gunner', fixed: ['Internal Bleeding'] }],
  ['Magnetic Welt on shields', { weapon: 'Hek', enemy: 'Corpus Tech', fixed: ['Magnetic Welt'] }],
  // A riven's negative stat at its worst (wiki: Riven Mods), down to the floors of build.ts.
  ['riven with -Critical Chance', { weapon: 'Soma Prime', enemy: 'Heavy Gunner', base: { riven: { stats: ['multishot', 'toxin'], malus: 'crit-chance', roll: 1.1 } } }],
  ['riven with -Multishot on a shotgun', { weapon: 'Hek', enemy: 'Heavy Gunner', base: { riven: { stats: ['crit-chance', 'toxin'], malus: 'multishot', roll: 1.1 } } }],
  ['riven with -Damage on a pistol', { weapon: 'Lex Prime', enemy: 'Heavy Gunner', base: { riven: { stats: ['multishot', 'crit-chance'], malus: 'damage', roll: 1.1 } } }],
  ['riven with -Critical Damage', { weapon: 'Soma Prime', enemy: 'Heavy Gunner', base: { riven: { stats: ['multishot', 'toxin'], malus: 'crit-damage', roll: 1.1 } } }],
  // -Impact below -100% would leave Impact negative; build.ts floors each physical type at 0.
  ['riven with -Impact below -100%', { weapon: 'Soma Prime', enemy: 'Heavy Gunner', base: { riven: { stats: ['damage', 'multishot', 'crit-chance'], malus: 'impact', roll: 1.1 } } }],
  ['riven with -Multishot on a held beam', { weapon: 'Glaxion Vandal', enemy: 'Heavy Gunner', base: { riven: { stats: ['crit-chance', 'toxin'], malus: 'multishot', roll: 1.1 } } }],
  // Acuity mods keep multishot at the weapon's own (#326): the riven's multishot, up or down, counts for nothing.
  ['Primary Acuity ignores multishot', { weapon: 'Soma Prime', enemy: 'Heavy Gunner', fixed: ['Primary Acuity', 'Split Chamber'], base: { hit: 'head', riven: { stats: ['multishot', 'crit-chance'], roll: 1.1 } } }],
  ['Pistol Acuity ignores a multishot penalty', { weapon: 'Bronco Prime', enemy: 'Heavy Gunner', fixed: ['Pistol Acuity'], base: { hit: 'head', riven: { stats: ['damage', 'crit-chance'], malus: 'multishot', roll: 1.1 } } }],
  // Update 45 Tau on real data (#181): Sensate's Tau and Rupture's Impact share combine into Bind.
  ['Sensate Rounds + Rupture (Bind)', { weapon: 'Soma Prime', enemy: 'Heavy Gunner', fixed: ['Sensate Rounds', 'Rupture'] }],
  // Radial damage gets no headshot bonus (#22): a launcher's head shot is a headshot on the direct share only.
  ['launcher head shot, direct share only (Kuva Bramma)', { weapon: 'Kuva Bramma', enemy: 'Heavy Gunner', base: { hit: 'head' } }],
  ['launcher head shot, direct share only (Ogris)', { weapon: 'Ogris', enemy: 'Bombard', base: { hit: 'head' } }],
  // An alt-fire with its own explosion (#188): one profile, the explosion's share a body hit.
  ['alt-fire with its AoE (Stahlta)', { weapon: 'Stahlta', enemy: 'Heavy Gunner', base: { mode: 'Alt-Fire', hit: 'head' } }],
  ['air burst with its explosion (Corinth Prime)', { weapon: 'Corinth Prime', enemy: 'Bombard', base: { mode: 'Air Burst Projectile' } }],
  ['grenade with its AoE (Tenet Tetra)', { weapon: 'Tenet Tetra', enemy: 'Heavy Gunner', base: { mode: 'Grenade Impact' } }],
  // Charge time and bursts per attack (#196): the rate fire rate mods scale.
  ['charged alt-fire (Tenora Charged Attack)', { weapon: 'Tenora', enemy: 'Heavy Gunner', base: { mode: 'Charged Attack' } }],
  ['magazine burst (Cyanex Burst Mode)', { weapon: 'Cyanex', enemy: 'Heavy Gunner', base: { mode: 'Burst Mode' } }],
  ['charged arsenal shot (Opticor)', { weapon: 'Opticor', enemy: 'Bombard' }],
  // Update 45 arcanes (#186): Scourge's random procs below 5x combo, the rest on existing channels.
  ['Melee Scourge', { weapon: 'Nikana Prime', enemy: 'Heavy Gunner', base: { arcanes: ['Melee Scourge'], comboHits: 1 } }],
  ['Arcane Thermodynamic', { weapon: 'Soma Prime', enemy: 'Heavy Gunner', base: { stackMode: 'max', warframeArcanes: ['Arcane Thermodynamic'] } }],
  // Its Cold pairs before its Heat (source order): Infected Clip's Toxin makes Viral, Heat stays alone.
  ['Arcane Thermodynamic after Infected Clip', { weapon: 'Soma Prime', enemy: 'Heavy Gunner', simulate: false, fixed: ['Infected Clip'], base: { stackMode: 'max', warframeArcanes: ['Arcane Thermodynamic'] } }],
  ['Primary Darkshot', { weapon: 'Soma Prime', enemy: 'Heavy Gunner', overguard: 50_000, base: { arcanes: ['Primary Darkshot'], conditions: { invisibleOverguard: true } } }],
  ['Shotgun Chipflip', { weapon: 'Hek', enemy: 'Heavy Gunner', base: { hit: 'head', arcanes: ['Shotgun Chipflip'], conditions: { weakPointSplit: true } } }],
  ['Secondary Dauntless', { weapon: 'Lex Prime', enemy: 'Heavy Gunner', base: { arcanes: ['Secondary Dauntless'], conditions: { playerOverguard: true } } }],
  ['Madurai Phoenix Talons', { weapon: 'Hek', enemy: 'Corpus Tech', base: { buffs: ['phoenix-talons'] } }],
  ['Focus Void Strike + Void Fuel', { weapon: 'Hek', enemy: 'Corpus Tech', base: { buffs: ['void-strike', 'void-fuel'] } }],
  // Fornax Ante (#192): per-type multipliers on the final damage, a faction bonus on archguns, Overguard.
  ['Fornax Rain Soaked (Cold/Radiation x1.25)', { weapon: 'Glaxion Vandal', enemy: 'Heavy Gunner', requireStatus: ['cold'], base: { buffs: ['fornax-rain-soaked'] } }],
  ['Fornax Street Thug (physical x1.25)', { weapon: 'Hek', enemy: 'Bombard', base: { buffs: ['fornax-street-thug'] } }],
  ['Fornax Heavy Metal (archgun vs Sentient)', { weapon: 'Imperator Vandal', enemy: 'Battalyst', base: { buffs: ['fornax-heavy-metal'] } }],
  ['Covenant on weak point hits (+80% flat crit)', { weapon: 'Soma Prime', enemy: 'Bombard', base: { hit: 'head', buffs: ['covenant'], conditions: { covenantDamage: 1000 } } }],
  ['Fornax Over-Under on Overguard', { weapon: 'Hek', enemy: 'Heavy Gunner', overguard: 50_000, base: { buffs: ['fornax-over-under'] } }],
  ['Infinite Ammo on hit (Chamber Cascade)', { weapon: 'Magnus Prime', enemy: 'Heavy Gunner', base: { stackMode: 'max' } }],
  ['Infinite Ammo on kill (Arcane Pistoleer)', { weapon: 'Lex Prime', enemy: 'Heavy Gunner', base: { hit: 'head', stackMode: 'max', warframeArcanes: ['Arcane Pistoleer'] } }],
];
for (const [name, extra] of mirrored) {
  void test(`GPU pre-filter scores like the exact ranking: ${name}`, () => {
    const request = { level: 150, pool: 16, limit: 1, workers: 1, simulate: true, kills: 1, ...extra } as Parameters<typeof gpuModel>[1];
    const model = gpuModel(snapshot, request, 20);
    const top = cpuSearch(model, 20);
    const names = top.map(({ combo }) => combo.map((i: number) => model.candidates[i]));
    const fixed = new Set((request.fixed ?? []).map(String));
    const exact = new Map(scoreCombinations(snapshot, gpuPlan(snapshot, request), names, 20).top
      .map((build) => [build.mods.map((mod) => mod.name).filter((name) => !fixed.has(name)).sort().join(), build.score]));
    top.forEach(({ score }, i) => {
      const ratio = score / defined(exact.get([...names[i]].sort().join()));
      assert.ok(ratio > 0.99 && ratio < 1.01, `proxy/exact ${String(ratio)}: ${names[i].join(', ')}`);
    });
  });
}

void test('GPU pre-filter scores like the exact ranking: an alt-fire that spends 20 rounds a shot (#188)', () => {
  // The snapshot gets AmmoCost on its next rebuild; until then the Stahlta's is set here.
  const stahlta = defined(snapshot.weapons.Stahlta);
  const withCost = { ...snapshot, weapons: { ...snapshot.weapons, Stahlta: { ...stahlta, modes: stahlta.modes.map((mode) => (mode.name === 'Alt-Fire' ? { ...mode, ammoCost: 20 } : mode)) } } };
  const request = { weapon: 'Stahlta', enemy: 'Heavy Gunner', level: 150, pool: 16, limit: 1, workers: 1, simulate: true, kills: 1, base: { mode: 'Alt-Fire' } };
  const model = gpuModel(withCost, request, 20);
  const top = cpuSearch(model, 20);
  const names = top.map(({ combo }) => combo.map((i: number) => model.candidates[i]));
  const exact = new Map(scoreCombinations(withCost, gpuPlan(withCost, request), names, 20).top.map((build) => [build.mods.map((mod) => mod.name).sort(byCodeUnit).join(), build.score]));
  top.forEach(({ score }, i) => {
    const ratio = score / defined(exact.get([...names[i]].sort(byCodeUnit).join()));
    assert.ok(ratio > 0.99 && ratio < 1.01, `proxy/exact ${String(ratio)}: ${names[i].join(', ')}`);
  });
});

void test('GPU pre-filter scores nothing where the exact ranking deals no damage: -Damage riven without a damage mod', () => {
  // A pistol riven's worst negative Damage is -217.4% (wiki: Riven Mods): below -100% the hit deals nothing.
  const request = { weapon: 'Lex Prime', enemy: 'Heavy Gunner', level: 150, pool: 40, limit: 1, workers: 1, simulate: false,
    base: { riven: { stats: ['multishot', 'crit-chance'], malus: 'damage', roll: 1.1 } } };
  const model = gpuModel(snapshot, request, 5);
  const mods = ['Barrel Diffusion', 'Lethal Torrent'];
  const combo = mods.map((name) => model.candidates.indexOf(name)).sort((a, b) => a - b);
  assert.ok(!combo.includes(-1), 'both mods are candidates');
  assert.equal(scoreCombinations(snapshot, gpuPlan(snapshot, request), [mods], 1).top[0]?.score ?? 0, 0);
  assert.equal(proxyScore(model, combo), 0);
  // With Hornet Strike (+220%) the bonus is positive again and both score.
  const withDamage = [...combo, model.candidates.indexOf('Hornet Strike')].sort((a, b) => a - b);
  assert.ok(proxyScore(model, withDamage) > 0);
});

void test('the GPU model carries the fixed build\'s timed ammo buffs', () => {
  const pistoleer = gpuModel(snapshot, { weapon: 'Lex Prime', enemy: 'Heavy Gunner', base: { hit: 'head', stackMode: 'max', warframeArcanes: ['Arcane Pistoleer'] } }, 10);
  assert.equal(pistoleer.params[P.killBuffs], 1);
});

void test('GPU pre-filter matches the exact static score: quantization and spool-up', () => {
  // Lex Prime's small Slash share moves with quantization (its ticks carry the kill through
  // armour); Soma Prime spools up after every reload.
  for (const [weapon, mods] of [['Lex Prime', ['Hornet Strike', 'Barrel Diffusion']], ['Soma Prime', ['Serration', 'Split Chamber']]] as const) {
    const request = { weapon, enemy: 'Bombard', level: 150, pool: 40, limit: 1, workers: 1, simulate: false, form: 'normal' as const };
    const model = gpuModel(snapshot, request, 5);
    const combo = mods.map((name) => model.candidates.indexOf(name)).sort((a, b) => a - b);
    const exact = scoreCombinations(snapshot, gpuPlan(snapshot, request), [[...mods]], 1).top[0];
    const ratio = proxyScore(model, combo) / exact.score;
    assert.ok(Math.abs(ratio - 1) < 1e-3, `${weapon}: proxy/exact ${String(ratio)}`);
  }
});

void test('GPU pre-filter matches the exact static score on a heavy attack: wind-up and Killing Blow', () => {
  const request = { weapon: 'Ack & Brunt', enemy: 'Bombard', level: 150, pool: 40, limit: 1, workers: 1, simulate: false, base: { heavyAttack: true, comboHits: 100 } };
  const model = gpuModel(snapshot, request, 5);
  assert.ok(model.params[P.windUp] > 0);
  for (const mods of [['Killing Blow', 'Primed Pressure Point'], ['Primed Pressure Point', 'Organ Shatter']]) {
    const combo = mods.map((name) => model.candidates.indexOf(name)).sort((a, b) => a - b);
    assert.ok(combo.every((i) => i >= 0), `${mods.join(', ')} not in ${model.candidates.join(', ')}`);
    const exact = scoreCombinations(snapshot, gpuPlan(snapshot, request), [[...mods]], 1).top[0];
    const ratio = proxyScore(model, combo) / exact.score;
    assert.ok(Math.abs(ratio - 1) < 1e-3, `${mods.join(', ')}: proxy/exact ${String(ratio)}`);
  }
});

// A run of kills (#74): the proxy fires N times the first kill's pulls through the magazine cycle.
// Against the exact 10-kill ranking that orders the shortlist far better than one kill at a time.
void test('GPU pre-filter orders builds by the run of kills like the exact ranking (Soma Prime vs Bombard)', () => {
  const request = { weapon: 'Soma Prime', enemy: 'Bombard', level: 150, pool: 16, limit: 1, workers: 1, simulate: true, kills: 10 };
  const rank = (values: number[]): number[] => {
    const order = values.map((value, i) => [value, i]).sort((a, b) => a[0] - b[0]);
    const ranks = new Array<number>(values.length);
    order.forEach(([, i], place) => { ranks[i] = place; });
    return ranks;
  };
  const spearman = (a: number[], b: number[]): number => {
    const x = rank(a);
    const y = rank(b);
    const mid = (a.length - 1) / 2;
    let sum = 0, vx = 0, vy = 0;
    x.forEach((value, i) => { sum += (value - mid) * (y[i] - mid); vx += (value - mid) ** 2; vy += (y[i] - mid) ** 2; });
    return sum / Math.sqrt(vx * vy);
  };
  const agreement = (proxyKills: number): number => {
    const model = gpuModel(snapshot, { ...request, kills: proxyKills }, 150);
    const plan = gpuPlan(snapshot, request);
    const top = cpuSearch(model, 150).filter(({ combo }: { combo: number[] }) => combo.every((i) => plan.candidates.includes(model.candidates[i])));
    const names = top.map(({ combo }: { combo: number[] }) => combo.map((i) => model.candidates[i]));
    const exact = new Map(scoreCombinations(snapshot, plan, names, 150).top.map((build) => [build.mods.map((mod) => mod.name).sort().join(), build.score]));
    const pairs = top.map(({ score }: { score: number }, i: number): [number, number] => [score, defined(exact.get([...names[i]].sort().join()))]).filter((pair) => pair[1] !== undefined);
    return spearman(pairs.map((pair) => pair[0]), pairs.map((pair) => pair[1]));
  };
  const run = agreement(10);
  const single = agreement(1);
  assert.ok(run > 0.93, `run of kills: Spearman ${String(run)}`);
  assert.ok(run > single + 0.05, `run ${String(run)} vs single kill ${String(single)}`);
});

// #143: the exact pass must find the best slot order of a combination it is handed. A player puts
// Contagious Spread, Primed Chilling Grasp and Primed Charged Shell in this order (Toxin + Cold =
// Viral, Electricity on its own), and /api/calc scores that build at 0.397 s. Handed the same 8 mods,
// the exact pass returned another pairing (Cold + Electricity = Magnetic, Toxin) at 0.671 s: the
// fast estimate picked the order, and the final pass only simulated that one.
const CEDO_PLAYER_MODS = [
  'Critical Deceleration', 'Contagious Spread', 'Galvanized Hell', 'Primed Chilling Grasp',
  'Primed Charged Shell', 'Galvanized Savvy', 'Magnetic Strafe', 'Primed Ravage',
];
const CEDO_REQUEST = {
  weapon: 'Cedo Prime', enemy: 'Corpus Tech', level: 200, steelPath: true, capacity: 60, limit: 1, workers: 1,
  base: { stackMode: 'max' as const, conditions: { aiming: 1 }, arcanes: ['Primary Blight'] },
};
/** The player's slot order through /api/calc on the issue's setup, rounded up. */
const CEDO_PLAYER_TTK = 0.3974;

void test('the exact pass finds a slot order of Cedo Prime\'s player mods as fast as the player\'s own', async () => {
  const result = await bruteForceFromCombinations(snapshot, CEDO_REQUEST, [CEDO_PLAYER_MODS], { combinations: 1, elapsedMs: 0 });
  const best = defined(result.builds[0].timeToKill, 'time to kill');
  assert.ok(best <= CEDO_PLAYER_TTK, `${String(best)} s is slower than the player's ${String(CEDO_PLAYER_TTK)} s`);
});

// #143, the pre-filter half: the ranking counted Primary Blight at its 40 stacks (stackMode max),
// while the simulation that picks the winner builds them up from 0 (under 1 by the kill). Builds that
// keep Toxin apart ranked ~3x too fast (0.25 s against 0.69 s simulated) and crowded the player's
// Viral build out of the shortlist. Both rankings now price the stacks reached halfway through the kill.
const CEDO_OLD_WINNER = [
  'Primed Chilling Grasp', 'Primed Charged Shell', 'Contagious Spread', 'Shotgun Barrage',
  'Accelerated Blast', 'Critical Deceleration', 'Galvanized Hell', 'Galvanized Savvy',
];

void test('build-up arcanes: the ranking and the GPU pre-filter price Primary Blight at the stacks the fight reaches', async () => {
  const plan = gpuPlan(snapshot, CEDO_REQUEST);
  const model = gpuModel(snapshot, CEDO_REQUEST, 1);
  const seconds = await Promise.all([CEDO_PLAYER_MODS, CEDO_OLD_WINNER].map(async (names) => {
    const estimate = 1 / defined(scoreCombinations(snapshot, plan, [names], 1).top[0]).score;
    const proxy = 1 / proxyScore(model, names.map((name) => model.candidates.indexOf(name)).sort((a, b) => a - b));
    const simulated = defined((await bruteForceFromCombinations(snapshot, CEDO_REQUEST, [names], { combinations: 1, elapsedMs: 0 })).builds[0].timeToKill);
    assert.ok(Math.abs(estimate / simulated - 1) < 0.02, `estimate ${String(estimate)} s, simulated ${String(simulated)} s`);
    assert.ok(Math.abs(proxy / estimate - 1) < 0.01, `proxy ${String(proxy)} s, estimate ${String(estimate)} s`);
    return estimate;
  }));
  assert.ok(seconds[0] < seconds[1], `player ${String(seconds[0])} s ranks behind the old winner ${String(seconds[1])} s`);
});

// #357: a run of kills earns Galvanized stacks. The proxy prices the run as one fight, at each source's
// mean stacks over it (Galvanized Chamber from 0 over 10 kills: 3.5); it priced them at the On-kill
// field's 0 (12.6 s against 7.1 s estimated on this setup).
void test('on-kill stacks a run earns: the GPU proxy prices a Galvanized build close to the estimate', () => {
  const request = { weapon: 'Soma Prime', enemy: 'Heavy Gunner', level: 100, pool: 40, capacity: 120, limit: 1, workers: 1, simulate: true, kills: 10 };
  const names = ['Galvanized Chamber', 'Galvanized Aptitude', 'Serration', 'Hunter Munitions', 'Vital Sense', 'Hammer Shot', 'Rifle Elementalist', 'Critical Delay'];
  const model = gpuModel(snapshot, request, 1);
  const estimate = 1 / defined(scoreCombinations(snapshot, gpuPlan(snapshot, request), [names], 1).top[0]).score;
  const proxy = 1 / proxyScore(model, names.map((name) => model.candidates.indexOf(name)).sort((a, b) => a - b));
  assert.ok(Math.abs(proxy / estimate - 1) < 0.03, `proxy ${String(proxy)} s, estimate ${String(estimate)} s`);
});

// #127: the GPU proxy gave Spring-Loaded Chamber its long-fight share from the first shot (0.70 s
// against 1.01 s estimated and simulated on this setup); it now moves the buff to the fight's share.
void test('reload buffs: with reloadTiming the GPU proxy prices Spring-Loaded Chamber at the share the fight reaches', () => {
  const request = { weapon: 'Braton Prime', enemy: 'Heavy Gunner', level: 30, limit: 1, workers: 1, simulate: true, base: { stackMode: 'max' as const, conditions: { aiming: 1 } } };
  const names = ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Hellfire', 'Infected Clip', 'Stormbringer', 'Spring-Loaded Chamber'];
  const model = gpuModel(snapshot, request, 1, { reloadTiming: true });
  const estimate = 1 / defined(scoreCombinations(snapshot, gpuPlan(snapshot, request), [names], 1).top[0]).score;
  const proxy = 1 / proxyScore(model, names.map((name) => model.candidates.indexOf(name)).sort((a, b) => a - b));
  assert.ok(Math.abs(proxy / estimate - 1) < 0.01, `proxy ${String(proxy)} s, estimate ${String(estimate)} s`);
});

// Off by default (up to 3x the GPU time): the model has no reload slots and scores as before #127.
void test('reload buffs: without reloadTiming the GPU model has no reload slots', () => {
  const request = { weapon: 'Braton Prime', enemy: 'Heavy Gunner', level: 30, limit: 1, workers: 1, simulate: true, base: { stackMode: 'max' as const, conditions: { aiming: 1 } } };
  assert.equal(gpuModel(snapshot, request, 1).params[P.reload], 0);
  assert.equal(gpuModel(snapshot, request, 1, { reloadTiming: true }).params[P.reload], 1);
});

// #181: a Sensate mod's Tau pairs with a physical mod into Bind / Marrow / Rend (build.ts pairTau).
// The Sensate mods are not in the snapshot yet, so synthetic ones join a copy of it. The proxy may
// only offer the pairings the exact pass can reach: a dual-physical mod leads with its first type
// (Rending Strike: Slash), and a riven after the mods never leads while a mod adds physical damage.
const withSensate = {
  ...snapshot,
  mods: {
    ...snapshot.mods,
    'Sensate Rounds': mod('Sensate Rounds', 5, ['+90% Tau'], { category: 'Rifle' }),
    'Sensate Strike': mod('Sensate Strike', 5, ['+90% Tau'], { category: 'Melee', classes: ['Melee'] }),
  },
};
const rivenImpact = { stats: ['impact', 'multishot'], values: { impact: 120, multishot: 50 } };
// A -200% Impact riven leaves no Impact to move: Tau still turns into Bind, with nothing added.
const rivenNoImpact = { stats: ['damage', 'multishot'], malus: 'impact', values: { damage: 50, multishot: 10, impact: -200 } };
// The last flag: the riven in a later slot leads only when no physical mod sits before it, an order
// the model does not have, so the proxy offers both leads and may score above the exact pass, never below.
const tauCases: [string, Partial<Parameters<typeof gpuModel>[1]>, string[][], boolean?][] = [
  ['Soma Prime, a -200% Impact riven under Rupture', { fixed: ['Sensate Rounds'], base: { riven: rivenNoImpact } }, [['Rupture', 'Serration'], ['Rupture', 'Split Chamber']]],
  ['Soma Prime, riven Impact in slot 1', { fixed: ['Sensate Rounds'], base: { riven: rivenImpact, rivenSlot: 1 } }, [['Sawtooth Clip', 'Serration'], ['Piercing Hit', 'Serration'], ['Piercing Hit', 'Rupture']], true],
  ['Soma Prime, riven Impact in slot 2', { fixed: ['Sensate Rounds'], base: { riven: rivenImpact, rivenSlot: 2 } }, [['Sawtooth Clip', 'Serration'], ['Piercing Hit', 'Rupture']], true],
  // One physical mod; two (the pairing the score likes best); none (Tau stays Tau).
  ['Soma Prime', { fixed: ['Sensate Rounds'] }, [['Serration', 'Piercing Hit'], ['Sawtooth Clip', 'Rupture', 'Split Chamber'], ['Serration', 'Hellfire']]],
  ['Skana Prime, Rending Strike', { weapon: 'Skana Prime', fixed: ['Sensate Strike'] }, [['Rending Strike', 'Jagged Edge'], ['Rending Strike', 'Primed Pressure Point'], ['Rending Strike', 'Primed Heavy Trauma']]],
  ['Soma Prime, riven Impact after the mods', { fixed: ['Sensate Rounds'], base: { riven: rivenImpact } }, [['Sawtooth Clip', 'Serration'], ['Piercing Hit', 'Serration'], ['Serration', 'Split Chamber']]],
  ['Soma Prime, riven Impact in the first slot', { fixed: ['Sensate Rounds'], base: { riven: rivenImpact, rivenSlot: 0 } }, [['Sawtooth Clip', 'Serration'], ['Piercing Hit', 'Rupture']]],
];
for (const [name, extra, builds, atLeast] of tauCases) {
  void test(`GPU pre-filter matches the exact score with a Tau mod: ${name}`, () => {
    for (const simulate of [false, true]) {
      const request = { weapon: 'Soma Prime', enemy: 'Bombard', level: 150, pool: 60, limit: 1, workers: 1, simulate, kills: 1, ...extra };
      const model = gpuModel(withSensate, request, 5);
      for (const mods of builds) {
        const combo = mods.map((entry) => model.candidates.indexOf(entry)).sort((a, b) => a - b);
        assert.ok(combo.every((i) => i >= 0), `${mods.join(', ')} not in ${model.candidates.join(', ')}`);
        const exact = defined(scoreCombinations(withSensate, gpuPlan(withSensate, request), [mods], 1).top[0]).score;
        const ratio = proxyScore(model, combo) / exact;
        const tolerance = simulate ? 0.01 : 1e-3;
        const fits = atLeast ? ratio > 1 - tolerance : Math.abs(ratio - 1) < tolerance;
        assert.ok(fits, `${mods.join(', ')}${simulate ? ', simulated' : ''}: proxy/exact ${String(ratio)}`);
      }
    }
  });
}

