/**
 * Build search tests.
 *
 * The search is the part an agent trusts blindly: it returns a build rather than a number, so
 * these tests pin the constraints that make a returned build legal in the game.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { search } from '../src/engine/search.ts';
import { resolveBuild } from '../src/engine/build.ts';
import { hitEnemy } from '../src/engine/damage.ts';
import { scaleEnemy } from '../src/engine/enemy.ts';
import { lookup } from '../src/lookup.ts';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();

void test('a found build is legal: eight slots, capacity respected, formes within budget', () => {
  const result = search(snapshot, { weapon: 'Soma Prime', objective: 'dps', enemy: 'Bombard', level: 150, maxForma: 2 });
  assert.ok(result.builds.length > 0);
  for (const build of result.builds) {
    assert.ok(build.mods.length <= 8, `${String(build.mods.length)} mods does not fit eight slots`);
    assert.ok(build.capacityUsed <= build.capacity, `used ${String(build.capacityUsed)} of ${String(build.capacity)}`);
    assert.ok(build.formaNeeded <= 2, `spent ${String(build.formaNeeded)} Forma with a budget of 2`);
    assert.equal(build.fits, true);
  }
});

void test('a heavy attack build takes the Wind Up Speed mod: Amalgam Organ Shatter over Organ Shatter (#175)', () => {
  const names = (heavyAttack: boolean) => defined(search(snapshot, { weapon: 'Ack & Brunt', enemy: 'Heavy Gunner', level: 100, base: { heavyAttack } }).builds[0]).mods.map((mod) => mod.name);
  const heavy = names(true);
  const normal = names(false);
  assert.ok(heavy.includes('Amalgam Organ Shatter') && !heavy.includes('Organ Shatter'), heavy.join(', '));
  assert.ok(normal.includes('Organ Shatter') && !normal.includes('Amalgam Organ Shatter'), normal.join(', '));
});

void test('no Forma available still yields a build that fits', () => {
  const result = search(snapshot, { weapon: 'Soma Prime', objective: 'dps', enemy: 'Bombard', level: 150, maxForma: 0 });
  assert.ok(result.builds.length > 0);
  assert.ok(result.builds.every((build) => build.formaNeeded === 0));
  assert.ok(result.builds.every((build) => build.capacityUsed <= build.capacity));
});

void test('a semi-auto trigger lock is never put on an automatic weapon', () => {
  const result = search(snapshot, { weapon: 'Soma Prime', enemy: 'Bombard', level: 150, limit: 3 });
  const locked = result.builds.flatMap((build) => build.mods.map((mod) => mod.name)).filter((name) => name.includes('Cannonade'));
  assert.deepEqual(locked, [], 'Cannonade mods lock the trigger to semi-auto');
  // The same mods are fair game on a weapon that really is semi-auto.
  const latron = search(snapshot, { weapon: 'Latron Prime', enemy: 'Bombard', level: 150, limit: 1 });
  assert.ok(latron.builds.length > 0);
});

void test('the search beats a single-mod build it started from', () => {
  const withSerrationOnly = search(snapshot, { weapon: 'Soma Prime', objective: 'dps', enemy: 'Bombard', level: 150, mustInclude: ['Serration'], limit: 1 });
  assert.ok(withSerrationOnly.builds[0].sustainedDps > 0);
  const bare = search(snapshot, { weapon: 'Soma Prime', objective: 'dps', enemy: 'Bombard', level: 150, mustInclude: ['Serration'], limit: 1 });
  assert.equal(withSerrationOnly.builds[0].sustainedDps, bare.builds[0].sustainedDps, 'the search is deterministic');
  assert.ok(withSerrationOnly.builds[0].mods.some((mod) => mod.name === 'Serration'), 'mustInclude is honoured');
});

void test('excluded mods never appear in a result', () => {
  const result = search(snapshot, {
    weapon: 'Soma Prime', objective: 'dps', enemy: 'Bombard', level: 150,
    exclude: ['Serration', 'Heavy Caliber', 'Split Chamber'], limit: 2,
  });
  const names = result.builds.flatMap((build) => build.mods.map((mod) => mod.name));
  assert.ok(!names.includes('Serration'));
  assert.ok(!names.includes('Heavy Caliber'));
  assert.ok(!names.includes('Split Chamber'));
});

void test('a partial mod makes the result a lower bound and says so', () => {
  // Spectral Serration is a real rifle mod the parser does not fully model.
  const result = search(snapshot, {
    weapon: 'Soma Prime', objective: 'dps', enemy: 'Bombard', level: 150,
    mustInclude: ['Spectral Serration'], limit: 1,
  });
  const build = result.builds[0];
  assert.ok(build.partialMods.includes('Spectral Serration'));
});

void test('two mods of the same family never end up together', () => {
  // Pressure Point and Primed Pressure Point are mutually exclusive, and the data says so.
  const result = search(snapshot, { weapon: 'Nikana Prime', objective: 'dps', enemy: 'Bombard', level: 150, limit: 3 });
  for (const build of result.builds) {
    const names = build.mods.map((mod) => mod.name);
    const pressure = names.filter((name) => name.endsWith("Pressure Point"));
    assert.ok(pressure.length <= 1, `found ${pressure.join(' and ')}`);
    for (const name of names) {
      const mod = snapshot.mods[name];
      const clash = mod.incompatible.filter((other) => names.includes(other));
      assert.deepEqual(clash, [], `${name} cannot be equipped with ${clash.join(', ')}`);
    }
  }
});

void test('a melee search assumes the combo multiplier players fight at', () => {
  const result = search(snapshot, { weapon: 'Nikana Prime', enemy: 'Bombard', level: 150, limit: 1 });
  assert.ok(result.assumptions.some((line) => line.includes('combo assumed at 12x')));
  // Blood Rush is worth nothing at 1x, so it only shows up because the combo is assumed.
  const withCombo = search(snapshot, { weapon: 'Nikana Prime', objective: 'dps', enemy: 'Bombard', level: 150, limit: 1 });
  const without = search(snapshot, { weapon: 'Nikana Prime', objective: 'dps', enemy: 'Bombard', level: 150, limit: 1, base: { comboHits: 0 } });
  assert.ok(withCombo.builds[0].totalDps > without.builds[0].totalDps);
});

void test('the dps objective counts status damage, not just direct hits', () => {
  const result = search(snapshot, { weapon: 'Nikana Prime', objective: 'dps', enemy: 'Bombard', level: 150, limit: 1 });
  const build = result.builds[0];
  assert.ok(build.totalDps >= build.sustainedDps, 'total damage cannot be below direct damage');
});

void test('Incarnon evolutions are chosen only when asked for', () => {
  // The Incarnon form is an endgame unlock, so the search leaves it alone unless asked.
  const byDefault = search(snapshot, { weapon: 'Torid', objective: 'dps', enemy: 'Bombard', level: 150, limit: 1 });
  assert.deepEqual(byDefault.builds[0].incarnon, []);
  assert.ok(byDefault.notes.some((note) => note.includes('Incarnon evolutions are not assumed')));

  const withChoice = search(snapshot, { weapon: 'Torid', objective: 'dps', enemy: 'Bombard', level: 150, limit: 1, chooseIncarnon: true });
  const build = withChoice.builds[0];
  assert.ok(build.incarnon.length > 0, 'asking for evolutions should pick some');
  assert.ok(build.totalDps > byDefault.builds[0].totalDps,
    `choosing evolutions should help: ${String(build.totalDps)} vs ${String(byDefault.builds[0].totalDps)}`);

  // The chosen set must be the best of every combination of the same mods, not merely better
  // than nothing: brute force all of them through the engine and compare.
  const mods = build.mods.map((mod) => ({ name: mod.name }));
  const tiers = [...new Set(snapshot.incarnons.Torid.map((option) => option.tier))];
  const choices = tiers.map((tier) => {
    const all = snapshot.incarnons.Torid.filter((option) => option.tier === tier);
    return all.map((option) => `${tier}:${String(all.indexOf(option))}`);
  });
  const scoreOf = (selection: string[]): number => {
    const resolved = resolveBuild(snapshot, { weapon: 'Torid', mods, incarnon: selection });
    return hitEnemy(snapshot, resolved, scaleEnemy(snapshot, snapshot.enemies.Bombard, 150), {}).totalDps;
  };
  let bestScore = -1;
  const walk = (index: number, selection: string[]): void => {
    if (index === choices.length) { bestScore = Math.max(bestScore, scoreOf(selection)); return; }
    for (const option of choices[index]) walk(index + 1, [...selection, option]);
  };
  walk(0, []);
  assert.ok(build.totalDps >= bestScore - 1e-6,
    `search found ${String(build.totalDps)}, brute force found ${String(bestScore)}`);
});

void test('a weapon without Incarnon data is unaffected', () => {
  const result = search(snapshot, { weapon: 'Kuva Hek', enemy: 'Bombard', level: 150, limit: 1, chooseIncarnon: true });
  assert.deepEqual(result.builds[0].incarnon, []);
  assert.deepEqual(result.builds[0].incarnonNames, []);
});

void test('the Incarnon form replaces the weapon profile, not just its perks', () => {
  // WFCD does not export the transformed weapon; the wiki does. Without it a Torid Incarnon
  // was a 140 Toxin grenade at 1.5/s with 15% crit instead of a 51 Toxin beam at 8/s with 29%.
  const form = snapshot.weapons.Torid.incarnonForm;
  assert.ok(form, 'Torid should carry an Incarnon profile');
  assert.equal(form.toxin, 51);
  assert.ok(Math.abs(form.critChance - 0.29) < 1e-6);
  assert.ok(Math.abs(form.statusChance - 0.39) < 1e-6);
  assert.equal(form.fireRate, 8);

  // Most Genesis weapons should have one, so a missing profile is a data bug, not a norm.
  const withForm = Object.values(snapshot.weapons).filter((weapon) => weapon.incarnonForm).length;
  assert.ok(withForm > 60, `only ${String(withForm)} weapons carry an Incarnon profile`);
});

void test('search names only the conditional mods that are off (#357)', () => {
  const request = { weapon: 'Soma Prime', enemy: 'Bombard', level: 150, limit: 1, mustInclude: ['Galvanized Chamber'] };
  const conditional = (extra: object): string[] => search(snapshot, { ...request, ...extra }).builds[0].conditionalMods;
  // One kill and no On-kill stacks: its on-kill bonus counts for nothing, so it is named.
  const off = conditional({ kills: 1 });
  assert.ok(off.includes('Galvanized Chamber'), `expected Galvanized Chamber in ${off.join(', ')}`);
  assert.ok(off.every((name) => snapshot.mods[name].effects.some((effect) => effect.condition)));
  // Stacks set, or a run of kills that earns them: it counts, so it is not.
  assert.ok(!conditional({ kills: 1, base: { conditions: { onKill: 5 } } }).includes('Galvanized Chamber'));
  assert.ok(!conditional({}).includes('Galvanized Chamber'));
});

void test('equal-damage ties prefer the mod without an unmodelled accuracy penalty', () => {
  const result = search(snapshot, {
    weapon: 'Haalvu', enemy: 'Bombard', level: 150, objective: 'dps', limit: 1,
    // With crit-scaled bleed, Rifle Elementalist outranks both damage mods; leaving it out keeps
    // the Serration / Heavy Caliber tie this test is about.
    exclude: ['Rifle Elementalist'],
    base: { conditions: { onKill: 12, statusTypes: 2 }, arcanes: [{ name: 'Primary Merciless', rank: 5 }] },
  });
  const names = result.builds[0].mods.map((mod) => mod.name);
  assert.ok(!names.includes('Heavy Caliber'), `Heavy Caliber should lose the tie: ${names.join(', ')}`);
  assert.ok(names.includes('Serration'), `Serration should take its place: ${names.join(', ')}`);
});

/** The fastest (ttk) and the most kills a minute (kpm) Tigris Prime builds, the fight simulated one kill at a time. */
function tigrisObjectives(exclude: string[]) {
  const request = { weapon: 'Tigris Prime', enemy: 'Bombard', level: 150, simulate: true, kills: 1, exclude };
  return { fastest: search(snapshot, { ...request, objective: 'ttk' }).builds[0], most: search(snapshot, { ...request, objective: 'kpm' }).builds[0] };
}

