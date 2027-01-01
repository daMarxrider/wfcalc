/**
 * A step of a steady fight is priced from what the whole fight shares (src/engine/step-rates.ts). hitOnce prices the same
 * step from scratch, so the two must agree to the last bit: equal scores decide which of two builds is kept. A formula
 * changed in only one of the two places fails here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSnapshot } from '../src/data.ts';
import { scaleTarget } from '../src/engine/bruteforce.ts';
import { resolveBuild, type Build, type ResolvedBuild } from '../src/engine/build.ts';
import { beamShare, hitEnemy, type HitOptions } from '../src/engine/damage.ts';
import { pullsBy, sustainedPulls } from '../src/engine/dot.ts';
import { StepRates } from '../src/engine/step-rates.ts';
import { missionOptions } from '../src/engine/room.ts';
import type { EnemyData } from '../src/types.ts';
import { defined } from './builders.ts';

const snapshot = loadSnapshot();
const STEADY: HitOptions = { steadyStatus: true };

interface Case { build: Build; enemy: string; level?: number; overguard?: number; change?: Partial<ResolvedBuild> }
const mods = (...names: string[]): { name: string }[] => names.map((name) => ({ name }));

/** One case for each thing a step reads: every status, crits, layers, triggers and hit locations. */
const CASES: Record<string, Case> = {
  'no mods, no armour': { build: { weapon: 'Soma Prime', mods: [] }, enemy: 'Charger' },
  'armour, Slash and Puncture crits': { build: { weapon: 'Soma Prime', mods: mods('Serration', 'Point Strike', 'Vital Sense') }, enemy: 'Bombard' },
  'Viral and Heat strip': { build: { weapon: 'Soma Prime', mods: mods('Serration', 'Rime Rounds', 'Malignant Force', 'Thermite Rounds') }, enemy: 'Bombard' },
  'Corrosive past its usual cap': { build: { weapon: 'Hek', mods: mods('Toxic Barrage', 'Shell Shock') }, enemy: 'Bombard', change: { statusChance: 2, corrosiveCapBonus: 4 } },
  'Corrosive below its cap': { build: { weapon: 'Soma Prime', mods: mods('Malignant Force', 'High Voltage') }, enemy: 'Bombard', change: { statusChance: 0.1 } },
  'Magnetic on shields and Overguard': { build: { weapon: 'Soma Prime', mods: mods('Rime Rounds', 'High Voltage') }, enemy: 'Corpus Tech', overguard: 0.5, change: { statusChance: 1 } },
  'Toxin past the shields': { build: { weapon: 'Soma Prime', mods: mods('Malignant Force') }, enemy: 'Corpus Tech', change: { statusChance: 1 } },
  'Gas over its cap': { build: { weapon: 'Soma Prime', mods: mods('Thermite Rounds', 'Malignant Force') }, enemy: 'Charger', change: { statusChance: 1.5 } },
  'Blast and Electricity': { build: { weapon: 'Hek', mods: mods('Incendiary Coat', 'Chilling Grasp', 'Shell Shock') }, enemy: 'Corpus Tech', change: { statusChance: 1 } },
  'Cold, which freezes': { build: { weapon: 'Soma Prime', mods: mods('Rime Rounds', 'Vital Sense') }, enemy: 'Bombard', overguard: 1, change: { statusChance: 1 } },
  'Cold on a boss': { build: { weapon: 'Soma Prime', mods: mods('Rime Rounds') }, enemy: 'Bombard', change: { statusChance: 1 } },
  'headshots with a radial share': { build: { weapon: 'Kuva Bramma', mods: mods('Serration', 'Point Strike'), hit: 'head' }, enemy: 'Bombard' },
  'crits under 1x and above 100%': { build: { weapon: 'Soma Prime', mods: mods('Point Strike'), hit: 'head' }, enemy: 'Lancer', change: { critChance: 1.6, critMultiplier: 0.4, critTierBonus: 0.3, nonCritBonus: 1 } },
  'a crit-only proc without Puncture': { build: { weapon: 'Ignis Wraith', mods: mods('Hunter Munitions', 'Point Strike') }, enemy: 'Bombard' },
  'a ramping beam that reloads': { build: { weapon: 'Ignis Wraith', mods: mods('Serration', 'Thermite Rounds', 'Continuous Misery') }, enemy: 'Bombard', change: { magazineSize: 12 } },
  'a magazine of one, from inside the cycle': { build: { weapon: 'Paris Prime', mods: mods('Serration') }, enemy: 'Bombard', change: { startPhase: 0.3 } },
  'stacks and strips the player brings': { build: { weapon: 'Soma Prime', mods: mods('Serration') }, enemy: 'Bombard', change: { debuffs: { viralStacks: 4, corrosiveStacks: 3, armorStrip: 0.4, armorStripFlat: 50 } } },
  'shields that take less, and nothing of some types': { build: { weapon: 'Soma Prime', mods: mods('Infected Clip') }, enemy: 'Treasurer', change: { statusChance: 1 } },
  'more damage to Overguard': { build: { weapon: 'Soma Prime', mods: mods('Serration') }, enemy: 'Bombard', overguard: 0.5, change: { overguardDamageMultiplier: 1.5 } },
  'procs an arcane adds': { build: { weapon: 'Lex Prime', mods: mods('Hornet Strike') }, enemy: 'Bombard', change: { encumberChance: 0.3, cryogenicStacks: 2 } },
  "Resupply's extra hit, of a type the weapon lacks": { build: { weapon: 'Soma Prime', mods: mods('Serration', 'Primed Bane of Grineer'), buffs: ['resupply'], resupplyElement: 'toxin' }, enemy: 'Bombard' },
  "Resupply's extra hit, of a type the weapon has": { build: { weapon: 'Soma Prime', mods: mods('Serration', 'Hellfire'), buffs: ['resupply'] }, enemy: 'Corpus Tech' },
  "three extra hits, two of one type": { build: { weapon: 'Soma Prime', mods: mods('Serration', 'Primed Bane of Grineer'), buffs: ['toxic-lash', 'xatas-whisper', 'resupply'], resupplyElement: 'toxin', hit: 'head' }, enemy: 'Bombard' },
  'base armour stripped': { build: { weapon: 'Soma Prime', mods: mods('Serration') }, enemy: 'Bombard', change: { debuffs: { armorStripBaseFlat: 60 } } },
  'a faction bonus and Status Damage': { build: { weapon: 'Soma Prime', mods: mods('Primed Bane of Grineer', 'Thermite Rounds') }, enemy: 'Bombard', change: { statusDamageBonus: 0.9 } },
};

