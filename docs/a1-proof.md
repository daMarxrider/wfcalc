# A1, "the ceiling's hit is at least every step's hit": proof, and one counterexample beside it

State 2026-12-24, second pass the same day (A2, D1 and steps 4 to 6: results 3 to 5). Five results.

1. **A1 is proven** from the code, in the form the bounds use it (below, "The claim"), given two things it does not prove
   itself: A2 (on-kill stacks) and one fact about the data. As docs/room-bound.md words it ("the damage per second of its
   `DotEntry`") it is false, and harmlessly so: a step's entry can tick faster than the ceiling's, never for more per pull.
2. **Question 4 is a real hole, and the run bound on main (#407) was wrong because of it.** A pull's Electricity or Gas ticks at
   once, its Slash a second later. They can land on different layers, each where it is worth most, and one maximum over the
   summed ticks (`fewestPulls`) does not cover that. Minimal case: a run that takes 6.75 s is "proven" to take 10.02 s and is
   given up at any limit between the two. Found only with a pushed build (numbers set by hand on a resolved build); not found
   with a build resolved from the game data in about 130,000 directed tries, and not excluded for one.
   Repaired on this branch: the ticks count by timing class (`PullCeiling.parts`), a sum of maxima. tests/run-bound-layers.test.ts
   fails on main (0abd43f) and on research/room-bound (bdc4f1f), and passes here.

3. **A2 was false as the code checked it, in three ways, and is repaired** (below, "A2"). The caps were held against the build
   the run starts with, but a long fight takes the run below that, down to no stacks. Exact cases: Gorgon Frenzy counted on
   (the fire rate, a "fixed" field, is 14.0 at 0.4 stacks and 16.25 at the cap), Secondary Enervate with Galvanized Diffusion
   on a Lex Prime in stack mode "max" (crit chance 127.4% without stacks, 124.0% at the cap), and the same pair on an Acrid
   from no stacks (145.6%, then 171.0% at 3.5 stacks, 170.7% at the cap of 4: the ends say nothing about the middle). No run
   was found that beats its bound because of them (32 runs, bound at most 0.98 of the run), so they refute A2, not the bound.
   `atFullStacks` now also holds the caps against the build without stacks and claims nothing for Enervate when the stacks
   move the multishot. With that, A2 is proven from the code and three facts about the data, each pinned by a test.
4. **D1 is closed in code.** `pullCeiling` claims nothing for a build with a Gas proc that only a crit causes. No mod, arcane
   or weapon has one; a hand-made build shows what would go wrong (53.2 Gas damage a second at 20% status chance, 39.5 at 300%).
5. **Steps 4 to 6 of formulas.md section 14 are proven** (below, "Steps 4 to 6"): the run's pulls, Jensen with fights that
   start mid-magazine, `leftUndone`, the kill credit. No hole found.

Each step says **proven** (follows from the code named), **measured** (random cases only) or **assumed**.

## The claim

A *step* is one call of `hitOnce` from `SteadyFight.progress` (src/engine/damage.ts): the fight's build at its on-kill stacks,
`steadyStatus`, the state at the step's midpoint (`at`, `span`), the share of the trigger firing (`firing`), the beam ramp
(`beam`) and Cold's bonus (`coldBonus`). The *ceiling* is the one call of `hitOnce` in `pullCeiling`: the build at its on-kill
caps (`atFullStacks`), every status at its cap (`withStatusCaps`), no `steadyStatus`.

**A1.** For every step of every fight of a run of at most `allowed` seconds, where `pullCeiling` is not null:

- (a) *Direct.* The step's damage per pull on each layer (`shot.overguard`, `shot.shield`, `shot.health`, `shot.bypass`,
  times the beam ramp) is at most the ceiling's (`most.direct`).
- (b) *Ticks.* For each status but Heat, the step's `DotEntry.dps` and `shieldDps` **before** `hitDot` multiplies them by
  `dotShareAt`, after Magnetic and `shieldTakes`, are at most the ceiling's. Per pull (`/ sustainedPulls`) that is `most.dot`,
  summed over the statuses.
- (c) *Heat.* The same for the Heat entry; per pull and per tick of a proc it is `most.heatPerSecond`.

What the bounds need on top of A1 is how the ticks of a pull are spread over time and layers. That is not A1: it is step 3 of
docs/formulas.md section 14, and it is where the hole was (below, "Layers").

## What is excluded, and where the code says so

`pullCeiling` returns null, and nothing is claimed, for: damage attenuation (`resolveAttenuation`), a crit multiplier under 1
or a bonus for not critting at the on-kill caps (`build.critMultiplier < 1 || build.nonCritBonus !== 0`), and on-kill stacks
that change anything but the fields of `RAISED_BY_STACKS` upwards, at the caps against the start of the run and against no stacks
(`atFullStacks`), Secondary Enervate when the stacks move the multishot (`enervated`), and a Gas proc that only a crit causes
(`dilutesGasCrits`).

## Lemmas (all read from the code; file and function named)

**L1, crit (proven).** `critTierAverage(c, bonus, perTier)` (hit.ts) with `perTier >= 0` is `1 + c (1 + bonus) perTier` up to
100% and `1 + (c + bonus) perTier` above: it rises with `c` and with `perTier`. With any `perTier` it rises with `perTier`
(each tier is `max(0, 1 + t perTier)`). `critOnCrit` is the mean of the two tiers around `c`, likewise. `profileOf` takes
`perTier = critMultiplier - 1`, or `2 critMultiplier - 1` on a critical headshot, and mixes head and body by `headWeight`,
which only reads fields of `FIXED_BY_STACKS`. So for crit chance `c <= C` and crit multiplier `m <= M` with `M >= 1`:
`average(c, m) <= average(c, M) <= average(C, M)`. The first step holds for any `m`, so a build under 1x **below** its on-kill
caps is covered too; only the caps have to be at 1x or more, which is what `pullCeiling` checks. With `nonCritBonus = 0` the
term `(1 - p) nonCritBonus` is 0 on both sides.

**L2, windows (proven).** A status's stacks in a step are `min(cap, procs per second x windowOf(...))` (`stacksAt`), and
`windowOf` = `pulledWithin` is the mean, over the pulls of the step, of `(P(t) - P(t - life)) / sustained` with `P = pullsBy`
(the closed form in `pulledWithin`; with no pull in the step the mean over its time, `firedWithin`). `pullsBy` of a time
before the fight is 0, also from a later phase (`isPositive`), so only this fight's pulls count. A mean is at most the largest
value, and no window of `life` seconds holds more pulls than the first `life` seconds from a full magazine: `pullsBy` fires
`F` seconds, then idles (spool-up and reload come after the magazine), and for a start `x` into the cycle the window loses
`min(x, F)` seconds of fire at its front and gains at most that at its back. That is `pullsIn(life)` of `withStatusCaps`.
A fight of a run of at most `allowed` seconds has fired at most `pullsBy(fresh, allowed)` in all, hence `min(allowed, life)`.
The settled hit (`at: Infinity`, window = `life` seconds of sustained fire) is only spent after the 48 steps of `run`, past
173 s (docs/room-bound.md step 3), where `withStatusCaps` takes whole windows (`WHOLE_WINDOWS = 8`), and
`pullsBy(fresh, life) >= sustained x life`.

**L3, proc rates (proven).** `procRates` and `arcaneProcRates` (dot.ts) rise with status chance, crit chance and multishot:
natural procs are `pellets x status chance x share`; a crit-only forced proc lands at `min(1, crit chance)`; Encumber is
`1 - (1 - e min(1, s))^pellets`; Debilitate is `rate x atLeastTen(rate x seconds)`; Cryogenic, Continuity and Vitality are
multiples of other rates; Internal Bleeding is `impact rate x impactHitRatio`, whose product is
`pellets x min(procs, 1 - none + forced - sameHit)` with `none` falling in the status chance.

**L4, the state (proven given L2, L3, A2).** Step by step against `withStatusCaps`:

| State | Step (function) | Ceiling |
|---|---|---|
| Puncture, Tau | `withSteadyCrit`: rates of the unraised build, windows 10 and 8 x duration, caps 5 + bonus and 10; none on Overguard | the same rates, whole windows, the same caps |
| Viral, Magnetic, Corrosive | `steadyStatusDebuffs` on the build `withSteadyCrit` raised; Viral and Corrosive floored by the player's | rates of the build raised to the caps of Puncture and Tau (L3), each floored by the player's |
| Heat strip | `ramp x (1 - exp(-stacks))`, `ramp <= 0.5` (`HEAT_RAMP_STEPS` sum) | `0.5 x (1 - exp(-stacks))` |
| Cold | below | below |

*Cold.* A step takes `ColdTimeline.bonus`: the mean over its shots of `coldBonusAt(total, frozen)`. `total` is read after
`stepColdWindow` dropped the oldest grid step and before this step's procs are added, so it holds the procs of
`window - 1` grid steps, `(window - 1) x 0.05 <= 6 x duration - 0.025` seconds, plus 3 stacks after a freeze. Before the first
freeze it is at most the ceiling's `cold` (L2; the ceiling's window is `6 x duration + grid`), and
`0.1 + 0.05 (total - 1) <= 0.1 + 0.05 cold`. A freeze needs `total >= 10` from procs alone the first time, so the ceiling's
`cold >= 10 > 9.9` and its bonus is 1, the most `coldBonusAt` gives. `settledColdBonus` (window `round(6 duration / dt)`,
`dt = max(0.05, cycle / 200)`, the `grid` of `withStatusCaps`) and `coldCritBonus` (at most `frozen + (1 - frozen) 0.35 <= 1`,
and only from 10 procs up; on Overguard and bosses at most 4 stacks, 0.25) fall under the same two cases.

