# The room bound: proof, step by step

State 2026-12-24: **not fully proven.** The structure (steps 1, 3, 4, 6, 7, 8) is proven from the code. Step 2 and the
per-status ceilings of step 5 rest on one inherited claim of the run bound (#407), A1 below. A1 is now proven in
docs/a1-proof.md, given A2; step 2 had a hole of its own (ticks of one pull on two layers), found and repaired there. Step 5 as first written was **false** for Blast; it is repaired and the
repair is proven up to A1 and A4. The bound stays off unless `WFCALC_ROOM_BOUND=1` (`roomBoundOn`, src/engine/pruning.ts).

Each step says **proven** (follows from the code named, given the assumptions listed), **measured** (checked on random cases
only) or **assumed**.

## Claim

`mostSteadyRoom(snapshot, build, scaled, options)` (src/engine/damage.ts) is at least the `mission.score` that
`hitEnemy(snapshot, build, scaled, { ...options, steadyStatus: true })` reports, whenever it is finite and the conditions of
`roomBelow` (pruning.ts) hold: `pricedOnce` and `killsAtAnyStacks`. The search multiplies the score by a tie-break of at most 1
(`objectiveValue`, bruteforce.ts) or uses it as it is (`hitScore`, search.ts), so a build with `mostSteadyRoom < floor` scores
below the floor.

## Definitions (file and function)

- Room: `Layout` in src/engine/room.ts. One layout scores `rate x (1 + 1e-4 x idle / 60)` with `rate = K + p` (`result`), K the
  kills and p the progress on the last target (`shoot`, `shootBurning`). An emptied room (only with `respawn: null`) and a run
  of 20,000 kills score `60 K / t` instead. `runRoom` takes the mean of `max(0, score)` over the layouts, `roomScore` raises
  it to `1 / layouts` when there is a kill and divides it by `2 x layouts` when there is none.
- Health: every enemy starts with `left = 1`. A fight on a target at range falloff `f` (`setup.falloff`, at most 1, A5) asks its
  curve for `x = left / f` enemies' worth (`fight`), and takes `T = max(timeFor(x), minSeconds)` seconds, `minSeconds = 1 / r`.
- Curves: `steadyRoom` / `steadyCurves` (damage.ts). Without range falloff one `TraceCurve` per fight of the run of kills, chosen
  by magazine phase (`curveAt`). With range falloff (`knotScales(xMax).length > 1`) one `KnotCurve`: a run of fights against
  pools scaled by each knot, read between the two knots around `1 / f` (time and spread interpolated in log scale).
- A fight: `SteadyFight` (damage.ts). Steps on a grid that depends on the time and the Status Duration only (`stepEnd`); the
  trace holds the pools left after every step and a last point `left = 0` at the kill (`closeTrace`).
- Trigger: `r` = fire rate, `s` = `sustainedPulls`, `i` = seconds of a magazine cycle without fire (spool-up + reload),
  `F` = seconds of fire of one magazine. `pullsBy(build, t)` (dot.ts) is continuous, rises at `r` while firing.
- `P(T) = min(r T, s (T + i))`: the envelope. `v(T)` = `mostPerPull(most, T)` (run-bound.ts) with `most` from `pullCeiling`.
- The bound: `mostRoomScore` / `mostInLayout` (room-bound.ts) on the `RoomCeiling` that `steadyRoomCeiling` (damage.ts) builds.

## Assumptions

- **A1 (inherited from #407; proven 2026-12-24 in docs/a1-proof.md, given A2 and that no forced Gas proc needs a crit).**
  Read "damage per second of its `DotEntry`" as the entry before `dotShareAt`: inside a magazine a step's entry ticks faster
  than the ceiling's, never for more per pull. The same review found step 2 false as it stood: ticks of two timing classes
  of one pull can land on two layers, and `weigh` took one maximum over their sum. Repaired (`PullCeiling.parts`).
  The old wording: The hit of `pullCeiling` (every status the build causes at its cap, on-kill stacks at
  their cap) is at least the hit of any step of any fight of the run: direct damage per pull on each layer, and for each status
  the damage per second of its `DotEntry`. Argued in docs/formulas.md section 14 ("A run that cannot be fast enough", 1 and 2).
  Excluded there and here: crit multiplier under 1, a bonus for not critting, damage attenuation.
- **A2 (assumed, as #407).** On-kill stacks (`runKillSources`) count at their cap. `atFullStacks` checks both ends (the fields in
  `FIXED_BY_STACKS` equal, those in `RAISED_BY_STACKS` not lower, same shares and procs) and gives no ceiling otherwise; that
  every count in between, and the mean counts `runFight` prices long fights at, lie between the ends is not proven. The room
  needs nothing beyond #407 here: it reads every fight off some curve of the run, and each curve is a fight at some count
  from 0 to the cap. Measured: `stacks` cases of the attack and the Galvanized case of the step tests, no break.
- **A3 (assumed, as pruning.ts).** A build that kills with no on-kill stacks kills with any (`killsAtAnyStacks`), at any pool
  scale. Then no curve is a `LinearCurve` that never kills. Measured: 0 such curves in every attack run.
- **A4 (data).** No forced Blast or Gas proc depends on a crit, so the damage of one Blast proc does not fall while the procs
  per pull rise. Not checked against data/snapshot.json in this session: open.
- **A5 (data).** Range falloff is at most 1: `falloffFactor` (build.ts) with `reduction` in [0, 1]. Checked: all 843 modes with
  a falloff in data/snapshot.json. A moving room counts every target at 1.
- **A6.** No test hook: `missionHook.radii`, `noAoe` and `setup.spots` change the room and are unknown to the bound.

## Steps

**1. Damage taken (proven).** `left` only ever falls (`spread`, `chain`, `Burns.pass`; no line adds to it). A killed enemy lost
1. The last target had `l <= 1` left when its fight began and lost `1 - l` before; `p = dealt / x` with `x = l / f`, so the
shots took `p l`; with burns `p = (burnt + shot) / l` capped under 1. Either way it lost at least `p`. So
`K + p <=` the health all enemies lost, which is at most what shots, spread, chains and burns delivered.

**2. One pull (proven given A1).** `weigh(most, tau, true)` gives layer weights `w` and a pull's worth
`a + b tau` in weighted damage for a fight of at most `tau` seconds (direct on the layer where it weighs most, ticks likewise,
Heat by the second). Weighted damage needed for `D` points is piecewise linear in `D` (Overguard, then shields, then health),
so `cost(D) / D` is least at 0+ or where a layer ends: the three prefixes of `mostPerPull`. With Toxin past the shields the
shields and the health empty in any mix; the cost is linear in both, so the least is at a corner: shields only, health only
(the target is then dead and the trace says `left = 0`: a whole enemy for `overguard + health`), or both. Shields get the
weight `w_health x health / pools` there, so the first points are not free. A kill may leave 0.1% of the summed pools
(`advance`): `leftUndone` comes off. Pools scaled by k scale every prefix and the 0.1% alike, so the worth of a pull in
unscaled enemies is the same against every knot. `mostPerPull` is uniformly Infinity or finite; `mostInLayout` returns
Infinity for anything else (`known`).

**3. Between steps (proven; the two step lengths checked numerically).** At a trace point `t` the fight has fired at most
`P(t)` pulls: `pullsBy` from any phase is at most `r t`, and at most `s (t + i)` (a window of `n` cycles and a rest `q` fires
`n F + min(q, F)` seconds, and `min(q, F) <= F (q + i) / (F + i)` in both cases). Each pull was worth at most `v(tau)` for any
`tau >= t`. The room reads a straight line between two points `t_a < T <= t_b`; `P` is concave, so the line is under
`P(T) v(t_b)`. `t_b - t_a <= max(0.5, t_a / 8)` by `stepEnd`, hence `t_b <= T + longestStep(T)`, which `mostPerPull` uses.
The kill point may book `KILL_STEP x r x step` pulls more (`killRoot`, as #407): `KILL_STEPS` per fight. After 48 steps `run`
books the rest as one segment; the grid is then past 173 s for every Status Duration from 0.1x to 40x, with or without Heat's
breaks (replica of `stepEnd`, wfcalc-research-notes/mission, scanned in steps of 0.3%), so no room fight (at most 60 s) reads
it. A fight whose settled rate cannot kill ends flat (`t = Infinity`): it reads less, not more.
Between knots the time is a mean of two knots' times, at least the smaller, and each knot satisfies the same; `dealtBy` is a
mean of two values that each do. So for every fight: `l <= f x (P(T) + credit) x v(T)`.
*Not shown necessary by any test:* removing `longestStep` or `leftUndone` broke no check (mutations M1, M2).

**4. Heat (proven).** `v(tau)` is valid for every fight of at most `tau` seconds, whatever its weights. `direct(share)` takes
the first grid length `T*` with `P(T*) v(T*) f >= 1` (or 60 s). A fight of `T <= T*` takes at most `P(T) v(T*) f`; a longer one
takes at most `1 <= P(T*) v(T*) f <= P(T) v(T*) f`. The binary search needs no monotony: it ends at 60 s or at a length where
the test held.

**5. Spread (repaired; proven given A1, A4).** A kill after `T` seconds takes `spreadAt(T) x f / health` off each live enemy
in a source's radius (`spread`); live enemies are among the spots spawned so far, and the bound counts all of those.
- *Electricity (3 m).* The trace adds `dps x dt` per step, and a step's dps is the settled dps times the share of its ticks'
  window that was fired (`dotShareAt`, exact mean over the step). Each pull is in the window for `ticks` seconds, so the sum is
  at most `pulls x dps / s`: `P(T) x perPull`. Beyond a trace the value is held (`along`), so reading between knots keeps it.
- *Blast (5 m).* **The first version was false.** `blastBy` extends the last step's proc rate from the last step to the second
  asked. Between knots the lower fight is asked past its own kill, across its reload: the room read up to 13.3x what
  `P(T) x 10 x perPull` allows (Baza Prime, 2 pulls a magazine, 5 s reload, read at 1.21x pools; 78 such asks in about 660,000).
  Now: `bursting <= r T x perPull x burst` always (a step's procs are its real pulls, the extension at most `r`), and
  `r T <= (r / s) P(T)`, so with knots the ceiling is `(r / s) x 10 x perPull`. `pending` is the pulls of the last fuse, at
  least one: at most `max(1, P(T))`, and `P(T) >= 1` for `T >= 1 / r` when a magazine holds a pull (`mostInLayout` returns
  Infinity otherwise). **Second gap:** with Gas in the build a burn can end a fight before `1 / r` (`diesAt` returns the
  burn-out time although `dead` is false there), and the kill still bursts one whole pull's stacks. Such a fight gets one
  pull's burst on top (`perFight`), once per fight.
- *Gas (5.7 m, the largest cloud).* During the fight as Electricity: `P(T) x perPull`. The cloud left (`linger`) burns
  `stacks x gasTick x seconds`, with `stacks <= min(10, procs per pull x P(T))` (`cloudLeft`; its pulls are `pullsBy` from a
  full magazine, under the envelope) and `seconds <= ticks - 1`. The seeded part of `gasTick` (`pullDamageOf`) is at most
  `perPull x max(1, stacks at the cap / 10)` per pull. The merged tick's +1 is not linear in the procs (`plusOne`, dot.ts): per
  proc it is worth up to `6 x duration / ticks` ticks below ten stacks and a tenth past them, and the procs per pull are the
  settled build's while `gasTick` is read at the state halfway through the fight (fewer Tau stacks). The first version's
  factor 2 does not cover that for a seed under about 5. Now the +1 has a term of its own, with a whole one-stack tick
  (`tickDamage`) standing in for the +1. Measured after the change: at most 0.55 of the ceiling.
- *Chain.* `chain` takes `spent = target.left` (after burns: what the shots took) times a fixed sum over the enemies in the
  sphere and the links; `chained` is that sum with every hop finding an enemy.

**6. All fights (proven).** Charge fight j with `c_j = P(T_j) + credit`. Its target loses at most `min(1, c_j x own)` to shots
(3, 4), the others `c_j x spread` (5) and the chain's multiple. The fights do not overlap and end by 60 s, so
`sum c_j <= min(60 r, s (60 + n i)) + n x credit` for n fights (`charged`). Every enemy is fought at most once. The best that
can be done with that many pulls is the fractional knapsack of `taken`: each target at `own (1 + chain) + spread` for `1 / own`
pulls, the rest at the best spread alone. The first sum now includes the credit too (it did not).

**7. How many enemies (proven).** Assume the room makes N kills or more. Up to and including the event of its N-th kill only
spots `0 ... count + N - 2` have spawned, at most N + 1 fights have begun, and all damage went to those spots, so it is at most
`taken(N, charged(N + 1), N + 1)`. If that is below N, there is a contradiction. Then `K <= floor(most)`, fights
`<= floor(most) + 1`, and the sum is repeated; each round holds alone. Past 512 nothing is said, so the 20,000 cap is never
reached. `respawn: null`: nothing is said unless the sum stays under the count, so the room is not emptied.

**8. The score (proven).** `score <= (K + p)(1 + 1e-4)`; the mean of the layouts; at least `1 / layouts`; a room without a
kill scores less than its rate. `(1 + 1e-6)` is headroom for rounding (not analysed further).

## Covered and excluded

Covered: steady rooms (`steadyStatus`, no simulation) of guns without explosions, standing or moving, with range falloff,
Electricity, Gas, Blast, chaining beams, on-kill stacks (A2), any count, pack, respawn delay and layouts.

Excluded, and where the code falls back to no bound:

| Case | Where |
|---|---|
| Melee swings, Melee Influence, explosions, Exodia Force, residual zones, overspheres, Secondary Irradiate | `steadyRoomCeiling` returns null (`swingOf`, `build.influence`, `explosionsOf`, `hasExtras`: the same four fields `extrasOf` reads) |
| Attenuation, crit under 1x, non-crit bonus, on-kill stacks that touch more than A2 allows | `pullCeiling` returns null |
| Simulated and plain rooms | `makePricer`: only `mode === 'steady'`; `ModSearch.prunes` is set only with `request.simulate`, which is what sets `steadyStatus` there |
| Timed buffs (`blendRoom`), ammo buffs, reload buffs, arcane build-up not earned by kills | `pricedOnce` |
| A fight that never ends | `killsAtAnyStacks` (A3) |
| A room that can be emptied, more than 512 kills, a magazine of less than one pull, an unknown pull worth | `mostInLayout` returns Infinity |

Read from the code, not each run as a test: the existing test "nothing is said of swings, explosions, boss attenuation or a
crit below 1x" covers four of them.

## Tests and attacks

- tests/room-bound-steps.test.ts: steps 3 and 5 on seven builds, as the room asks its curves (any scale, phase, health left).
- wfcalc-research-notes/mission/attack.ts: the same on random cases, plus the whole room; mutate.sh: 18 mutations.
  Numbers in wfcalc-research-notes/mission/HANDOVER.md.
