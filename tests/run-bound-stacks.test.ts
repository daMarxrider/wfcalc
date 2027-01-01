import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build, type ResolvedBuild } from '../src/engine/build.ts';
import { arcaneEffectsAt, runKillSources } from '../src/engine/arcanes.ts';
import { FIXED_BY_STACKS, RAISED_BY_STACKS, fewestRunSeconds, hitEnemy } from '../src/engine/damage.ts';
import { lookup } from '../src/lookup.ts';
import { DAMAGE_TYPES, type DamageType, type Effect } from '../src/types.ts';

// docs/formulas.md section 14, step 1: the run bound prices a pull from the build at its on-kill caps, which has to be at least
// the build at every stack count of the run; and no Gas proc may need a crit.

const snapshot = loadSnapshot();
const bombard = scaleTarget(snapshot, {}, snapshot.enemies.Bombard, 150);
const mods = (...names: string[]): { name: string }[] => names.map((name) => ({ name }));

/** The seconds a run of ten kills is proven to take, up to 1,000: 0 when nothing is claimed. */
const proven = (input: Build): number => fewestRunSeconds(snapshot, resolveBuild(snapshot, input), bombard, { steadyStatus: true, kills: 10, input, limit: 1000 });

/** The build with every on-kill source of its run at `stacks`, as a fight of the run resolves it (damage.ts runFight). */
function atStacks(input: Build, stacks: number): ResolvedBuild {
  const run = runKillSources(snapshot, input, resolveBuild(snapshot, input));
  assert.ok(run.length > 0, `${input.weapon}: no on-kill source`);
  return resolveBuild(snapshot, { ...input, sourceStacks: Object.fromEntries(run.map((source) => [source.name, stacks])) });
}

const GORGON: Build = { weapon: 'Gorgon', mods: mods('Serration', 'Gorgon Frenzy', 'Split Chamber'), conditions: { onKill: true } };
const ENERVATE = ['Secondary Enervate'];
const PISTOL = mods('Galvanized Diffusion', 'Lethal Torrent', 'Hornet Strike', 'Primed Pistol Gambit', 'Primed Target Cracker');
const LEX: Build = { weapon: 'Lex Prime', mods: PISTOL, arcanes: ENERVATE, stackMode: 'max' };
const ACRID: Build = { weapon: 'Acrid', mods: PISTOL, arcanes: ENERVATE };

void test('a run that starts with all its stacks goes below them: nothing is claimed when fewer stacks change the trigger', () => {
  // Gorgon Frenzy counted on: the run starts at its cap of one stack, and a fight past its 3 s is priced at fewer.
  const [frenzy] = runKillSources(snapshot, GORGON, resolveBuild(snapshot, GORGON));
  assert.deepEqual([frenzy.name, frenzy.stacks, frenzy.cap, frenzy.seconds], ['Gorgon Frenzy', 1, 1, 3]);
  assert.ok(atStacks(GORGON, 0.4).fireRate < atStacks(GORGON, 1).fireRate);
  assert.equal(proven(GORGON), 0);
});

void test('nor when fewer stacks raise the crit chance (Secondary Enervate on a hitscan pistol)', () => {
  // More pellets end Enervate's cycle sooner: the build without Galvanized Diffusion's stacks crits more than the one at their cap.
  assert.ok(atStacks(LEX, 0).critChance > atStacks(LEX, 4).critChance + 0.03);
  assert.equal(proven(LEX), 0);
});

void test('nor when the crit chance peaks between two stack counts (Secondary Enervate on a projectile pistol)', () => {
  // 8 shots a second: 30 hits a second cap the bonus at 3.75 pellets a shot, which Galvanized Diffusion passes at 3.5 stacks.
  const crit = [0, 3.5, 4].map((stacks) => atStacks(ACRID, stacks).critChance);
  assert.ok(crit[0] < crit[2] && crit[2] < crit[1] - 0.003, crit.join(' '));
  assert.equal(proven(ACRID), 0);
});

