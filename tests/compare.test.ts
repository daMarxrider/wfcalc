/**
 * The Compare tab's rules (src/web/compare.js): B relative to A, green only when B is better (#573); one fight for both
 * builds (#576); what tells two builds apart (#578).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDifferences, compareStats, inFightOf, verdict, type Compared } from '../src/web/compare.js';

const result = (damage: number, seconds: number | null, more: Partial<Compared> = {}): Compared => ({
  projectileTotal: damage, burstDps: damage * 10, sustainedDps: damage * 5, averageShotDamage: damage * 2, critChance: 0.2, critMultiplier: 2, statusChance: 0.1,
  multishot: 1, fireRate: 10, magazineSize: 30, reloadTime: 2, damage: { slash: damage }, elements: [{ type: 'slash' }],
  target: { timeToKill: seconds, shotsToKill: seconds, dot: [{ dps: damage }, { dps: damage }] }, ...more,
});
const weak = result(35, 100);
const strong = result(91, 25);
/** label -> [text, tone] of the rows that are not "same". */
const changes = (a: Compared, b: Compared) => Object.fromEntries(compareStats(a, b).filter((row) => row.change.text !== 'same').map((row) => [row.label, [row.change.text, row.change.tone]]));
const damageRows = (text: string, tone: string) => Object.fromEntries(['Burst DPS', 'Sustained DPS', 'Status DPS', 'Average hit', 'Total'].map((label) => [label, [text, tone]]));

void test('a stronger B is better in every row: more damage, a faster kill with fewer shots', () => {
  assert.deepEqual(changes(weak, strong), { ...damageRows('+160.0%', 'up'), 'Time to kill': ['4.00× faster', 'up'], 'Shots to kill': ['-75.0%', 'up'], slash: ['+160.0%', ''] });
});

void test('a weaker B is worse in every row: less damage, a slower kill with more shots', () => {
  assert.deepEqual(changes(strong, weak), { ...damageRows('-61.5%', 'down'), 'Time to kill': ['4.00× slower', 'down'], 'Shots to kill': ['+300.0%', 'down'], slash: ['-61.5%', ''] });
});

void test('equal builds, and differences too small to show, are the same', () => {
  assert.deepEqual(changes(weak, weak), {});
  assert.deepEqual(changes(result(100_000, 100), result(100_001, 100.01)), {});
});

void test('weapon stats: a shorter reload is better, more of the others is', () => {
  const b = { critChance: 0.4, critMultiplier: 3, statusChance: 0.2, multishot: 2, fireRate: 20, magazineSize: 60, reloadTime: 1 };
  assert.deepEqual(changes(weak, result(35, 100, b)), {
    'Crit chance': ['+100.0%', 'up'], 'Crit damage': ['+50.0%', 'up'], 'Status chance': ['+100.0%', 'up'], Multishot: ['+100.0%', 'up'],
    'Fire rate': ['+100.0%', 'up'], Magazine: ['+100.0%', 'up'], Reload: ['-50.0%', 'up'],
  });
});

void test('a damage type only one build deals says whose it is, and a different type is not better or worse', () => {
  const heat = result(35, 100, { damage: { heat: 35 }, elements: [{ type: 'heat' }] });
  assert.deepEqual(changes(weak, heat), { slash: ['only A', ''], heat: ['only B', ''] });
  assert.deepEqual(changes(result(35, 100, { target: { timeToKill: 100, shotsToKill: 100, dot: [] } }), weak), { 'Status DPS': ['only B', 'up'] });
});

void test('without a kill on either side the time has no comparison, the damage still has', () => {
  for (const [a, b] of [[weak, result(91, null)], [result(35, null), strong]] as const) {
    assert.deepEqual(changes(a, b), { ...damageRows('+160.0%', 'up'), 'Time to kill': ['—', ''], 'Shots to kill': ['—', ''], slash: ['+160.0%', ''] });
  }
  assert.equal(compareStats(weak, { ...strong, target: null }).find((row) => row.label === 'Time to kill')?.b, null);
});

void test('the verdict names B, how many times faster or slower it kills, and both times', () => {
  const never = result(1, null);
  assert.deepEqual(verdict(weak, strong, 'Hunter', 'Current'), { who: 'Hunter', text: 'kills 4.00× faster', tone: 'up', detail: '25.00s instead of 100.00s' });
  assert.deepEqual(verdict(strong, weak, 'Hunter', 'Current'), { who: 'Hunter', text: 'kills 4.00× slower', tone: 'down', detail: '100.00s instead of 25.00s' });
  assert.deepEqual(verdict(weak, weak, 'Hunter', 'Current'), { who: 'Both builds', text: 'kill equally fast', tone: '', detail: '100.00s and 100.00s' });
  assert.deepEqual(verdict(never, strong, 'Hunter', 'Current'), { who: 'Only Hunter', text: 'kills the target', tone: 'up', detail: 'in 25.00s' });
  assert.deepEqual(verdict(strong, never, 'Hunter', 'Current'), { who: 'Hunter', text: 'does not kill the target', tone: 'down', detail: 'Current does, in 25.00s' });
  assert.equal(verdict(never, never, 'Hunter', 'Current').who, 'Neither build');
});

