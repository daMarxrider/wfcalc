# The brute force as one formula, and what shortcuts it allows

The brute force asks one question millions of times: how much damage does this build deal to this enemy? This note writes
that calculation as formulas and looks for shortcuts that keep every result the same.

**Status, 2026-12-28.** Part one (sections 0 to 9) is the damage of one build, from the code as of a006c97. Part two
(sections 10 to 17) is the search around it, from 20d35ee. Both say what the code does, not what the game does. Gains are
estimates unless they say "measured".

**What came of it so far.** The profile asked for in section 7 was taken. In walks over mod combinations, not counting the
simulated final order, the time steps of a fight are 35% to 48% of the CPU on guns and melee and 14% on Ignis Wraith. Shortcut S2
was then built as a prototype (#498): 53,724 random fights had the same results field by field, and one shard of a walk
took 0.75 to 0.83 of the CPU on Paris Prime, Nikana Prime and Hek, with no clear change on Soma Prime, Ignis Wraith and Tonkor.

Words:

- **read**: the code says so directly (file and function named).
- **proven**: follows from what was read by an argument written here. Not machine-checked, nothing was run.
- **conjecture**: plausible, a step is missing.
- **not checked**: an idea or a number nobody looked at.
- **estimate**: a number derived from other numbers in the docs, not measured.

## 0. What was read and what was not

Read:

- `build.ts`: `conditionStacks`, `maxedStacks`, `countedStacks`, `ownStatusTypes`, `arcaneExtraProcs`, `resolveBuild`,
  `resolveGated`, `resolveCounted`, `modSources`, `addModSources`, `addRivenSource`, `addStrengthSources`, `setPiecesOf`,
  `amplifyFor`, `setValue`, `reloadGate`, `effectStacks`, `inactiveReason`, `scaledEffectValue`, `heavyFactor`, all
  `route*` functions, `notePhysicalMod`, `collectEffects`, `collectEffect`, `motovoreWheel`, `applyBaseAdds`,
  `compressionOf`, `firingOf`, `platedRoundOf`, `physicalDamage`, `addInnateCombined`, `pairTau`, `pairElements`,
  `combineElements`, `quantizeDamage`, `finalFactorOf`, `moddedDamage`, `chancesOf`, `finalChances`, `doughtyOf`,
  `gatedCritOf`, `critMultiplierOf`, `weakPointsOf`, `shotOf`, `gatherSources`, `resolveOnce`.
- `damage.ts`: `spendLayers`, `hitEnemy`, `builtUpHit`, `settleReloads`, `ammoHit`, `fightLengthHit`, `fightRun`,
  `runCeiling`, `oneFightTooLong`, `atFullStacks`, `cappedBuild`, `pullCeiling`, `withStatusCaps`, `fewestRunSeconds`,
  `runFight`, all of `SteadyFight`, `killRoot`, `secondsToFire`, `firedWithin`, `pulledWithin`, `beamShare`,
  `hitContext`, `typeDamage`, `projectileDamage`, `procDamage`, `shotDamage`, `dotShareAt`, `hitDot`, `dotRates`,
  `cappedDirect`, `attenuatedLayer`, `layerRates`, `killOf`, `steadyBuilds`, `hitOnce`, `stacksAt`, `windowOf`,
  `withSteadyCrit`, `coldCritBonus`, `settledColdBonus`, `ColdTimeline`, `steadyStatusDebuffs`, `multiTarget` (head).
- `dot.ts` and `hit.ts` in full; `element-orders.ts` in full; `enemy.ts` `armorDamageReduction`.
- `bruteforce.ts`: `objectiveValue`, `makeScorer`, `makePricer`, `makeRunBound`, `KeptBuilds`, `priceBlock`, head of `runShard`.
- `group-bound-mirror.ts` (research branch) in full.
- `docs/performance_research.md` sections 1 to 7, appendix C 7.1, 7.13, 7.14, 9, 10, appendix E (profile table,
  candidate 5, the rejected list); `docs/performance.md` #490, #494, "Attempts", "Open leads";
  `docs/formulas.md` section 1 (formulas, crit, floors), 3, 6, 11 and the head of 14.
- Headers of `gpu-model.ts` and `src/web/gpu-search.js`.

**Correction:** the first bullet below no longer holds. Read since, on main at 20d35ee:
`bruteforce.ts` in full, `search.ts` lines 1 to 960 (`ModSearch` and everything before it; the arcane trials after
it only by their signatures), `riven-picker.ts` lines 1 to 840, `riven-search.ts`, `rerank.ts`, `pruning.ts`,
`element-orders.ts`, `enemy-set.ts` and `sort.ts` in full, the headers of `room-bound.ts` and `run-bound.ts` and
`mostRoomScore`, `build.ts` `resolveBuild` / `resolveGated` / `resolveCounted` / `ownStatusTypes`, `damage.ts`
`fightRun` and `nextKillStacks`. Of the docs: `formulas.md` section 9 (rivens), section 14 "Which stats only ever
help" and "Best first", section 20; `performance_research.md` appendix C sections 1 to 3, 7.1 and 12, appendix E
(work table, candidates, rejected list, "Keep 12,800"), appendix F (counts); `performance.md` #494 and "Bounds on
whole subtrees". Still not read: the room itself (`room.ts`, `room-fight.ts`), `simulate.ts`, the GPU path.

NOT read (when part one was written):

- `search.ts`, `riven-picker.ts`, `pruning.ts`, `room-bound.ts`: only their call sites of `resolveBuild`, `hitEnemy`
  and the scorers (grep). Section 1.6 covers the walk only.
- `build.ts`: `addWeaponArcanes`, `addIncarnonSources`, `addWarframeArcanes`, `addAuraSources`, `addBuffSources`,
  `useExalted`, `influenceOf`, `followThroughOf`, `residualZoneOf`, `traitLinesOf`, `frameStatsOf`.
- `damage.ts`: the group clear, Blast (`blastStretchOf`, `blastFightOf`), the mission room, the simulation path.
- `formulas.md` sections 2, 4, 5, 7 to 10, 12, 13 and 15 onward; appendices A, B, D, F to I of `performance_research.md`.
- The snapshot data: which sets are "amplify" sets, which mods carry which special effect. Counts of such mods are not known.

## 1. The formula (what the code does, not what the game does)

### 1.1 Mod set to pools (`build.ts` `gatherSources`, `collectEffects`, `routeEffect`) (read)

Sources, in this order: the mods in slot order, the weapon's traits, weapon arcanes, Incarnon perks, the riven
(appended, or spliced in at `rivenSlot`), strength and exalted, shards, zoom, Warframe arcanes, auras, buffs.

Every active effect of every source adds, left to right in floating point,

`value = effect.value x rank share x stacks x combo x bow x (1 + set amplify) x direct share x motovore x heavy`

into one of:

- additive sums `sigma[target]` in the map `byTarget` (baseDamage, critChance, critDamage, multishot, statusChance,
  fireRate, magazine, reloadSpeed, the physical types, `element:<combined>`, `...Flat`, `overloadAdd`, ...) and `faction[...]`;
- products (`op: 'mult'`): `damageMultiplier`, `fireRateMult`, `elementMultipliers[element]`, ...;
- ordered lists: `elementBonuses` (base elements, source order), `conversions`, `forcedProcs`, `baseAdds`,
  `ammoBuffs`, `ammoMultipliers`, `physicalLeads`, and the first-wins `timed`.

An effect with 0 stacks is not routed at all (`inactiveReason`), so it adds no list entry and no map key.

### 1.2 Pools to the build's numbers (`moddedDamage`, `chancesOf`, `shotOf`) (read)

- `bucket = 1 + sigma.baseDamage + plated + compression.add`, `damageBonus D = max(0, bucket) x compression.multiplier`.
- physical type i: `max(0, base_i (1 + sigma_i) D)`, plus Madurai's share; innate and added combined types
  `base D + baseTotal x sigma[element:x] x D`; Tau pairing (`pairTau`, by the first entry of `physicalLeads`);
  conversions; then the base elements `baseTotal x amount x D` per list entry, **each entry of 0 or less skipped on its
  own** (`pairElements`), placed where the element first appears, innate ones last, paired two by two.
- quantized: `d_i = q x floor(d_i / q + 0.5)`, `q = baseTotal x D / 32`.
- then `x sniper combo`, `x (1 + sigma.directDamage) x finalFactor` with
  `finalFactor = (1 - w) x damageMultiplier + w`, `w = overloadAdd / bucket`; flat base `flatBase x D` spread by share;
  element multipliers.
- `critChance = max(0, base (1 + sigma.critChance + Gladiator x (combo - 1)) + flat)`, then Enervate or the next-shot blend.
- `critMultiplier = max(0, quantized(base + gated base) x (1 + sigma.critDamage + gated) + flat + doughty)`.
- `statusChance = max(0, base (1 + sigma.statusChance) + flat)` (with the next-shot blend).
- `multishot = max(floor, base (1 + sigma.multishot)) x (1 + min(1, duplicate) x yellow)`, `floor = min(1, base)`
  (0 for a held trigger), `yellow = cc` below 1, else `max(0, 2 - cc)`.
- `fireRate = max(0.05, base (1 + sigma.fireRate) x fireRateMult)` unless locked, then the heavy wind-up;
  `magazine = max(1, round(base (1 + sigma.magazine)))`; `reload = delay + (time - delay) / (1 + sigma.reloadSpeed)`.
- `dotSeed = (baseTotal + flatBase) x D x sniper x finalFactor`.

**Proven, in real numbers:** before the sniper combo the damage vector is `q` times an integer vector that does not
depend on `D` (it cancels inside the floor). **In floating point** `D` need not cancel exactly, so the integers can
differ where `32 x base_i (1 + sigma_i) / baseTotal` is exactly a half. No such weapon and mod was found by hand;
the data was not searched (**not checked**).

### 1.3 One priced state: `hitOnce` for a step [a, b] (checked term by term against the code)

`t = (a + b) / 2`, `h = (b - a) / 2`, `P` = `pullsBy`, `s` = `sustainedPulls` (pulls a second over a whole magazine
cycle), `phi = (P(b) - P(a)) / ((b - a) s)`, `beta = beamShare(a, b)`, `d = 1 + max(-0.9, statusDuration)`,
`W_L = pulledWithin(t, L, h)` = seconds of sustained fire in the last L seconds, averaged over the step's pulls
(closed form; the time mean when the step has no pulls).

**Stage 1, from the resolved build B** (`steadyBuilds`, `withSteadyCrit`). Proc rates `r0_x = steadyProcRate(B, s)`:

- `p = min(5 + punctureCap, r0_puncture W_10d)`, `tau = min(10, r0_tau W_8d)`, `c = r0_cold W_6d`
  (at most 4 on Overguard and on a boss);
- `B'` = B with `cc' = cc + 0.05 p`, `cm' = cm + kappa`, `sc' = sc (1 + min(1, 0.1 tau))`;
- `kappa` = the fight's own Cold timeline (`ColdTimeline.bonus(a, b)`, a state machine on a 0.05 s grid) where the
  target can freeze, else `min(0.5, 0.1 + 0.05 (c - 1))`;
- if `p`, `c`, `tau` are all 0, `B' = B`. The Overguard layer gets a second copy with Cold only.

**Stage 2, from B'** (`hitContext`, `steadyStatusDebuffs`). Proc rates `r_x` of B' (natural + forced + arcane), so a
Puncture or Tau stack raises them:

- `v = max(min(10, r_viral W_6d), given)`, `g = min(10, r_magnetic W_6d)`, `k = max(min(10 + cap, r_corrosive W_8d), given)`;
- `heat = [sum over i = 1..4 of rho_i x 1{t >= 0.5 i d}] x (1 - exp(-r_heat W_6d))`, `rho = 0.15, 0.15, 0.10, 0.10`;
- `armor = max(0, max(0, (A - base strip) (1 - strip) - flat drain) x corrosive(k) x (1 - min(0.5, heat)))`;
- `DR = 0.9 sqrt(armor / 2700)` up to 2700, `armor / (armor + 300)` above (so above 0.9 there; the first notes said
  "capped 0.9", which was wrong);
- `V = viral(v)`, `G = viral(g)`, with `viral(n) = 1` at 0, else `1 + min(3.25, 1 + 0.25 (n - 1))`.

A given `magneticStacks` or `heatStrip` debuff is overwritten by the build's own here, while the run ceiling
(`withStatusCaps`) takes the larger of the two. The ceiling stays a ceiling. Whether the overwrite is meant: **not checked**.

**Direct damage per pull** (`typeDamage`, `shotDamage`), `l` = location multiplier, `m_i` = health-class modifier,
`C` = `averageCrit` of B', `n` = multishot, `F` = faction multiplier, `f` = 1 when the enemy has an armour pool, else 0:

- health: `[sum_i max(d_i l (1 + m_i) (1 - DR) V, f)] x C x n x F + procHealth`
- shield: `[sum_i d_i l (1 + m_i) takes_i G] x C x n x F + procShield` (Toxin 0 where it bypasses; the modifier is the
  health class's, not a shield class's)
- Overguard: `[sum_i d_i l (1 + og_i) ogMult G] x C_overguard x n x F`
- bypass: `[Toxin's health term] x F x C x n`
- `proc...` (Cascadia Empowered): `sum_x procDamage x chance_x x n x F x (1 + m_x) x [(1 - DR) V, or takes_x G]`.

`C` is `critTierAverage` (piecewise linear in crit chance, each tier floored at 0), head and body shares weighted,
plus `(1 - p) x nonCritBonus`.

**DoT per second**, type j of Slash, Heat, Toxin, Electricity, Gas, Blast (`dotEntry`, `hitDot`, `dotRates`):

- `attacker_j = critWeighted_j x rawTick_j x ticks_j x kept_j + plusOne_j`
- `critWeighted_j = (natural + arcane + forced - onCrit) x C + onCrit x critOnCrit`
- `rawTick_j = (dotSeed x F + (0 for Heat, Gas, Blast; else 1)) x coefficient_j x (1 + element bonus_j) x (1 + statusDamage) x (Toxin shard bonus) x F`
- `ticks = max(1, floor(6 d))`, Blast 1; `kept = 10 / (r_gas 6 d)` for Gas past 10 stacks, else 1;
  `plusOne = (1 - exp(-r_j 6 d)) x scale_j` for Heat and Gas
- to health `l (1 + m_j) (1 - DR) V` (Slash: `l V`), to shields `l (1 + m_j) x takes x G` (Slash: `l x takes x G`)
- share by `t` (`dotShareAt`): `firedWithin(t - delay_j, ticks_j, h) / ticks_j x seededBeam`, a time mean over the
  step with the window as long as the tick count, not `6 d`; Heat has its own blend with `1 - exp(-window)`.

**Layer rates** (`layerRates`, no attenuation): `direct x s x phi x beta`, plus the DoT on shields and health.
Overguard gets direct damage only. Attenuation adds `min` caps per pellet and per second (`cappedDirect`, `attenuatedLayer`).

Besides the four layer rates, `hitOnce` also works out the settled kill (`killOf`), the breakdown, the best type and
a return object of about 28 fields. A step of a one-target fight reads only `layerDps` (and `dot` when `spreads()`).

### 1.4 One fight (`SteadyFight.run`): iterative (read)

- Grid from the time alone: first step 0.05 s, each 1.6x the last, at most `max(0.05, t)` and `max(0.5, t / 8)`, cut
  at 1, 1.5, 1.75 s (and Heat's strip steps with a Heat chain). At most 48 steps.
- Each step: one `hitOnce`, then `spendLayers` (closed form, sequential: Overguard, shields with bypassing Toxin on
  health, health).
- The step that kills is cut at the kill by `killRoot` (fixed point, then Illinois; at most 16 tries, one `hitOnce` each).
- Past `8 d + 1.5` s (never with a Heat chain) the state is settled; after 48 steps the rest is closed form.
- Iterative: the step loop, `killRoot`, Cold's timeline, the ammo loop (`ammoHit`, up to 20 rounds), reload buffs
  (`settleReloads`, up to 6 resolves), build-up arcanes (one extra round). Closed form: everything else.

### 1.5 A run of K kills and the score (read)

`phase_{k+1} = (phase_k + T_k) mod cycle`; `T_k` is the fight from that phase at the on-kill stacks then, priced again
at the mean stacks when the fight outlasts a timer (fractional stack counts, so one more resolve).
`ttk = sum T_k / K`, `kpm = 60 K / sum T_k`, `dps = pools x K / sum T_k`; `objectiveValue` adds a tie nudge of at most
1e-4 relative for ttk, and the scorer a `1 - 1e-9 x tiePenalty`. Scores are compared with `<` and `===`
(`priceBlock`, `keepTop`), so the last bit of a score can decide which of two builds is kept.

**Correction:** this left the rest of the tie rule out. Two sets with exactly equal scores are
ordered by their sorted mod names and then by slot order (`sort.ts` `byScore`), so an exact tie is settled by names
and not by arrival. The full rule is in section 10.5.

### 1.6 How often (walk only; counts from the docs, not measured here)

Per slot order: `resolveBuild` (1.04 to 3.27 passes of `resolveOnce`), then the run bound: the on-kill caps
(`atFullStacks`, up to two more resolves), one `hitOnce` and one `hitContext` (`pullCeiling`), 24 rounds of cheap
arithmetic. Per priced order: all of that again, up to two more ceilings, then the run.

Slot orders are not all permutations: one per distinct element pairing (and Tau lead), elemental mods first, grouped
by element, the plain mods after them in their own order (`elementalOrders`).

From appendix E's table: a run priced in full is 240 to 500 `hitOnce` calls (Hek 894,241 / 3,721, Lanka 497,
Ignis Wraith 475); a run given up part-way 80 to 375; the largest tree there (Hek, 125,970 sets) has 2.85 million hits
for 252,328 orders, about 11 an order. So `hitOnce` is the part that runs millions of times, and `resolveOnce` about
a third as often. **Estimate** from those counts and the 43% resolving share: one pass of `resolveOnce` costs at least
about twice one `hitOnce`. The trees behind the two numbers differ, so this is rough.

## 2. Structure

- **A step needs four numbers** (read): the layer rates.
- **Inside a fight almost everything in `hitOnce` is constant** (proven by reading which inputs each term has): the
  per-type products `d_i l (1 + m_i)` for the three layers, `n`, `F`, `rawTick_j`, `ticks_j`, the modifiers, the
  attenuation profile. What moves with the step is a short list: `phi`, `beta`, `W_6d`, `W_8d`, `W_10d`, the Heat
  ramp, the DoT shares, Cold's `kappa`. Through `p`, `kappa`, `tau` they move `C`, `critOnCrit`, the crit-gated
  forced procs and (Tau only) every natural proc rate. Puncture procs exist on most weapons, so the crit average
  cannot be treated as constant.
- **The moving list does not depend on the enemy** (proven), apart from the Overguard and boss flags of Cold. An
  all-rounder set fights the same build on several enemies over the same time grid.
- **Pools are not a sufficient statistic on their own** (proven, section 3): the lists and the order matter.
- **Not monotone, not convex** in any stat (docs; the formula shows why: tiers floored at 0, Gas `kept`, proc shares
  that a new damage type dilutes, Enervate, the reload boundaries in `P`, Cold's freeze cycle).
- **The damage scalar** `D` scales direct damage and `dotSeed` alike but not the armour floor, the `+1` of a tick,
  `plusOne` or `procDamage`: "time to kill is one curve at H / D" is not exact.

## 3. Where a mod's value depends on the other mods (decides S1)

Read from `build.ts`. "Tail" means: computed after the pools are complete, from the pools.

| # | Where | What it reads | Kind |
|---|---|---|---|
| 1 | `amplifyFor` | how many mods of the same set are equipped | the mod's value changes with the count |
| 2 | `setValue` (Gladiator, Vigilante) | pieces of the set, the Warframe's included | tail, a step function of the count |
| 3 | `perStatusType` (`resolveCounted`) | the status types the whole build causes, from a first pass | second pass; pools linear in the count |
| 4 | `resolveGated` | whether the first pass crits or procs a type | a source is set to 0 and the build resolved again; not iterated |
| 5 | `on_energy_depleted` | the Ammo Efficiency pool and multipliers gathered before it | amps only |
| 6 | `reloadGate` | base stats, a battery arcane, `reloadedAgo` / `reloadFight` | not the other mods, but the fight loop changes it (`settleReloads`) |
| 7 | `motovoreWheel` | the largest of three physical pools, then writes fire rate or status chance | tail, one weapon |
| 8 | `compressionOf` | the blast radius pool, writes Ammo Efficiency | tail |
| 9 | `platedRoundOf`, `finalFactorOf`, Enervate, next-shot blend, `gatedCritOf`, `doughtyOf`, `impactProcsOf` | several final numbers | tail |
| 10 | `physicalLeads` / `pairTau` | the first positive physical mod or riven in source order | order, beyond the elements |
| 11 | `elementBonuses` / `pairElements` | slot order; entries of 0 or less dropped one by one | a list, not a sum |
| 12 | `timed ??=` | the first timed effect in source order | first wins |
| 13 | `rivenSlot` | where the riven sits among the sources | order |
| 14 | every `addTo` | the order of the sources | floating point only (section 5) |

Not dependent on other weapon mods (read): `firstShot` (unmodded magazine), Necrophagic Vigor (frame health), combo,
bow, heavy and Motovore factors, the direct share, `checkModFits` (an incompatible pair only warns).

**What the mirror on `research/group-bound-riven` already has** (read): one vector per mod over 28 pools as
`plain` (most), `low` (least) and `perType`, its base elements in order, guaranteed procs, the fire rate lock. It
refuses ("opaque") Necrophagic Vigor, ammo mods, timed, form, base and crit-gated effects, every `mult`, `convert`
and read `flat` effect, flat base damage, Impact procs, on-reload conditions, conditional effects outside eight
pools, conditional or negative elements, Tau. It is a pair of bounds, not the exact value, and its own appendix
(C, 10.1) says nothing ties it to `build.ts` mechanically except a key list. The GPU pre-filter (`gpu-model.ts`) is
a third copy of "a mod is a vector of additive channels", exact neither (it is a proxy by design).

## 4. Shortcuts, ranked

### S2. Price a step from per-fight constants: first

**Statement.** For a fixed build, enemy and options, `hitOnce(at, span, firing, beam, coldBonus).layerDps` equals a
function of the moving list of section 2 with every other subexpression worked out once per fight.

**Status: proven exact, also in floating point, under one rule**: only whole subexpressions of the code's own
evaluation order are worked out ahead (JavaScript multiplies left to right, so in
`landed * (1 + healthMod) * (1 - dr) * viral` the product `landed * (1 + healthMod)` may be kept, while
`(1 - dr) * viral` may not be formed first). Then every float operation has the same operands as today, so the
result is the same bit for bit. The argument is "same operations", which needs no mathematics; what had to be checked
is which inputs each term has, and that is section 1.3. It is not built, so "proven" covers the claim, not an implementation.

**What it replaces.** The per-step `hitOnce` in `progress` and `killIn`, the two or three in the ceilings, where
only `layerDps` (and `dot`) is read.

**Operation counts (estimates from reading, one step, three damage types, two DoT types, no Overguard):**

| | Today | With S2 |
|---|---|---|
| Float operations | 600 to 1,000 | 250 to 450 |
| Objects allocated | 40 to 60, among them 1 to 3 copies of the whole build (about 90 fields: `withSteadyCrit`, and `{ ...build, forcedProcs }` in `computeDot` on every call) | 0 |
| Lookups by string key | 40 to 60 (`healthModifier` three times per type, `shieldTakes`, timing tables) | 0 |
| Square roots, exponentials | `sqrt` once per DoT type plus once, 3 to 5 `exp` | 1 `sqrt`, 2 to 3 `exp` |
| Proc-rate passes (`procRates` + `arcaneProcRates`) | 3 to 4 | 0 without Tau and crit-gated procs, else 1 |

The windows and DoT shares (closed forms over `pullsBy`) stay; they are most of what is left. The docs measured
18.6 KB allocated per priced hit and, for #376, 8% less CPU from 16% less garbage.

**Expected gain: not known.** No profile gives `hitOnce`'s share of the walk. If it is 40% to 50% (what is left
beside resolving on Hek, less the bounds) and a step becomes 2 to 3 times cheaper, the walk takes 0.67x to 0.8x the
CPU. Both inputs are guesses.

**Correction: the guess of 40% to 50% was wrong for half the weapons.** S2 has been built since
(#498, measured): walk CPU
0.83 on Hek, 0.76 on Nikana Prime, 0.75 on Paris Prime, but 0.96 to 1.03 (noise) on Soma Prime, Ignis Wraith and
Tonkor. The reason given there: on Soma Prime and Tonkor the steps are only 4% to 5% of the walk, resolving is 38%
and the run bound 21% to 30%. So "S2 first" was right for three weapons and worth nothing for three, and the largest
part of a walk is what every slot order pays before any fight: its resolve and its bound. Sections 11 and 12.9
start from that.

**S2b, for all-rounder sets (proven exact, same argument):** the moving list is the same for every enemy of the set
at the same step, so it is computed once per step and each enemy only does its own 30 or so operations. Sets gained
nothing from #494 because they are "fought five times"; this is the part that is repeated. Gain not known.

**Where it fails or needs care.**

- Puncture, Cold, Tau: `C`, `critOnCrit` and the rates are recomputed per step. Tau and crit-gated forced procs
  need one proc-rate pass a step (Encumber, Debilitate and `impactHitRatio` are not linear in status chance).
- Overguard: a second crit average.
- Attenuation, `targets > 1`, the room's trace, the mission room, `simulate`: keep the old path.
- `src/web/gpu-search.js` mirrors `hitOnce` by hand and is not touched, because no number changes.
- It is different from the dropped memo tables (those looked values up; this does not compute them) and from the
  dropped "less garbage" (that was judged by the collector's 5% to 7% alone). It is still mostly engineering.

### S1. Collect the effects from a precomputed list: second

**Statement.** For a walk, each source (a mod at its rank, the weapon's traits, an arcane, ...) is turned once into
a list of `(pool or list, value)` steps for each stack count, set-piece count and status-type count that occurs; a
resolve replays the lists of its sources in today's source order and then runs today's tail unchanged.

**Status: proven exact in real numbers and in floating point if the replay keeps the order and the per-effect
product chain of `scaledEffectValue`**, for sources whose effects are outside rows 5 and 6 of section 3; those fall
back to today's code. Rows 1 to 4 become keys of the list or stay as today's extra passes. Rows 7 to 13 are untouched
(tail and lists). It is not the "one vector per mod, summed" that the first notes had in mind: that version is
**false** (section 5).

**What it replaces.** The decisions around each addition in `collectEffects` (11% to 14% of the walk's CPU by
performance_research.md section 5): `conditionStacks` with its string splits, a regular expression per effect
(`RELOAD_CONDITION`), map lookups by string key, `noteConditional`'s object copies. Which of these carries the cost was
not profiled. And part of
`gatherSources` (6%): every source but the mods is the same for every set of a walk. The additions themselves stay,
about one per effect.

**Expected gain (estimate):** at most 17% to 20% of the walk's CPU on Hek and Nikana Prime, more likely 10% to 15%
(0.85x to 0.9x), less where a slot order needs about one pass (Soma Prime, Paris Prime). The same saving applies to
the extra resolves of `atFullStacks` and of the fights at other stack counts.

**Honest overlap with the docs.** Appendix E rejects "incremental re-evaluation when one mod changes" because
`resolveBuild` was 0.035 ms of about 1 ms then; section 6 drops "Gray code order" for the same reason. Section 5 of
the same file now puts resolving at 43% of the walk. S1 is offered only because that reason no longer holds; if the
owner reads those two rows as final, drop S1. It is also not "keep a block's resolved builds" (that kept results;
this makes each resolve cheaper).

**Cost to weigh.** It would be the fourth description of what a mod does (`build.ts`, the mirror, the GPU model).
It only makes sense inside `build.ts` itself, as a split of `collectEffect` into "prepare a source" and "apply it",
so there is still one source of truth.

### S3. One curve for builds that differ only in the damage scalar: not worth it (not checked further)

Not exact (section 2), and few sets differ in base damage alone.

### S5. Windows shared between sets with the same firing numbers: low (not checked)

The grid depends on the time alone and the windows on fire rate, magazine, reload, ammo cost, spool, phase and
status duration. Many sets share those. But a keyed lookup is what the docs found to cost as much as the work, and
`pulledWithin` is 3.7% of the allocations. Only inside S2b, where the index is the step number, is it free.

## 5. Counterexample attempts against S1 and S2

**Against "pools can be summed in any order" (S1, naive form): found.** Serration +1.65, Heavy Caliber +1.65 and
Primary Merciless at 12 stacks (0.3 x 12) into `baseDamage`: the mods first, then the arcane, as today, gives
6.8999999999999995; the arcane first gives 6.9. Likewise 0.6 + 0.8 + 0.9 gives 2.3 or 2.3000000000000003 by order.
So a pre-summed vector for the fixed sources, or sums along the walk's tree, change the last bit of `damageBonus`
and with it every damage number and the score.

**Does the last bit matter? Yes.** Scores are compared exactly; a set's slot orders tie on `===`; the project's
acceptance check for a performance change is "the same builds and scores". Two builds that are equal in real
numbers are ordered by rounding today, and a different rounding can order them the other way. That is not a worse
build, but it is a different kept list and it fails the check. And through quantization one bit can become a whole
step (1/32 of the modded base on one type) where a type sits exactly on a half (section 1.2; no real case found).
**Consequence: both shortcuts must keep the code's operation order.** Any version that regroups is an approximation.

**Against "a mod is one vector" (S1, naive form): found, three ways** (rows 1, 3, 4 of section 3): an amplify set
changes a mod's values with the piece count; a per-status-type mod's value depends on the types the rest causes; a
source that never triggers is zeroed after a first pass.

**Against "pool sums are enough": found.** Base elements are a list: each entry of 0 or less is skipped on its own
(`pairElements`), so a +90% and a -50% entry of one element give +90%, not +40%; and the first appearance fixes
the pairing. (Whether a riven can carry a negative base element was not checked.) The Tau lead and the timed effect
are first-wins.

**Correction:** it is settled for rolled rivens. `riven.ts` `rollableStats` leaves every stat marked
`noMalus` or `spliced` out of the negatives, and `formulas.md` section 9 names the four elements among the
"positive values only" stats. So the riven picker and the riven search never build one. A riven the player types in
is not checked, so the case can still reach `pairElements` from there.

**Against "linear in the stack count": found at 0.** With 0 stacks the effect is dropped, not added as 0: no list
entry, no map key (`bonusTotals` is read by `enervated`). A replay has to drop it the same way.

**Tried, no counterexample:** a riven with negative stats (the clamps are in the tail), Enervate, Doughty, a crit
multiplier under 1, the gated crit damage (all tail); a gated source (same passes as today, each one a replay).

**Against "regrouping the step's products" (S2, naive form): found.** With arbitrary values
`a (1+m) (1-DR) V C n F` evaluated left to right and as `((1-DR) V) (C n F) (a (1+m))` differ in the last digit
(2556.757432944 against 2556.7574329439994). So `(1 - DR) V` cannot be factored out of the sum over types, and
`C n F` cannot be multiplied ahead: three multiplications a layer stay.

**Against S2's list of moving inputs, by case:**

- Heat: the strip steps are in the grid's breaks; the ramp and the blend read `t` only. Covered.
- Gas: `kept` and `plusOne` read the rates, constant without Tau. Covered; with Tau they move.
- Blast: one tick, own window (0.25 s, 1.5 s late). Covered for `layerDps`; the group's Blast (`blastRateOf`) reads
  `hit.dot`, which S2 must still hand out when `spreads()`.
- Beam: `beta` for direct damage, `seededBeam` inside each DoT share, and `dotBeam = 1` mid-fight. Covered.
- Overguard: second crit profile, Magnetic on the layer. Covered.
- A crit multiplier under 1, a non-crit bonus: inside `C`, recomputed per step. Covered.
- Cold: `kappa` comes from the fight's own timeline, which is fight state, not step state. It stays as it is.
- Attenuation: `min` caps, not hoistable; old path.
- Not tried: the mission room and the simulation (not read).

## 6. What does not work, and why

1. **Fewer operations by algebra** (factoring, pre-summing, a different summation order): changes last bits, and
   last bits decide ties and the acceptance check (section 5).
2. **One vector per mod, summed along the walk** (the first notes' S1): false for sets, per-status mods, gated
   sources, element lists, Tau, and in floating point.
3. **A closed form for the step loop** (S4): inside one magazine the state is piecewise smooth and the exact
   integral exists, but the code's number is a midpoint sum on a fixed grid. It would change scores, like the
   dropped coarse steps and the event-driven simulation (a decision, not an optimisation).
4. **Breakpoints instead of the grid:** same reason.
5. **Monotone, convex or dominance arguments:** the formula has no stat that only helps (section 2); the docs say
   the same and nothing here changes it.
6. **Skipping the extra resolves at other stack counts by linearity:** the pools are linear in a stack count above
   0, the tail is not (clamps, quantization, Enervate), and `atFullStacks` compares whole builds.
7. **Factoring the damage scalar out of the fight** (S3): the armour floor, the `+1` ticks, `plusOne` and proc damage
   do not scale.
8. **Reusing the mirror or the GPU model as the exact resolver:** the first is a pair of bounds, the second a proxy.

## 7. Try first

1. **Before anything: the missing number.** One CPU profile of one shard of a walk (Hek and Soma Prime), read for
   the share of `hitOnce` and its callees, and a count of `hitOnce` calls by caller (`progress`, `killIn`, the
   ceilings, `full`). Half an hour, no code change. If the share is under about 25%, S2 is not worth its size and S1
   goes first.
2. **S2 as a shadow.** Write the step function for the plain case only (one target, no attenuation, no Overguard,
   no room) next to `hitOnce`, and in a test compare its four rates with `hitOnce(...).layerDps` by `Object.is` on a
   few thousand random builds and step times, with a Puncture, a Cold, a Heat, a Gas and a beam build among them.
   One mismatch refutes the hoisting list of section 2. Only then time it, old and new in turns, in CPU time.
3. **S1 as a shadow** (if wanted after 1): replay the prepared lists and compare with `resolveBuild(...).bonusTotals`
   (already on every resolved build) and the three lists by `Object.is` over the sets of one small tree; count how
   many candidate mods need the fallback. If most do, stop.

## 8. Code against the docs

**Magnetic and DoT ticks on shields: the doc sentence is stale, the code is not shown wrong.**

- Code (read): `dotRates` multiplies the shield DoT by `context.magnetic`; `simulate.ts` does the same (lines 904,
  914, 931 at a006c97); the commit message of 0dc6419 (2026-11-05, "Magnetic amplifies shields in the estimate") says
  the GPU proxy got it too.
- Docs: `formulas.md` section 14, first paragraph, says "Magnetic not amplifying them", and the comment on
  `DotEntry.shieldDps` in `dot.ts` says "Magnetic not modelled". Both lines are from 0dc95ee (2026-11-02), three days
  before 0dc6419 added Magnetic and did not touch them. The table further down in the same section 14 says
  "+100%, then +25%/stack damage to shields and Overguard" with no exception.
- Wiki (wiki.warframe.com, read 2026-12-28): Magnetic's status "amplifies damage to the Shields and Overguard of the
  afflicted target by 100%", "Damage Vulnerability provided by Magnetic procs are multiplicative with other damage
  bonuses"; the Damage Vulnerability page: "Because Damage Vulnerability applies to the target and not the player,
  it does not 'double dip' in Damage over Time calculations". Neither page says ticks are left out, and the general
  rule reads as: ticks get it once. Neither says in so many words that a Slash or Heat tick on shields is amplified.
- Verdict: no bug shown. Two stale lines of text, corrected together with this note. An in-game check would settle the last doubt.

**Other differences seen** (only sections 1, 3, 6, 11 and the head of 14 were compared):

- Section 6 writes `procs_per_second = fireRate x ...`; the code uses the sustained pull rate (reloads included).
  Wording only.
- Section 6's tick formula has `+ 1` for every type; the code gives Heat, Gas and Blast 0 there and adds the merged
  `+1` apart. The paragraph under the formula says so.
- Section 1's `average multiplier = 1 + cc (cd - 1)` is the simple case; tiers, floors, Vigilante and the non-crit
  bonus are described elsewhere in the file.
- Section 3 (armour) matches the code.
- The other sections were **not checked**.

## 9. Not settled

- `hitOnce`'s share of the walk's CPU, and so the size of S2's gain. **Settled since:** see the
  correction under S2 in section 4.
- How many candidate mods of a real walk would need S1's fallback. **Partly settled:** section 12.1
  counts the mods with a condition, a set, a per-status-type or a multiplying effect: 3 to 12 of the 26 mods of a
  shortlist. Whether each of those needs the fallback (rows 5 and 6 of section 3) or only a key was not counted.
- Whether any weapon and mod put a damage type exactly on a quantization half.
- Whether the overwrite of a given `magneticStacks` / `heatStrip` debuff in `hitContext` is meant.
- Whether Magnetic amplifies DoT ticks on shields in the game (the wiki implies yes, does not say it outright).
- The quick search, the riven picker, the mission room and the simulation were not read; S2 may or may not carry over.

---

# Part two: the whole search (2026-12-28)

Sections 1 to 9 describe one build. From here on the subject is the search around it: which builds exist, in which
order they are looked at, and how often each piece of sections 1 to 5 runs. Read from main at 20d35ee. The words
"read", "proven", "conjecture", "not checked" and "estimate" mean what they mean above; **measured** is a count
from a read-only script (`classify.ts`, `cascade.ts`, not in the repo), or a number quoted from the docs with its place.

Left out on purpose, because other work covers it: one ceiling per mod set over all its slot orders, a cheaper run
bound, skipping simulated final fights (research still running), and the per-fight constants (S2, #498).

## 10. The search as one optimisation problem

### 10.1 Symbols

| Symbol | Meaning | Where it is set |
|---|---|---|
| `W`, `b` | the weapon, and everything the player fixed: buffs, arcanes, Incarnon, riven, debuffs, fire mode | `BruteForceRequest.base` |
| `F`, `x` | the pinned mods in standard slots, and the Exilus mod | `fixedMods`, `pickExilus` |
| `n` | free standard slots: `8 - |F| - (1 if b has a riven)` | `rivenSlot` |
| `M` | the candidate mods: fit the weapon, can change damage, not Exilus, not Conclave, not excluded, not pinned, not clashing with a pinned mod, no plain mod whose Primed version is also there, no aiming-only mod when not aiming, no mod with weak point effects only without head hits (nor a mercy mod without an open mercy kill, nor a throw mod without the throw), faction mods only on request | `searchableMods`, `searchCandidates`, `aimingOnlyMods` |
| `N` | `|M|` | |
| `C` | the shortlist, a subset of `M`, in rank order; `c = |C|` | `shortlist`, `extended`, `addTwins` |
| `beta` | the combination budget, 2,000,000 unless given | `maxEvaluations` |
| `S` | a set of candidates, at most `n` | a node of `runShard`'s walk |
| `L(C)` | the allowed sets (10.2), the leaves of the walk; `Lambda = |L(C)|` | `runShard` |
| `O(S)` | the slot orders tried for `S` (10.3); `Omega = sum over S of |O(S)|` | `elementalOrders` |
| `e_1..e_m`, `w_i`, `best_i` | the enemies of a set, their weights and the best score any build reaches on each | `enemy-set.ts` |
| `K` | kills of a run (default 10) | `HitOptions.kills` |
| `v(S, o, e)` | the value of slot order `o` of set `S` on enemy `e` by the walk's steady estimate | `makeScorer`, mode `steady` |
| `u(S, o, e)` | the same build's value by the step simulation | mode `simulate` |
| `P` | builds simulated per chunk: `max(rerank or max(40 x limit, 200), limit)`; 200 with the default limit of 5 | `rerankPool` |
| `k` | builds the walk keeps: `limit` without simulation, `P` for an enemy set, `min(12,800, 4 P)` for one simulated enemy | `rerankedOrder`, `simulateUntilSafe` |
| `rho` | a riven: 2 or 3 positive stats, at most one spliced, with one negative or none | `enumerateRivens` |

### 10.2 The allowed sets (read: `runShard`, `leafScorer`)

`S` is in `L(C)` when all of these hold.

1. **No duplicates.** `S` is a set; the walk adds candidates in rising index only.
2. **Exclusive mods.** No two mods of `S` name each other in `incompatible` (Serration and Amalgam Serration).
3. **Drawback twins.** A mod that is another mod plus drawbacks (Heavy Caliber, Vicious Spread) is in `S` only
   together with its clean mod, unless the clean mod is pinned or not a candidate (`twinRequirements`).
4. **Capacity and Forma** (`fits`). With `h_m = ceil((baseDrain_m + maxRank_m) / 2)` and the capacity less the Exilus
   mod's drain: with unlimited Forma, `S` fits exactly when the halved costs of `S`, `F` and the riven add up to at
   most the capacity (the first test in `fits` implies that one). With a Forma budget, sets between the two quick
   tests go through `fitMods`: the weapon's polarised slots take matching mods first, the rest pay full or 125%,
   and Forma is spent where it saves most until the drain fits.
5. **Full, or cannot grow.** `|S| = n`, or no candidate at all can be added to `S` without breaking 2 or 4
   (`canGrow`). A set that could take one more mod is not scored.
6. **Required status.** Where the request names damage types, a build without one of them scores `-Infinity`.

Every candidate is at its top rank; a pinned mod at the rank given. The Exilus mod is not part of `S`.

Consequences that are easy to miss (all read, none new as a bug):

- **Rank is not a variable.** A lower rank that would let a ninth point of capacity fit is not searched.
- **A smaller set is not searched when a larger one fits** (rule 5). The quick search does try dropping a mod
  ("sometimes seven mods beat eight", `improveSlot`); the brute force does not. In the four trees counted in 12.8 no
  leaf was short, so there the rule only says "eight mods".
- **The rule 3 twins cut a third of the tree** where a twin is on the shortlist: 319,770 of 1,562,275 sets on Hek,
  319,750 on Paris Prime, none on Nikana Prime (measured, 12.8).

### 10.3 Slot orders (read: `element-orders.ts`)

Let `d(S)` be the number of different base elements among the mods of `F` and `S` (innate elements are not
counted), and `p(S)` the number of physical types those mods add that the attack has, when a Tau mod is among them.

- `d < 2`: one order, the mods as they come (pinned first, then candidates by rank).
- `d >= 2`: the elemental mods first, grouped by element, in each order of the elements that gives a different set of
  combined types once the innate elements follow; then the other mods in their own order. That is 1 order for
  `d = 2` and 3 for `d = 3` or `4` (proven by listing the pairings: with three or four elements there are three
  ways to split them into pairs, with two there is one).
- With Tau and `p >= 2`: each of those orders once more for every other physical type that could lead: times `p`.

So `|O(S)|` is 1, 3, or up to 9 with Tau, and without Tau

`Omega = Lambda + 2 x (number of sets with d >= 3)`.

Measured on four 26-mod shortlists: 1.82 to 2.22 orders a set (11.3).

What the orders do **not** cover (read; consequences not checked): the first timed effect in source order wins (row
12 of section 3), and every pool is summed in slot order in floating point (row 14). Two orders with the same
pairing can therefore differ in the last bit, and the search looks at one of them, the first by the candidates'
rank order. "The best slot order" is exact over pairings and Tau leads, not over all 8! arrangements.

### 10.4 One run as a recursion (read: `fightRun`, `nextKillStacks`)

For a resolved build the run of `K` kills on one enemy is a recursion on a small state: the magazine phase `phi`
and one stack count `s_i` per on-kill source the run earns.

- `T_j = tau(phi_j, s_j)`: the length of fight `j` (section 1.4), priced again at the fight's mean stacks when it
  outlasts a stack timer.
- `phi_{j+1} = (phi_j + T_j) mod cycle`, `s_{j+1,i} = min(cap_i, max(0, s_{j,i} - floor(T_j / timer_i)) + 1)`.
- `phi_1 = 0`, `s_1` = the stacks the request starts with.
- A trigger that never reloads and earns no stacks fights one fight and reports it for all `K` (melee, most beams).

The stack counts are not a choice of the search. They are a state of the run. Each different stack vector met costs
one more resolve of the build (at most `K` of them, plus one for a fight priced at its mean).

### 10.5 The objective and the tie rule (read: `objectiveValue`, `makePricer`, `keepTop`, `byScore`, `priceBlock`)

With `tie(o) = 1 - 1e-9 x sum over the mods of o (pinned and chosen, not the Exilus) of (baseDrain + maxRank + 100 x number of drawback effects)`:

| Objective | `v` on one enemy | Never kills |
|---|---|---|
| ttk | `(1 / max(mean T, 1e-9)) x (1 + 1e-4 x min(1, log10(1 + damage per shot on health) / 10)) x tie` | `-Infinity` |
| kpm | `60 K / sum T x tie` | `-Infinity` |
| dps | `pools x K / sum T x tie`; for a target that never dies, the rate it is hit at | a rate, not `-Infinity` |
| group | `tie / mean group clear time` | `-Infinity` |
| mission | `room score x tie`; a layout's score is kills per minute `x (1 + 1e-4 x idle seconds / room seconds)`, and the room's is built from the mean over the layouts (`roomScore`; `room.ts` was not read beyond these lines) | `-Infinity` when it damages nobody |

For an enemy set: `V(S, o) = 1 / A`, where `A` is the weighted mean (or the largest) of `best_i / v(S, o, e_i)`;
`-Infinity` when the build fails on any enemy. A set of one enemy scores `v / best`.

**The search problem, walk part.** Find the `k` best sets of `L(C)` by

`V*(S) = max over o in O(S) of V(S, o)`, the first order among equals,

listed by `byScore`: higher score first; exactly equal scores by the sorted mod names, compared name by name by
code unit; then by the names in slot order. Scores are compared with `<`, `>` and `===` on doubles, with no
tolerance. A build with a score of `-Infinity`, or below `keepAbove`, is not listed.

**The search problem, final part** (simulated searches). One enemy: take the kept list in that order, a chunk of
`P` at a time. For each build simulate every slot order and keep the best (`u*`, first of equals, the estimate's
own order first). Stop when the next estimate times a margin is below the `limit`-th best simulated score so far;
the margin is `max(1.2, 1.1 x the largest u* / V* seen)`. If the kept list runs out first, walk again once with
`k = 12,800`. The result is the simulated builds sorted by `u*`, equal scores staying in estimate order, cut to
`limit`. Enemy set: simulate all `P` kept builds on every enemy, raise each `best_i` to the best value seen, sort
by the set score.

### 10.6 The riven as a variable (read: `riven-picker.ts`, `riven-search.ts`, `formulas.md` section 9)

A riven is one more mod with its own vector. The space searched: every set of 2 or 3 of the weapon's positive stats
with at most one spliced stat, with one negative stat not among them or none; each positive at roll 1.1, the
negative at 0.9 or 1.1; rank 8; drain 16, no polarity. With `a` positive stats of which `a_s` are spliced, and `g`
stats that can be negative:

`rivens = sum over the allowed sets R of 2 or 3 positives of (1 + number of negatives not in R)`,
`allowed sets = C(a, 3) + C(a, 2) - (sets with two or more spliced stats)`.

Measured in the docs (performance.md, "#351, riven layouts"): 193,546 rivens in 36,275 effect groups on Soma Prime
and Hek, 50,757 in 14,963 on Nikana Prime. An **effect group** is a class of rivens whose stats do the same to the
score here (`damageKeys`: stats that do nothing are dropped from the key), scored once.

The riven search is **not** an optimisation over (riven, mod set) pairs. It is a fixed recipe: the plain brute
force; then at most `rivenRounds` (2) rounds, each scoring every group in the best build so far (the picker, per
enemy) and running one brute force with the riven pinned for each of at most `2 x rivenRuns` (16) shortlisted
rivens, a riven with a base element counting twice (first and last in the elemental order), each with the budget
`max(1000, ceil(beta / length of the first list))`.

### 10.7 Outer choices

- **Arcanes** (`chooseArcane`): the quick search ranks the arcane sets; the best 3 get a brute force each.
- **Fire mode** (`bestMode`): one brute force per attack of the weapon. Exact over the modes.
- **Enemy set**: one single-enemy brute force per enemy whose `best_i` is not known, then the set's own.

### 10.8 Exact and heuristic

| Step | Exact? | Why |
|---|---|---|
| Top `k` of `L(C)` by `V*` with the tie rule, given `C`, `x`, `b` | **exact** (proven in the docs: formulas.md section 14, pruning.ts) | every build dropped is proven below the floor or below another order of its own set |
| Which mods are in `M` | rule | `searchableMods`; Primed versions only; aiming-only mods out, and weak point, mercy and throw mods where they cannot count (`canCount`). Effects the engine counts but no search tries: `LEFT_OUT_TARGETS` |
| The Exilus mod `x` | **heuristic** | picked once on the greedy seeds (`pickExilus`), not per set |
| The shortlist `C` when `C(N, n) > beta` | **heuristic** | 10.9 |
| Rank and "full or cannot grow" (10.2) | restriction | not searched |
| One order per pairing (10.3) | exact in real numbers over pairings; not over arrangements | timed first-wins and float order are not searched |
| `v` against `u` | **heuristic** | the steady estimate ranks, the simulation decides only among the builds kept; the margin is learned, not proven |
| The widened walk and its cap of 12,800 | heuristic | past the cap the order is reported as not confirmed |
| `best_i` of an enemy set | heuristic, then repaired | from single-enemy searches with their own shortlists; raised when the set search beats it |
| Arcane sets, riven shortlists and rounds | **heuristic** | the quick search and the picker choose what gets a brute force |
| Riven rolls | restriction | perfect positives, two rolls of the negative, drain 16 |

### 10.9 The shortlist (read: `planSteps`, `shortlist`, `rankValues`, `extended`)

1. **Seeds.** For each enemy the quick search (greedy fill, local search, 3 restarts; plain model) gives its best 3
   builds; the distinct ones are the seeds, `s` of them, at most `3 m`.
2. **Exilus.** The Exilus candidate whose best seed score is highest.
3. **Rank.** A mod's value is the best score, by the walk's own scorer, of a seed with the mod put into each of its
   slots in turn (or added, if the seed is short). `M` is sorted by that value.
4. **Cut.** If `C(N, n) <= beta` the shortlist is all of `M` and the search is exhaustive. Otherwise `c` is the
   largest size with `C(c, n) <= beta` (26 for `n = 8` and the default budget: `C(26, 8) = 1,562,275`,
   `C(27, 8) = 2,220,075`), and `C` is the seeds' mods, the two best mods of each base element, and the best-ranked
   others up to `c`. A given `pool` replaces `c` and ends the planning here.
5. **Extension.** One quick search in the steady model per enemy, and one per enemy and per left-out mod with that
   mod forced in (a twin with its clean mod). Of the builds found, the best 3 that beat every seed, and the best 3
   from twin anchors, add their mods to `C`. The budget does not limit this step.
6. **Twins.** The clean mod of every twin on the list is added.

The budget counts `C(c, n)`, not the sets that exist. The real tree is smaller and its orders are more (11.3).

## 11. Each phase as an operator, with its count

Units: `R` = one pass of `resolveOnce`; `H` = one `hitOnce`; `B` = the exact run bound of one slot order
(`makeRunBound` -> `fewestRunSeconds`): one `resolveBuild`, the on-kill caps (up to two more), one `H`, one
`hitContext` and 24 rounds of arithmetic; `Q` = one quick search, at most 12,000 scored builds (`budget`); `G` = one
simulated run (17,000 to 25,000 steps, appendix E). Since #509 a kill that repeats an earlier one of its run
costs only the replay of its trigger: nine kills of ten for melee without on-kill stacks, about half for most guns, none for bows.

### 11.1 The operators

| Phase | Takes | Gives | How often its unit runs |
|---|---|---|---|
| Seeds (`greedySeeds`) | `M`, each enemy | `s <= 3 m` seed sets | `m` `Q` in the plain model |
| Exilus (`pickExilus`) | the seeds, `X` Exilus candidates | `x` | `(X + 1) x s` scores |
| Rank (`rankValues`) | `M`, the seeds | an order on `M` | at most `N x s x n` scores, each a whole run with no floor to stop it |
| Cut (`shortlist`) | the order, `beta` | the first `C` | arithmetic |
| Extension (`anchoredBuilds`) | the left-out mods (`A` of them, 0 when the seeds fill the list or a `pool` is given) | at most 6 more builds' mods | `m x (1 + A)` `Q` in the steady model |
| Walk (`runShard`) | `C` | the sets of `L(C)` in blocks of 65,536 | on each of `t` threads, every feasible set of up to `n` mods: at most `t x sum over j <= n of C(c, j)` fit checks |
| Bound (first loop of `priceBlock`) | a block | a proven least run time for every order | **`Omega` times `B`: every order of every set** |
| Best first (second loop) | the orders sorted by that time | the kept list | `pi` priced orders, `pi <= Omega`; it stops at the first order whose least time the floor does not allow |
| Run (`fightRun`) | one priced order | `v`, or "given up" | up to `K` fights; a run priced to the end was 240 to 500 `H` (appendix E) |
| Re-rank (`simulateUntilSafe`) | the kept list | `u*` for a prefix of it | `J x P` builds, each at most `|O(S)|` `G` (a later order is stopped once it cannot beat the build's best), `J >= 1` chunks |
| Widened walk | `k = 12,800` | a longer kept list | the whole walk once more, bounds included (appendix E: "repeats the whole walk") |
| Enemy set | `m` enemies | `best_i`, then the set's builds | `m` whole searches with `limit` 1, then one more whose priced orders fight up to `m` enemies and whose `P` kept builds are simulated on all `m` |
| Arcanes, fire modes | | | times 3, times the number of modes |
| Riven picker (`rivenPicker`) | a build, the groups | a row per group | groups `x` rolls of the negative (1 or 2) `x` slots (1 in the riven search, else one per replaceable mod) `x |O|`, plus element swaps |
| Riven search | | | 1 plain search, then per round `m` pickers and at most 16 searches with a pinned riven; at most 2 rounds |

### 11.2 The walk in one line

`CPU(walk) = Omega x B + (runs priced: 80 to 500 H each) + t x (tree nodes)`,

and after best first (#432), the checks after every kill (#427) and the cheaper resolve (#494) the first term is
the large one where most orders lose: on Soma Prime and Tonkor resolving is 38% of the walk, the run bound 21% to
30% and the fight steps 4% to 5% (measured, performance.md #498). Before #432 the first loop did not
exist: an order was resolved, bounded and priced as the tree came.

This is the fact the rest of this part turns on. **A proven bound is worked out for `Omega` orders so that a few
thousand of them can be priced.** Appendix E's work table (tree order, before #432) already had 51% to 93% of the
orders refused before a fight; best first can only raise that share.

### 11.3 Real sizes (measured, `classify.ts`, main at 20d35ee, Bombard 150 Steel Path, ttk, `pool: 26`, capacity 60)

| | Hek | Soma Prime | Nikana Prime | Paris Prime |
|---|---|---|---|---|
| Searchable mods (before the Primed rule) | 59 | 55 | 52 | 54 |
| `C(26, 8)`, what the budget counts | 1,562,275 | 1,562,275 | 1,562,275 | 1,562,275 |
| Sets the walk scores, `Lambda` | 980,558 | 885,666 | 960,550 | 980,628 |
| `Lambda / C(26, 8)` | 0.628 | 0.567 | 0.615 | 0.628 |
| Refused by the twin rule alone | 319,770 | 294,574 | 0 | 319,750 |
| Sets with 0, 1, 2, 3, 4 mod elements | 2,079 / 59,466 / 320,956 / 450,394 / 147,663 | 7,359 / 108,988 / 355,686 / 334,524 / 79,109 | 13,073 / 149,488 / 405,348 / 325,872 / 66,769 | 9,867 / 130,988 / 399,126 / 358,476 / 82,171 |
| Slot orders `Omega` (Tau not counted) | 2,176,672 | 1,712,932 | 1,745,832 | 1,861,922 |
| Orders a set | 2.22 | 1.93 | 1.82 | 1.90 |
| `Omega / C(26, 8)` | 1.39 | 1.10 | 1.12 | 1.19 |
| Sets shorter than 8 mods | 0 | 0 | 0 | 0 |

So a default search works out 1.7 to 2.2 million bounds, about the number the budget names, although it visits
only 57% to 63% of the sets the budget counts. `Omega = Lambda + 2 x (sets with 3 or 4 elements)` holds in all four
(proven in 10.3, and the numbers agree).

## 12. Structure of the whole search, and what each idea gives

Every idea is held against the rule: the same builds, scores and ties. Each has a statement, a status, the
counterexample tried first, a count, and where it fails.

### 12.1 A set as a point: which mods enter through one sum

**Statement.** Call a mod **plain** when every effect of it that can change damage is unconditional, adds (`op:
add`) to a scalar pool (not an `element` entry), is not per status type, not flat, not a base add, not timed, not
an ammo buff, not scaled by the combo, and the mod belongs to no set. Fix the weapon, the base, the non-plain mods
of a set and the slot order. Then in real numbers the resolved build is a function of the vector `a(S)`: the sum of
the plain mods' values, one coordinate per pool.

**Status: proven in real numbers** from 1.1 and 1.2 (a plain mod only adds into `sigma`, and everything after reads
`sigma`). **False in floating point** (section 5: the order of the additions changes the last bit).

**Count (measured, `classify.ts`).** How the searchable mods and the 26 of a shortlist split:

| Kind | What it is | Hek: all / shortlist | Soma Prime | Nikana Prime | Paris Prime |
|---|---|---|---|---|---|
| element | adds a base element (a list entry, section 3 row 11) | 13 / 11 | 11 / 9 | 10 / 8 | 11 / 9 |
| of all element mods, those also feeding a scalar pool (the 60/60 mods) | | 6 of 13 | 5 of 11 | 4 of 10 | 5 of 11 |
| shaping | adds a physical or combined type | 10 / 3 | 9 / 1 | 10 / 0 | 9 / 2 |
| special | a condition, a set, per status type, a multiplier, a forced proc, a conversion, combo scaling | 14 / 3 | 16 / 6 | 19 / 12 | 16 / 5 |
| plain, one pool | Serration, Split Chamber, Point Strike | 18 / 8 | 15 / 7 | 9 / 4 | 15 / 8 |
| plain, several pools | Critical Delay, Hammer Shot, Vile Acceleration | 4 / 1 | 4 / 3 | 4 / 2 | 3 / 2 |

The plain mods touch about ten pools (base damage, multishot, crit chance, crit damage, status chance, status
duration, fire rate, magazine, reload, blast radius).

**What it means.** Only 6 to 10 of the 26 mods of a shortlist are plain. A set is a point in a ten-dimensional
space only after the other 16 to 20 mods are fixed, and those are the ones that make the tree large: there are at
most `2^10 = 1,024` different plain parts, against 0.9 to 1.0 million sets. On a melee weapon (Nikana Prime) nearly
half the shortlist is special. **The picture "a build is a few sums" describes a third of the choice.** Every idea
below that needs it inherits this limit.

**Where it fails.** The classification is by the effect fields; a mod that looks plain but is read by a tail rule
(Motovore's wheel, row 7 of section 3) would be misfiled. Not checked mod by mod.

### 12.2 Symmetries and equal sets

**Already used by the code** (read): one slot order per pairing (10.3); rivens merged into effect groups; a twin
only next to its clean mod; the plain version dropped when the Primed one is a candidate.

**Tried: two different sets with the same sums.** They would score the same in real numbers (12.1), up to the tie
factor. For that, two groups of plain mods must add up to the same vector. Looked for in the value lists of the
Hek and Soma Prime (measured; the lists of the other two were not printed): the only equal values inside one pool are the twins (Serration and Heavy Caliber 1.65,
Point Blank and Vicious Spread 0.9), which rule 3 of 10.2 already handles, and no two values of a pool add up to a
third. Mods with several pools were not searched. **Verdict: nothing left to merge**, and in floating point two
such sets would not be bit-equal anyway.

**Tried: relabelling the elements.** No symmetry: each element has its own modifiers, combinations and status.

### 12.3 Decomposition by the type part ("elements first")

**Statement D1 (proven in real numbers, from 1.2).** Let the **type part** `T(S)` be the mods of `S` that change
which damage types the build has or their proportions: element, physical and combined-type mods, conversions, base
adds, flat base damage, the Tau lead. For two sets with the same type part in the same slot order, the quantized
damage vector before the damage scalar is the same integer vector `z(T)` times `q = baseTotal x D / 32`. The two
builds deal the same mix of types and differ only in scalars.

**Statement D2 (proven in real numbers, given D1).** Within such a class, for the members whose status chance is
above 0, the set of status types the build causes and each type's share of the status rolls are the same.

**Why it matters.** The docs name two causes for "more of a stat can hurt" (formulas.md section 14): a kill that
moves to another phase of the magazine, and a new or larger damage type that takes status rolls from the others.
Inside a class the second cause is gone. This is the cleanest split of the problem that the formula offers.

**Count (from 11.3 and 12.1).** Element and shaping mods on the shortlist: Hek 14, Soma Prime 10, Nikana Prime 8,
Paris Prime 11. (Special mods that also change the types, such as conversions and forced procs, would split the
classes further; they were not counted apart.) Type parts from those mods: at most `sum over j <= 8 of C(14, j) = 12,911` on Hek, 1,013 on Soma Prime, 256 on Nikana Prime, 1,981 on
Paris Prime; so about 76, 874, 3,752 and 495 sets a class on average. Anything that is a function of the class
could be worked out that many times less often.

**What a class shares, exactly, and what that saves.**

- *The status-type count and the gates.* `resolveCounted` resolves once with a count of 1 only to learn the count,
  then again with it; `resolveGated` resolves again when a source can never trigger. On Hek that is 3.27 passes a
  slot order, on Nikana Prime 1.65, on Soma Prime 1.04 (performance.md #494). **Conjecture:** for a class with no
  arcane procs, the count of the first pass is a function of the class and of the sign of the status chance, so the
  first pass can be skipped for all members but one. The missing step: per-status-type effects must be shown to
  change only scalars (base damage, crit, multishot), never a type's presence. **Estimate:** up to one pass in three
  on Hek, so at most about 10% of the walk there, nothing on Soma Prime.
- *The pairing and the integer vector `z`.* "The damage" is 6% of the walk (performance_research.md section 5).
  Reusing `z` gives the same bits only where no type sits within rounding of a half step, which a guard can test
  once per class (section 1.2 left the data unsearched; still **not checked**).

**Counterexample tried against D1 and D2.** A plain mod with a negative base damage large enough to make the bucket
0 or less sets `D = 0`: every type vanishes, and with it the status types. So the class invariant needs `D > 0`,
which is one comparison. A status chance of 0 or less empties the natural types: that is the condition in D2.
Per-status-type effects feed the count back into the pools: that is the missing step above. Quantization at an
exact half: the guard.

**Verdict.** Exact, modest (**estimate: 5% to 15% of the walk on Hek and Nikana Prime, 0% to 6% on Soma Prime**),
and it needs the mods classified by what they touch, which would be one more description of a mod beside
`build.ts`, the mirror and the GPU model. It overlaps with S1.

### 12.4 The score inside a class: monotone, quasi-concave, bounded?

Fix a class and a slot order; write `Phi(a)` for the score as a function of the plain sums.

**Monotone: conjecture at best, and of little use.** For a run of several kills the docs have counterexamples for
fire rate, magazine and reload inside what is a class here (phase shifts: up to 6.4% in the estimate). For one fight
(one kill, or a trigger that never reloads and earns no stacks, 10.4) the survey in formulas.md section 14 found no
drop for damage, multishot, crit, status chance, fire rate, magazine or reload, "left over: under 0.1%". A leftover
of 0.1% means the exact statement is false as the code stands, and a rule with a margin of 0.1% would still need a
proof nobody has. And 12.5 shows what it would buy.

**Quasi-concave: refuted by the formula itself.** Take the simplest model the code contains: burst damage
`(1 + sigma_D) x (1 + cc (cm - 1))` with `cc = cc0 (1 + sigma_cc)`, `cm = cm0 (1 + sigma_cd)` (formulas.md section
1). With `cc0 = 0.05`, `cm0 = 2`: the point (damage +35.7%) scores 1.425; the point (crit chance +150%, crit damage
+120%: Point Strike and Vital Sense) scores 1.425; the point halfway between them scores `1.1786 x 1.1925 = 1.4055`,
which is lower than both. So the set of points at least as good as a given one is not convex, a local search can
stop between two better builds, and no "climb to the top" argument is exact. The code says the same in words:
"Vital Sense is worthless alone and essential next to Point Strike" (`planBruteForce`). Worked by hand, not run.

**Bounded variation: no.** A margin of the kind "a build close to a priced one scores within x%" fails on the
reload: one more reload in a kill moves the time by a whole reload (Soma Prime 18.3 s against 15.8 s, formulas.md
section 14), and the coarse-step attempt found the same jumps (up to 13.6%).

### 12.5 Dominance between sets, Pareto fronts, convex hulls

**Statement tried.** If `a(S) <= a(S')` in every pool and the rest is equal, then `S` scores at most `S'`.

**Status: it would need 12.4's monotonicity, which is not there. And even granted, it collapses (proven for plain
mods with one pool each and positive values).** Both sets have `n` mods. If `S'` is at least `S` in every pool, then
in every pool `S` uses, `S'` has at least as much. Mods of one pool differ only in size, so `S'` is `S` with some
mods replaced by larger mods of the same pool. That is dominance between mods, which the docs measured at 0 to 2
mods a weapon.

**Count (measured).** Pairs of plain mods in the same pool, over all searchable mods: Hek 11, Soma Prime 6, Paris
Prime 6, Nikana Prime 3. Most are a mod and its Primed version (already dropped), a twin pair, or an exclusive
pair. What is left agrees with the docs' 0 to 2.

**Convex hull.** Only the corners of the hull matter when the objective is linear, or at least quasi-convex, in
`a`. It is neither (12.4), and with 6 to 10 plain mods there are too few points for a hull to thin out.

**For the group bound's inner nodes** a hull or an exact allocation (how many free slots go to which pool) would be
tighter than taking every pool at its best at once. **Not worth building (estimate from the docs' own numbers):**
appendix C section 12 says the questions cost 1 to 2 s of a 40 s walk and "asking at more depths changes nothing".
A branch refused higher up only saves the leaf questions below it.

### 12.6 The knapsack view

**Statement (proven for an idealised model only).** If the score were a product of one factor per group of pools,
`Phi = product over g of phi_g(a_g)`, with every mod in one group, then the best set of `n` mods is a resource
allocation: for each group and each count `j`, the best `j` mods of that group (by trying the subsets of the group
alone), then a small table over the groups for how many slots each gets. With 26 mods in five groups of about
five that is 160 group evaluations and a table of `5 x 8^2` steps in place of 1.5 million sets; the best `k` sets
come out of the same table with a heap. Capacity is a second knapsack dimension.

**Why it is not exact for the real score (each read off the formula):** the status effects couple every group
(damage over time is damage `x` status chance `x` crit, and Viral or armour strip multiply the direct damage); 4 to
6 of a weapon's element mods also feed a scalar pool, and 1 to 3 plain mods of a shortlist feed several (12.1); the run of
kills couples everything through the phase (10.4); quasi-concavity fails even inside one group (12.4).

**Use.** None for the exact walk. It is a model of the kind the GPU pre-filter already is. It could rank mods for
the shortlist, which is heuristic already, but a different shortlist is a different result and can be worse, so it
is not offered here.

### 12.7 Meet in the middle

**Statement tried.** Split the candidates into two halves, list the half-sets of each, and combine only the pairs
that can reach the floor.

**Status: does not work for the score; proven for counting only.** It needs the score, or a bound on it, to be a
sum (or product) of a term from each half. The real score is not. A proven bound that is monotone in the pools (the
mirror's) is a function of about ten sums; finding the pairs above a threshold is then a range search in ten
dimensions over at most a few thousand half-sets, which is no cheaper than forming the pairs. Splitting by pool
group instead of by index would make a product-form bound separable, but only for mods with one pool, and the
status terms of the bound are sums of products across groups. For **counting** feasible sets it works, and 12.8 is
simpler.

### 12.8 Generating functions: counting the tree without walking it

**Statement (proven; standard).** With unlimited Forma a set fits exactly when its halved costs add up to at most
the capacity left (10.2, rule 4), so the allowed full sets are counted by the coefficient of `z^n` in

`product over components K of ( sum over the valid subsets U of K of z^|U| q^(sum of h_m over U) y^(elements of U) )`,

summed over the powers of `q` up to the capacity. A component is a group of candidates tied by an exclusive pair
or a twin rule (most are single mods, with the factor `1 + z q^h y^e`); `y` records which of the four base elements
occur, as a set, so the count comes out split by `d` and `Omega = Lambda + 2 x (count with d >= 3)` follows.

**Checked (measured, `classify.ts`).** The table product gives exactly the walk's numbers, split by `d`, on Hek
(980,558), Nikana Prime (960,550) and Paris Prime (980,628), in 34,320, 16,189 and 11,463 table steps against about
a million sets walked. The components were pairs and one triple.

**What it is good for.**

- The budget counts `C(c, n)`. The sets that exist are 57% to 63% of that and the orders 110% to 139% (11.3). With
  the exact `Omega` known in microseconds, the shortlist could be sized by the work it really causes. That changes
  which mods are searched, so it is a **decision for the owner**, not an optimisation: a longer shortlist can only
  add builds to the walk, but it costs time and moves the final simulated order.
- Each thread walks the whole tree to find its share of the leaves (`t x` tree nodes). The same table gives the
  number of leaves below any node, so a thread could jump to its share. **Estimate: under 2% of a walk** (the tree
  is a few million cheap nodes a thread); not measured, not worth it alone.
- The progress total is already right: the walk credits a pruned branch with its binomial.

**Where it fails.** With a Forma budget the fit is a placement (`fitMods`), not a sum: the table then only gives an
upper and a lower count. Sets shorter than `n` (rule 5) need their own term; none occurred in the four trees. Tau
orders are not in it.

### 12.9 A cascade of bounds: do not work out the exact bound for orders a cheaper one refuses

This is the one idea of this part with a large possible gain. It is a schedule, not a new bound.

**Where the work is (measured, `cascade.ts`, one best-first block, Soma Prime, 17 candidates, 17,875 sets, 44,157
slot orders, ttk, Bombard 150, 10 kills):**

| Kept `k` | Exact bounds worked out | Orders priced | Priced to the end | Given up in the run | Never priced |
|---|---|---|---|---|---|
| 20 | 44,157 | 752 (1.7%) | 39 | 713 | 43,405 (98.3%) |
| 200 | 44,157 | 1,690 (3.8%) | 363 | 1,327 | 42,467 (96.2%) |

Every order gets a full resolve and bound (`B`), and 96% to 98% of those bounds are only ever used to say "not
this one". (Appendix E has the same tree in tree order with 800 kept, before best first: 38,792 of the 44,157
orders refused right after their bound. Best first cut the pricing further and moved every bound to the front.)

**How sharp would a cheaper bound have to be?** For each order take its exact bound `l2` and ask whether `r x l2`
would still be past what the final floor allows:

| `r` (cheap bound / exact bound) | 1 | 0.8 | 0.67 | 0.5 | 0.33 | 0.25 |
|---|---|---|---|---|---|---|
| Orders still refused, `k = 20` | 98.3% | 96.7% | 94.9% | 91.1% | 81.6% | 73.5% |
| Orders still refused, `k = 200` | 96.2% | 93.4% | 91.1% | 84.6% | 72.8% | 63.4% |

So a bound only half as sharp as the exact one would still refuse 85% to 91% of all orders, and one a third as
sharp 73% to 82%. Most losing builds lose by a wide margin. (One weapon, one tree, a small `k` standing in for the
800 of 0.9 million that a default search keeps; Hek and a larger tree are **not checked**.)

**Statement.** Let `l1(o)` be any proven lower limit on the run seconds of slot order `o` by the steady estimate,
and `l2(o)` the exact bound of today (`fewestRunSeconds`). Replace the two loops of `priceBlock` by one queue
ordered by the best limit known for each order, `l1` at first:

1. Take the order with the smallest limit. If that limit is not below what the floor (or its own set's best order)
   allows, stop: it and everything left is dropped unpriced.
2. If the order has only `l1`, work out `l2`, and put it back with `l2` (or drop it if `l2` is already too long).
3. If it has `l2`, price it as today.

Orders for which nothing is proven are priced at the end, as today.

**Status: proven exact, given that `l1` is a proven lower limit.** The argument is the one in formulas.md section
14, point 7, with "its minimum" read as "any proven minimum": an order is dropped only when a proven lower limit
on its run is past what a floor allowed, floors only rise and never pass the final `k`-th score, so the order's
score is below the last build kept, or below another order of its own set. Every order that is priced is priced
by the same scorer and gets the same bits. The kept list is ordered by `byScore` and the "first of equals" rule,
neither of which looks at the order of arrival. Block size, shards and timing already change how much is priced
and never the result; this is one more such change. The counters `givenUp` and `evaluated` would differ, as they
already do with thread timing.

**Counterexample tried.** (a) An order with a lower `l1` than another but a higher `l2`: it is refined earlier
than needed, which costs one `B` and changes no result. (b) An invalid build, or one without a required status
(`l2` is null): found when refined, or dropped by `l1`; not kept either way. (c) Equal scores across the boundary:
the allowed seconds carry the factor `1 + 1e-9` and the tie nudge (`secondsAllowed`), so a build scoring exactly
the floor is not dropped; unchanged from today. (d) A floor of 0 at the start of the first block: nothing is
dropped until `k` builds are priced, then the queue starts to cut; today's version has the same start but has
already paid every `B` by then. No counterexample found.

**Where `l1` can come from.** That is not the subject of this part. Three sources exist or are in work: the mirror
of the group bound at a leaf (`research/group-bound-riven`, proven with the limits of appendix C section 10 and
13.10); a ceiling per set and a cheaper run bound (research still running); and what 12.1 and 12.3 allow.
The last deserves one sentence, because it is where the "set as a point" picture is finally usable: **a bound that
only rejects does not have to reproduce the floating-point order**, so the plain sums can be kept up to date along
the walk (one addition per pool per tree edge), and everything that depends on the type part can be worked out
once per class (12.3: 76 to 3,752 sets a class). What is left per leaf is arithmetic on about ten numbers.

**New against the docs.** The group bound was measured at 0.88x to 1.09x and set aside (section 2 and 6 of
performance_research.md, appendix C section 12). Its branch forks from main at e815233 (2026-12-23), before best
first (#432, 2026-12-24) and before #494 (read from git). In that walk an order refused by the mirror would
otherwise have been refused by the exact bound "right after the build is resolved", so the mirror saved little,
and the time was in runs given up part-way. Both have changed: the part-way runs are mostly gone (steps are 4% to
5% of a Soma Prime walk) and the exact bound is now paid for every order up front. The measurement that set the
group bound aside is of a walk that no longer exists. Whether it pays now was open when this was written.

**Built (#507, 2026-12-28).** The mirror for finished sets of mods is on main (`src/engine/leaf-ceiling.ts`; proof in
performance_research.md, appendix C, section 14). It hands out a time, costs 10% to 15% of `B` and reaches 92% to 98%
of `l2` (medians on Hek, Nikana Prime, Soma Prime and Paris Prime). What the walk gains is in performance.md, #507.
Since #522 an order that has it gets no exact bound at all: 91% to 97% of the orders that got one were priced anyway.

**Count and gain (estimate).** With `s_B` the share of the walk's CPU in resolving and bounding (59% to 68% on Soma
Prime and Tonkor by the numbers in performance.md #498; not known on Hek, where fights cost more), `f` the share of orders `l1`
refuses, and `c` the cost of `l1` relative to `B`:

`walk CPU, new / old = 1 - s_B x (f - c)`

(every order pays `c`, the orders not refused pay `B` as before). With `s_B = 0.63` and `f = 0.9`: `c = 0.1` gives
about 0.5, `c = 0.5` about 0.75, `c = 0.9` nothing, and above that a loss. **The whole gain hangs on the
cost of the cheap bound.** A warning from the same run: the block took 5.2 s in all for 44,157 orders on a throttled
core, so one exact bound costs at most about 0.1 ms there (one reading, not a benchmark), while appendix C gives
the mirror's question as 20 to 120 microseconds on the other PC. On Soma Prime the mirror as it is may be no
cheaper than what it replaces. On Hek, with 3.27 resolve passes an order, it has more room.

**Where it fails or gives nothing.** Plans the cheap bound does not cover (the mirror refuses a base with arcanes,
buffs, shards, an Incarnon form, and any set holding a mod it cannot follow); all-rounder sets and mission
(no run bound there: `makeRunBound` returns null; group has one since #526); searches without simulation; small trees, where planning and the
simulated final order dominate. The mirror answers yes or no for a given time; the queue wants a number, or else a
first sample priced as today to get a floor to ask with. Whether the mirror can hand out its number as cheaply as
`fewestRunSeconds` does (24 rounds on one ceiling) is **not checked**.

**Source.** The pattern is the "cascading lower bounds" of the UCR suite (Rakthanmanon et al. 2012, section 4.2.4,
read for this note: bounds from cheap and loose to dear and tight, each used only if the one before fails to
prune), which is S17 in performance_research.md; the docs took early abandoning and reordering from that paper and
not this part. The queue form is Seidl and Kriegel's multi-step search (S16) with two filters.

### 12.10 Smaller exact reuse at the level of the search

**(a) The widened walk starts again from nothing.** When the kept list runs out, the tree is walked again with `k =
12,800` (10.5), and appendix E says it "repeats the whole walk" and costs several times the first one. **Statement
(proven):** the best 12,800 contain the best `k` of the first walk in the same order; every exact bound of the
first walk is still valid; every run priced to the end has its score. So the second walk needs no bound again (8
bytes an order: 14 to 17 MB for 1.7 to 2.2 million orders) and only prices orders that were dropped or given up and
whose bound is under the new, lower floor. **Estimate:** the second walk loses its whole first loop and the runs
already priced: a quarter to a third of its cost. How often a search widens was never counted (appendix E says so),
so the value is **not known**. Fails where memory is the limit, and the threads of the first walk are gone by then
(the bounds would have to be handed back).

**(b) The planning's quick searches share nothing.** The extension runs `m x (1 + A)` quick searches with the same
scorer, one forced mod apart (10.9), each with its own cache (`ModSearch.scoreCache`). A build scored in one is
scored again in the next. **Statement (proven):** a score depends on the mod list, the Incarnon choice and the
request only, so a cache shared by the searches of one thread returns the same number; a search's own evaluation
count has to be kept as it is, because the budget stops it. How many builds repeat between anchored searches is
**not checked**, so no gain is claimed. This is not the dropped memo of `hitProfile`: a hit there is a whole run of
kills, not a few arithmetic steps.

**(c) and (d)** are the two class shares of 12.3.

**(e) Pool sums along the walk.** The plain mods of a set are added in candidate order, which is the order the walk
adds them, so for a pool that no elemental mod of the set feeds the running sum along the tree path is bit for bit
the sum `collectEffects` forms (the same additions in the same order). The sources after the mods (arcanes, riven,
buffs) still have to be added per leaf, in their order. **Proven for those pools; small** once S1 has removed the
decisions around each addition, and it is the "Gray code" idea of section 6 of the research doc under another
name. Not offered on its own.

## 13. Ranking

| # | Idea | Status | Exact? | Gain (estimate unless marked) | Cost and risk |
|---|---|---|---|---|---|
| 1 | Cascade of bounds (12.9) | **built (#507)**; schedule proven; headroom measured on one tree (96% to 98% of exact bounds are for orders never priced; a bound half as sharp still refuses 85% to 91%) | yes, given a proven cheap bound | walk 0.5x to 1.0x on covered single-enemy searches; decided by the cheap bound's cost | needs a cheap proven bound (mirror, a ceiling per set, or class constants); coverage limits |
| 2 | Class shares: status-type count, integer damage vector (12.3) | D1, D2 proven in real numbers; the skip of the counting pass is a conjecture | yes with a guard | 5% to 15% of the walk on Hek and Nikana Prime, 0% to 6% on Soma Prime | one more description of what a mod touches; overlaps S1 |
| 3 | Widened walk keeps the first walk's bounds (12.10a) | proven | yes | a quarter to a third of the second walk, when there is one | how often is not known; memory |
| 4 | Shared cache for the planning's quick searches (12.10b) | proven exact; overlap not checked | yes | not known | small |
| 5 | Counting the tree by a generating function (12.8) | proven, measured equal on three trees | n/a | no speed; an honest budget (a decision), under 2% from thread jumps | Forma budgets not covered |
| 6 | Pool sums along the walk (12.10e) | proven for some pools | yes | small after S1 | intricate |

Not on the list because they do not work: dominance between sets, Pareto fronts and hulls (12.5), monotone or
quasi-concave shape (12.4), the knapsack split (12.6), meet in the middle (12.7), merging equal sets (12.2).

## 14. The cheapest experiments

1. **Finish the count that `cascade.ts` started** (no repo change; `priceBlock`, `makeScorer`, `makeRunBound`,
   `KeptBuilds` and `slotOrdersOf` are exported, and the script wraps the bound and the scorer it hands in). Same
   table for Hek and Nikana Prime, for a tree of about 100,000 sets, and with `k = 800`. Add the one number the
   script left out on purpose: the CPU time of the first loop of `priceBlock` against the second. That gives `s_B`
   and `f` of 12.9 per weapon, and with them the most any cheap bound can gain. An hour. If `s_B x f` is under
   about 0.3 on Hek, the cascade is a Soma Prime trick and drops in rank.
2. **Price the cheap bound** (only if 1 says yes). On `research/group-bound-riven`, for the same tree: per slot
   order, does the mirror answer at all, what does one answer cost in CPU, and at which allowed time does it stop
   saying "too slow" (bisect offline) against `l2`. Read `r` off the second table of 12.9. If the mirror answers
   most orders at `r >= 0.5` for under a fifth of `B`, build the queue around it. If it is sharp but dear, the
   queue waits for the cheaper bound. If it answers few orders, the limits of appendix C
   section 10 are the work.

## 15. What does not work at the level of the search, and why

1. **"A set is a point in a small space."** True for a third of the shortlist (12.1); the tree's size comes from
   the other two thirds. Exact only in real numbers.
2. **Dominance, Pareto fronts, convex hulls** (12.5): need a monotone score, and even then reduce to dominance
   between two mods of one pool, of which there are 0 to 2 a weapon.
3. **Climbing arguments** (12.4): the score is not quasi-concave even in the plainest damage-times-crit model.
4. **A margin for "nearly the same build"** (12.4): the reload makes the run time jump.
5. **The knapsack split** (12.6): exact only for a product of independent groups; statuses, 60/60 mods and the run
   of kills couple the groups.
6. **Meet in the middle** (12.7): the score has no two halves; a monotone bound in ten sums gives a range search
   that costs as much as the pairs.
7. **Merging equal sets** (12.2): beyond what the code merges there are none in the four weapons looked at.
8. **A tighter group bound at inner nodes** (12.5): capped by the cost of the leaf questions it saves, 1 to 2 s of
   a 40 s walk by the docs' own numbers.
9. **Warming the floor from the planning's builds**: the docs rejected warm starts because best first comes within
   1% to 5% of a perfect floor in priced hits; and a perfect floor does not remove one exact bound (11.2).
10. **Reordering the candidates so that elemental mods come first**: it would make the walk's path the float order
    of the sums, but the candidates' order decides the slot order of the plain mods and so the last bits of every
    score. A changed result.

## 16. Still open

- `s_B` and `f` on Hek, Nikana Prime and a large tree; the time split of `priceBlock` (experiment 1).
- The mirror's cost, sharpness and coverage at a leaf on today's walk (experiment 2).
- The missing step of 12.3: that per-status-type effects never change which types a build has.
- Whether a damage type ever sits on a quantization half (open since section 1.2).
- How often a search widens to 12,800 (decides 12.10a).
- How many builds repeat between the planning's quick searches (decides 12.10b).
- Two slot orders with the same pairing can differ in the last bit and in which timed effect wins (10.3); how often
  the order the search takes is not the better one was not looked at.
- Not examined at all: what the `m` single-enemy searches of an all-rounder set and the set's own search share
  (they resolve many of the same sets); the mission room and the simulation as parts of the search; the GPU path.
- `formulas.md` sections 2, 4, 5, 7, 8, 10, 12 and 13 were again not compared with the code: they are about one
  build's damage and no statement of part two rests on them. Compared this time and found to agree: section 9
  (layouts, weights, rolls, which stats can be negative) with `riven.ts` and `riven-picker.ts`; section 14 "Which
  stats only ever help" and "Best first" with `pruning.ts` and `priceBlock`; section 20 with `fitMods`.

## 17. Corrections made to sections 0 to 9 after part two

1. Section 0: the list of files not read is out of date; what was read since is listed there.
2. Section 1.5: the tie rule was incomplete. Exactly equal scores of different sets are ordered by mod names
   (`byScore`), not by arrival.
3. Section 4, S2: the guessed share of `hitOnce` (40% to 50%) was wrong for Soma Prime, Ignis Wraith and Tonkor,
   where the steps are 4% to 5% of the walk. S2 was built and measured since (0.75 to 0.83 on three weapons, noise
   on three).
4. Section 5: "whether a riven can carry a negative base element was not checked": a rolled riven cannot
   (`rollableStats`, formulas.md section 9); a typed-in one is not checked.
5. Section 9: two of its open points are settled or partly settled, marked there.
6. Section 6, point 5 ("no stat only helps") stands, with one refinement from 12.3: inside a class of sets with
   the same type part, one of the two known causes (a new damage type taking status rolls) cannot occur.
7. Section 1.6 said "`hitOnce` is the part that runs millions of times". True as a count, but by CPU the resolve
   and the bound of every slot order are the larger part on at least two weapons (11.2).