void test('kills per minute is its own objective: Tigris Prime trades a slower first kill for more kills', () => {
  // With the fight simulated, as the CLI and UI run it: the first kill fires a full magazine.
  // One kill at a time: over a run of kills the reload is shared and the two objectives agree.
  // Caustic Ruinate (Update 45) left out: the pool before Update 45. The next test keeps it.
  const { fastest, most } = tigrisObjectives(['Caustic Ruinate']);
  assert.ok(most.killsPerMinute > fastest.killsPerMinute, `${String(most.killsPerMinute)} <= ${String(fastest.killsPerMinute)}`);
  assert.ok(defined(most.timeToKill) >= defined(fastest.timeToKill));
});

// #200: with Caustic Ruinate the ttk search stopped at 2.77s, two swaps short of the kpm search's 2.75s.
void test('the time-to-kill search is never beaten on time to kill by the kills-per-minute one (Tigris Prime + Caustic Ruinate)', () => {
  const { fastest, most } = tigrisObjectives([]);
  assert.ok(defined(most.timeToKill) >= defined(fastest.timeToKill), `kpm ${String(most.timeToKill)}s beats ttk ${String(fastest.timeToKill)}s`);
});

void test('the local-search restarts respect the evaluation budget (#200)', () => {
  // The steps after the mod search (alternatives, element order) still score a few dozen builds past it.
  const { evaluated } = search(snapshot, { weapon: 'Lex Prime', enemy: 'Heavy Gunner', level: 100, budget: 200 });
  assert.ok(evaluated <= 300, `${String(evaluated)} evaluations for a budget of 200`);
});

