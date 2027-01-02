// The Compare tab's arithmetic: B against A, and whether that is good. Plain JS: the browser loads it as is.

const STATS = [
  { label: 'Damage / projectile', digits: 1, of: (result) => result.projectileTotal },
  { label: 'Burst DPS', digits: 0, of: (result) => result.burstDps },
  { label: 'Sustained DPS', digits: 0, of: (result) => result.sustainedDps },
  { label: 'Time to kill', digits: 2, time: true, of: (result) => result.target?.timeToKill },
];

/** B against A in words, and its tone: up = B is better. A time is better when it is shorter. */
function change(a, b, time) {
  if (!(a > 0) || !(b > 0) || !Number.isFinite(a) || !Number.isFinite(b)) return { text: '—', tone: '' };
  const gain = time ? a / b : b / a;
  const size = time ? Math.max(gain, 1 / gain).toFixed(2) : Math.abs((gain - 1) * 100).toFixed(1);
  if (Number(size) === (time ? 1 : 0)) return { text: 'same', tone: '' };
  const better = gain > 1;
  const text = time ? `${size}× ${better ? 'faster' : 'slower'}` : `${better ? '+' : '-'}${size}%`;
  return { text, tone: better ? 'up' : 'down' };
}

/** One row per number of two /api/calc answers. */
export const compareStats = (a, b) => STATS.map(({ label, digits, time = false, of }) => ({
  label, digits, time, a: of(a) ?? null, b: of(b) ?? null, change: change(of(a), of(b), time),
}));
