// The Compare tab's arithmetic: B against A, and whether that is good. Plain JS: the browser loads it as is.

/** What a build does first, then why: the numbers of the Build tab. `lower`: less is better. */
const STATS = [
  { section: 'Result', label: 'Time to kill', form: 'seconds', digits: 2, lower: true, times: true, of: (result) => result.target?.timeToKill },
  { section: 'Result', label: 'Burst DPS', digits: 0, of: (result) => result.burstDps },
  { section: 'Result', label: 'Sustained DPS', digits: 0, of: (result) => result.sustainedDps },
  { section: 'Result', label: 'Status DPS', digits: 0, of: (result) => result.target?.dot.reduce((sum, entry) => sum + entry.dps, 0) },
  { section: 'Result', label: 'Average hit', digits: 0, of: (result) => result.averageShotDamage },
  { section: 'Result', label: 'Shots to kill', digits: 1, lower: true, of: (result) => result.target?.shotsToKill },
  { section: 'Weapon', label: 'Crit chance', form: 'share', of: (result) => result.critChance },
  { section: 'Weapon', label: 'Crit damage', form: 'times', digits: 2, of: (result) => result.critMultiplier },
  { section: 'Weapon', label: 'Status chance', form: 'share', of: (result) => result.statusChance },
  { section: 'Weapon', label: 'Multishot', form: 'times', digits: 2, of: (result) => result.multishot },
  { section: 'Weapon', label: 'Fire rate', form: 'rate', digits: 2, of: (result) => result.fireRate },
  { section: 'Weapon', label: 'Magazine', digits: 0, of: (result) => result.magazineSize },
  { section: 'Weapon', label: 'Reload', form: 'seconds', digits: 2, lower: true, of: (result) => result.reloadTime },
  { section: 'Damage / projectile', label: 'Total', digits: 1, of: (result) => result.projectileTotal },
];

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
/** How many times as fast `a` seconds are than `b`: "1.26" either way round, "1.00" for no difference that shows. */
const timesApart = (a, b) => Math.max(a / b, b / a).toFixed(2);

/** B against A in words, and its tone: up = B is better. */
function change(a, b, lower, times = false) {
  if (!isNumber(a) || !isNumber(b)) return { text: '—', tone: '' };
  if (a === b) return { text: 'same', tone: '' };
  const tone = (b > a) === lower ? 'down' : 'up';
  if (a <= 0 || b <= 0) return { text: a > 0 ? 'only A' : 'only B', tone };
  if (times) {
    const size = timesApart(a, b);
    return size === '1.00' ? { text: 'same', tone: '' } : { text: `${size}× ${tone === 'up' ? 'faster' : 'slower'}`, tone };
  }
  const size = ((b / a - 1) * 100).toFixed(1);
  return Number(size) === 0 ? { text: 'same', tone: '' } : { text: `${b > a ? '+' : ''}${size}%`, tone };
}

/** One row per number of two /api/calc answers; then one per damage type, where more is not better or worse by itself. */
export function compareStats(a, b) {
  const rows = STATS.map(({ section, label, form = '', digits = 0, lower = false, times = false, of }) => (
    { section, label, form, digits, a: of(a) ?? null, b: of(b) ?? null, change: change(of(a), of(b), lower, times) }));
  const types = [...new Set([...a.elements, ...b.elements].map((entry) => entry.type))];
  return [...rows, ...types.map((type) => {
    const [left, right] = [a.damage[type] ?? 0, b.damage[type] ?? 0];
    return { section: 'Damage / projectile', label: type, form: '', digits: 1, a: left, b: right, change: { ...change(left, right, false), tone: '' } };
  })];
}

/** The answer in one line: `who` + `text` ("Hunter" + "kills 1.26× faster"), the two times as `detail`. */
export function verdict(a, b, nameB, nameA) {
  const [before, now] = [a.target?.timeToKill, b.target?.timeToKill];
  const seconds = (value) => `${value.toFixed(2)}s`;
  if (!isNumber(before) && !isNumber(now)) return { who: 'Neither build', text: 'kills the target', tone: '', detail: '' };
  if (!isNumber(before)) return { who: `Only ${nameB}`, text: 'kills the target', tone: 'up', detail: `in ${seconds(now)}` };
  if (!isNumber(now)) return { who: nameB, text: 'does not kill the target', tone: 'down', detail: `${nameA} does, in ${seconds(before)}` };
  const times = timesApart(before, now);
  if (times === '1.00') return { who: 'Both builds', text: 'kill equally fast', tone: '', detail: `${seconds(now)} and ${seconds(before)}` };
  const faster = now < before;
  return { who: nameB, text: `kills ${times}× ${faster ? 'faster' : 'slower'}`, tone: faster ? 'up' : 'down', detail: `${seconds(now)} instead of ${seconds(before)}` };
}