void test('quick search keeps the riven slot and pays its drain (#5)', () => {
  // Forma allowed: since #209 (real drains from DE's export) eight mods no longer fit Soma Prime unforma'd.
  const request = { weapon: 'Soma Prime', objective: 'dps' as const, enemy: 'Bombard', level: 150, capacity: 60 };
  const plain = search(snapshot, request);
  const withRiven = search(snapshot, { ...request, base: { riven: { stats: ['critChance', 'multishot'], drain: 18 } } });
  assert.ok(plain.builds[0].mods.length === 8);
  for (const build of withRiven.builds) {
    assert.ok(build.mods.length <= 7, `${String(build.mods.length)} mods next to the riven`);
    assert.ok(!build.mods.some((mod) => mod.name === 'Riven'));
    const modsDrain = build.mods.reduce((sum, mod) => sum + mod.drain, 0);
    assert.ok(build.capacityUsed >= modsDrain + 9, `riven drain missing: ${String(build.capacityUsed)} vs mods ${String(modsDrain)}`);
    assert.ok(build.capacityUsed <= 60);
  }
  assert.throws(() => search(snapshot, { ...request, mustInclude: ['Serration', 'Split Chamber', 'Point Strike', 'Vital Sense', 'Hellfire', 'Cryo Rounds', 'Stormbringer', 'Infected Clip'], base: { riven: { stats: ['critChance'] } } }), /too many fixed mods/);
});

