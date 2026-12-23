# A ceiling for every build below a node of the walk (#351)

`src/engine/group-bound.ts`, `group-bound-case.ts`, `group-bound-mirror.ts`, `group-bound-riven.ts`.
This is the proof the code cites. It generalises the bound on one build (#407, `run-bound.ts`, `damage.ts` `pullCeiling`,
`docs/formulas.md` section 14) to all builds below a node of the brute force's walk.

Status in one paragraph. The claim is proven for the steady estimate as it is in this branch, under
the assumptions of section 2, with the open points listed in section 10. Writing the proof found six
gaps. One was a real counterexample in the bound on one build too (section 6.3). All six are closed
in the code and have a test. The random attack of section 10 found no violation after that.

Rivens (section 13, 2026-12-23): a riven in the base is now covered, as one more mod of every node.
That is what a run of the riven search walks, and there the ceiling pays: section 13.8. The same
ceiling over whole groups of rivens holds too, but refuses too little to be worth using (13.9).

## 1. The claim

A node of the walk is: the mods chosen so far (the fixed mods, the Exilus mod and the chosen
candidates), the index `start` from which candidates may still be added, the number `free` of slots
left, and `allowed` seconds.

A **completion** of the node is a build with the node's mods plus at most `free` candidates of index
`start` or more, its elemental mods in any slot order.

**Claim.** If `GroupBound.tooSlow(chosen, start, free, allowed)` is true, then every completion, in
every slot order, has a steady-estimate run of `kills` kills that takes more than `allowed` seconds
(`hitEnemy` with `{ attenuation, steadyStatus: true, kills, input }`, the run's seconds being
`timeToKill x kills`; a run that never kills counts as longer than any time).

The walk uses it with `allowed = secondsAllowed(objective, kills, floor)`: a run longer than that
scores below the floor (`pruning.ts`), so no completion can be kept.

`tooSlow` returns false whenever it cannot say. A false answer claims nothing.

## 2. What is assumed

1. **The model is the steady estimate.** The claim is about `damage.ts` `fightLengthHit` /
   `fightRun` / `SteadyFight`, not about the game and not about the step simulation.
2. **The plan is covered.** `uncovered()` returns null. It refuses: a base that sets a field outside
   `BASE_FIELDS` (arcanes, buffs, shards, a heavy attack, an Incarnon choice...; a riven is covered
   since section 13), an element bonus that does not come from a mod, one kill,
   exalted and battery weapons, Coda Motovore, Venato Prime and the "next shot" weapons, damage
   attenuation, an Incarnon form, a shell-by-shell reload, any conditional effect, timed, ammo or
   reload buff of the weapon itself, arcane procs, Tau damage, a thrown attack, a reload shorter than
   its delay, and any pool of the weapon's own that the ceiling does not follow.
3. **Every mod of the node is followed.** A mod with an effect the mirror does not follow is
   `opaque`. A node that holds one, or can still get one (`free > 0` and one among the candidates
   from `start`), gets no answer (`ownOf`).
4. **The walk scores what the claim is about.** `bruteforce.ts` `groupBoundOf` builds the ceiling
   only for one simulated enemy, objective `ttk` or `kpm`, no required status, no mission. Every
   covered build is priced once (`pruning.ts` `pricedOnce`): arcanes are not allowed in the base, and
   mods with timed, ammo or on-reload effects are opaque.
5. **The mirror follows `build.ts`.** `tests/group-bound.test.ts` checks that every pool key
   `build.ts` reads is in `KEYS_READ`. A key that is read and has no pool makes its mod opaque. That
   test catches a new key. It does not catch a change in how an existing key is used: such a change
   needs this document read again.
6. **Candidates are at their top rank** and fixed mods at the rank the plan gives. That is how the
   walk resolves them.
7. Floating point: the comparisons carry a relative headroom of 1e-6 (`ROUNDING`). No further
   analysis of rounding is made.

## 3. Shape of the proof

Fix a completion B and a slot order. Let S be its run's seconds and suppose S <= `allowed`. We show
`tooSlow` is false. Four parts.

- **Part A (sections 4 to 6): the fight.** What the steady estimate books in a fight is bounded by
  the pulls fired, each worth at most a weighted sum of four ceilings: direct damage a layer,
  damage over time a layer, Heat a second a layer, and the pools of a kill.
- **Part B (section 7): the numbers.** For the case that matches B's elements and pairing, each of
  those ceilings as `caseCeiling` computes it is at least B's, in every state B's fights can be in.
- **Part C (section 8): the pulls.** The pulls the ceiling grants are at least the pulls B's run can
  be credited with.
- **The combination (section 6.6).** `fewestPulls` of the case is at most the pulls of Part C. So the
  case is not "too slow", and `tooSlow`, which needs every case too slow, is false.

Notation. P(t): pulls fired in the first t seconds of a fight (`dot.ts` `pullsBy`, from the fight's
magazine phase). f: the fire rate. K: the kills. T_k: seconds of fight k. Layers: Overguard, shields,
health. w: a weight per layer, any numbers >= 0.

## 4. Part A: what one fight books

A fight (`SteadyFight`) goes through time steps. Step [a, b] is priced by one `hitOnce` at the state
of its midpoint and spends `rate x seconds` on the layers in order (`spendLayers`).

### 4.1 Direct damage is the pulls of the step

`progress` passes `firing = (P(b) - P(a)) / ((b - a) x sustained)`, and `hitOnce` sets
`firePulls = sustained x firing x beam`. `layerRates` gives the direct rate `shot x firePulls`. Over
the step that is `shot x beam x (P(b) - P(a))`, and beam <= 1 (`beamShare` is a share of full
damage). So the direct damage a step can book on a layer is at most the pulls fired in it times the
shot's damage on that layer in the step's state.

`spendLayers` spends time, not damage: a layer gets `rate x (seconds spent on it)`, and the seconds
sum to at most b - a. While shields are up the health also loses `bypass x seconds` (`drainBypass`).

### 4.2 A proc is booked with at most all its ticks

Slash, Toxin, Electricity, Gas, Blast (`dotShareAt`, not Heat). The settled rate of a type is
`procs per second x damage per proc`. A step multiplies it by
`firedWithin(at - delay, ticking, half) / ticking`. With `half > 0` that is the exact mean over the
step of the pulls fired in the last `ticking` seconds (`pullsIntegral`, closed form), in seconds of
sustained fire. So over the step the type books

    (integral over the step of the pulls fired in (t - delay - ticking, t - delay]) x procs a pull x damage a tick-second.

Summed over the steps this is an integral over the fight. Each pull is inside the window for at most
`ticking` seconds, and `damage a tick-second x ticking` is the damage of the proc. So a pull's procs
are booked with at most all their ticks. The +1 of a merged tick (Gas): section 7.9.

### 4.3 Heat is booked for at most the length of the fight

`dotShareAt` for Heat uses `stacks <= all`, where `all` is the procs of every pull fired so far, read
at the step's midpoint. A pull fired at time s is counted in the steps whose midpoint is after s.
Their lengths sum to at most T_k. So a pull's Heat procs are booked for at most T_k seconds, each
second one tick.