**L5, direct damage (proven given L1, L4).** `typeDamage`: `max(landed x (1 + mod) x (1 - dr) x viral, floor)` on health,
`landed x ... x magnetic` on shields and Overguard. `viralMultiplier` rises with the stacks; `dr = armorDamageReduction(
effectiveArmor(...))` falls with Corrosive stacks and Heat strip (`effectiveArmor` is a product of factors that fall, and
`armorDamageReduction` rises with the armour on both of its branches, which meet at 2700); the floor is the same on both
sides (it reads whether the enemy has armour at all). `shotDamage` multiplies by the average crit (L1), multishot and the
faction bonus, and adds `procDamage`, which rises with status chance, crit chance, Viral, Magnetic and the strip. On
Overguard the step uses a crit of its own (`overguardBuild`: Cold to 4 stacks, no Puncture), at most the ceiling's. A step
multiplies by `beam = beamShare <= 1` (`area(level, x) <= x` for `level <= 1`); the ceiling has no ramp.

**L6, ticks (proven given L1, L3, L4, and D1 for Gas).** `dotEntry`: `dps = (critWeighted x rawTick x ticks x kept + plusOne)
x toHealth`. `toHealth` rises as in L5 (Slash is True damage: Viral only). `critWeighted = (procs that do not need a crit) x
average crit + (crit-only procs) x critOnCrit` rises with every rate and both crit numbers. `plusOne = (1 - exp(-active)) x
scale` rises with the rate. `kept` is 1 but for Gas over ten stacks, where `procs x kept` is constant: then the entry is
`constant x (mean crit multiplier of the Gas procs)`, which rises unless a crit-only Gas proc exists and other Gas procs
dilute it (D1). `shieldDps` is the same attacker's damage, times Magnetic in `dotRates`.

