# A1, "the ceiling's hit is at least every step's hit": proof, and one counterexample beside it

State 2026-12-24. Two results.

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
that change anything but the fields of `RAISED_BY_STACKS` upwards (`atFullStacks`).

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

**D1 (data, checked for mods).** No forced Gas proc needs a crit. The only forced proc among `snapshot.mods` is Hunter
Munitions (Slash on a crit); weapon traits push `requiresCrit: false` (build.ts 949, 2179). Arcanes were not checked. This is also A4 of docs/room-bound.md for Gas; for Blast nothing is diluted (`kept = 1`).

**A2 (assumed, with the condition named).** The build at any stack count of the run, whole or the mean of a long fight
(`runFight`), has every field of `RAISED_BY_STACKS` at most the cap's and every field of `FIXED_BY_STACKS`, the shares and
the procs equal. `atFullStacks` checks the two ends. In between it holds when every effect of a run source has one sign:
`conditionStacks` returns `min(stacks, cap)`, an effect adds `value x stacks` to its pool, so each field moves one way along
each source's stacks, and a field equal at both ends is constant. Two sources that cancel at the ends would break it. Looked
for in the data: no on-kill effect of a mod has a value below 0 (only mods with a `condition` naming a kill were read; arcanes not).
Not proven: that every field is monotone in its pool for every pool (`resolveBuild` was not read whole).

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

## Left open

- A2 beyond the sign condition (see above), and the same check for arcanes.
- D1 for arcanes.
- A build from the game data that breaks the old bound: not found, not excluded.
- Not looked at here: the Jensen step for a run whose fights start mid-magazine, `leftUndone`, the kill credit. They are
  steps 4 to 6 of formulas.md section 14, not A1.
