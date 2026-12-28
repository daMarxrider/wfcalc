# The damage calculation as one formula, and what shortcuts it allows

The brute force asks one question millions of times: how much damage does this build deal to this enemy? This note writes
that calculation as formulas and looks for shortcuts that keep every result the same.

**Status, 2026-12-28.** The theory for one build is finished. It is written from the code as of commit a006c97: what the code
does, not what the game does. Gains are estimates unless they say "measured". The next part, the whole search as one
formula, is being worked on.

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

NOT read, so nothing below may be relied on for them:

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
- `critChance = max(0, base (1 + sigma.critChance) + flat + Gladiator x (combo - 1))`, then Enervate or the next-shot blend.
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
- `armor = max(0, max(0, A - flat strips) (1 - strip) x corrosive(k) x (1 - min(0.5, heat)))`;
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
| 2 | `setValue` (Gladiator, Vigilante) | pieces of the set | tail, a step function of the count |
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

- How many candidate mods of a real walk would need S1's fallback.
- Whether any weapon and mod put a damage type exactly on a quantization half.
- Whether the overwrite of a given `magneticStacks` / `heatStrip` debuff in `hitContext` is meant.
- Whether Magnetic amplifies DoT ticks on shields in the game (the wiki implies yes, does not say it outright).
- The quick search, the riven picker, the mission room and the simulation were not read; S2 may or may not carry over.