**D1 (checked in code since the second pass).** No forced Gas proc needs a crit. A resolved build gets forced procs in three
places, all in build.ts: the weapon's own (`startResolving`, `requiresCrit: false`), Venato Prime's Tau (`shotOf`, false), and
any effect with the target `forcedProc`, crit-only when its text says "crit" (`routeAdd`). The third is open to the data, so
`pullCeiling` now returns null for a build with a crit-only Gas proc: A1 no longer rests on what the data holds today.
What the data holds: the one `forcedProc` effect of all mods and of all arcanes at every rank (the curated ones in arcanes.ts
included) is Hunter Munitions, Slash on a crit; the Incarnon perks of the snapshot have none. A test pins that, so the guard
costs no real build its bound. Without the guard L6 fails: Gas 100, multishot 5, crit chance 50% at 5x, a forced Gas proc on
every crit, against a level 150 Bombard, deals 53.19 Gas damage a second at 20% status chance, 44.05 at 100% and 39.48 at 300%
(tests/run-bound-stacks.test.ts). This is also A4 of docs/room-bound.md for Gas, which reads the same `pullCeiling`; for Blast
nothing is diluted (`kept = 1`).

## A2: the build at any stack count is at most the build at the caps

**Claim.** Let the run's sources be those of `runKillSources`, `B(s)` the build resolved with source i at `s_i` stacks. If
`atFullStacks` returns `full = B(caps)`, then for every `s` with `0 <= s_i <= cap_i`, whole or not: every field of
`FIXED_BY_STACKS` of `B(s)` equals `full`'s, every field of `RAISED_BY_STACKS` and `damage.projectileTotal` is at most
`full`'s, and the damage shares, `forcedProcs`, `impactProcs`, `elementBonuses`, `factionBonus` and `debuffs` are the same.

**The range is 0 to the cap, not start to the cap (proven; this was the hole).** A fight longer than a source's timer is
priced at `meanKillStacks`, anything above 0 up to what it started with, and leaves the next kill
`max(0, start - floor(seconds / timer)) + 1` (`nextKillStacks`). The old check compared the caps with the build the run
starts with. With stack mode "max", or the On-kill condition counted at the cap, that is the same build and the check passed
whatever the stacks did.

