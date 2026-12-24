// Attack on claims 1 and 2 as prototyped (shadow): a run that fits S must not be called impossible.
const root = process.argv[2];
const { loadSnapshot } = await import(`${root}/src/data.ts`);
const { scaleTarget } = await import(`${root}/src/engine/bruteforce.ts`);
const { resolveBuild } = await import(`${root}/src/engine/build.ts`);
const { hitEnemy } = await import(`${root}/src/engine/damage.ts`);
const { pricedOnce } = await import(`${root}/src/engine/pruning.ts`);
const snapshot = loadSnapshot();
const G = globalThis as any; G.REPAIR = process.env.REPAIR;
const sets: [string, string[][]][] = JSON.parse(process.argv[3]);
const targets: [string, number[]][] = JSON.parse(process.argv[4]);
const killsList: number[] = JSON.parse(process.argv[5] ?? '[2,5,10]');
const wrong: Record<string, number> = {}; const said: Record<string, number> = {}; let runs = 0; const worst: Record<string, any> = {};
const start = Date.now();
outer: for (const [weapon, modSets] of sets) for (const names of modSets) {
  const input = { weapon, mods: names.map((name) => ({ name })) };
  let build; try { build = resolveBuild(snapshot, input); } catch (e) { console.log('skip', weapon, names.join('+'), String(e).slice(0, 80)); continue; }
  if (!pricedOnce(snapshot, input, build)) continue;
  for (const [enemy, levels] of targets) for (const level of levels) {
    const plainT = scaleTarget(snapshot, {}, snapshot.enemies[enemy], level); const scaled = process.env.OG && level % 2 === 0 ? { ...plainT, overguard: plainT.health * Number(process.env.OG) } : plainT;
    for (const kills of killsList) {
      if (Date.now() - start > 50_000) break outer;
      const options = { steadyStatus: true, kills, input };
      const { timeToKill } = hitEnemy(snapshot, build, scaled, options);
      if (timeToKill === null || !(timeToKill > 0)) continue;
      const R = kills * timeToKill;
      for (const share of [1 + 1e-7, 1.02, 1.1, 1.3, 1.6]) {
        G.C.shadow = undefined;
        const hit = hitEnemy(snapshot, build, scaled, { ...options, giveUpSeconds: share * R });
        const a = G.C.shadow; runs++;
        if (!a) continue;
        for (const k of Object.keys(a)) if (a[k]) { said[k] = (said[k] ?? 0) + 1; wrong[k] = (wrong[k] ?? 0) + 1; if (!worst[k] || share > worst[k].share) worst[k] = { share, weapon, mods: names.join('+'), enemy, level, kills, perKill: timeToKill }; }
      }
      // What the claims say at half the time: how often they bite (sanity that they are not vacuous).
      G.C.shadow = undefined; hitEnemy(snapshot, build, scaled, { ...options, giveUpSeconds: 0.7 * R }); const b = G.C.shadow;
      if (b) for (const k of Object.keys(b)) if (b[k]) said['at0.7:' + k] = (said['at0.7:' + k] ?? 0) + 1;
    }
  }
}
console.log(JSON.stringify({ runs, wrong })); for (const k of Object.keys(worst)) console.log(k, JSON.stringify(worst[k])); console.log(JSON.stringify(said));