const mods = (...names: string[]) => names.map((name) => ({ name }));
const nothing = { onlyA: [], onlyB: [], shared: [], ranks: [], settings: [], reordered: false };

void test('both builds fight the current target with the current buffs and strip; a build keeps its own stacks', () => {
  const current = { enemy: 'Heavy Gunner', level: 50, steelPath: false, steelPathNodeLevel: true, hit: 'body', simulate: true, aoeDistance: null,
    buffs: ['roar'], corrosiveProjections: 1, armorStripPercent: 20, shatteringImpactHits: 3, stripFrom: 'Pillage', stackMode: 'max', weapon: 'Hek' };
  const saved = { enemy: 'Bombard', level: 150, steelPath: true, steelPathNodeLevel: false, hit: 'head', headshot: true, simulate: false, aoeDistance: 4,
    buffs: [], corrosiveProjections: 4, armorStripPercent: 100, shatteringImpactHits: 0, stripFrom: '', stackMode: 'custom', weapon: 'Torid', sourceStacks: { Blight: 3 } };
  assert.deepEqual(inFightOf(current, saved), { ...current, stackMode: 'custom', weapon: 'Torid', sourceStacks: { Blight: 3 } });
  assert.equal(saved.enemy, 'Bombard', 'the saved build itself is not changed');
});

void test('mods, arcanes and Incarnon choices only one build has are named on its side', () => {
  const a = { mods: mods('Serration', 'Shred'), arcanes: [{ name: 'Primary Merciless' }], incarnon: ['form', 'EVO2:Swift'] };
  const b = { mods: mods('Serration', 'Bladed Rounds'), arcanes: [], incarnon: ['form'] };
  assert.deepEqual(buildDifferences(a, b), {
    ...nothing, onlyA: ['Shred', 'Primary Merciless', 'Evo 2 · Swift'], onlyB: ['Bladed Rounds'], shared: ['Serration', 'Incarnon form'],
  });
});

void test('a mod at another rank is a rank difference, and no rank means the highest one', () => {
  const a = { mods: [{ name: 'Serration', rank: 10 }, { name: 'Shred', rank: 2 }] };
  const b = { mods: mods('Serration', 'Shred') };
  const found = buildDifferences(a, b, (name) => (name === 'Serration' ? 10 : 5));
  assert.deepEqual(found, { ...nothing, shared: ['Serration'], ranks: [{ name: 'Shred', a: 2, b: 5 }] });
});

void test('the same mods in another order are reported, an empty slot between them is not', () => {
  const a = { mods: mods('Serration', 'Cryo Rounds', 'Infected Clip') };
  assert.equal(buildDifferences(a, { mods: mods('Serration', 'Infected Clip', 'Cryo Rounds') }).reordered, true);
  assert.equal(buildDifferences(a, { mods: mods('Serration', '', 'Cryo Rounds', 'Infected Clip') }).reordered, false);
});

void test('settings differ by value, not by how "not set" is written', () => {
  const a = { mods: [], comboHits: 0, frameMods: [], conditions: {}, elementBonus: null, heavyAttack: false, sourceStacks: { Blight: 3, Acuity: 1 } };
  assert.deepEqual(buildDifferences(a, { mods: [], elementBonus: { type: 'none', value: 0 }, sourceStacks: { Acuity: 1, Blight: 3 } }), nothing);
  const b = { mods: [], comboHits: 40, conditions: { onKill: 3, aiming: true }, sourceStacks: { Blight: 3, Acuity: 1 } };
  assert.deepEqual(buildDifferences(a, b).settings, [
    { label: 'Combo hits', a: '', b: '40' }, { label: 'Conditions', a: '', b: 'aiming on, on kill 3' },
  ]);
});

void test('a bonus element and Archon Shards read as the Build tab names them', () => {
  const b = { mods: [], elementBonus: { type: 'heat', value: 0.6 }, shards: [{ color: 'crimson', bonus: 'strength', tauforged: true }] };
  assert.deepEqual(buildDifferences({ mods: [] }, b).settings, [{ label: 'Bonus element', a: '', b: 'heat 60%' }, { label: 'Archon Shards', a: '', b: 'tau crimson strength' }]);
});

void test('a riven counts with its stats, values, roll and rank', () => {
  const riven = { stats: ['crit-chance', 'multishot'], malus: 'zoom', values: { 'crit-chance': 142.3 } };
  const a = { mods: mods('Riven'), riven, rivenRoll: 1, rivenRank: 8 };
  assert.deepEqual(buildDifferences(a, { ...a }), nothing);
  assert.deepEqual(buildDifferences(a, { ...a, rivenRoll: 0.9 }).settings, [{
    label: 'Riven', a: '+crit-chance 142.3, +multishot, -zoom · roll 1 · R8', b: '+crit-chance 142.3, +multishot, -zoom · roll 0.9 · R8',
  }]);
  assert.deepEqual(buildDifferences({ mods: [] }, a).settings.map((entry) => [entry.label, entry.a]), [['Riven', '']]);
});