**Counterexamples to the old check (exact; code at 9ab056d).** Level 150 Bombard, ten kills.

| Build | Start, cap | What breaks A2 | Old `fewestRunSeconds`, run |
|---|---|---|---|
| Gorgon: Serration, Gorgon Frenzy, Internal Bleeding, Split Chamber; `conditions: { onKill: true }` | 1, 1 | fire rate 12.5 at 0 stacks, 14.0 at 0.4, 16.25 at 1: a fixed field | 4,458.6 s, 5,325.3 s |
| Lex Prime: Galvanized Diffusion, Hornet Strike, Primed Pistol Gambit, Primed Target Cracker, Lethal Torrent; Secondary Enervate; stack mode "max" | 4, 4 | crit chance 1.2735 at 0 stacks, 1.2398 at 4: a raised field above the cap's | 351.8 s, 378.5 s |
| Acrid: Galvanized Diffusion, Lethal Torrent, Hornet Strike, Primed Pistol Gambit, Primed Target Cracker; Secondary Enervate | 0, 4 | crit chance 1.4561 at 0, 1.7102 at 3.5, 1.7068 at 4: both ends pass, the middle is above | 161.0 s, 271.8 s |

In all three the hit as a whole is still weaker below the cap (fewer pellets, or a slower trigger), and none of 32 such runs
(these builds and Berserker Fury, Dual Toxocyst, six enemies) came closer than 0.98 to its bound. So A2 was false there and A1's conclusion was not shown false: **measured**, not proven,
which is why the code now claims nothing for them. Berserker Fury in stack mode "max" is the first row on a melee weapon.

**The repair (damage.ts `atFullStacks`, `onlyRaised`, `enervated`).** The caps are held against the build the run starts
with and, when it starts with any stacks, against the build with none (one more `resolveBuild` per ceiling, only then).
Nothing is claimed when Secondary Enervate is on and the multishot differs between the two. What that costs: the bound for
on-kill fire rate, reload speed and magazine (Gorgon Frenzy, Berserker Fury, Kill Switch, Secondary Wind, Emergent Aftermath,
Combo Fury, Virtuos Tempo, Virtuos Null) when counted on, which it only had by the hole, and for Enervate beside Galvanized
Diffusion. Enervate beside Secondary Merciless keeps it.

**Proof.** S1 to S5; file build.ts unless named.

*S1, what the stacks move (proven, with F1 from the data).* `conditionStacks` gives an effect with a condition
`min(s_i, maxStacks)` stacks of its source's override, 0 at `s_i <= 0`; an effect without a condition does not read the
override. `scaledEffectValue` multiplies the effect's value by the stacks and by factors that are at least 0 and do not read
the stacks (rank, combo, bows, set, direct share, Motovore, heavy attack), and for a per-status-type effect by the status
types (S4). A run source has no condition but `onKill` (`runKillSources`). **F1 (data, tests/run-bound-stacks.test.ts):** every
on-kill effect of a mod, or of an arcane at any rank, whose source has an on-kill effect that lasts "for N s", has
`op: 'add'`, a value above 0, no `base`, no crit-chance gate, no element, no flat amount but `initialCombo`'s, and one of these targets:
`baseDamage`, `directDamage`, `multishot`, `critDamage`, `statusChance` (raise), `fireRate`, `reloadSpeed`, `magazine` (the
trigger), `projectileSpeed`, `beamRange`, `initialCombo` (no `bonus(...)` of the resolve reads them). So each of these pools
is non-decreasing in every `s_i`, and no other pool moves.

*S2, pool by pool through `resolveOnce` (proven).*

| Pool | Read by | Effect on the fields |
|---|---|---|
| `baseDamage` (Merciless, Dexterity; a per-status-type bonus also adds to `overloadAdd`, `routeOverload`) | `moddedDamage`: `bucket`, `damageBonus = max(0, bucket) x compression` | every type is `damageBonus` times a number the stacks do not move (`physicalDamage`, `addInnateCombined`, `pairTau`, `combineElements`), the quantum of `quantizeDamage` is `baseTotal x damageBonus / 32`, `spreadFlatBase` adds in proportion: same shares. `damageBonus x finalFactor = compression x ((bucket - overloadAdd) x damageMultiplier + overloadAdd)` rises: `projectileTotal` and `dotSeed` rise |
| `directDamage` (Galvanized Aptitude, Savvy, Shot where `overloadMultiplies`; also `overloadDirect`) | `moddedDamage`: `1 + directDamage` on every type | `projectileTotal` rises, same shares, `dotSeed` untouched |
| `multishot` (Galvanized Chamber, Diffusion, Hell) | `chancesOf`: `baseMultishot = max(floor, base x (1 + multishot))`; Enervate (S3) | `multishot` rises; nothing else without Enervate |
| `critDamage` (Galvanized Steel) | `critMultiplierOf`: `quantized x (1 + critDamage + gated) + flat + doughty` | `critMultiplier` rises |
| `statusChance` (Galvanized Elementalist) | `chancesOf`; `finalChances`; `doughtyOf` (rounded, rising); Venato Prime's Tau proc `min(1, status chance)` | `statusChance` rises, `critMultiplier` rises with Doughty; a Tau proc that changes fails `sameProcs` at the ends |
| `fireRate`, `reloadSpeed`, `magazine` | `firingOf`, `reloadTimeOf` | each of `fireRate`, `magazineSize` is monotone in its one pool, so equal at no stacks and at the caps means equal between; `reloadTime` falls with `reloadSpeed` and rises with the magazine of a shell reload, but then `magazineSize` differs. Not equal: null |