void test('stacks that only raise keep their bound, whatever the run starts with', () => {
  const chamber: Build = { weapon: 'Soma Prime', mods: mods('Serration', 'Galvanized Chamber') };
  for (const input of [chamber, { ...chamber, conditions: { onKill: 2 } }, { ...chamber, conditions: { onKill: 5 } }, { ...chamber, stackMode: 'max' as const }]) {
    assert.ok(proven(input) > 0, JSON.stringify(input));
  }
  // Enervate beside stacks that leave the multishot alone.
  assert.ok(proven({ weapon: 'Laetum', mods: mods('Hornet Strike', 'Primed Pistol Gambit', 'Barrel Diffusion'), arcanes: [...ENERVATE, 'Secondary Merciless'], stackMode: 'max' }) > 0);
});

void test('a build that deals nothing without its stacks keeps its bound, but not when the stacks also change the trigger', () => {
  const riven = { stats: ['crit-chance', 'zoom'], malus: 'damage', values: { 'crit-chance': 10, zoom: 10, damage: -150 }, rank: 8 };
  const nothing: Build = { weapon: 'Soma Prime', mods: mods('Point Strike', 'Malignant Force'), riven, arcanes: ['Primary Merciless'], conditions: { onKill: 12 } };
  assert.equal(atStacks(nothing, 0).damage.projectileTotal, 0);
  assert.ok(proven(nothing) > 0);
  // Every count that deals damage has the mix of the one at the cap.
  const full = atStacks(nothing, 12).damage;
  for (const stacks of [6, 8, 10.5]) {
    const { damage } = atStacks(nothing, stacks);
    assert.ok(damage.projectileTotal > 0 && damage.projectileTotal < full.projectileTotal, String(stacks));
    for (const type of DAMAGE_TYPES) assert.ok(Math.abs((lookup(damage.perProjectile, type) ?? 0) / damage.projectileTotal - (lookup(full.perProjectile, type) ?? 0) / full.projectileTotal) < 1e-9, `${type} at ${String(stacks)}`);
  }
  const frenzy: Build = { ...nothing, weapon: 'Gorgon', mods: mods('Gorgon Frenzy') };
  assert.equal(atStacks(frenzy, 0).damage.projectileTotal, 0);
  assert.equal(proven(frenzy), 0);
});

// What the bound reads from the data: an on-kill effect of a source a run can earn (arcanes.ts runKillSources: it or
// another on-kill effect of its source lasts "for N s") only adds to one of these pools, and never takes away.
const RAISES = ['baseDamage', 'directDamage', 'multishot', 'critDamage', 'statusChance'];
/** The trigger changes with the stacks: atFullStacks claims nothing. */
const TRIGGER = ['fireRate', 'reloadSpeed', 'magazine'];
/** Pools the price of a hit does not read, but for an ability combo weapon's Initial Combo, which only raises it (EARNING). */
const UNREAD = ['projectileSpeed', 'beamRange', 'initialCombo'];
const LASTS = /\bfor \d+(?:\.\d+)?\s*s\b/i;

/** Every on-kill effect of the sources a run can earn: mods, and arcanes at each rank. */
function earnedEffects(): { source: string; effect: Effect }[] {
  const sources: [string, Effect[]][] = [
    ...Object.values(snapshot.mods).map((mod): [string, Effect[]] => [mod.name, mod.effects]),
    ...Object.values(snapshot.arcanes).flatMap((arcane) => Array.from({ length: arcane.maxRank + 1 }, (_, rank): [string, Effect[]] => [`${arcane.name} at rank ${String(rank)}`, arcaneEffectsAt(arcane, rank)])),
  ];
  return sources.flatMap(([source, effects]) => {
    const onKill = effects.filter((effect) => effect.condition === 'onKill');
    return onKill.some((effect) => LASTS.test(effect.raw)) ? onKill.map((effect) => ({ source, effect })) : [];
  });
}