/** Shields that hold Toxin off: in the game data only the Treasurer's, which take no Toxin at all. */
const HOLDS_TOXIN = 'Toxin that shields hold off';
CASES[HOLDS_TOXIN] = CASES['Toxin past the shields'];

/** Ends of the steps to price: the first ones, across each delay and Heat's strip, in the reload, and late. */
const STEPS: [number, number][] = [[0, 0.05], [0.05, 0.13], [0.4, 0.75], [0.9, 1], [1, 1.5], [1.5, 1.75], [2.5, 3], [6, 6.5], [9, 9.5], [20, 22.5]];

/** What a case changes on its enemy. */
const TRAITS: Record<string, Partial<EnemyData> | undefined> = { 'Cold on a boss': { boss: true }, [HOLDS_TOXIN]: { toxinBypassesShields: false } };

function open({ build: input, enemy, level = 100, overguard = 0, change = {} }: Case, traits: Partial<EnemyData> = {}): { build: ResolvedBuild; scaled: ReturnType<typeof scaleTarget> } {
  const plain = scaleTarget(snapshot, {}, snapshot.enemies[enemy], level);
  const scaled = { ...plain, overguard: plain.health * overguard, enemy: { ...plain.enemy, ...traits } };
  return { build: { ...resolveBuild(snapshot, input), ...change }, scaled };
}

for (const [name, one] of Object.entries(CASES)) {
  void test(`a step from the fight's shared part is the step priced from scratch: ${name}`, () => {
    const { build, scaled } = open(one, TRAITS[name]);
    const rates = defined(StepRates.of(snapshot, build, scaled, STEADY), 'the shared part');
    for (const [a, b] of STEPS) {
      for (const coldBonus of [undefined, 0.27]) {
        const step = { at: (a + b) / 2, span: (b - a) / 2, firing: (pullsBy(build, b) - pullsBy(build, a)) / ((b - a) * sustainedPulls(build)), beam: beamShare(build, a, b), ...(coldBonus === undefined ? {} : { coldBonus }) };
        assert.deepStrictEqual(rates.at(build, step).layerDps, hitEnemy(snapshot, build, scaled, { ...STEADY, ...step }).layerDps, `${String(a)} to ${String(b)} s, Cold ${String(coldBonus)}`);
      }
    }
  });
}