Fields the lists do not name and the stacks move (`withoutOverload`, `flatShare`, `statusTypes`, `bonusTotals`, the shown
damage figures): `withoutOverload` and `flatShare` are read for the neighbours of a target and for explosions only
(`extraSpreadOf`, `irradiatedDamage`, `explosionsIn`), which the run of one target does not price; the others are not read
by `hitOnce`.

*S3, crit chance does not move with the stacks, but for Enervate (proven, with F1).* `critChanceRaw` reads the crit chance
pools (no on-kill effect adds to them: F1), the combo (Gladiator), and two things that could carry the stacks in:
`finalChances` (Gotva Prime: its crit chance is pulled toward 300% by a share that grows with the status chance: monotone in
the status chance either way, so the ends catch a fall; and today on-kill status chance is on a melee mod only) and
`enervateCritChance`, which reads the multishot. With the crit chance constant, everything behind it is: the gated crit
multiplier ("With Critical Chance Below 50%", `gatedCritOf`), Melee Duplicate's `yellowCrit`, which rises to 100% crit
chance and falls after it, `impactProcs` (`uncovered` reads the crit chance for Hunter Munitions), and the gate of
on-critical-hit sources (S4). **Enervate is not monotone:** on a hitscan weapon more pellets end the cycle sooner (the crit
chance falls with the stacks: the Lex Prime); on a projectile weapon they also build the bonus faster, up to
`30 / fire rate` hits a shot, and past that only end it sooner (it rises, then falls: the Acrid, 8 shots a second, peak at
3.75 pellets). Hence `enervated`. A new on-kill source of crit chance would fail F1's test; Duplicate and the gated crit
multiplier then have to be looked at again.

*S4, the status types and the gates (proven for the types with F2; one case assumed).* A per-status-type effect counts
`statusTypes`, which `resolveCounted` reads from the build's own proc rates (`ownStatusTypes`): a type counts once its rate
passes a threshold, the rates rise with multishot and status chance (L3), and a type that joins adds 1 and takes at most
Scourge's share of it away, so the count rises with the stacks. **F2 (data, test):** every per-status-type effect has a value
above 0, so a higher count only adds. `resolveGated` switches a source off while the build never crits or never procs its
status; with the crit chance constant (S3) and the shares fixed, that changes along the stacks only if the status chance is
0 without stacks and above 0 with them. **Assumed:** it is not. The status chance is `base x (1 + pool) + flat`, floored at 0;
the lowest pool the game data allows is a riven's -89.1% (the comment at `finalChances`), so it is above 0 at every count or
at none. If it did turn on, a fixed field would jump once and the ends would catch it; a raised field could only be lowered
by a negative effect of the source that comes on.