void test('every on-kill effect a run can earn adds to a pool the bound covers', () => {
  const all = earnedEffects();
  const names = all.map(({ source }) => source);
  for (const name of ['Galvanized Chamber', 'Galvanized Aptitude', 'Galvanized Elementalist', 'Galvanized Steel', 'Gorgon Frenzy', 'Primary Merciless at rank 0', 'Secondary Merciless at rank 5']) {
    assert.ok(names.includes(name), `${name} is not among the ${String(names.length)} effects read`);
  }
  for (const { source, effect } of all) {
    const label = `${source}: ${effect.raw}`;
    assert.ok([...RAISES, ...TRIGGER, ...UNREAD].includes(effect.target), `${label}: adds to "${effect.target}", which the proof has not looked at`);
    assert.equal(effect.op, 'add', label);
    assert.ok(effect.value > 0, `${label}: ${String(effect.value)}`);
    // A flat amount has a pool of its own (build.ts routeAdd): only where nothing reads it.
    assert.ok(!effect.flat || UNREAD.includes(effect.target), label);
    assert.ok(!effect.base && effect.critChanceBelow === undefined && effect.element === undefined && effect.convertsTo === undefined, label);
  }
});

void test('a bonus per status type never takes away: more stacks cause more statuses, which must not cost damage', () => {
  // The status types on the target are counted from the build's own proc rates (build.ts resolveCounted), which on-kill
  // multishot and status chance raise.
  const effects = [...Object.values(snapshot.mods).flatMap((mod) => mod.effects), ...Object.values(snapshot.arcanes).flatMap((arcane) => arcaneEffectsAt(arcane, 0))];
  const perType = effects.filter((effect) => effect.perStatusType);
  assert.ok(perType.length >= 5, String(perType.length));
  for (const effect of perType) assert.ok(effect.value > 0 && effect.op === 'add', effect.raw);
});

/** One pair: `low` has every fixed field of `full`, no raised field above it, and the same shares and procs. */
function assertAtMost(low: ResolvedBuild, full: ResolvedBuild, label: string): void {
  for (const key of FIXED_BY_STACKS) assert.equal(low[key], full[key], `${label}: ${key}`);
  for (const key of RAISED_BY_STACKS) assert.ok(low[key] <= full[key], `${label}: ${key} ${String(low[key])} > ${String(full[key])}`);
  assert.ok(low.damage.projectileTotal <= full.damage.projectileTotal, label);
  const share = (build: ResolvedBuild, type: DamageType): number => (lookup(build.damage.perProjectile, type) ?? 0) / build.damage.projectileTotal;
  for (const type of DAMAGE_TYPES) assert.ok(Math.abs(share(low, type) - share(full, type)) < 1e-9, `${label}: the share of ${type}`);
  for (const key of ['forcedProcs', 'impactProcs', 'elementBonuses', 'factionBonus'] as const) assert.deepEqual(low[key], full[key], `${label}: ${key}`);
}

const rifle = (...names: string[]): Build => ({ weapon: 'Soma Prime', mods: mods('Serration', 'Point Strike', 'Malignant Force', 'Hunter Munitions', 'Internal Bleeding', ...names) });
/** Builds whose run earns stacks, and the pool those raise. */
const EARNING: [Build, string][] = [
  [rifle('Galvanized Chamber'), 'multishot'], [rifle('Galvanized Aptitude'), 'directDamage'], [rifle('Galvanized Chamber', 'Galvanized Aptitude'), 'multishot'],
  [{ ...rifle('Galvanized Chamber'), arcanes: ['Primary Merciless'] }, 'baseDamage'], [{ ...rifle('Galvanized Aptitude'), arcanes: ['Primary Merciless'] }, 'baseDamage'],
  [{ weapon: 'Hek', mods: mods('Galvanized Hell', 'Galvanized Savvy', 'Primed Point Blank', 'Toxic Barrage') }, 'multishot'],
  [{ weapon: 'Lex Prime', mods: mods('Galvanized Diffusion', 'Galvanized Shot', 'Hornet Strike', 'Pistol Pestilence'), arcanes: ['Secondary Merciless'] }, 'directDamage'],
  [{ weapon: 'Nikana Prime', mods: mods('Galvanized Steel', 'Primed Pressure Point', 'Weeping Wounds', 'Virulent Scourge') }, 'critDamage'],
  [{ weapon: 'Nikana Prime', mods: mods('Galvanized Elementalist', 'Primed Pressure Point', 'Virulent Scourge'), arcanes: ['Melee Doughty'] }, 'statusChance'],
  // The ability combo takes Initial Combo, and Blood Rush the combo.
  [{ weapon: 'Whipclaw', mods: mods('Galvanized Reflex', 'Primed Pressure Point', 'Blood Rush', 'Virulent Scourge'), comboHits: 40 }, 'initialCombo'],
  // Weak points, and a weapon whose status chance moves its crit chance (Gotva Prime's trait).
  [{ ...rifle('Galvanized Chamber'), weapon: 'Gotva Prime', hit: 'head' }, 'multishot'],
];

