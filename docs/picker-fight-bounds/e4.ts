// Claim 3 with on-kill stacks: every fight of a run of 10 against the full-magazine fight at capped stacks.
const root = process.argv[2];
const { loadSnapshot } = await import(`${root}/src/data.ts`);
const { scaleTarget } = await import(`${root}/src/engine/bruteforce.ts`);
const { resolveBuild } = await import(`${root}/src/engine/build.ts`);
const { hitEnemy, magazineCycle, statusProcs } = await import(`${root}/src/engine/damage.ts`);
const { pricedOnce } = await import(`${root}/src/engine/pruning.ts`);
const { runKillSources } = await import(`${root}/src/engine/arcanes.ts`);
const snapshot = loadSnapshot();
const sets: [string, string[][]][] = JSON.parse(process.argv[3]);
const targets: [string, number[]][] = JSON.parse(process.argv[4]);
function gridOf(heat: boolean, duration: number, upTo: number): number[] {
  const breaks = [...(heat ? [0.5 * duration, duration, 1.5 * duration, 2 * duration] : []), 1, 1.5, 1.75].sort((x, y) => x - y);
  const out = [0]; let t = 0, step = 0.05;
  for (let i = 0; i < 48 && t < upTo; i++) { const length = Math.min(step, Math.max(0.05, t), Math.max(0.5, t / 8)); t = Math.min(t + length, breaks.find((x) => x > t + 1e-9) ?? Infinity); step *= 1.6; out.push(t); }
  return out;
}
const stat: any = {}; const worst: any = {};
const bump = (k: string, rel: number, what: any) => { stat[k] = (stat[k] ?? 0) + 1; if (!worst[k] || rel > worst[k].rel) worst[k] = { rel, ...what }; };
const start = Date.now();
outer: for (const [weapon, modSets] of sets) for (const names of modSets) {
  const input: any = { weapon, mods: names.map((name) => ({ name })) };
  let build: any; try { build = resolveBuild(snapshot, input); } catch (e) { console.log('skip', weapon, names.join('+'), String(e).slice(0, 80)); continue; }
  if (!pricedOnce(snapshot, input, build)) { bump('not priced once', 0, {}); continue; }
  const run = runKillSources(snapshot, input, build);
  if (!run.length) { bump('no on-kill source', 0, {}); continue; }
  const capInput = { ...input, sourceStacks: Object.fromEntries(run.map((s: any) => [s.name, Math.max(s.stacks, s.cap ?? s.stacks)])) };
  const cap = resolveBuild(snapshot, capInput);
  const cycle = magazineCycle(cap); const finite = Number.isFinite(cycle);
  const idle = Math.max(0, cap.spoolSeconds) + Math.max(0, cap.reloadTime); const fire = finite ? cycle - idle : Infinity;
  const cold = statusProcs(cap).some((p: any) => p.type === 'cold' && p.procs > 0);
  const duration = 1 + Math.max(-0.9, cap.statusDurationBonus);
  for (const [enemy, levels] of targets) for (const level of levels) {
    if (Date.now() - start > 50_000) break outer;
    const scaled = scaleTarget(snapshot, {}, snapshot.enemies[enemy], level);
    const T0 = hitEnemy(snapshot, { ...cap, startPhase: 0 }, scaled, { steadyStatus: true, kills: 1, input: capInput }).timeToKill;
    if (T0 === null || !(T0 > 0)) continue;
    const full = hitEnemy(snapshot, cap, scaled, { steadyStatus: true, at: Infinity, input: capInput });
    const heat = full.dot.some((e: any) => e.type === 'heat' && e.procsPerSecond > 0);
    const grid = gridOf(heat, duration, T0);
    const end = grid.find((g) => g >= T0 * (1 - 1e-9)) ?? Infinity;
    const inside = end <= fire * (1 + 1e-12);
    const floor = inside ? T0 : Math.max(0, ...grid.filter((g) => g <= Math.min(fire, T0)));
    const collect: any[] = [];
    const hit = hitEnemy(snapshot, build, scaled, { steadyStatus: true, kills: 10, input, collect });
    if (hit.timeToKill === null) continue;
    const tag = `${cold ? 'cold' : 'nocold'} ${inside ? 'inside' : 'past'}`;
    bump(`runs ${tag}`, 0, {});
    for (const [i, { hit: f }] of collect.entries()) {
      if (f.timeToKill === null) continue; bump('fights', 0, {});
      const what = { weapon, mods: names.join('+'), enemy, level, fight: i, T: f.timeToKill, T0, floor, fire, sources: run.map((s: any) => `${s.name} ${s.stacks}/${s.cap}`).join(',') };
      if (f.timeToKill < floor * (1 - 1e-6) - 1e-9) bump(`BELOW FLOOR ${tag}`, 1 - f.timeToKill / floor, what);
      if (f.timeToKill < T0 * (1 - 1e-6)) bump(`faster than capped fresh ${tag}`, 1 - f.timeToKill / T0, what);
    }
  }
}
console.log(JSON.stringify(stat));
for (const k of Object.keys(worst)) if (/BELOW|faster/.test(k)) console.log(k, JSON.stringify(worst[k]));