*S5, the two ends are enough (proven).* By S1 to S4 every raised field is non-decreasing in every `s_i`, so `B(s) <= B(caps)`
field by field. Every fixed field, and every proc that can change, is monotone in every `s_i` in one direction, so equal
at no stacks and at the caps means equal on the whole box. The same holds for a field that could only fall (Gotva Prime
above 300%). The one field that rises and falls is the crit chance under Enervate, which is excluded. The fights' builds are
`B(s)` itself (`runFight`, with the first build's ammo when it has ammo buffs, and `ammo.cost` is compared). ∎

**Measured on top (tests/run-bound-stacks.test.ts).** Nine builds that move each raising pool, every quarter stack from 0 to
the cap: every fixed field equal, every raised field at most the cap's, same shares and procs. The test fails when Gorgon
Frenzy is added to its list.

## Proof of A1

(a) is L5. (b) and (c) are L6, with the state of L4. Every factor a step reads is at most the ceiling's, each formula rises
in each factor, and the firing fields (`fireRate`, `magazineSize`, `reloadTime`, `spoolSeconds`, `ammo.cost`) are equal, so
`sustainedPulls` is the same number on both sides. The options a step adds to the hit (`at`, `span`, `firing`, `beam`,
`coldBonus`, `steadyStatus`) are all accounted for above; `targets`, `mission`, `simulate`, `kills` do not enter `layerDps`.
Given A2 and D1. ∎

## From A1 to a pull's worth (formulas.md section 14, steps 2 and 3)

**Direct (proven).** A step spends `rate x seconds` per layer, in order (`spendLayers`). Its direct rate is
`shot x beam x (P(b) - P(a)) / (b - a)`: exactly the step's pulls. With weights `w`, a pull's hits are worth at most
`max(direct.overguard w_o, direct.shield w_s + direct.bypass w_h, direct.health w_h)`.

**Ticks of one status (proven).** `hitDot` multiplies the entry by `dotShareAt = seededBeam x firedWithin(at - delay, ticks,
half) / ticks`: the exact mean over the step of the sustained seconds fired in the window `[t - delay - ticks, t - delay]`.
A pull is inside that window for `ticks` seconds, so over a whole fight the shares sum to at most `pulls / sustained`, and
by A1 (b) the status deals at most `pulls x (its ceiling per pull)` on whichever layers were up. Inside a magazine the share
is above 1 (the fire rate over the sustained rate): that is why "the dps of the entry" is the wrong wording of A1.

**Heat (proven).** `stacks = window + (1 - exp(-window)) (all - window) <= all = procs x P(at) / sustained`, so a step's Heat
is at most `heatPerSecond x P(at)` per second, and a pull's Heat at most `heatPerSecond x T` in a fight of `T` seconds. For a
short fight `weigh` takes `max(heatSeconds, T)`, which is more. The run's mean (Jensen) is taken on `cost / (a + b T)`, which
is convex; `cost / (a + b max(h, T))` is not, but it is the smaller of the two, so the bound holds.

**Layers: the hole.** Statuses tick over different seconds (`DOT_TIMING`): Electricity and Gas from the proc for `ticks`
seconds, Slash and Toxin from 1 s after it, Blast once between 1.5 and 1.75 s. Within a step all of them are split over
the layers alike (`spendLayers` gives the shields the first seconds of the step and the health the rest). Across steps they
are not. Let `f_X` be the share of status X's ticks of one pull that land while the shields are up. The pull's ticks are
worth `sum over X of (f_X X_s w_s + (1 - f_X) X_h w_h)` at most. With every `f_X` equal this is at most
`max(sum X_s w_s, sum X_h w_h)`, the term `fewestPulls` had. With different `f_X` it can reach `sum over X of max(X_s w_s,
X_h w_h)`, which is larger whenever one status weighs more on the shields and another on the health.

That needs all of: shields, no Toxin hit past them (then the shields weigh 0 and both terms are equal), two statuses of
different timing classes, and layers that take them in different proportions. Armour does that: it cuts Electricity, Gas and
Blast on the health and not Slash, which is True damage. Without armour, or without Slash, every status has the same ratio
of health to shield damage (the health-class modifier is the same on both layers) unless the shields ignore a type
(`shieldIgnores`). So: **a Slash proc beside an Electricity, Gas or Blast proc, against shields and armour.** 117 enemies of
the snapshot have both.

## Counterexample (code on main, 0abd43f)

`tests/run-bound-layers.test.ts`, third test. A Braton resolved without mods, then set by hand: 50 Electricity and 50 Slash a
projectile, status chance 1, multishot 1, crit chance 0, `dotSeed` 316,228, Status Duration -70% (one tick a proc), magazine
1, fire rate 10, reload 4.9 s. Target: Loki Specter, level 100 (63,771 shields, 40,142 health, 2,700 armour). Two kills.

- The one pull hits the shields, its Electricity ticks on them for the first second and breaks them, its Slash ticks on the
  health from 1 s and kills at 1.75 s. The second pull waits for the reload: the run takes **6.7476 s**, one pull a kill.
- `fewestPulls` asks for more than one pull a kill, so for a third pull, which is not fired before 10 s:
  `fewestRunSeconds(..., { limit: 2 x seconds })` = **10.02 s**.
- `hitEnemy(..., { steadyStatus: true, kills: 2, giveUpSeconds: 6.82 })` reports `gaveUp: true` for a run of 6.75 s.

With six ticks a proc (Status Duration 0, `dotSeed` 56,234, reload 9.9 s): 16.79 s, "proven" 20.01 s.

**How far it reaches (measured; the argument is an estimate, not a proof).** The gain is a pull's ticks split over two
layers: for Electricity beside Slash only the pulls fired in the `ticks + 1` seconds before the shields break gain, each at
most a `1 / ticks` share of the difference. The loss is the ticks a kill cuts off: every pull fired in the last `ticks + 1`
seconds of a fight loses some. With steady fire the loss is the larger one. So a break needs the trigger to pause about as
long as a proc ticks, and the kill to come from the ticks at the end of that pause: a reload of 6 s or more at six ticks,
2 to 4 s at one to three ticks. Only a riven's Status Duration curse shortens the ticks (no mod in the snapshot does), down
to -90%. Attacks, each 20 to 58 CPU
seconds on one thread, all against shielded, armoured enemies (scratch script, kept as docs/a1-attack.ts.txt):

| Builds | Runs priced | Broken |
|---|---|---|
| pushed, Electricity or Gas beside Slash, Toxin or Blast | 14,717 | 7 (up to 8.1% over) |
| pushed, two statuses of one timing class | 3,041 | 0 |
| pushed, one status | 2,475 | 0 |
| pushed, Blast beside Slash, six ticks, reload up to 4 s | 6,262 | 0 |
| real weapons, random mods | 7,719 | 0 |
| real, Electricity or Gas mods, riven with the Status Duration curse | 8,332 | 0 |
| the same on slow weapons, levels around a kill in 1, 2, 3 pulls | 12,703 | 0 |
| the same, riven rolls from 0.9 to 1.1 | 48,796 | 0 |
| real, Blast beside Slash, slow weapons, levels as above | 54,153 | 0 |

No real build broke; the closest came to 0.9998 of its bound. That is no proof that none does.
After the repair the first row was run again (seeds 1 and 2, the same cases): 0 broken.

## The repair (this branch)

`PullCeiling.parts` (run-bound.ts): `dot` split by timing class. `pullCeiling` groups the entries of the ceiling's hit by
their `DOT_TIMING` (`dotTimingOf`); `weigh` adds `max(part.shield w_s, part.health w_h)` over the parts, as it already did
for the step simulation (`stepped.parts`, one part a status). A ceiling without parts is read as one part.

**Proof.** Statuses of one class have the same `dotShareAt` in every step (same delay, same `ticks`, same `seededBeam`), so
in step j they deal `share_j x (sum of their rates)` on each layer, at most `share_j x sustained x (class ceiling per pull)`
by A1 (b). Weighted, a step gives `share_j x sustained x (C_s w_s t_s + C_h w_h t_h) <= share_j x sustained x (t_s + t_h) x
max(C_s w_s, C_h w_h)`, and the shares times the seconds sum to at most `pulls / sustained` (above). Summed over the classes:
the new term. ∎

Power: unchanged for a build with one class (Slash and Toxin, the usual pair, are one), for a target without shields, and
where Toxin passes the shields. On main the same change goes into `fewestPulls` itself (main has no `weigh`): the one line
that computes `ticking`, and `parts` in `pullCeiling`.

The mission bound (docs/room-bound.md) reads the same `weigh` through `mostPerPull`, so its step 2 had the same hole and has
the same repair. Its step 5 (spread) takes each status's entry alone and is not touched by this.

## Main against this branch

`git diff research/room-bound main -- src/engine`: `pullCeiling`, `withStatusCaps`, `atFullStacks`, `FIXED_BY_STACKS`,
`RAISED_BY_STACKS`, `sameShares`, `sameProcs` and all of dot.ts and hit.ts are identical. Main lacks the room bound
(`mostPerPull`, `weigh`, `steadyRoomCeiling`, `spreadCeilings`, room-bound.ts) and `pullCeiling` does not return `pulls`
there. Main has one thing more: `multishotLocked` (build.ts, Acuity mods), which keeps multishot at the weapon's own; it
only removes a way for stacks to raise multishot. The counterexample was run on main's tree as well (0abd43f): same numbers.

## Steps 4 to 6 of formulas.md section 14 (second pass)

Given A1 and steps 2 and 3, for a fight of `T` seconds with `p` pulls fired in it and any fixed weights `w`:
`cost_w - undone_w <= p x (a + b x T)`, with `a` the weighted direct damage and ticks of a pull and `b` its weighted Heat a
second (`weigh`). What the run bound adds, and where each part is in the code:

**The run's pulls (proven).** `pullsBy` is `fire rate x (seconds of fire by t)` for a cycle that fires `F` seconds and then
idles (dot.ts: spool-up and reload after the magazine), and from a phase `x` it is `P(x + t) - P(x)`. (i) `P(x + t) - P(x) <=
P(t)`: a window of `n` cycles and a rest `r` holds at most `n F + min(F, r)` seconds of fire, which the window from 0 has.
(ii) `fightRun` starts each fight where the last one ended (`phase = (phase + timeToKill) % cycle`), and a fight repriced at
its mean stacks keeps its phase, so the fights' pulls telescope to `P(S)` for a run of `S` seconds; if the first build
carries a `startPhase` of its own the first term is at most `P(T_1)` by (i) and the sum still at most `P(S)`. The cycle is
the same for every fight because the firing fields are fixed (A2). (iii) After its 48 steps a fight books
`rest x sustained` pulls and takes the seconds to fire exactly those from its phase (`secondsToFire`, the inverse of
`pullsBy`): no pull is booked that was not fired. tests/run-bound.test.ts, "no window of the magazine cycle fires more...",
pins (i); a `pullsBy` that put the spool-up before the magazine would break it.

**Jensen with fights that start mid-magazine (proven).** Where a fight starts enters only through the pulls it fires, which
the telescoping counts, and through its status windows, which L2 bounds for any phase; the per-fight inequality above does
not read the phase. With `w` fixed, `f(T) = c / (a + b T)` is convex and falls in `T`, so
`sum p_k >= sum f(T_k) >= K f(S / K)`. `fewestPulls` returns `K c / (a + b max(h, seconds / K))`, at most `K f(seconds / K)
<= K f(S / K)` for a run of `S <= seconds`. The weights are those of `seconds`, not of `S`: any weights give a valid minimum.
So `runTooLong(seconds)` true means no run of at most `seconds` exists, and `fewestRunSeconds` only ever returns a time at
which it was true (its bisection needs no monotony to be right, only to be sharp).

**`leftUndone` (proven).** A fight ends when health reaches 0 (`spendLayers`) or when the pools left sum to at most 0.1% of
their total after a step (`SteadyFight.advance`). The layers empty in order, so the amount left decides what is left:
health first, then shields with the health untouched, then Overguard. The weighted leftover rises with the amount, so its
most is at 0.1% of the total, filled from the health back: the loop of `leftUndone`. With Toxin past the shields the health
can be part gone under shields; the shields then weigh 0, and the health left is at most `min(0.1% of the total, health)`,
which the loop also gives. In `mostPerPull` (the room) the shields weigh `health weight x health / total`, at most the
health's weight, so health first is still the larger.

**The kill credit (proven: 3 of the 4 units are used).** `killRoot` ends on a step cut at `e` that lasts `found`, with
`|e - found| <= d = 1e-6 x step`, or on the bracket's upper end, priced exactly and dead by then. The step's rates are booked
over `found` seconds. Hits: `(P(t + e) - P(t)) x found / e` pulls booked against `P(t + found) - P(t)` fired, at most
`fire rate x d` more. Ticks: the step's share (`dotShareAt`, at most `fire rate / sustained`) for `d` seconds too long, at
most the ticks of `fire rate x d` pulls. Heat: its rate is at most `heat a second x P`, for `d` seconds too long, at most
`p x b x d`, and `p <= fire rate x T`, so `fire rate x d` pulls' worth of a fight of `T`. Three times `fire rate x d` a kill;
`creditedPulls` gives `4e-6 x fire rate x max(0.5, seconds / 8)`, and a step is at most `max(0.5, t / 8)` long (`stepEnd`)
with `t <= seconds`.

**The rest of a run (proven).** After each kill the same holds for the kills left in the seconds left: fewest pulls by
Jensen over the fights left, at most `P(seconds left)` fired from any phase by (i), builds at most the caps by A2.

## Left open

- A2: the one assumed case of S4 (a status chance of 0 without stacks and above 0 with them). F1 and F2 are facts about
  today's data; their tests fail on a new on-kill pool or a negative per-status bonus, and then S2 to S4 need reading again.
- The three A2 counterexamples are field by field; whether any run beats its bound because of them: not found, not excluded.
  The code no longer claims anything there.
- The simulation's ceiling (`stepsTooLong`) calls the same `atFullStacks` and so got the same checks; `simulationCeiling`
  itself and D1 for the simulation were not read here.
- `hitEnemy` with a timed trait buff (Athodai's Overdrive) returns the given-up hit of the buffed run without pricing the
  blend with the plain run. That the plain run is never faster was not looked at.
- tests/simulated-run-bound.test.ts and tests/room-bound.test.ts take more than 100 s on one thread and were not run in
  full for this pass (one test of the first was); the change only makes `pullCeiling` return null more often.
- A build from the game data that breaks the old bound of result 2: not found, not excluded.
