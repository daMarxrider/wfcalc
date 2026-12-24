# Scripts behind docs/picker-fight-bounds.md

Each takes the root of a repo copy as its first argument and stops by itself after 50 s. Lists are JSON:
`[[weapon, [[mod, ...], ...]], ...]` and `[[enemy, [level, ...]], ...]`.

- `e1.ts <root> <sets> <targets> [kills]`: claims 1 and 2. `<root>` is a copy of the repo with the prototype as
  `src/engine/damage.ts` (the handover's `shadow` copy), with or without `repair.py` applied. For every run that
  kills it asks the prototype at 1.0000001, 1.02, 1.1, 1.3 and 1.6 times the run's real seconds; any "cannot" is
  wrong. `OG=0.5` puts half the health as Overguard on even levels.
- `e3.ts <root> <sets> <targets> [phases]`: claim 3 on main. One fight from each phase of the magazine cycle against
  the floor of the full-magazine fight.
- `e4.ts <root> <sets> <targets>`: claim 3 with on-kill stacks: every fight of a run of 10 against the floor of the
  full-magazine fight at capped stacks.
- `e5.ts <root> <sets> <targets>`: question 4: `fewestRunSeconds` against real runs.
- `t48.mjs`: the time after 48 steps of the grid.

The two counterexamples of claim 2 as prototyped:

    node e1.ts <prototype> '[["Ignis Wraith",[["Serration"]]]]' '[["Corpus Tech",[30]]]' '[2]'
    REPAIR=heatonly node e1.ts <repaired> '[["Tonkor",[["Heavy Caliber","Serration"]]]]' '[["Charger",[40]]]' '[2]'