void test('the shared part serves a fight that starts elsewhere in the magazine cycle', () => {
  // About a second of fire, so a start 0.8 s into it reloads inside the step's windows.
  const { build, scaled } = open({ ...CASES['Viral and Heat strip'], change: { magazineSize: 15 } });
  const later = { ...build, startPhase: 0.8 };
  const step = { at: 1.25, span: 0.25, firing: 0.8, beam: 1 };
  const price = (from: ResolvedBuild): unknown => hitEnemy(snapshot, from, scaled, { ...STEADY, ...step }).layerDps;
  assert.deepStrictEqual(defined(StepRates.of(snapshot, build, scaled, STEADY)).at(later, step).layerDps, price(later));
  assert.notDeepStrictEqual(price(later), price(build));
});

void test('the cases reach what they are named for', () => {
  const hit = (name: string): ReturnType<typeof hitEnemy> => {
    const { build, scaled } = open(CASES[name]);
    return hitEnemy(snapshot, build, scaled, { ...STEADY, at: 5, span: 0.25 });
  };
  const ticks = (name: string): string[] => hit(name).dot.filter((entry) => entry.dps > 0).map((entry) => entry.type);
  assert.ok(ticks('Viral and Heat strip').includes('heat'));
  assert.ok(ticks('Gas over its cap').includes('gas'));
  assert.ok(['blast', 'electricity'].every((type) => ticks('Blast and Electricity').includes(type)));
  assert.ok(ticks('a crit-only proc without Puncture').includes('slash'));
  assert.ok(hit('Toxin past the shields').layerDps.bypass > 0);
  assert.ok(hit('Magnetic on shields and Overguard').layerDps.overguard > 0);
  assert.ok(beamShare(open(CASES['a ramping beam that reloads']).build, 0, 0.5) < 1);
});

void test('nothing is shared where a step needs more than the layer rates', () => {
  const { build, scaled } = open(CASES['armour, Slash and Puncture crits']);
  const of = (change: Partial<ResolvedBuild>, options: HitOptions = {}): StepRates | null => StepRates.of(snapshot, { ...build, ...change }, scaled, { ...STEADY, ...options });
  assert.ok(of({}));
  // Tau raises the status chance during the fight, Puncture the odds of a crit-only proc.
  assert.equal(of({ forcedProcs: [{ type: 'tau', chance: 1, requiresCrit: false }] }), null);
  assert.equal(of({ forcedProcs: [{ type: 'slash', chance: 0.3, requiresCrit: true }] }), null);
  assert.ok(of({ forcedProcs: [{ type: 'slash', chance: 0.3, requiresCrit: false }] }));
  assert.equal(of({ procDamage: 750 }), null);
  assert.equal(of({}, { attenuation: 'archon' }), null);
  assert.equal(of({}, { targets: 5 }), null);
  assert.equal(of({}, { mission: missionOptions({ layouts: 1 }) }), null);
  assert.equal(of({}, { steadyStatus: false }), null);
});

void test('a run of kills works out the shared part once, and a fight that records what it spreads prices its steps in full', (t) => {
  // A magazine that no kill ends with: every fight of the run starts at another place in the cycle.
  const { build, scaled } = open({ build: { weapon: 'Soma Prime', mods: mods('Serration') }, enemy: 'Bombard', level: 60 });
  const asked = t.mock.method(StepRates, 'of').mock;
  const steps = t.mock.method(StepRates.prototype, 'at').mock;
  hitEnemy(snapshot, build, scaled, { ...STEADY, kills: 5 });
  assert.equal(asked.callCount(), 1);
  assert.ok(steps.callCount() > 5, String(steps.callCount()));
  steps.resetCalls();
  hitEnemy(snapshot, build, scaled, { ...STEADY, kills: 5, targets: 5 });
  hitEnemy(snapshot, build, scaled, { ...STEADY, kills: 5, collect: [] });
  assert.equal(steps.callCount(), 0);
});

void test('a run whose on-kill stacks change is the run priced step by step from scratch', (t) => {
  const input: Build = { weapon: 'Soma Prime', mods: mods('Serration', 'Galvanized Chamber', 'Infected Clip') };
  const { build, scaled } = open({ build: input, enemy: 'Bombard' });
  const options = { ...STEADY, kills: 10, input };
  const run = hitEnemy(snapshot, build, scaled, options);
  const of = t.mock.method(StepRates, 'of', () => null).mock;
  assert.deepStrictEqual(run, hitEnemy(snapshot, build, scaled, options));
  // Asked once for each stack count the run passes through.
  assert.ok(of.callCount() > 1, String(of.callCount()));
});