/** What describes the fight and not the build (#576): both sides take these from the Build tab. Stack settings stay with each build. */
const FIGHT = ['enemy', 'level', 'steelPath', 'steelPathNodeLevel', 'hit', 'simulate', 'aoeDistance', 'buffs',
  'corrosiveProjections', 'armorStripPercent', 'shatteringImpactHits', 'stripFrom'];

/** `build` in the fight of `current`. Its old `headshot` flag (links from before the hit switch) goes: the fight says where shots land. */
export function inFightOf(current, { headshot: _, ...build }) {
  return { ...build, ...Object.fromEntries(FIGHT.map((key) => [key, current[key]])) };
}

/** What else can differ, by the name the Build tab gives it. */
const SETTINGS = {
  weapon: 'Weapon', mode: 'Fire mode', elementBonus: 'Bonus element', frame: 'Warframe', abilityStrength: 'Ability Strength',
  frameMods: 'Warframe mods', warframeArcanes: 'Warframe arcanes', shards: 'Archon Shards', augments: 'Augments', chromaticElement: 'Chromatic element',
  comboHits: 'Combo hits', heavyAttack: 'Heavy attack', zoom: 'Zoom', sniperCombo: 'Sniper combo', stackMode: 'Stack mode',
  conditions: 'Conditions', sourceStacks: 'Stacks', debuffs: 'Status on the target', extraStatusTypes: 'Extra status types',
  residualElement: 'Residual element', resupplyElement: 'Resupply element',
};

/** A setting as text; '' for everything that means "not set", so 0, null, [] and a missing key are no difference. */
function settingText(value) {
  if (!value || value.type === 'none') return '';
  if (value === true) return 'on';
  if (Array.isArray(value)) return value.map(settingText).filter(Boolean).join(', ');
  if (typeof value !== 'object') return String(value);
  if (value.type) return `${value.type} ${Math.round(value.value * 100)}%`;
  if (value.color) return `${value.tauforged ? 'tau ' : ''}${value.color} ${value.bonus}`;
  if (value.name) return value.rank === undefined || value.rank === null ? value.name : `${value.name} R${value.rank}`;
  return Object.keys(value).sort().filter((key) => settingText(value[key]))
    .map((key) => `${key.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`)} ${settingText(value[key])}`).join(', ');
}

const rivenLine = ({ riven, rivenRoll, rivenRank }) => (riven
  ? [...riven.stats.map((stat) => `+${stat}`), ...(riven.malus ? [`-${riven.malus}`] : [])]
    .map((stat) => `${stat}${riven.values?.[stat.slice(1)] === undefined ? '' : ` ${riven.values[stat.slice(1)]}`}`)
    .join(', ') + ` · roll ${rivenRoll ?? 1} · R${rivenRank ?? 8}`
  : '');

/** Mods, arcanes and Incarnon choices by name, each with its rank (`maxRank(name)` where the build names none). The riven is a setting. */
function parts(build, maxRank) {
  const ranked = (list) => (list ?? []).filter((entry) => entry?.name && entry.name !== 'Riven').map(({ name, rank }) => [name, rank ?? maxRank(name) ?? null]);
  return new Map([...ranked(build.mods), ...ranked(build.arcanes), ...(build.incarnon ?? []).map((name) => [name === 'form' ? 'Incarnon form' : name.replace(/^EVO\s*(\w+):/i, 'Evo $1 · '), null])]);
}

/**
 * What tells two builds apart: parts only one of them has, the same part at another rank, settings with another value.
 * `reordered`: the mods both have sit in another order, which can change how elements combine.
 */
export function buildDifferences(a, b, maxRank = () => undefined) {
  const left = parts(a, maxRank);
  const right = parts(b, maxRank);
  const shared = [...left.keys()].filter((name) => right.has(name));
  const settings = [...Object.entries(SETTINGS).map(([key, label]) => ({ label, a: settingText(a[key]), b: settingText(b[key]) })),
    { label: 'Riven', a: rivenLine(a), b: rivenLine(b) }];
  const order = (build) => build.mods.map((mod) => mod?.name).filter((name) => shared.includes(name)).join('\n');
  return {
    onlyA: [...left.keys()].filter((name) => !right.has(name)),
    onlyB: [...right.keys()].filter((name) => !left.has(name)),
    ranks: shared.filter((name) => left.get(name) !== right.get(name)).map((name) => ({ name, a: left.get(name), b: right.get(name) })),
    shared: shared.filter((name) => left.get(name) === right.get(name)),
    settings: settings.filter((entry) => entry.a !== entry.b),
    reordered: order(a) !== order(b),
  };
}
