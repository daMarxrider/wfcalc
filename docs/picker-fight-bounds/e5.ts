// Question 4: main's bound (max over the layers of the summed DoT) against real runs, Electricity + Slash on shields + armour, small Overguard.
const root = process.argv[2];
const { loadSnapshot } = await import(`${root}/src/data.ts`);
const { scaleTarget } = await import(`${root}/src/engine/bruteforce.ts`);
const { resolveBuild } = await import(`${root}/src/engine/build.ts`);
const { hitEnemy, fewestRunSeconds } = await import(`${root}/src/engine/damage.ts`);
const { pricedOnce } = await import(`${root}/src/engine/pruning.ts`);
const snapshot = loadSnapshot();
const sets: [string, string[][]][] = JSON.parse(process.argv[3]);
const targets: [string, number[]][] = JSON.parse(process.argv[4]);
let runs = 0, wrong = 0, tight = Infinity; let worst: any = null; const start = Date.now();
outer: for (const [weapon, modSets] of sets) for (const names of modSets) {
  const input = { weapon, mods: names.map((name) => ({ name })) };
  let build: any; try { build = resolveBuild(snapshot, input); } catch { console.log('skip', weapon, names.join('+')); continue; }
  if (!pricedOnce(snapshot, input, build)) continue;
  for (const [enemy, levels] of targets) for (const level of levels) for (const og of [0, 0.02, 0.2]) {
    const plain = scaleTarget(snapshot, {}, snapshot.enemies[enemy], level);
    const scaled = og ? { ...plain, overguard: plain.health * og } : plain;
    for (const kills of [2, 3, 5, 10]) {
      if (Date.now() - start > 50_000) break outer;
      const options = { steadyStatus: true, kills, input };
      const { timeToKill } = hitEnemy(snapshot, build, scaled, options);
      if (timeToKill === null || !(timeToKill > 0)) continue;
      const seconds = kills * timeToKill; runs++;
      for (const share of [1 + 1e-9, 1.2, 3]) {
        const proven = fewestRunSeconds(snapshot, build, scaled, { ...options, limit: share * seconds });
        if (proven > 0) tight = Math.min(tight, seconds / proven);
        if (proven > seconds) { wrong++; if (!worst || proven / seconds > worst.ratio) worst = { ratio: proven / seconds, weapon, mods: names.join('+'), enemy, level, og, kills, seconds }; }
      }
    }
  }
}
console.log(JSON.stringify({ runs, wrong, closestRealOverProven: tight, worst }));
