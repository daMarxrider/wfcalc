/**
 * All-rounder searches (#139), the parts both the server (src/engine/bruteforce.ts) and the Find
 * tab's GPU path (src/web/app.js) run: combining per-enemy ratios, and choosing the arcanes.
 *
 * Arcanes with an all-rounder: each enemy's best comes from a single-enemy brute force that also
 * chooses the arcanes, so "the best on that enemy" includes its best arcanes. The arcane sets that
 * won on the most enemies then get one all-rounder brute force each, and the best of those wins.
 * Plain JS, so the browser loads it as is; types in all-rounder.d.ts.
 */

/** How many arcane sets get an all-rounder brute force each (as many as a single-enemy search tries). */
export const ARCANE_SET_TRIES = 3;

/**
 * Added to the aggregate ratio of a mission build without a kill on some enemy of the set, so it never beats one that kills
 * on all of them: with a kill the ratio is at most best x 8 layouts, and no room comes near 1e8 kills a minute.
 */
export const NO_KILL_RATIO = 1e9;

/** The set's aggregate ratio: weighted mean, or the worst (weights then only pick the set). */
export function aggregateRatio(ratios, weights, aggregate) {
  if (aggregate === 'max') return Math.max(...ratios);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return ratios.reduce((sum, ratio, i) => sum + weights[i] * ratio, 0) / total;
}

const arcaneKey = (arcanes) => arcanes.map((arcane) => `${arcane.name}@${arcane.rank ?? ''}`).join('|');

/** "Primary Merciless + Secondary Outburst", or "no arcane". */
export const arcaneLabel = (arcanes) => arcanes.map((arcane) => arcane.name).join(' + ') || 'no arcane';

/**
 * The arcane sets worth an all-rounder brute force: the ones that won on most enemies (each
 * enemy's single-enemy winner), the first enemy's order breaking ties, at most `keep`.
 */
export function arcaneCandidates(winners, keep = ARCANE_SET_TRIES) {
  const counted = new Map();
  for (const arcanes of winners) {
    const key = arcaneKey(arcanes);
    const entry = counted.get(key) ?? { arcanes, wins: 0, first: counted.size };
    entry.wins++;
    counted.set(key, entry);
  }
  return [...counted.values()].sort((a, b) => b.wins - a.wins || a.first - b.first).slice(0, keep).map((entry) => entry.arcanes);
}

/** What the arcane choice did: one set searched, or several and which won. */
function arcaneNote(labels, winner) {
  const start = "Arcanes chosen with the mods: each enemy's best came from a brute force that also chose the arcanes; ";
  if (labels.length === 1) return `${start}every enemy's best used ${winner}, so only that set got an all-rounder brute force.`;
  return `${start}the ${labels.length} arcane sets that won on most enemies (${labels.join('; ')}) each got an all-rounder brute force; ${winner} won.`;
}

/**
 * The best of one all-rounder brute force per arcane set. Each run may have raised an enemy's
 * best (a build of it beat the single-enemy search), so every run is first re-measured by the
 * highest best any run reached on each enemy; then the lowest aggregate ratio wins.
 */
export function bestSetResult(results, elapsedMs) {
  const first = results[0];
  if (!first?.set) throw new Error('no all-rounder search was run');
  const finals = first.set.enemies.map((_, i) => Math.max(...results.map((result) => result.set.enemies[i].best.final)));
  const weights = first.set.enemies.map((entry) => entry.weight);
  const remeasured = results.map((result) => ({
    ...result,
    set: { ...result.set, enemies: result.set.enemies.map((entry, i) => ({ ...entry, best: { ...entry.best, final: finals[i] } })) },
    builds: result.builds.map((build) => {
      const enemies = build.enemies.map((entry, i) => ({ ...entry, ratio: entry.ratio * (finals[i] / result.set.enemies[i].best.final) }));
      const noKill = enemies.some((entry) => entry.mission?.noKill) ? NO_KILL_RATIO : 0;
      return { ...build, enemies, aggregateRatio: aggregateRatio(enemies.map((entry) => entry.ratio), weights, result.set.aggregate) + noKill };
    }),
  }));
  const score = (result) => result.builds[0]?.aggregateRatio ?? Infinity;
  const best = remeasured.reduce((a, b) => (score(b) < score(a) - 1e-12 ? b : a));
  const label = (result) => arcaneLabel(result.builds[0]?.arcanes ?? []);
  return {
    ...best,
    elapsedMs: Math.round(elapsedMs),
    combinations: results.reduce((sum, result) => sum + result.combinations, 0),
    evaluated: results.reduce((sum, result) => sum + result.evaluated, 0),
    notes: [arcaneNote(remeasured.map(label), label(best)), ...best.notes],
  };
}