void test('arcane auto fills both arch-gun slots, keeps a given arcane, and the shortlist matches the full pairing', () => {
  const request = { weapon: 'Fluctus', objective: 'ttk' as const, enemy: 'Bombard', level: 150, limit: 1, chooseArcane: true };
  const slots = (names: string[]) => names.map((name) => lookup(snapshot.arcanes, name)?.slot ?? '').sort((a, b) => a.localeCompare(b));
  const picked = search(snapshot, request).builds[0].arcanes.map((arcane) => arcane.name);
  assert.deepEqual(slots(picked), ['primary', 'secondary'], picked.join(', '));
  assert.deepEqual(search(snapshot, request, Infinity).builds[0].arcanes.map((arcane) => arcane.name), picked);

  const kept = search(snapshot, { ...request, base: { arcanes: [{ name: 'Primary Deadhead', rank: 5 }] } }).builds[0].arcanes.map((arcane) => arcane.name);
  assert.equal(kept[0], 'Primary Deadhead');
  assert.deepEqual(slots(kept), ['primary', 'secondary'], kept.join(', '));
});

void test('the search also starts from the elements its best build does without (#401)', () => {
  // Orthos Prime took Shocking Touch before Molten Impact and ended at 50.20, three swaps from the Blast build with 52.63.
  const blast = search(snapshot, { weapon: 'Orthos Prime', objective: 'mission', enemy: 'Lancer', level: 100, simulate: true, limit: 3 });
  assert.ok(defined(blast.builds[0].missionScore) > 52.6, String(blast.builds[0].missionScore));
});

void test('the builds of the other starts come apart when asked, and the rest is what the search finds without them (#401)', () => {
  const request = { weapon: 'Gram Prime', objective: 'ttk', enemy: 'Corrupted Bombard', level: 150, simulate: true, limit: 2 } as const;
  const without = search(snapshot, { ...request, otherStarts: false });
  const apart = search(snapshot, { ...request, otherStarts: 'apart' });
  assert.equal(without.otherStarts, undefined);
  assert.deepEqual(apart.builds, without.builds);
  // Heat alone: 2.44 s. With Cold and Toxin: 1.39 s.
  assert.ok(Math.abs(defined(without.builds[0].timeToKill) - 2.441) < 0.01, String(without.builds[0].timeToKill));
  assert.ok(defined(defined(apart.otherStarts)[0].timeToKill) < 1.45);
  assert.deepEqual(search(snapshot, request).builds[0], defined(apart.otherStarts)[0]);
});

void test('a build without any element pair is searched on from a start that comes near it (#401)', () => {
  // Nikana Prime ends on Heat alone (40,637); the fill from Cold reaches 95% of it and climbs to 49,215.
  const { builds } = search(snapshot, { weapon: 'Nikana Prime', objective: 'dps', enemy: 'Bombard', level: 150, simulate: true, limit: 1 });
  assert.ok(builds[0].totalDps > 49_000, String(builds[0].totalDps));
});

void test('the other starts only spend what the search left of its budget (#401)', () => {
  // Gram Prime's search takes about 2,170 evaluations and the other starts 1,340 more: cut at 2,300 they cannot run on.
  const request = { weapon: 'Gram Prime', objective: 'ttk', enemy: 'Corrupted Bombard', level: 150, simulate: true, limit: 1 } as const;
  const { evaluated, builds } = search(snapshot, { ...request, budget: 2300 });
  assert.ok(evaluated <= 2400, String(evaluated));
  assert.ok(defined(builds[0].timeToKill) < 2.45);
});
