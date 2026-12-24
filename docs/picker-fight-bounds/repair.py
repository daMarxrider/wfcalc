"""The repaired tick counts of claim 2, as a patch to the prototype (the handover's shadow/src/engine/damage.ts).

Run in a copy of the repo whose src/engine/damage.ts is that prototype. REPAIR=heatonly or blastonly in the
environment of e1.ts switches one of the two off again; anything else leaves both on.
"""
p = 'src/engine/damage.ts'
s = open(p).read()
old = "const ticks = (e: any): number => Math.min(n * (e.type === 'heat' ? Math.max(e.ticks, T) : e.ticks), pullsIntegral(fresh, Math.max(0, T - DELAY[e.type])));"
new = """const MODE = (globalThis as any).REPAIR ?? 'both';
    let heatSum = 0; { let a = 0; for (const g of grid) { const b = Math.min(g, T); if (b > a && a >= 1 - 1e-9) heatSum += (b - a) * pullsBy(fresh, (a + b) / 2) * (1 + 1e-5); a = b; } }
    const ticks = (e: any): number => {
      const all = n * (e.type === 'heat' ? Math.max(e.ticks, T) : e.ticks);
      if (e.type === 'heat' && MODE !== 'blastonly') return Math.min(all, heatSum);
      if (e.type === 'blast' && MODE !== 'heatonly') return Math.min(all, 4 * pullsIntegral(fresh, Math.max(0, T - 1.5)));
      return Math.min(all, pullsIntegral(fresh, Math.max(0, T - DELAY[e.type])));
    };"""
assert old in s
open(p, 'w').write(s.replace(old, new))