The settled rest of a fight (`run()` after 48 steps) books a Heat proc with `ticks` seconds instead.
It is only reached after 48 steps, which is at least 213 s (computed for status durations from 0.1
to 8 times: 213 to 247 s), and `ticks = floor(6 x duration)` is at most 48 there. So `ticks <= T_k`
and the bound "at most T_k seconds" holds for those pulls too. This needs a status duration below
about +3400%, which no build reaches (the snapshot's mods add up to far less).

### 4.4 The state never beats the caps

Every hit of a step is priced from B's build with some number of Viral, Magnetic, Corrosive,
Puncture and Cold stacks and some Heat strip (`steadyStatusDebuffs`, `withSteadyCrit`), and, in a run
with on-kill stacks, at some stack count between 0 and the cap of each conditional effect
(`fightRun`, `runFight`, `meanKillStacks`). Section 7 shows the ceiling is at least the hit at every
such state.

### 4.5 A fight's stacks

Stacks of a status at a step are `procs a pull x` a mean of `P(t) - P(t - life)` over the step, by
time or by pulls (`stacksAt`, `pulledWithin`). A mean is at most the maximum. Statuses start at zero
with each target, so only pulls of this fight count, and t <= T_k. Hence

    stacks <= min(cap, procs a pull x the most pulls in any min(life, T_k) seconds).

The most pulls in any window of length L of a magazine cycle is the pulls of a window that starts
with a full magazine, P_0(L): a window holds floor(L / cycle) whole cycles, each with one magazine
of fire wherever it starts, and a rest that holds at most min(fire time, rest) seconds of fire.

## 5. Part A: layers and weights

Take any weights w. Let, for one pull of B in any state: D_l the most direct damage on layer l,
bypass the most Toxin on health past shields, Q_l the most damage of all ticks of its procs other
than Heat on layer l, H_l the most Heat on layer l a second.

**Lemma (worth).** The weighted damage a fight books, sum over layers of `w_l x damage on l`, is at
most

    pulls credited x max(D_og x w_og, D_sh x w_sh + bypass x w_he, D_he x w_he)
      + pulls credited x ( max(Q_sh x w_sh, Q_he x w_he) + T_k x max(H_sh x w_sh, H_he x w_he) ).

Argument. Direct: in a step the time is split over the layers, so the weighted direct damage is at
most (pulls of the step) x the largest weighted direct damage of a layer; during the shield phase
the health loses the bypass as well, which is the middle term. Ticks: status damage is not credited
on Overguard (`layerRates`: the Overguard rate is direct only). At any moment the ticks land on the
layer that is up. A pull's other ticks are worth at most max over the layers of Q_l x w_l in total
(4.2), and its Heat at most T_k x max over the layers of H_l x w_l (4.3).

The two maxima have to be taken apart. A proc can tick on the shields while they last and its Heat
on the health afterwards. Example: one pull, its proc deals 60 to the shields over its ticks and
nothing to health, its Heat deals 10 a second to health and nothing to shields, 60 shields and 600
health. The target is dead after 66 s with one pull. One maximum over `Q_l + H_l x T` gives 1.9
pulls. This was gap 2 (section 9).

**Lemma (cost).** A fight that ends with health at 0 has booked at least
`sum of w_l x pool_l` on the layers, if the shields were emptied. If Toxin can bypass them
(`bypass > 0`) the shields may be left, so the cost is taken with w_sh = 0. Any weights are allowed,
so that is a valid choice for every kill, and it keeps one formula for all kills of a run.

## 6. Part A: where a fight ends, and the run

A fight ends in one of four ways.

### 6.1 The settled rest

After 48 steps, or when the settled state can no longer change: `rest` seconds at the settled rates,
then `secondsToFire(P(t) + rest x sustained)`. The damage booked is exactly that of
`rest x sustained` pulls at settled rates, each with all its ticks, and `secondsToFire` is the time
by which that many pulls are fired (its 1e-9 magazine tolerance is inside `ROUNDING`). No over-credit.

### 6.2 The step that kills (`killIn`, `killRoot`)

The step is cut at `end` seconds and priced there; `lasts(end)` is when the pools run out at those
rates. `killRoot` returns one of two things (#420).

(a) An upper end `high` of its bracket. `high` only ever takes values where `lasts(high) < high`:
the step cut at `high` kills inside itself. The kill is timed at `high` and the damage booked is that
of `lasts(high) / high <= 1` of the step's rates. No over-credit: the pulls of [t, t + high] were
fired by the time the fight ends.

(b) `found = lasts(end)` with `|end - found| <= 1e-6 x length`. The fight ends at t + found, and the
step's rates are booked for `found` seconds although they were measured over `end` seconds. Let
d = found - end. Direct damage: the pulls booked are `dP(end) x found / end`, where dP(x) = P(t + x) -
P(t); the pulls fired by the end of the fight are dP(found). Since dP(end) <= f x end and dP changes
by at most f a second,

    pulls booked - pulls fired <= dP(end) x d / end + f x |d| <= 2 x f x |d|.

If the trigger fires through the whole cut step, dP(x) = f x and the difference is 0: the error only
exists when a magazine runs dry or a reload ends inside the step that kills. Ticks: a pull's ticks
are booked for at most |d| seconds more than they landed, which matters only for a pull whose last
tick the kill cuts off, at most `f x ticks` pulls, each over-credited by at most |d| / ticks of its
procs: at most f x |d| pull-worths. Heat is booked for at most T_k seconds by 4.3 with the step
counted at its booked length, so it needs nothing.

Together at most 3 x f x |d| <= 3e-6 x f x length pull-worths a kill. A step is at most
max(0.5 s, t / 8) long (`stepEnd`), and t <= `allowed`. `creditedPulls` adds

    kills x 4e-6 x f x max(0.5, allowed / 8)

to the pulls a run has. This was gap 3 (section 9): before, only the 1e-6 of `ROUNDING` stood
against it, which is too little for a kill that needs less than a thousandth of the pulls its last
step could fire. No such run was found; the allowance costs nothing measurable.

### 6.3 The early finish

`advance` ends the fight after a step that did not kill once the pools left sum to at most 0.1% of
their total. That is 0.1% of the **summed** pools, wherever they are. The cost of a kill is weighted.
What is left is in the last layers: the layers empty in order, so the health is left first, then the
shields, then the Overguard. With Toxin past shields, part of the health may be gone while shields
are left; the shields weigh nothing then. `leftUndone` takes the most weighted damage that can be
left: 0.1% of the total, filled from the health backwards.

This was gap 1, and it was a real counterexample in the bound on one build (#407) as well, which
took 0.1% off the weighted cost. Stug, no mods, against a level 5 Corrupted Heavy Gunner with 13,372
Overguard, 2 kills: the fight ends with up to 14.3 of its 893 health left, 0.16% of its pulls. The
run takes 127.622 s; 127.639 s were "proven". `tests/run-bound.test.ts` has it.

With health below 0.1% of the summed pools the fight can end with all of it left, and nothing is
claimed for that layer.

### 6.4 A fight that cannot kill

`openFight` returns the settled hit when it never kills. The run then has no time, and the walk
scores it below every build that kills. Consistent with "longer than any time".

### 6.5 One kill

By 5 and 6.1 to 6.3, for fixed weights w, kill k satisfies

    cost - left undone <= (pulls credited to kill k) x (M + U + V x T_k),

with M the direct maximum, U the tick maximum, V the Heat maximum of the worth lemma. So kill k needs
at least g(T_k) = (cost - left undone) / (M + U + V x T_k) credited pulls.

### 6.6 The run (Jensen)

The trigger never stops between kills and each fight starts at the magazine phase the last one
ended at (`fightRun`: `phase = (phase + timeToKill) % cycle`). So the pulls fired in the run are
P_0(S), and the pulls credited are at most `creditedPulls(P_0(S))`.

g is convex in T (a constant over a line that rises with T, weights fixed). So the kills together
need at least K x g(S / K) credited pulls. `fewestPulls` computes K x g(max(heatSeconds, S / K)),
which is no more, since g falls with T. (The maximum with `heatSeconds` is only slack. Taken per
kill, max(ticks, T_k) would break the convexity; it is applied after Jensen, where it is safe.)

One maximum over `Q_l + H_l x T` instead of two would make g the smaller of two convex functions,
which need not be convex. That is the second reason for gap 2.

A trigger that never reloads fights every kill alike unless the run earns stacks (`oneFight`): the
run is K times the first fight, and the same inequality holds with T_k all equal.

The weights. `fewestPulls` takes w_l = 1 / (D_l + Q_l + H_l x chain) for a layer with a pool and 0
for a layer without, and returns 0 (no claim) when a layer with a pool takes no damage. Any weights
are valid; these are exact for one layer.

**Monotone in the ceilings.** For fixed weights, raising D, Q, H or the pulls granted can only lower
`cost / worth` or raise the pulls. The weights are computed from the ceiling's own numbers, not from
B's, and that is fine: the lemmas hold for any weights. So it is enough that each number of the
case's ceiling is at least B's. `fewestPulls` need not be monotone as a formula, and it is not
claimed to be.

## 7. Part B: every number is a ceiling

"The pool at its maximum" is only a ceiling where the result does not fall when the pool grows. Each
lemma says where that is checked. `pools` are the largest sums, `lows` the smallest.

### 7.1 Pool sums (`sumPools`, `mirrorOf`, `suffixTables`)

Bounds `build.ts` `collectEffects` / `scaledEffectValue` / `routeEffect`.

For a followed pool p, B's sum is the weapon's own plus, for each of B's mods, `value x rank x stacks
x combo x bow x set x direct share`. The mirror stores per mod:

- `plain[p]`: unconditional effects as they are (a bonus times the largest set factor
  `amplifyMost`, a malus without it), plus conditional bonuses at `max(1, maxStacks)`.
  `conditionStacks` never returns more than the cap (`Math.min(stacks, cap)`), also with a pinned
  count or stack mode `max`, and the reload, first-shot and energy factors are at most 1.
- `perType[p]`: per-status-type effects, multiplied by the node's largest status-type count (7.11).
  Negative ones make the mod opaque.
- `low[p]`: the least: a bonus without its set, a malus with it, conditional maluses in full,
  conditional bonuses off.

For the node's own mods the ceiling adds `plain + types x perType`. That is at least their real sum:
every term is at least the real term. An unconditional malus is taken as it is; it cannot be absent,
because a covered mod's unconditional effect always applies (the gating of `resolveGated` only
zeroes conditional sources, forms and spectral hits are not covered).

For the free slots it adds, pool by pool, the `free` largest `max(0, plain)` and `max(0, perType)`
among the candidates from `start` (`topPlain`, `topPerType`). Any `free` or fewer of them sum to at
most that. The pools are maximised independently of each other, which is more than any one build
has, and that is allowed because every later use is monotone in each pool separately.

`lows` takes the own mods' `low` plus every malus of every candidate from `start`. That is at most
any completion's sum.

Mods at their rank: `rankFraction` is `build.ts` `rankScale`. Combo, bow and direct share
(`scaleOf`) read the weapon without mods; no covered mod changes them.

### 7.2 Damage per type (`eachCase`, `directCeiling`)

Bounds `build.ts` `moddedDamage`, `damage.ts` `typeDamage` / `shotDamage`.

Before the damage bonus, B's amount of a physical type is `max(0, base x (1 + pool))`: rising in the
pool. Of a combined type the weapon has or a mod adds outright: `base + baseTotal x pool`: rising.
Of a paired element: `own + baseTotal x pool`, summed over the pair: rising. Elements: section 7.13.

Rounding: each type is rounded to the nearest 1/32 of the modded base (`quantizeDamage`), so it is
at most half a step, `baseTotal / 64`, above the unrounded amount. `directCeiling` adds that half
step to every type present. A type whose unrounded amount is 0 stays 0 after rounding, so no type is
missed.

Then `x damageBonus`: `max(0, 1 + baseDamage pool) x max(0, 1 + directDamage pool)`, both rising.
The final factor is 1: `damageMultiplier` is not followed (opaque / uncovered), so `finalFactorOf`
returns 1 whatever the overload share. Flat base damage, element multipliers, conversions, Madurai,
Plated Round, Compression and the sniper combo are opaque or uncovered.

On a layer: `x location x (1 + modifier)`, times `1 - armour reduction` and Viral on health,
Magnetic on shields and Overguard, the shield's own reduction, the Overguard multiplier. All of
these are constants of the target and the weapon without mods, or status factors of 7.7 and 7.8.
The location is constant because every weak-point and body-shot pool is not followed.

Armour floor: with armour each type deals at least 1 a pellet (`max(x, 1) <= x + 1`). The ceiling
adds `types x crit x multishot x faction`.

Then `x average crit x multishot x faction`: 7.3 to 7.5, 7.12.

### 7.3 Multishot

`max(floor, base x (1 + pool))`, rising in the pool. The floor is 0 for a held trigger, else
`min(1, base)`; both sides read the weapon's own trigger (`attackTrigger`, no Incarnon form here).
Melee Duplicate is not followed.

### 7.4 Crit chance and tiers (`scalarsOf`, `critOf`)

Chance: `max(0, base x (1 + pool) + flat) + Gladiator x combo steps`, rising in the pool. The
ceiling takes the Gladiator table at the most pieces a completion can have, which is at least the
value at B's pieces because `tableValue` is the largest value of any threshold reached. B floors the
sum at 0; the ceiling floors the first part, which is not less. Then `+ 0.05 x Puncture stacks`
(7.7).

Average: `critTierAverage(chance, tierBonus, perTier)` with `perTier >= 0` is
`1 + (chance + p x tierBonus) x perTier` between whole tiers: rising in the chance, in the Vigilante
tier bonus and in `perTier`. The ceiling uses `perTier = max(0, ...)`: when B's crit multiplier is
below 1, B's average is at most 1 and the ceiling's is at least 1. That is why the group ceiling
needs no "crit below 1" exception.

Head: the head share of a hit uses `2 x multiplier - 1` a tier where the head can be crit-headshot,
and the weak-point crit chance, both constants of the weapon without mods. The average is the
weighted sum of head and body with a constant weight.

A hit that crit (`onCrit`, for procs only a crit causes): `(average - (1 - p)) / p`, constant in the
chance up to 100% and rising after, rising in `perTier`. The ceiling takes the larger of it and the
average.

Not followed, hence opaque: a bonus for not critting, Enervate, a crit-chance gate, Doughty.

### 7.5 Crit multiplier

`max(0, base x (1 + pool) + flat) + Cold`, rising. The base is rounded (`quantizeCritBase`) unless
the build turns rounding off. The ceiling used the rounded base in both cases, which is too low by
up to 0.004 with rounding off (Boltor: 1.8 against 1.7973). Gap 4, fixed; in practice the half
rounding step of 7.2 was larger than the loss, so no counterexample exists in the data.

Cold adds at most +1.0 (frozen); every other state is +0.5 or less (`coldCritBonus`,
`ColdTimeline`, `settledColdBonus`). The ceiling adds 1 as soon as a Cold proc is possible.

### 7.6 Status chance and a type's share of the rolls (`procsOf`)

Chance: `max(0, base x (1 + pool) + flat)`, rising. Tau is not covered.

A type's natural procs a pull are `multishot x status chance x its share of the damage`
(`procRates`). The share is `q_t / sum of q`, with q the rounded amounts. It rises in q_t and falls
in every other q. The ceiling takes `q_t <= most + half` and every other
`q >= max(0, least - half)`, where `least` comes from `lows`: the own mods' elements at their
unamplified value, physical types with every possible malus. A candidate's element counts for
nothing in `least`. The uniform factors after rounding cancel in the share.

### 7.7 Status caps and windows (`statusCaps`)

By 4.5 a status has at most `min(cap, procs a pull x P_0(min(life, T_k)))` stacks. The ceiling takes
the procs a pull of 7.6 and 7.10, the life `6, 8 or 10 x duration` at the longest duration, the
pulls of the fastest trigger (section 8), and `allowed` in place of T_k when `allowed < 8 s`, else
the whole life. All rising. Caps: Viral, Magnetic, Corrosive 10, Puncture `5 + ceil(pool)`.

Puncture is counted with every crit-only proc landing (`crits = 1`); the other statuses with the
share of hits that crit at the raised crit chance.

Stacks the player gives (`debuffs`) are kept where they are larger. Arcane procs are not covered.

### 7.8 Armour strip, Viral, Magnetic

`effectiveArmor` falls with the Corrosive stacks and the Heat strip, so the damage rises. Heat strip:
`0.5 x (1 - e^-stacks)` at most, the ramp of `steadyStatusDebuffs` being at most 1. `viralMultiplier`
rises with the stacks. The given flat and percentage strips are constants.

### 7.9 Damage over time (`dotCeiling`)

Bounds `dot.ts` `computeDot` / `dotEntry`.

A proc's tick is `(seed x faction + 1) x coefficient x (1 + element pool) x status damage x faction`
times the crit of the hit that seeded it, the location, the tick type's modifier, and on health
armour and Viral. `seed = baseTotal x damage bonus of 7.2 without the direct part`. All factors
rise in their pools; `max(0, 1 + pool)` is used where B's own factor could go below 0. A crit-only
proc carries `onCrit`, every other proc the average (7.4).

Ticks a proc: `floor(6 x duration)`, at least 1, rising. Blast: one hit, no +1.

Merged ticks (Heat, Gas): `dotEntry` adds one +1 a tick while any stack is up, at the rate
`(1 - e^-active) x scale` a second with `active = procs a second x 6 x duration`. Since
`1 - e^-x <= x`, that is at most `6 x duration x scale` a proc. For Heat, booked a second (4.3), the
+1 is at most `scale x 6 x duration / ticks` a proc-second, and `6 x duration / ticks < 2` because
`floor(x) > x / 2` for x >= 1 and ticks = 1 for x < 1. The ceiling takes `2 x scale`.

Gas keeps at most 10 stacks (`kept <= 1`): ignoring that only raises the ceiling.

Natural procs of several types share one status roll. The ceiling takes the smaller of: each type at
its largest share, and all rolls on the type that does most. Both are upper bounds, because the
shares sum to at most 1.

Heat a second (`heatPerSecond`): the procs a pull times the tick with its +1, on each layer.
`heatSeconds` is the tick count at the longest duration.

### 7.10 Guaranteed procs

A forced proc lands at `multishot x chance`, a crit-only one times the share of hits that crit
(`procRates`). The ceiling collects the weapon's own, the node's and, with a free slot, every
candidate's (`ownOf`), each at its largest set factor. A conditional or negative one makes the mod
opaque. Only Hunter Munitions has one in the snapshot.

### 7.11 Status-type count (`statusTypesAtMost`)

Bounds `build.ts` `ownStatusTypes`, used by per-status-type effects only, which are bonuses (7.1).
B's count is the damage types it deals other than True, plus the types of its forced procs. The
ceiling counts: the weapon's physical types, the extra types the player gives, a type for every two
base elements rounded up, every combined type the weapon has or any mod can add, every forced proc
type. A physical type cannot be added by a mod (`base x (1 + pool)` with base 0). Counting a type
twice only raises the count. A count the player gives is used as it is.

The elements a free slot can add were counted as one a slot. A mod with two base elements (only a
riven) would add two. Gap 5, fixed with `perMod`: the most base elements one candidate has.

### 7.12 Faction

Bounds `damage.ts` `factionMultiplierOf`: `1 + bonus against the target's faction + bonus against
"all"`. `build.ts` keeps a faction effect under the name it carries (`routeAdd`), and the two names
are all that is read, so an effect that names another faction does nothing against this target and
is left out, bonus or malus (`routeFaction`). Until section 13 a bonus was counted whatever faction
it named, which was valid and looser, and a malus was opaque.

The factor enters the direct damage once and a tick twice (the seed and the tick, 7.9). Both rise
with it while it is at least 0. A malus can take it below 0 in principle (a riven card typed in with
a value past x0), and a negative factor squared is positive: no answer when the least a completion
can have, `1 + lows[faction]`, is below 0 (`scalarsOf`). Only a riven has a faction malus.

### 7.13 Element pairings and slot orders (`pairingsOf`, `eachCase`)

`build.ts` `combineElements`: the mods' base elements in slot order, each where it first appears,
then the weapon's own in Heat, Cold, Electricity, Toxin order unless a mod placed it; consecutive
ones pair.

B's mods add some set E of base elements. E is the node's own elements plus a subset X of the
elements the candidates from `start` have, and X has at most `free x perMod` members. `eachCase`
visits every such X. For E it visits every order of E (`permute`), followed by the weapon's own
elements not in E, and keeps each distinct pairing once. B's slot order is one of those orders. So
B's pairing is a case.

In that case, an element in E gets `own + baseTotal x max(0, pool)`, an element not in E only the
weapon's own amount: B has no mod of it. The other pools do not depend on the case.

`tooSlow` is true only when every case is too slow. B's case is one of them.

Conditional or negative elements, conversions and Tau are opaque.

### 7.14 Set bonuses

Gladiator and Vigilante are the only table sets `build.ts` reads (`setValue`), and both only raise
(7.4). Amplify sets multiply a mod's own effects; the largest factor at the most pieces possible is
used for bonuses and for the low of maluses (7.1).

### 7.15 Later kills and on-kill stacks

A later kill starts with fresh statuses and at some magazine phase; 4.5 covers the phase. On-kill
stacks only move conditional effects between 0 and their cap (also the fractional mean stacks of a
fight that outlasts the timer), which 7.1 covers: `plain` has them at the cap, `low` has them off.
Conditional effects are followed only on pools where more is more damage (`CONDITIONAL_POOLS`);
on fire rate, magazine, reload, duration or a damage type they make the mod opaque.

The group ceiling therefore also covers builds for which the bound on one build says nothing
(`atFullStacks` null, crit below 1).

## 8. Part C: the pulls a run has

### 8.1 `pullsBy` is monotone

Is `pullsBy` rising in the fire rate f and the magazine, and falling in the reload? Yes. With S =
magazine / ammo cost shots a magazine and R the reload (and spool-up), the j-th pull is fired at

    tau(j) = j / f + (ceil(j / S) - 1) x R,

and `pullsBy(t)` is the largest j with tau(j) <= t (checked against the code's closed form: inside
a magazine and inside a reload). tau falls with f, falls with S (fewer reloads before pull j) and
rises with R. So the largest j with tau(j) <= t rises with f and S and falls with R, at every t.
`tests/group-bound.test.ts` checks it on 4000 random triggers at 8 times each.

### 8.2 The fastest trigger of the node (`scalarsOf`)

- Fire rate: `max(0.05, base x (1 + pool) x own factor)`, rising. A fire-rate lock sets it to the
  base. If the node has a lock: the base. If only a free slot can add one: the larger of the two.
- Magazine: `max(1, round(base x (1 + pool)))`, rising.
- Reload: `delay + (reload - delay) / (1 + reload speed)`, falling in the reload speed while
  `1 + reload speed > 0`, given `reload >= delay` (required by `uncovered`). At -100% or below the
  time is negative or infinite and `pullsBy` takes a negative one as 0: such a build reloads at
  once, faster than the ceiling's best. Gap 6, fixed: no answer when the lowest reload speed a
  completion can have (`lows`) reaches -100%. No mods of the snapshot get there (the worst sum is
  about -0.5); a riven could.
- Ammo cost: the weapon's own; mods that change ammo are opaque. Spool-up: 0, the least.

The ceiling takes all three at their best together. By 8.1 its `pullsBy` is at least B's at every
time, and `pullsBy` rises with time, so `pullsBy(fastest, allowed) >= P_0(S)` for S <= allowed.
`creditedPulls` (6.2) is added with the fastest fire rate.

The same trigger and the longest duration give the window pulls of 7.7.

### 8.3 The two variants

- Default (`exactKills`, walk option `groupBound: true`): the pulls above.
- `noReload` (`exactKills: false`, walk option `'no-reload'`): `fire rate x allowed`, as if the
  trigger never reloaded. That is at least `pullsBy`, so it follows from the default's proof and is
  only looser. It was the default while the step that kills had no guarantee (before #420): then a
  kill could be timed before its pulls were fired, and the reload time was the slack that hid it.

## 9. Gaps found, and what was done

| # | Gap | Reachable? | Fix | Test |
|---|---|---|---|---|
| 1 | The fight ends at 0.1% of the summed pools; the bound took 0.1% off the weighted cost (6.3). Affects #407 too. | Yes: Stug vs Corrupted Heavy Gunner 5 with 13,372 Overguard, 127.622 s run, 127.639 s "proven". Needs much Overguard or shields on little, hard health. | `run-bound.ts` `leftUndone` | `run-bound.test.ts`: "a fight that ends with health left...", "a fight ends with 0.1%..." |
| 2 | One maximum over ticks + Heat x T is not a ceiling for a proc that changes layer, and breaks Jensen (5, 6.6). Affects #407 too. | By construction (synthetic numbers). Not found in real runs. | Heat's maximum apart in `fewestPulls` | `run-bound.test.ts`: "a proc can tick on the shields first..." |
| 3 | `killRoot`'s tolerance against 1e-6 headroom (6.2). Affects #407 too. | Only for kills that need under a thousandth of a step's pulls and end at a magazine boundary. Not found. | `run-bound.ts` `creditedPulls` | `run-bound.test.ts`: "a run is credited with a little more..." |
| 4 | Crit base rounded although the build turns rounding off (7.5) | Not in the data (the half step of 7.2 is larger) | `frameOf` `critBase` | `group-bound.test.ts`: "with the rounding off..." |
| 5 | One base element a free slot (7.11, 7.13) | Only with a two-element riven among the candidates | `perMod` | "a mod with two base elements..." |
| 6 | Reload speed at -100% or below (8.2) | Only with a riven | no answer | "a node whose builds can reach -100% reload speed..." |
| 7 | A faction factor below 0 squares to a positive tick (7.12). Found when the riven's faction malus was followed. | Only with a riven card typed in past x0; no rolled riven gets there | no answer | "a faction malus on a riven..." covers the routing, not the guard |
| 8 | An element bonus that is not from a mod sits in the mods' place of the hierarchy, and a case without a mod of that element left it out (7.13) | No weapon of the snapshot (567 covered, none has one) | not covered: "an element bonus outside the mods" | none: nothing in the data reaches it |

The counterexample of yesterday's 'exact' variant (Tonkor vs Flossy Sawgaw 187, 32.277 s against a
claim of 32.359 s) was `killRoot` returning a time at which the pulls had not dealt the damage. #420
fixed `killRoot`; 6.2 is the proof that what it returns now is enough. The test is
"a run that needs another shot after a reload stays under the ceiling".

## 10. What is not proven

Said plainly:

1. **The mirror is read, not derived.** Section 7 was checked against `build.ts`, `damage.ts`,
   `hit.ts` and `dot.ts` by reading them, lemma by lemma, and by the tests. Nothing ties the two
   mechanically except the key list of assumption 5. A change to how `build.ts` uses a pool can
   break a lemma without a test failing, unless the random attack happens to hit it.
2. **Floating point.** Only the 1e-6 headroom. The closed forms of `pullsBy`, `pullsIntegral` and
   `pulledWithin` are taken as exact.
3. **The steady estimate's own lemmas.** 4.2, 4.3 and 4.5 are argued from the code of `dotShareAt`,
   `firedWithin`, `pulledWithin` and `stacksAt` as it is now. They are properties of #407's side of
   the code and have no test of their own beyond the run tests.
4. **The 48 steps.** 4.3 uses that 48 steps take at least 213 s. That was computed for six status
   durations, not proven for all.
5. **Counts.** The walk counts a refused set's slot orders as given up. A run slower than `allowed`
   is not always given up by the walk itself: its last fight can end just past the limit and be
   scored, below the floor. The kept builds are the same; the `givenUp` number could then differ by
   those orders. It did not in any comparison of section 11.
6. **Pulls at -100% reload speed, two-element mods, rounding off** (gaps 4 to 6) are closed in the
   code, but only synthetic mods test them.

## 11. Checks

Numbers of 2026-12-23, this branch. Scripts: the scratch folder named in the hand-over, `check4.ts`
(attack), `same.ts` (kept builds), `bench5.ts` and `prof3.ts` (speed).

### 11.1 The attack against the true best completion

For random plans (weapon, enemy, level, kills, objective, pool of 5 to 9 candidates) the script
prices every completion of every node of the walk in every slot order with the steady estimate, and
takes the fastest run below each node. A violation is `tooSlow(node, m x fastest)` being true for any
m of 1, 1 + 1e-6, 1.0005, 1.003, 1.02, 1.2, 3. Both variants are asked at every node. On an eighth of
the nodes the largest `allowed` that is still refused (the claim) is found by bisection and compared
with the fastest run.

Random knobs: rounding off, stacks given by the player, fixed mods at a random rank, Overguard given,
low levels. Targeted runs force the mods and enemies of one lemma.

| Run | Trees covered | Nodes | Builds priced | Violations default / no-reload | Closest claim / true, default |
|---|---|---|---|---|---|
| All 36 runs together | 1,642 of 1,920 | 192,888 | 120,496 | 0 / 0 | 0.99782 |
| of them: kill step, reloads (magazines of 1 to 3, low levels) | 136 | 12,207 | 7,602 | 0 / 0 | 0.99722 |
| early finish (Overguard given, armour, shields) | 89 | 9,252 | 5,589 | 0 / 0 | 0.98556 |
| Toxin against shields, with and without bypass | 53 | 12,113 | 8,428 | 0 / 0 | 0.99428 |
| Heat, status duration, beams, armour and shields | 66 | 17,853 | 11,558 | 0 / 0 | 0.98837 |
| sets, Cannonade locks, maluses | 43 | 10,561 | 6,259 | 0 / 0 | 0.98960 |
| status duration, per-status mods, Hunter Munitions, Cold | 18 | 4,654 | 2,895 | 0 / 0 | 0.94862 |
| melee, high crit tiers, fast triggers | 144 | 14,415 | 8,797 | 0 / 0 | 0.99754 |

173 weapons, 524 enemies, 333 mods were seen. Rounding was off 194 times, stacks were given 181
times, fixed mods had a random rank 297 times, Overguard was given 414 times. Not covered: a conditional
effect of the weapon 144, exalted 62, battery 28, a trait that reads the modded stats 20,
attenuation 14, shell-by-shell reload 10 (and 10 the script could not set up).

The median claim is about half of the true fastest run (0.40 to 0.65 by run), the best tenth above
0.85. The ceiling is valid and loose.

The attack samples. It cannot show the absence of a violation. The early-finish counterexample of
6.3 was found by a search made for it (one hit in about 25,000 tries) and by none of 49,000 + 53,000
random tries before it.

### 11.2 The kept builds

`runShard` with the ceiling off, on (default) and `'no-reload'`, same plan: the kept builds with
their scores, the sets and slot orders counted, and the number given up are compared.

16 weapons (Soma Prime, Hek, Tigris Prime, Nikana Prime, Dread, Ignis Wraith, Lex Prime, Tonkor,
Lanka, Boltor Prime, Acceltra, Kuva Bramma, Atomos, Galatine Prime, Rubico Prime, Akstiletto Prime)
against Elite Crewman 100, Corpus Tech 80 Eximus, Vapos Elite Crewman 60, Ancient Healer 60,
Corrupted Heavy Gunner 120 Steel Path, Treasurer 50 (shields Toxin does not pass), Nox 90, objective
ttk or kpm, 10 or 100 kept, pools of 11 and 12 candidates: 128 trees. Plus 12 trees of six of the
weapons against Bombard 150.

| | |
|---|---|
| Trees | 140 |
| Trees where the ceiling refused something | 132 (the other 8 are the Acceltra, which is not covered) |
| Sets in the 128 trees | 1,493,607 |
| Sets refused at the leaf / branches refused, default | 292,210 / 784,138 |
| Trees with different kept builds, default or no-reload | 0 |
| Trees with different counts of sets or orders | 0 |
| Trees with a different number given up | 0 |

`tests/group-bound.test.ts` keeps a small version of this check.

## 12. Speed, and the recommendation

The speed was not measured properly. The benchmark is put off to a run with `perf` on an idle
machine. What exists is **preliminary**: process CPU time, off and on taking turns, measured while
the machine was in use and several of these ran on the same core, so the noise is as large as the
effect.

| Tree (ttk, Bombard 150, pool 17, keep 200) | Sets | Off | On | Factor |
|---|---|---|---|---|
| Hek, three runs at once | 15,015 | 38.0 s | 40.1 s | 0.95 |
| Hek, later, with other load | 15,015 | 47.3 s | 43.7 s | 1.08 |
| Soma Prime | 24,310 | 21.0 s | 19.3 s | 1.09 |
| Tigris Prime | 19,305 | 41.2 s | 46.7 s | 0.88 |

What the profile says, and this part does not depend on the noise:

- The questions are cheap: 20 to 120 microseconds each, 1 to 2 s of a 40 s walk.
- The ceiling refuses many sets (Hek: 5,888 at the leaf and 9,000 branches, two thirds of all slot
  orders), but they are the cheap ones. A refused set would have cost about 0.5 ms to score: the
  bound on one build (#407) gives it up right after the build is resolved.
- The time is in the sets it does not refuse: 7,111 sets whose every order is given up by the walk
  itself, at 1.3 ms an order, 25 of 35 s. Their runs are slower than allowed, but by less than the
  ceiling's slack (claim / true around 0.5).
- Asking at more depths changes nothing (Soma Prime: from 0, 1, 3 or 8 free slots, 27.9, 27.3, 26.4,
  26.6 s).

So the gain is at most a few percent on these trees, and a cheaper question would not change it.
A tighter ceiling would.

**Recommendation.**

1. Ship the fix to the bound on one build (`run-bound.ts`, `damage.ts`, the first commit) to main
   now. It is a correctness bug in #407 that is live, whatever happens to the group ceiling.
2. Do not turn the group ceiling on for speed yet. It is proven and it keeps the same builds, but
   nothing measured so far shows a clear gain. Decide after the `perf` run.
3. For the riven search (#351) it does nothing as it is: a base with a riven is not covered
   (`BASE_FIELDS`). Covering a riven as a mod of the node with known pools is the step that would
   make it matter there, because a riven search prices the same tree for many rivens. That step
   needs gaps 5 and 6 closed, which they now are, and section 7 read again for negative riven stats
   (a riven malus on a pool the ceiling follows only as a bonus).

   *Done, section 13.* A riven run's walk takes about a third less CPU with it, a run in which no
   build reaches the bar a tenth, and the kept builds are the same. A whole riven search gains
   about 5% in a rough count, because those walks are 15 to 30% of it. The picker, the largest
   part, is not helped (13.9).

## 13. Rivens

Added 2026-12-23. Code: `group-bound.ts` `rivenOf`, `bareBase`; `group-bound-mirror.ts` `virtualMod`,
`virtualMirror`, `routeFaction`; `group-bound-riven.ts`. Scripts, logs and profiles: the notes folder
named in the hand-over, `riven/`.

### 13.1 What is claimed

**(a) A riven in the base.** The claim of section 1 holds for a plan whose base carries a riven
(`base.riven`, any `base.rivenSlot`): the riven counts as one more mod of every node. This is the
walk of a run of the riven search (`riven-search.ts` `rivenRunner`), which fixes one riven and lets
the brute force choose the mods around it.

**(b) The riven as the unknown** (`makeRivenBound`). The build's mods are fixed. If
`tooSlow(riven, allowed)` is true, the build with that riven in any slot, its negative at any roll
between the smallest and the largest (0.9 to 1.1), its positives at the largest roll (with `anyRoll`:
at any roll too), has a steady-estimate run of more than `allowed` seconds. If
`allTooSlow(layout, stats, allowed)` is true, the same holds for every riven of that layout whose
positives are `stats` followed by stats that come later in `order`, with any negative.

Both return false whenever they cannot say, as before.

### 13.2 A riven is a mod of the node

`build.ts` `addRivenSource` turns the riven into one source of kind `riven` whose effects are
`rivenEffects(snapshot, weapon, build.riven).effects`: plain additive effects with no condition, no
set and no rank of their own (the riven's rank and roll are already in the values). `rivenOf` calls
the same function and hands the effects to `mirrorOf` as a mod without rank or set, so a stat that
cannot roll on the weapon is dropped on both sides alike, and the value is the same number.

`build.ts` tells a `riven` source from a `mod` source in four places (and `arcanes.ts` in two, for
on-kill stacks, which a riven does not have):

| Place | What differs | Why it does not matter here |
|---|---|---|
| `spectralIgnores` | a riven's damage does not count on a melee Incarnon form's projectiles | an Incarnon form is not covered |
| `motovoreFactor` | Coda Motovore multiplies the physical bonuses of mods, not of a riven | Coda Motovore is not covered |
| `heavyFactor` | a melee riven's crit chance counts twice on a heavy attack | a heavy attack is not covered (`BASE_FIELDS`) |
| `notePhysicalMod` | none: a riven's physical bonus counts as a mod's for Tau | and Tau is not covered |

No other file of `src/engine` reads the kind of a riven source for a run's time (`gpu-model.ts`
reads it for Tau).
`tests/group-bound.test.ts` ("build.ts tells a riven from a mod only where the proof says it does")
fails when a place is added. It cannot tell whether the new place matters: that needs this section
read again.

**The weapon without mods.** `frameOf` and `uncovered` resolve the base without its riven
(`bareBase`). With the riven left in, its bonuses would be in the weapon's own pools and counted
again by its mirror.

**Its place among the elements.** `rivenSlot` puts the source between the mod sources, or behind the
weapon's traits, arcanes and Incarnon perks when it is not given (`gatherSources`). `combineElements`
takes the base elements of all sources in source order and the weapon's own after them. So the
riven's elements stand somewhere in the order of the mods' elements, wherever the slot is, provided
no source between the mods and the riven carries a base element. Arcanes and Incarnon perks are not
covered. A weapon trait could: `uncovered` now refuses a base whose resolve without mods has an
element bonus ("an element bonus outside the mods", gap 8). No weapon of the snapshot has one.
`eachCase` visits every order of the node's elements (7.13), so the riven's slot is one of them.

### 13.3 Section 7 and 8 read again for negative sums

A riven is the only thing that puts a large malus on most pools. The lemmas of sections 7 and 8 say
"rising in the pool". That has to hold for every sum a completion can have, also below -100%, and it
does because `build.ts` and the ceiling floor each number the same way:

| Riven stat | Pool | `build.ts` | The ceiling | Lemma |
|---|---|---|---|---|
| Damage (-108% on a Soma Prime, -144% on a Stug) | `baseDamage` | `max(0, 1 + pool)` | the same (`seedBonus`) | 7.2, 7.9 |
| Multishot | `multishot` | `max(floor, base x (1 + pool))` | the same | 7.3 |
| Critical Chance (-118% on a Nikana Prime) | `critChance` | `max(0, base x (1 + pool) + flat)` | the same | 7.4 |
| Critical Damage (-78% on a Soma Prime) | `critDamage` | `max(0, base x (1 + pool) + flat)`; can be below 1x | the same, and `perTier = max(0, ...)` | 7.4, 7.5 |
| Status Chance | `statusChance` | `max(0, ...)` | the same | 7.6 |
| Status Duration | `statusDuration` | `1 + max(-0.9, pool)` | the same | 7.7, 7.9, 4.3 |
| Fire Rate | `fireRate` | `max(0.05, ...)` | the same | 8.2 |
| Magazine | `magazine` | `max(1, round(...))` | the same | 8.2 |
| Reload Speed | `reloadSpeed` | no floor | no answer at -100% or below (gap 6) | 8.2 |
| Impact, Puncture, Slash | the type's own | `max(0, base x (1 + pool))` | the same; the least for the shares | 7.2, 7.6 |
| Damage to a faction | `faction` | `1 + pool`, no floor | `max(0, 1 + pool)`, no answer below 0 (gap 7) | 7.12 |
| Heat, Cold, Electricity, Toxin | the element | positive only (`noMalus`) | a negative one is opaque | 7.13 |
| Blast ... Viral, Status Damage | their pools | positive only (spliced) | as a mod's | 7.2, 7.9 |
| Ammo Maximum, Zoom, Recoil, Projectile Speed, Punch Through | none that a run's time reads | | inert | assumption 5 |
| Weak Point Damage, Weak Point Critical Chance, Ammo Efficiency | read by `build.ts`, not followed | | opaque: no answer | assumption 3 |

Three points that are easy to get wrong:

- **Crit damage below 1x.** The bound on one build (#407) says nothing for such a build, because
  more crits then deal less. The group ceiling takes `perTier = max(0, multiplier - 1)`: its average
  is at least 1 and the build's at most 1 (7.4). So a riven with -Critical Damage is covered here,
  and the walk gains most on exactly those runs (13.8).
- **Nothing is assumed about the estimate itself.** A shorter status duration can make the real run
  faster (Heat strips the armour sooner, `docs/performance.md`). The ceiling does not say "more
  duration is faster". It says each of its own numbers (window pulls, ticks a proc, the +1 of a
  merged tick) rises with the duration, and takes the strip at its cap whatever the duration (7.8).
- **The four inert stats.** `riven-picker.ts` `NEUTRAL_TARGETS` already treats them as doing nothing
  to damage, and `KEYS_READ` (assumption 5) says `build.ts` never reads them.

### 13.4 Two and three base elements

A riven can carry up to three base elements. The mirror lists all of them (`elements`), the node's
element set holds all of them, and `eachCase` visits every order of the set, so every pairing the
riven's slot can cause is a case (7.13). For the status-type count the riven is in the node's own
mods, where every element is counted; `perMod` (gap 5) is for a candidate with two elements and is
not needed for the riven of (a).

In a real build the elements of one riven stand next to each other. The ceiling also visits orders
that separate them, which no build has. That is only looser, and it can be much looser: Hek with
+Cold +Electricity takes 218 s in the sample of 13.9 and the ceiling proves 19 s, because an order
that pairs each of the two with another mod's element is far stronger. Not fixed: such rivens are
rare among the runs.

### 13.5 A value that is only known as a range

`virtualMirror` takes a stat at its two ends. An effect's value is linear in the roll and enters
exactly one pool (or one element), so for any roll the pool's sum lies between the sums at the two
ends. `plain` gets the larger end and `low` the smaller. Section 7.1 only needs
`low <= real sum <= plain` for the node's own mods and `max(0, plain)` for a free slot, so the proof
is unchanged: it is the same argument that already covers a conditional effect anywhere between no
stacks and its cap. Unlike a conditional effect the value does not change during the run, which is
why a range is also allowed on the pools conditional effects are not followed on (fire rate,
magazine, reload, duration, a damage type): the trigger of the run is one trigger.

The two ends must add the same elements and no guaranteed proc, or the stat is opaque.

### 13.6 The riven's stats as the candidates (claim b)

`layoutBound` builds an ordinary group ceiling: the build's mods are the fixed mods, and the
candidates are one virtual mod per positive stat and, for a layout with a negative, one per negative
stat (its two ends: the smallest and the largest roll). A riven is then the completion that takes its
stats. This is valid because a mirror is additive over effects: the mirror of a riven is the sum of
the mirrors of its stats, and a build with the riven has the same pool sums and elements as the
"build" with one virtual mod per stat. The proof of sections 3 to 8 never uses that a candidate is
one card.

- A stat's value depends on the layout (`rivenWeights`), so each of the four layouts has a ceiling of
  its own, with the values `perfectRiven` gives, read as `riven-picker.ts` `damageKeys` reads them.
- `tooSlow(riven)` is the node with all the riven's stats and no free slot.
- `allTooSlow(layout, stats)` is the node with `stats` chosen, the positives after the last of them
  and all negatives as candidates, and as many free slots as the layout has stats left. Its
  completions are more than the rivens of the group (two negatives, a negative that is also a
  positive, two spliced stats). More completions only make the answer rarer.
- A candidate that is not followed leaves every node that can still take it without an answer
  (assumption 3). So the positives are ordered with the stats that are not followed first (`order`):
  a group that starts after them has an answer.

### 13.7 What reading it again found

Gaps 7 and 8 of the table in section 9. Neither is reachable with a riven the game can roll, and
both are closed. The first version of the faction rule kept "a bonus counts whatever faction it
names" and added the malus on top; the least sum for the guard of gap 7 was then too high whenever a
build held a bonus against another faction. Now a faction effect counts for its own faction only,
which is exact.

### 13.8 Checks, and what the ceiling does in a riven run

All numbers of 2026-12-23, this branch, final code. The scripts are in the notes folder, `riven/scripts`.

**The attack with a riven in the base** (`attack-riven-walk.ts`, the attack of 11.1 with a random
riven in every plan: 2 or 3 positives, a negative in three of four, values from `perfectRiven` or
rolled at a random roll and rank, in a random slot). Every node of every tree is asked at 1, 1 +
1e-6, 1.0005, 1.003, 1.02, 1.2 and 3 times the fastest run below it, in both variants.

| Runs | Trees (covered) | Nodes | Builds priced | Violations, exact / no-reload | Closest claim / true |
|---|---:|---:|---:|---|---:|
| Random, any weapon (3) | 181 (164) | 13,014 | 8,463 | 0 / 0 | 0.9949 |
| Random, 27 common weapons (3) | 177 (172) | 18,348 | 11,589 | 0 / 0 | 0.9979 |
| Reload, magazine, fire rate as the negative (3) | 216 (170) | 17,454 | 10,704 | 0 / 0 | 0.9921 |
| Crit chance, crit damage, damage, multishot as the negative (3) | 200 (163) | 16,469 | 10,760 | 0 / 0 | 0.9926 |
| Two and three base elements, slots first to last (3) | 181 (153) | 14,541 | 9,009 | 0 / 0 | 0.9992 |
| Status duration and chance as the negative (3) | 120 (99) | 9,972 | 5,990 | 0 / 0 | 0.9948 |
| Faction bonus and malus (3) | 144 (118) | 12,625 | 7,659 | 0 / 0 | 0.9965 |
| Physical bonus and malus (3) | 141 (113) | 11,770 | 7,106 | 0 / 0 | 0.9897 |
| Spliced stats (3) | 142 (113) | 9,856 | 6,498 | 0 / 0 | 0.9946 |
| **All (27 runs of 55 s CPU)** | **1,502 (1,265)** | **124,049** | **77,778** | **0 / 0** | **0.9992** |

1,398 rivens, 1,056 with a negative, 161 with two or more base elements, 704 rolled, 136 below rank
8; 236 weapons, 506 enemies, 329 mods, all 60 riven stats. The trees that are not covered are the
weapons of assumption 2 (exalted 104, a conditional effect outside the mods 60, battery 36...), not
the riven.

**The attack on the ceiling over rivens** (`attack-riven-group.ts`: random builds of 3 to 7 mods, a
riven or a whole group of rivens against the fastest real run of any riven of the group, in three
slots, at both ends of the negative's roll, and with `anyRoll` at three rolls of the whole riven).

| Runs | Builds (covered) | Questions: one riven / groups | Answered "too slow" at some bar | Rivens priced | Fights | Violations | Closest |
|---|---:|---|---:|---:|---:|---:|---:|
| Random, any weapon (3) | 48 (35) | 107 / 94 | 187 | 8,260 | 75,489 | 0 | 0.9876 |
| Random, 17 common weapons (3) | 48 (40) | 133 / 99 | 212 | 9,636 | 113,364 | 0 | 0.9828 |
| **All (6 runs of 55 s CPU)** | **96 (75)** | **240 / 193** | **399** | **17,896** | **188,853** | **0** | **0.9876** |

34 of the covered builds were asked with `anyRoll`. 49 weapons, 68 enemies, all 60 riven stats.

**The kept builds of a riven run** (`walk-compare.ts`: `runShard` with a riven fixed in the base,
ceiling off and on, without a bar and with the bar a run of the riven search has, 15% behind the
best build known; pool 11, 5 kept, Bombard 150, ttk, 10 rivens a weapon).

| Weapon | Kept, bar | Walks | Sets | Orders | Refused at the leaf | Refused branches | Different results | CPU off -> on (rough) |
|---|---|---:|---:|---:|---:|---:|---:|---|
| Hek | 5, none and 15% behind | 20 | 109,192 | 271,228 | 24,733 | 43,111 | 0 | 52.9 -> 25.3 s |
| Soma Prime | 5, none and 15% behind | 20 | 178,464 | 356,834 | 30,594 | 63,347 | 0 | 59.1 -> 18.2 s |
| Hek | 200, the search's own bar | 10 | 54,596 | 135,614 | 14,694 | 22,792 | 0 | 33.8 -> 24.0 s |
| Soma Prime | 200, the search's own bar | 10 | 89,232 | 178,417 | 21,226 | 34,596 | 0 | 36.3 -> 20.7 s |

"Different" compares the kept builds, their scores and the counts of sets and orders. The last two
rows are what a run of the riven search really walks: it keeps 200 builds for the re-rank and its bar
is the plain search's fifth-best simulated score over the re-rank's margin of 1.2 (`RunBar`), which
is further away than 15%. The CPU figures are one process each, off, on, on, off, not a benchmark.

Where it gains: a run in which no build reaches the bar is over in a tenth of the time (Soma Prime,
+Status Chance +Status Duration +Magazine -Damage to Grineer: 1.62 -> 0.10 s; 2.34 -> 0.86 s on
Hek), and so is a riven with -Critical Damage (Hek 7.60 -> 2.24 s, Soma Prime 9.67 -> 0.49 s),
where the bound on one build has nothing to say. Where it does not: a riven close to the best one
(2.30 -> 2.26 s for the Hek's best riven), and a riven with a stat that is not followed (Ammo
Efficiency: nothing refused).

**A whole riven search** (`search-compare.ts`: `riven: 'search'`, pool 11, 3 threads, ceiling off
and on).

| Weapon | Riven runs | Sets | Orders | Best build | Same builds, runs, scores, counts | CPU off -> on (rough) |
|---|---:|---:|---:|---|---|---|
| Hek | 17 | 55,902 | 148,472 | 0.8222 s, +Damage +Multishot +Corrosive -Status Duration | yes | 132.9 -> 126.7 s |
| Soma Prime | 29 | 273,554 | 590,345 | 1.0552 s, +Damage +Multishot +Heat -Status Duration | yes | 290.8 -> 272.1 s |

The whole search gains about 5% in this rough count, because the walks of the riven runs are a small
part of it (13.9). The number to trust is tomorrow's benchmark (`bench-riven.sh` in the notes folder).

`tests/group-bound.test.ts` keeps a small version of each: five trees with a riven (a negative that
slows the kill, crit damage below 1x, two base elements, a faction malus, a rolled riven at rank 5,
melee), their walks with and without a bar, the stats that are not followed, the faction rule, eight
groups and six single rivens against their fastest riven, and a riven rolled between its ends.

**One count differs.** A build that never kills is not "given up" by the walk: it is scored, with
no kill. The ceiling refuses it like any other slow build, and a refused set counts as given up. So
with a riven that makes builds harmless (-Damage), `givenUp` is higher with the ceiling (Hek, +Toxin
+Electricity +Status Chance -Damage: 8,565 against 8,919 of 8,984 orders). The kept builds, their
scores and the counts of sets and orders are the same. This is point 5 of section 10 with a case
that shows it.

### 13.9 Where the time of a riven search goes

One thread, pool 11, Bombard 150, ttk, 10 kills, 5 builds (`prof-search.ts`, `prof-read.ts`; the
profiles are in the notes folder). Shares are of the samples of the main thread.

| | Hek | Soma Prime |
|---|---:|---:|
| Sets / orders of the whole search | 55,902 / 148,472 | 273,554 / 590,345 |
| Rivens pre-scored by the picker (two rounds) | 47,554 | 59,098 |
| Riven runs (of them without a build above the bar) | 17 | 29 (17) |
| Picker (`rivenPicker`: `placedScore`, mostly fights of runs given up midway) | 40% | 29% |
| Walks of all runs (`runShard`) | 18% | 29% |
| Simulation of the kept builds | 18% | 17% |
| Garbage collection | 14% | 13% |

With the riven covered the walks fall to 15% (Hek) and 24% (Soma Prime) of a profile taken the same
way. So the ceiling of this section works on a quarter of the search at most, and takes a third off
that quarter.

**The picker is the largest single part, and the ceiling over rivens does not help it.** Asked for
every riven the picker scores, without acting on the answer (`picker-shadow.ts`):

| | Hek | Soma Prime |
|---|---:|---:|
| Rivens (groups of the picker) in one round | 23,777 | 29,549 |
| Below their bar, so a refusal was possible | 98% | 98% |
| Refused by the ceiling | 3,170 (13%) | 565 (2%) |
| Share of the picker's CPU those cost | 8% | 0.3% |
| Wrong refusals | 0 | 0 |

The reason is how loose it is against a bar that is close. For a sample of rivens, proven seconds
over true seconds (`picker-slack.ts`): the bound on one build 0.35 (Hek) and 0.20 (Soma Prime) in
the median, the ceiling over rivens 0.26 and 0.18. The picker's bar is the 128th best riven, which
is 1.5 times the best riven's time on the Hek and 1.4 times on the Soma Prime. A proof that reaches
a third of the true time refuses a riven only when it is three times slower than the bar. A group of
rivens is looser still, since it takes the best of every stat that is left.

So `makeRivenBound` is not wired into the picker. It is kept, with its tests, because the claim
holds and a tighter ceiling for one build would make it useful.

**What would help there** is a tighter bound on one build, since 68% (Hek) and 36% (Soma Prime) of
the picker's orders are already refused by it before a fight, and the rest of the picker's time is
fights of runs that are given up midway. Two things were tried as prototypes, neither is in the
engine and neither is proven here:

- *Fights by length.* In a run of S seconds over K kills, the i-th shortest fight lasts at most
  S / (K - i + 1), so its status windows are at most that long, and the pulls each kill needs can be
  bounded with windows of that length and summed. Sampled, it never exceeded the truth and proves a
  median of 0.41 (Hek) and 0.43 (Soma Prime) of the true seconds, twice the present bound on the Soma
  Prime. In the picker (`picker-proto.ts`) it refuses 47,320 of 81,229 orders on the Soma Prime where
  the present bound refuses 28,925, and 90,751 of 130,269 against 88,484 on the Hek. As written its
  question costs as much as the fights it saves (Soma Prime: 11.0 s of 34.9 s of scoring saved, 16.5
  s spent; with three groups of kills 7.8 s saved, 5.3 s spent). It needs a proof and a cheaper
  question before it is worth anything.
- *The picker's bar by sets of positives.* The riven search takes one riven per set of positives
  (`shortlist`), so the bar could be the eighth best set, not the 128th best riven. With that bar
  the picker's scoring fell from 19.8 to 15.4 s on the Hek and from 57.5 to 55.5 s on the Soma Prime
  in one rough count, with the same eight sets of positives at the top. Whether the second eight
  (`largest` 32) and the rows the browser's picker shows allow it has not been checked.

### 13.10 What is not proven

Everything of section 10 still applies. On top of it:

1. **"A riven is a mod" is read, not derived** (13.2). The test pins where `build.ts` tells the two
   apart; it does not understand a new place.
2. **The riven's rank and roll are taken from `rivenEffects`.** A change there changes both sides
   alike, but a change to how `build.ts` applies a riven source (`addRivenSource`, `plainSource`)
   needs 13.2 read again.
3. **Gap 7's guard and gap 8's refusal have no test that reaches them**: no data does.
4. **The ceiling over rivens is not used by the picker** (13.9), so only its tests and its attack
   exercise it. It is proven by the same argument as (a), but code that nothing calls rots.
5. **The attacks sample.** As in 11.1.