void test('at every stack count of a run, whole or a mean, the build is at most the build at the caps', () => {
  // Every pool of RAISES is moved by a build here, so none can hide.
  assert.deepEqual(RAISES.filter((target) => !EARNING.some(([, pool]) => pool === target)), []);
  for (const [input, pool] of EARNING) {
    const run = runKillSources(snapshot, input, resolveBuild(snapshot, input));
    const moved = earnedEffects().filter(({ source, effect }) => effect.target === pool && run.some(({ name }) => source === name || source.startsWith(`${name} at rank`)));
    assert.ok(moved.length > 0, `${input.weapon}: no on-kill source of its run adds to ${pool}`);
    const cap = Math.max(...run.map((source) => source.cap ?? 1));
    const full = atStacks(input, cap);
    for (let stacks = 0; stacks <= cap; stacks += 0.25) assertAtMost(atStacks(input, stacks), full, `${input.weapon} ${JSON.stringify(input.mods)} at ${String(stacks)} of ${String(cap)} stacks`);
    assert.ok(proven(input) > 0, `${input.weapon} ${JSON.stringify(input.mods)}: no bound`);
  }
});

// Past ten stacks a Gas cloud deals the mean crit multiplier of its procs. A proc that only a crit causes carries a
// higher one, and more status chance (Tau stacks at their cap) dilutes it: the ceiling's hit would deal less than a step's.
const gasBuild = (statusChance: number, requiresCrit: boolean): ResolvedBuild => ({
  ...resolveBuild(snapshot, { weapon: 'Braton', mods: [] }),
  damage: { perProjectile: { gas: 100 }, projectileTotal: 100 }, statusChance, multishot: 5, critChance: 0.5, critMultiplier: 5,
  forcedProcs: [{ type: 'gas', chance: 1, requiresCrit }],
});
const gasOf = (build: ResolvedBuild): number => hitEnemy(snapshot, build, bombard, {}).dot.find((entry) => entry.type === 'gas')?.dps ?? 0;

void test('nothing is claimed for a Gas proc that only a crit causes: more status chance makes its cloud weaker', () => {
  const options = { steadyStatus: true, kills: 10, limit: 1000 };
  assert.ok(gasOf(gasBuild(3, true)) < 0.8 * gasOf(gasBuild(0.2, true)), `${String(gasOf(gasBuild(3, true)))} at 300% status chance, ${String(gasOf(gasBuild(0.2, true)))} at 20%`);
  assert.equal(fewestRunSeconds(snapshot, gasBuild(1, true), bombard, options), 0);
  // A forced Gas proc on every hit dilutes nothing: the cloud is as strong at any status chance, and the bound stands.
  assert.ok(Math.abs(gasOf(gasBuild(3, false)) / gasOf(gasBuild(0.2, false)) - 1) < 1e-9);
  assert.ok(fewestRunSeconds(snapshot, gasBuild(1, false), bombard, options) > 0);
  // Nor does a crit-only proc of another status (Hunter Munitions): only Gas is cut at ten stacks.
  const slash = { ...gasBuild(1, false), forcedProcs: [{ type: 'slash' as const, chance: 0.3, requiresCrit: true }] };
  assert.ok(fewestRunSeconds(snapshot, slash, bombard, options) > 0);
});

void test('no mod or arcane gives a Gas proc that only a crit causes, so the bound is lost for no real build', () => {
  const effects = [...Object.values(snapshot.mods).flatMap((mod) => mod.effects), ...Object.values(snapshot.arcanes).flatMap((arcane) => arcaneEffectsAt(arcane, arcane.maxRank))];
  const forced = effects.filter((effect) => effect.target === 'forcedProc');
  // The one forced proc of the data, and the wording that marks it crit-only (build.ts routeAdd).
  assert.ok(forced.some((effect) => effect.element === 'slash' && /crit/i.test(effect.raw)));
  assert.deepEqual(forced.filter((effect) => effect.element === 'gas' && /crit/i.test(effect.raw)), []);
});
