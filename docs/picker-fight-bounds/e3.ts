// Attack on claim 3: every fight of a run against the fight from a full magazine.
const root = process.argv[2];
const { loadSnapshot } = await import(`${root}/src/data.ts`);
const { scaleTarget } = await import(`${root}/src/engine/bruteforce.ts`);
const { resolveBuild } = await import(`${root}/src/engine/build.ts`);
const { hitEnemy, magazineCycle, statusProcs } = await import(`${root}/src/engine/damage.ts`);
const { pricedOnce } = await import(`${root}/src/engine/pruning.ts`);
const snapshot = loadSnapshot();
const sets: [string, string[][]][] = JSON.parse(process.argv[3]);
const targets: [string, number[]][] = JSON.parse(process.argv[4]);
const PH = Number(process.argv[5] ?? 24);
function gridOf(heat: boolean, duration: number, upTo: number): number[] {
  const breaks = [...(heat ? [0.5 * duration, duration, 1.5 * duration, 2 * duration] : []), 1, 1.5, 1.75].sort((x, y) => x - y);
  const out = [0]; let t = 0, step = 0.05;
  for (let i = 0; i < 48 && t < upTo; i++) { const length = Math.min(step, Math.max(0.05, t), Math.max(0.5, t / 8)); t = Math.min(t + length, breaks.find((x) => x > t + 1e-9) ?? Infinity); step *= 1.6; out.push(t); }
  return out;
}
const stat: any = {}; const worst: any = {};
const bump = (k: string, rel: number, what: any) => { stat[k] = (stat[k] ?? 0) + 1; if (!worst[k] || rel > worst[k].rel) worst[k] = { rel, ...what }; };
let fights = 0, cases = 0; const start = Date.now();
outer: for (const [weapon, modSets] of sets) for (const names of modSets) {
  const input = { weapon, mods: names.map((name) => ({ name })) };
  let build: any; try { build = resolveBuild(snapshot, input); } catch (e) { console.log('skip', weapon, names.join('+'), String(e).slice(0, 80)); continue; }
  if (!pricedOnce(snapshot, input, build)) continue;
  const cycle = magazineCycle(build); if (!Number.isFinite(cycle)) continue;
  const idle = Math.max(0, build.spoolSeconds) + Math.max(0, build.reloadTime); const fire = cycle - idle;
  const cold = statusProcs(build).some((p: any) => p.type === 'cold' && p.procs > 0) || names.some((n) => /Cryo|Frigid|Frost|Cold|Chill/.test(n));
  const duration = 1 + Math.max(-0.9, build.statusDurationBonus);
  for (const [enemy, levels] of targets) for (const level of levels) {
    if (Date.now() - start > 50_000) break outer;
    const scaled = scaleTarget(snapshot, {}, snapshot.enemies[enemy], level);
    const one = (phase: number) => hitEnemy(snapshot, { ...build, startPhase: phase }, scaled, { steadyStatus: true, kills: 1, input }).timeToKill;
    const T0 = one(0); if (T0 === null || !(T0 > 0)) continue;
    const full = hitEnemy(snapshot, build, scaled, { steadyStatus: true, at: Infinity, input });
    const heat = full.dot.some((e: any) => e.type === 'heat' && e.procsPerSecond > 0);
    const grid = gridOf(heat, duration, T0);
    const end = grid.find((g) => g >= T0 * (1 - 1e-9)) ?? Infinity;
    const inside = end <= fire * (1 + 1e-12);
    const floor = inside ? T0 : Math.max(0, ...grid.filter((g) => g <= Math.min(fire, T0)));
    cases++;
    const tag = (cold ? 'cold' : 'nocold') + (idle < 0.5 ? ',short' : ',long');
    for (let k = 1; k <= PH; k++) {
      const phase = k <= PH - 4 ? (cycle * k) / (PH - 3) * 0.999 : [fire - 1e-3, fire, fire + idle / 2, cycle - 1e-3][k - PH + 3];
      const T = one(phase); fights++; if (T === null) continue;
      const what = { weapon, mods: names.join('+'), enemy, level, phase, T, T0, floor, fire, idle };
      if (T < floor * (1 - 1e-6) - 1e-9) bump(`BELOW FLOOR ${tag}`, 1 - T / floor, what);
      if (T < T0 * (1 - 1e-6)) bump(`faster than fresh ${tag} ${inside ? 'inside first magazine' : 'past first magazine'}`, 1 - T / T0, what);
    }
    bump(`cases ${tag} ${inside ? 'inside' : 'past'}`, 0, {});
  }
}
console.log(JSON.stringify({ cases, fights, stat }));
for (const k of Object.keys(worst)) if (!k.startsWith('cases')) console.log(k, JSON.stringify(worst[k]));
