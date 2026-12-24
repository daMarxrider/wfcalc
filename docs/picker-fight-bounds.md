# Bounds from one fight of a run: proofs, repairs and counterexamples

Status 2026-12-24. What is built, and what has to hold before it is switched on, is in section 11. The rest settles three open claims about the steady estimate's run of
kills (`fightRun`, `SteadyFight` in `src/engine/damage.ts`), which would let a run be given up earlier than the bound
of section 14 of `formulas.md` ("A run that cannot be fast enough", #407) does. Code references are to main at
0abd43f. The scripts behind every measured number are in `docs/picker-fight-bounds/`.

## Verdicts

| Claim | Verdict |
|---|---|
| 1, by pulls (`p1`) | **Proven** under assumptions A and B below, with one side condition (R). No margin of half a step is needed for `p1`; it is needed, and proven, only for the split into several parts (`p2`..`p4`), which measured no gain. |
| 2, by time (`t1`, `tN`) | **Refuted as prototyped, repaired, then proven** under A, B and R. The prototype counts Heat and Blast ticks too low: a run was refused at 1.02 times the seconds it really takes (two counterexamples below). With the two tick counts repaired the rest of the claim holds, including "pulls as late as possible". |
| Crit multiplier under 1 set to 1 in the ceiling | **Proven** from the crit formula (`hit.ts`), given A for the build with the multiplier at 1. A bonus for not critting stays excluded. |
| 3, "no fight is faster than one from a full magazine" | **Refuted in general** (Kuva Bramma and every weapon tried: fights that outlast their first magazine start up to 3.7% faster elsewhere in the cycle in this sample, 10.3% in #386). **Proven in the restricted form** the prototype actually implements: up to the end of the full-magazine fight's first magazine, no fight of the run is ahead of it. Needs A in a two-state form (A+), B, and no Cold procs. The condition on the reload (none, or at least 0.5 s) is **not needed**. |
| Question 4 (not asked for; a note) | Not shown to fail in 4,836 runs. The summed-DoT maximum can be exceeded for single pulls; why whole fights still hold is argued, not proven. |

Proven means: follows from the code as read, given the assumptions named. Measured means: checked on runs, no proof.

## 1. What a fight computes

Notation. `K` kills, `S` seconds allowed, `fr` the fire rate, `P_φ(t)` = `pullsBy` of a trigger that starts `φ`
seconds into its magazine cycle (`startPhase`), `P_0` from a full magazine, `idle` = reload + spool-up,
`fireTime` the seconds one magazine fires. `PI_φ(t)` = `pullsIntegral`, the integral of `P_φ` from 0 to `t`.

Facts read from the code:

- **F1, the grid.** A fight walks steps `[a_i, b_i]` (`stepEnd`): 0.05 s first, each 1.6 times the last, none longer
  than `max(0.05, t)` nor than `max(0.5, t / 8)`, cut at 1, 1.5 and 1.75 s and, with a Heat chain, at 0.5, 1, 1.5 and
  2 times the duration factor `d = 1 + max(-0.9, statusDurationBonus)`. The grid depends on nothing else, so every
  fight of a run has the same one as long as Heat procs and `d` are the same (F8).
- **F2, a step.** Its hit is priced at `at = (a + b) / 2`, `span = (b - a) / 2`, with `firing` = the step's pulls over
  `(b - a) x sustained`. So the direct damage of a step is `n_i x beam_i x D(s_i)`: its own pulls
  `n_i = P_φ(b) - P_φ(a)`, the beam share (at most 1), and one pull's damage at the step's stacks `s_i`.
- **F3, stacks.** Viral, Magnetic, Corrosive, the Heat strip, Puncture, Tau and (on Overguard and bosses) Cold are
  `min(cap, procs per pull x w_i)`, where `w_i` is the mean, over the pulls of the step, of the pulls fired in the
  status's last `life` seconds (`pulledWithin`): `w_i = mean over the step's pulls of P_φ(t) - P_φ(t - life)`. A step
  without pulls takes the mean over its time. `P_φ` is 0 before the fight starts, so no window reaches into an
  earlier fight. Cold elsewhere is stepped on its own 0.05 s grid from the fight's start (`ColdTimeline`).
- **F4, ticks.** For Slash, Toxin, Electricity and Gas the step's DoT rate is the entry's settled rate times
  `mean over the step's time of [P_φ(t - delay) - P_φ(t - delay - ticks)] / (sustained x ticks)` (`dotShareAt`,
  `firedWithin` with `half`): exact in time, delay 1 s for Slash and Toxin, 0 for the other two. So the fight deals,
  for each such status, `tick x ∫_0^T [P_φ(t - delay) - P_φ(t - delay - ticks)] dt` "tick-seconds", times what one
  pull's procs deal per tick.
- **F5, Heat ticks.** Heat is not of that form. Its stacks are read at the step's midpoint `m_i`, are 0 before
  `m_i = 1` (1 s is always a grid point), and afterwards are at most all the Heat procs of the fight so far, with
  **no shift by the delay**: `window + (1 - e^-window)(all - window) <= all = procs per pull x P_φ(m_i)`. The fight's
  Heat tick-seconds are therefore `sum over the steps from 1 s on of (b_i - a_i) x P_φ(m_i)`.
- **F6, Blast.** Blast is one hit 1.5 s after the proc, priced as a rate over a window of 0.25 s:
  `mean of [P_φ(t - 1.5) - P_φ(t - 1.75)] / 0.25`, with `ticks = 1`. In "tick-seconds" that is
  **4** `x ∫_0^(T - 1.5) [P_φ(u) - P_φ(u - 0.25)] du`.
- **F7, the kill.** A step that kills is cut at the kill (`killIn`, `killRoot`): the step `[a, a + e]` is priced again
  for the `e` tried, and the fight ends at `a + found`, where the step priced last ends within `tol = 1e-6 x` the
  grid step's length of `found`, or at the bracket's upper end, by which the target is dead. A fight also ends at a
  grid point once the pools left sum to 0.1% of their total. After 48 steps the rest runs at the settled rate
  (**the rest**): `rest x sustained` more pulls, each with all its ticks, at the settled stacks.
- **F8, the run.** The first fight starts from a full magazine (`startPhase` is set nowhere but in `runFight`), each
  next one where the last ended (`phase = seconds % cycle`), with fresh pools, a fresh `SteadyFight` and a fresh
  `ColdTimeline`. On-kill stacks change the build between fights, but not what `FIXED_BY_STACKS` lists: fire rate,
  magazine, reload, spool-up, Status Duration.

`t_48`, the time after 48 steps, is 262.3 s without a Heat chain, 246.8 s with one at `d = 1`, and at least 173.4 s
for any `d` between 0.1 and 6 (`t48.mjs`).

## 2. Assumptions

- **A (another proof, taken as given).** For one build, the hit of the ceiling (`withStatusCaps`, then `hitOnce`) is
  at least the hit of every step whose stacks are at most the ceiling's, in every part read here: one pull's damage
  on each layer and on health past the shields, and what one pull's procs of each status deal per tick on each layer.
  It needs a crit multiplier of at least 1 and no bonus for not critting. Claim 3 needs the same for any two states
  of one build, not just a step and the ceiling (**A+**): if every stack, window and share of one state is at least
  the other's, so is every layer's rate.
- **B (as in section 14, assumed there too).** On-kill stacks at their caps give a build at least as strong as any
  count below (`atFullStacks`).
- **R (side condition, checkable).** No fight the claim speaks about reaches the rest (F7). It holds when
  `S + idle < t_48` for claim 1 and `S / K + idle < t_48` for claim 2, because a fight that reaches the rest lasts at
  least `t_48 - idle`. Without R claim 1 still holds if `2 x idle + the longest window <= t_48` and Heat is counted
  for `S + idle` seconds; that is every real weapon, but it is one more thing to get wrong.
- No damage attenuation (as today: `pullCeiling` answers nothing against it).

## 3. Lemmas

**L1 (the most pulls in a window).** For every `φ` and `x <= y`: `P_φ(y) - P_φ(x) <= P_0(y - x)`. In particular
`P_φ(t) <= P_0(t)` and `PI_φ(t) <= PI_0(t)`. Up to the end of the first magazine, `P_0(y) - P_0(x) = fr x (y - x)`,
the most any trigger fires in any stretch of that length.
*Proof.* The trigger fires at `fr` for `fireTime`, then not for `idle`. A window of `n` cycles and `r` more seconds
holds `n x fireTime` plus the firing seconds of a stretch of `r < cycle`, which is at most `min(r, fireTime)`, what a
window starting at a full magazine holds. ∎

**L2 (a run's pulls).** A run of `K` fights that takes at most `S` seconds prices at most `P_0(S)` pulls, plus the
kill tolerance of L5 for each kill: the sum over the fights of `P_φj(T_j)` is `P_0(sum T_j)` by F8. The same holds for
the rest of a run after any kill, from whatever phase it starts, by L1.

**L3 (weighted work, as in #407).** For any weights `w >= 0` on Overguard, shields and health (0 on the shields when
Toxin can pass them), a fight that kills satisfies

    cost(w) - undone(w) <= sum_i n_i x beam_i x dir_w(s_i) + sum_e TS_e x max(w_sh x a_e, w_hp x b_e)

where `dir_w(s) = max(w_og D_og, w_sh D_sh + w_hp D_bypass, w_hp D_hp)` at stacks `s`, `TS_e` are the tick-seconds of
status `e` (F4 to F6) and `a_e`, `b_e` the most one pull's procs of `e` deal per tick on shields and health. Each
status is counted on the layer where it weighs most: a sum of maxima. Within one step all ticks land on the layer
that is up for the same share of the step, so the step's DoT is a mix of the two layers' values, which is at most
the sum of the larger ones. `undone` is what a fight may leave (`leftUndone`). ∎

**L4 (tick-seconds).** In a fight of `T` seconds that fires `n` pulls and stays on the grid:

- Slash, Toxin, Electricity, Gas: `TS <= min(n x ticks, PI_0(T - delay))`. From F4, dropping the subtracted term
  and using L1; and each pull has at most `ticks` ticks.
- Heat: `TS <= min(n x T, H(T))`, with `H(T) = sum over the grid steps from 1 s on, the last one cut at T, of
  (b - a) x P_0((a + b) / 2)`. From F5 and L1. `H` rises with `T`. A closed form that needs no grid:
  `H(T) <= PI_0(T + L / 2) - PI_0(1 + L / 2)` with `L = max(0.5, T / 8)`, the longest step.
- Blast: `TS <= min(n, 4 x PI_0(T - 1.5))`. From F6.

`PI_0(T - 1)` is **not** a bound for Heat. With steady fire and `T = 2`, the grid steps `[1, 1.5]`, `[1.5, 1.75]`,
`[1.75, 2]` give `0.5 x 1.25 + 0.25 x 1.625 + 0.25 x 1.875 = 1.5` pull-seconds per unit of fire rate, and
`PI_0(1)` is 0.5. `PI_0(T - 1.5)` is not a bound for Blast either: at `T = 1.75` the model books `4 x PI_0(0.25)`.

**L5 (the kill's tolerance).** The step priced last may end up to `tol` away from the time returned, and its damage is
booked over the time returned. So a fight that returns `T` is covered by: every window and ceiling asked for
`T + tol`, `fr x tol` more pulls, and `n x tol` more tick-seconds for each status (4 times that for Blast), with
`tol = 1e-6 x max(0.5, T / 8)`. `creditedPulls` does this for the pulls today, with 4e-6. The margin must be
**added**, not multiplied: against a fight of a few milliseconds a factor of `1 + 1e-5` is smaller than `tol`.

## 4. Claim 1: the fight with the fewest pulls

**Statement.** Let `n = creditedPulls(P_0(S)) / K`, and `c(n)` the ceiling with every window's pulls capped at `n`
(`withStatusCaps(build, S, mostPulls = n)`). If for some weights

    n x dir_w(c(n)) + sum_e TS_e x max(w_sh a_e, w_hp b_e) < cost(w) - undone(w),
    TS_e = n x ticks (Heat: n x S),

with `a_e`, `b_e` read from `c(n)`, then no run of `K` kills fits in `S` seconds.

**Proof.** By L2 the fights' pulls sum to at most `K x n`, so some fight `j` prices `n_j <= n` pulls. It lasts
`T_j <= S`. Every stack of every one of its steps is at most `procs per pull x n_j`: by F3 the step's window is a
mean of `P(t) - P(t - life) <= P(t)` over pulls fired no later than the step's end, which is no later than the kill
(L5 covers the tolerance), and `P` there is at most `n_j`. Cold: the stacks at any shot are the procs of earlier
pulls, at most `procs x n_j`; below 10 there is no freeze, and from 9.9 on the ceiling takes the frozen bonus. So the
stacks are at most those of `c(n_j)`, which are at most those of `c(n)`, and by A every step's hit is at most the hit
of `c(n)`. By L3 and L4 the fight's work is at most the left side with `n_j` for `n`, which is at most the left side
as written. It is less than the cost: fight `j` does not kill. ∎

The missing points:

- **(a) Margin of half a step.** Not needed for `p1`: the bound above uses only that a step's pulls were fired before
  the kill. It is needed for `pJ`, where the first `P x i / J` pulls are priced at a lower ceiling: a pull with index
  `m` in a step `[a, b]` is priced at the step's mean, at most `(P(a) + P(b)) / 2 <= m + (P(b) - P(a)) / 2`, half a
  step's pulls past its own, and a step holds at most `fr x max(0.5, S / 8)` pulls. That is the prototype's `smear`,
  so `pJ` is proven as written. On the four picker cases (`logs/shadow2-*.log` of the handover) `p4` saved at most 2.1% more hits
  than `p1` (melee) and under 0.1% elsewhere, at four hits instead of one: use `p1`.
- **(b) Heat.** The fight with the fewest pulls need not be a short one, so its Heat is counted for `S` seconds. That
  is proven and loose: up to `K` times too much Heat. A tighter pair, from the same counting: for any `λ` between 0
  and 1, fewer than `λK` fights fire more than `n / λ` pulls and fewer than `(1 - λ)K` last longer than
  `S / ((1 - λ)K)`, so **one fight has both** at most `n / λ` pulls and at most `S / ((1 - λ)K)` seconds. `λ = 1/2`
  gives twice the mean of each; claim 1 is `λ = 1`, claim 2 is `λ -> 0`. Not prototyped, not measured.
- **(c) Stacks kept between fights.** There are none (F3, F8): every fight opens a new `SteadyFight` with full pools,
  `pullsBy`, `pullsIntegral` and `firingStretches` are 0 before the fight's start whatever its phase, the Heat chain
  counts from the fight's start, and `ColdTimeline` is built per fight. What does carry over is the trigger's phase
  (L2 counts it) and the on-kill stacks (B). The caches (`steps.hits`, `windowOf`, `steadyCopies`) only hand back
  values computed from the same inputs.

**Asked again after a kill.** With `K'` kills and `S'` seconds left the claim holds as its own instance (L2). The
ceiling asked before may be used again when `n' <= n` and `S' <= S`: its stacks are then at least the new ones'.
When the kills so far were fast and `n' > n`, it has to be asked again or the check skipped.

## 5. Claim 2: the shortest fight

**Statement (repaired).** Let `T = S / K + tol`, `n = P_0(T) + fr x tol`, `c(T)` the ceiling of a fight of at most `T`
seconds (`pullCeiling(input, T)`). If for some weights

    n x dir_w(c(T)) + sum_e TS_e x max(w_sh a_e, w_hp b_e) < cost(w) - undone(w),
    TS_e as in L4 (plus the tolerance of L5),

then no run of `K` kills fits in `S` seconds. `tN`: with grid points `g_1 < ... < g_(N-1) < T` and the ceilings
`c(g_k)`, the first term may be replaced by `sum_k N_k x dir_w(c_k)`, `c_N = c(T)`, with
`N_k = U_(k-1) - U_k`, `U_k = min(n, P_0(T - g_k) + fr x tol)`, `U_0 = n`, `U_N = 0`.

**Proof of `t1`.** The fights' seconds sum to at most `S`, so some fight lasts `T_j <= S / K`. By R it stays on the
grid. It fires `P_φ(T_j) <= P_0(T_j)` pulls (L1). The window of each of its steps holds the pulls of a stretch of at
most `min(life, T_j)` seconds, at most `P_0(min(life, T_j))` by L1, which is what `withStatusCaps` counts for a fight
of that length. By A every step's hit is at most that of `c(T)`. L3, L4 and L5 give the left side, and every term of
it rises with `T`. ∎

**Proof of `tN`.** A step of fight `j` that ends by `g_k` has windows of at most `P_0(min(life, g_k))` pulls, so its
hit is at most that of `c(g_k)`; a grid point is never inside a step, and a cut step lies inside its grid step (the
tries of `killRoot` never pass the step's end). So with `M_k` the pulls fight `j` fires between `g_(k-1)` and `g_k`,
its direct work is at most `sum_k M_k x d_k`, `d_k = dir_w(c_k)`. The `d_k` do not fall with `k` (A; the windows grow
with `g`). By L1 the pulls from `g_k` on are at most `P_0(T_j - g_k) <= U_k`. Summing by parts, with `d_0 = 0`:

    sum_k M_k d_k = sum_k (d_k - d_(k-1)) x (M_k + ... + M_N) <= sum_k (d_k - d_(k-1)) x U_(k-1) = sum_k N_k d_k.

So "as many pulls as late as they can be" is the most any fight can get out of the segments, small magazines
included. That is point (a). ∎

The missing points:

- **(a) Greedy dominates.** Proven above. It needs the `d_k` in rising order: take the running maximum if the
  ceilings are ever computed in a way that does not guarantee it.
- **(b) Segments off the grid are wrong.** Confirmed: a step that straddles a boundary prices all its pulls at its
  mean stacks (F3), above the earlier segment's ceiling for the pulls before the boundary. The marks must be points
  of the fight's own grid: same Heat breaks, same `d` (F1). Build them with the code `stepEnd` uses.
- **(c) Asked again after a kill.** The claim holds for the kills and seconds left as its own instance. Ceilings may
  be used again when `S' / K' <= S / K` (every window count in `withStatusCaps` rises with `allowed`, also across its
  switch at 8 s); otherwise they have to be asked again.
- **The tick counts (new).** The prototype's `min(n x ticks, PI_0(T - delay))` is right for Slash, Toxin, Electricity
  and Gas and wrong for Heat and Blast (L4).
  - Heat: Ignis Wraith + Serration against a level 30 Corpus Tech, 2 kills, 10.16 s a kill. `t1` to `t99` refuse the
    run at 1.02 times the seconds it takes. In that sample 57 to 65 of 1,980 checks at limits the run fits were
    refused (396 runs of Heat and Blast builds, each at 1.0000001, 1.02, 1.1, 1.3 and 1.6 times its seconds).
  - Blast, with Heat repaired: Tonkor + Heavy Caliber + Serration against a level 40 Charger, 2 kills, 1.876 s a
    kill, refused at 1.02 times its seconds; 17 of 5,600 checks.
  - With both repaired: 0 of 1,980, 0 of 4,400 (Blast weapons, levels 1 to 199) and 0 of 4,665 (the mod sets of
    `tests/run-bound.test.ts`, shields, Overguard half the health on every second level, 3 and 10 kills).
  - Cost in tightness: of the 396 Heat and Blast runs, `t1` refused 320 at 0.7 times their seconds before and 316
    after. The picker cases measured in the claims file have no Heat or Blast build, so their numbers stand.
- **The margins.** The prototype multiplies `T` and `n` by `1 + 1e-5`. Use the added margins of L5.

## 6. A crit multiplier under 1, set to 1 in the ceiling

**Claim.** For a build with `critMultiplier < 1` and no bonus for not critting, the ceiling of the same build with
the multiplier at 1 is at least every step's hit.

**Proof.** In the steady estimate the multiplier is read in one place, `hit.ts` `profileOf`: `perTier` is
`critDamage - 1`, or `2 x critDamage - 1` on a crit headshot, and both crit averages are
`critTierAverage(chance, tierBonus, perTier)`, a sum of terms `max(0, 1 + t x perTier)` with weights that are not
negative. So at a fixed crit chance the average crit and the crit of a crit-only proc do not fall when the multiplier
rises. A step prices `m + cold_i` at its own crit chance; that is at most the same step with `max(1, m) + cold_i`,
which is a step of the build with the multiplier at 1, and A holds for that build. ∎

A crit headshot at a multiplier between 0.5 and 1 deals more than a plain hit, which is why "a crit under 1 deals
less" is not the argument. The bonus for not critting must stay excluded: with it more crit chance can lower the hit.

## 7. Claim 3: the fight from a full magazine

**As stated it is false.** A fight that outlasts its first magazine can be beaten by one that starts elsewhere in the
cycle: after the first magazine the full-magazine trigger reloads while the other one fires, and nothing orders the
two. Measured on single fights from 14 to 30 phases each (`e3.ts`): of 1,750 weapon, build and target cases, 619 end
past the first magazine and 202 of those have a faster start somewhere, by up to 3.7% (Tonkor) here and 10.3% in #386.
The Kuva Bramma has a magazine of one, so nearly all its fights are of that kind.

**What excludes the counterexample** is exactly this: the full-magazine fight must not have left its first magazine.
The prototype already works that way (its floor only moves while `t + length <= fireTime`). In the same sample none
of the 1,131 cases that end inside the first magazine has a faster start, and no fight of 40,884 is below the floor
defined here, with Cold and with reloads under 0.5 s included.

**Statement (restricted).** Let `F0` be the fight of the build at capped on-kill stacks from a full magazine, with no
Cold procs. Define the floor `F`:

- `F0` kills in a grid step `[a, b]` with `b <= fireTime`: `F = a + e*`, where `e*` is the cut at which the cut step
  kills exactly at its end. Every try of `killRoot` gives a proven lower bound: `a + min(e, lasts(e))`.
- `F0` ends at a grid point `b <= fireTime` by the 0.1% rule: `F = b`.
- otherwise: `F` = the last grid point up to `fireTime` that `F0` reaches alive (`t_48 - idle` at most, see below).

Then every fight of the run lasts at least `F - 2 x tol`. So `K x F > S` (and after a kill, the seconds gone plus
`F` times the kills left) proves the run too slow.

**Proof.** Let `X` be any fight of the run: build `B` at fewer on-kill stacks, phase `φ`. Same grid (F1, F8).

*L6: step by step, `X` reads no more than `F0`.* Take `[a, a + e]` inside a grid step that ends by `fireTime`.

- Pulls: `F0` fires `fr x e`, the most possible (L1).
- Stacks (F3). Let `u(t) = min(t, life)`. `F0`'s window at `t` is `fr x u(t)`, and its pulls are spread evenly, so its
  step mean is `fr x` the mean of `u` over `[a, a + e]`. For `X`, let `q(t)` be its firing seconds in `[a, t]`. Its
  window at a firing time `t` is at most `fr x [u(t) - (the seconds of [a, t] it did not fire)] = fr x [u(t) - (t - a
  - q(t))] <= fr x u(a + q(t))`, since `u` rises by at most 1 a second. (The window contains `[a, t]`: a step is never
  longer than `life` unless it starts past `life`, where `u` is constant and there is nothing to show.) Over the
  pulls of `X`, `q` runs evenly from 0 to `q(a + e) <= e`, so its mean is at most `fr x` the mean of `u` over
  `[a, a + q(a + e)]`, an initial part of `[a, a + e]`, and `u` does not fall. A step in which `X` fires nothing takes the mean over its
  time of a window that is at most `F0`'s at every moment. No condition on the reload is used:
  the step may hold a whole reload, or the end of one magazine and the start of the next.
- Ticks (F4 to F6): means over time, or values at the midpoint, of windows of `P`, each at most `F0`'s by L1.
- The beam share is computed without the phase (`beamShare` reads no `startPhase`), so it is the same number. The
  Heat strip's ramp reads the time alone.

By B and A+ every layer's rate of `X` in the step is at most `F0`'s.

*L7: `F0`'s cut step only gets stronger as the cut moves out.* For `F0` inside its first magazine every input above
rises with `e`: the firing share is constant, the stack means and tick means are means of rising functions over a
growing stretch, the Heat chain at the midpoint rises, the beam climbs, and no jump lies inside a grid step. So its
rates rise with `e` (A+), `lasts_0(e)` falls, and `e - lasts_0(e)` rises at least as fast as `e`: one root `e*`, a
try with `lasts(e) > e` has `e < e*`, and a try with `lasts(e) < e` has `lasts(e) <= lasts(e*) = e*`.

*L8: layers.* `spendLayers` is damage at constant rates: the Overguard, then the shields with Toxin on the health
beside them, then the health. If fight 1 has no more of any pool than fight 2, at least its rates, and a health rate
of at least its own Toxin rate, then at every moment of the step fight 1 has no more of any pool: it leaves the
Overguard and the shields no later, and whatever layer fight 2 is on, fight 1 damages the health at least as fast
(`health >= bypass` for fight 1, and fight 2's rates are below both). The health rate is always at least the Toxin
rate: `shot.health` sums every type's damage on health, Toxin's among them, and adds the ticks.

*The theorem.* By induction over the grid steps that end by `fireTime`, with L6 and L8: while `F0`'s full step does
not kill, `X` has at least `F0`'s pools at the step's end, so `X`'s full step does not kill either and does not end
by the 0.1% rule before `F0` does. In `F0`'s kill step: `X` either does not kill in it and lasts to `b`, or returns
a cut `e` whose step, priced last, kills within `tol` of its end or at the bracket's upper end. By L6 and L8 `F0`'s
step cut at the same `e` then kills by `e + tol`, so by L7 `e >= e* - tol`, and the time returned is within `tol` of
that. `X`'s own root need not be unique for this. ∎

The missing points and conditions:

- **The kill root across different steps.** Settled above: an earlier step is ruled out by the induction, a later one
  is at least `b`, and the same step by L7. Note what L7 is for: `killRoot` may run out of tries and return the
  bracket's upper end, which is above the root. So the floor must be the proven lower bound (the prototype's
  `min(end, lasts)` over the tries), **never the time `F0` reports**.
- **The end of the grid.** If `F0` is alive after 48 steps and still in its first magazine, every other fight is alive
  there too, but a fight's rest can end at the last shot before a reload, up to `idle` earlier. Take `t_48 - idle`,
  or stop the floor at the 47th step.
- **Fights shorter than two steps.** No special case: L6 and L7 hold for any cut `[a, a + e]`, the first step
  included. A cut so short that it holds no pull falls back to the mean over time, which for `F0` is the same number.
- **Cold.** Needed. `ColdTimeline` freezes at 10 stacks, drops to 3 after the freeze and takes no procs while frozen,
  so more pulls earlier can mean less bonus later; L6 does not hold for it. In the sample no Cold build was below
  the floor (267 cases inside the first magazine), which proves nothing.
- **The reload of at least 0.5 s.** Not needed (L6). 194 cases with a reload under 0.5 s (82 of them end inside the first magazine), none below the floor. A
  trigger that never reloads fights every kill alike, and the floor is then the capped fight itself (melee).
- **Same grid.** `F0` at capped stacks and the run's fights must agree on whether there is a Heat chain (F1). On-kill
  stacks only scale status chance, so this fails only for a build with no Heat procs at one count and some at
  another: check it, it costs nothing.
- **On-kill stacks.** With them: 418 runs of 10 kills with Galvanized mods (`e4.ts`), 4,180 fights, none below the
  floor of the capped full-magazine fight; 15 fights faster than that fight itself, all past its first magazine.
- **Its own hit cache.** `F0` must not write into the run's `steps.hits` unless it is a fight of the run: a kill is
  only defined to `tol`, and hits cached from another fight's phase move scores in the sixth digit (the claims file
  measured 6e-6).

## 8. Question 4 (the summed DoT in `fewestPulls`), a note only

`fewestPulls` takes `max(dot.shield x w, dot.health x w)` over the summed DoT. For a single pull that can be too
little: a pull whose shields break one second in has one Electricity tick on the shields and all its Slash ticks on
the health, worth `β + (α_e - β_e) / 6` in weighted DoT against the `max(α, β)` it is credited (α, β: the summed
DoT on shields and on health, `_e`: Electricity's part), which is more whenever `β >= α` and Electricity weighs more
on the shields. A whole fight still holds as long as the trigger keeps firing: the pulls of the last seconds lose
more ticks to the kill (about `2.5 β_e + 3.5 β_s` per pull a second) than the pulls before the break gain (at most
`β_s - α_s`). A violation would need a burst followed by silence for a status's whole tick span, about 7 s, which no
reload in the data reaches. That is an argument, not a proof. Measured (`e5.ts`): 4,836 runs with Electricity and
Slash on shields and armour, Overguard of 0, 2% and 20% of the health, 2 to 10 kills, each at three limits: none
refused wrongly, the closest at 1.0007 times the proven seconds. The sum of maxima (`parts`, L3) is the safe form and
is what claims 1 and 2 use.

## 9. For whoever builds this

1. Heat tick-seconds are `H(T)` (L4), Blast's are `min(n, 4 x PI_0(T - 1.5))`. Regression tests: the two runs of
   section 5 must not be refused at 1.02 times their seconds, and are refused with the old formulas,
   so the tests tell the two apart.
2. Margins are added (L5), in seconds, pulls and tick-seconds.
3. Marks of `tN` come from the fight's own grid; ceilings in rising order.
4. R: skip claim 1 when `S + idle >= t_48` and claim 2 when `S / K + idle >= t_48` (173 s is safe for every `d` up to
   6; the build's own `t_48` is exact).
5. After a kill: ask again, or reuse a ceiling only when the pulls per kill left (claim 1) or the seconds per kill
   left (claim 2) did not rise.
6. The crit clamp goes into the ceiling's build only, after `atFullStacks`, before `withStatusCaps`. `nonCritBonus`
   stays a "no answer".
7. Claim 3: first magazine only; the proven lower bound of the root, not the reported kill; no Cold procs at capped
   stacks; same Heat chain; its own cache; `t_48 - idle`. A test with a fight past its first magazine that starts
   faster mid-cycle (Tonkor + Primed Fast Hands + Vile Acceleration + Hellfire + Thermite Rounds against a level 80
   Bombard, 3.7%) keeps a later "simplification" from dropping the first condition.
8. Everything rests on A (A+ for claim 3) and B. If the other proof ends with conditions on A, they carry over.
9. The ceilings cost hits: one for `p1`, one for `t1`, `N` for `tN`. The savings in the claims file are before that.

## 10. What was run

All on main at 0abd43f, the prototype of claims 1 and 2 as `damage.ts` of the handover's `shadow` copy (identical to
main's but for the prototype). One job at a time, one thread, under a minute each.

| Script | What | Result |
|---|---|---|
| `e1.ts` on the prototype | 396 runs of Heat and Blast builds, 5 limits each | `t1`..`t99` wrong in 57 to 65 of 1,980; `p1`..`p4` and today's bound in none |
| `e1.ts`, Heat repaired only | 1,120 runs of Blast weapons | `t` wrong in 17 of 5,600 |
| `e1.ts`, both repaired (`repair.py`) | the two samples above, and 933 runs of the test suite's mod sets | 0 of 1,980, 0 of 4,400, 0 of 4,665 |
| `e3.ts` | single fights from 14 and 30 phases, 10 weapons, with and without Cold, reloads down to 0.39 s | 1,750 cases, 40,884 fights: none below the floor; faster than the full-magazine fight only past its first magazine (202 cases) |
| `e4.ts` | runs of 10 kills with on-kill stacks | 418 runs, 4,180 fights: none below the floor |
| `e5.ts` | question 4 | 4,836 runs, none wrong |
| `t48.mjs` | the time after 48 steps | 262.3 s, 246.8 s, at least 173.4 s |

Not run: the test suite, the picker itself, any benchmark. The savings of the repaired claim 2 on the picker cases
were not measured again; those cases have no Heat or Blast build, so the repair should leave them as they are.

## 11. What is built

Behind `fightBounds` (`RivenPickerRequest`, `ScorerTarget`, `HitOptions`), **off by default**. With it on, the kept rows and
their scores are the same and fewer hits are priced.

- **Claims 1 and 2**, `p1` and `t1` (`oneFightTooLong` in `damage.ts`, `cannotKill` and `tickSecondsBy` in `run-bound.ts`): one hit
  each, asked before the first fight once the bound of #407 has said nothing. After a kill the same two ceilings answer
  again for free, unless the kills left have more pulls or seconds each than the ceiling was asked for (section 9, 5).
  Every status counts on the layer where it weighs most (a sum of maxima over the statuses, L3), so the hole of
  #407's one maximum over the summed ticks (question 4, refuted in `docs/a1-proof.md`) is not in here.
  Heat's tick-seconds are the closed form of L4, Blast's four times the integral. The kill's tolerance is one number,
  4e-6 of the longest step (`killSlack`), added to the seconds, the pulls and the tick-seconds. R is `GRID_SECONDS` = 173:
  the time after 48 steps is at least 173.4 s for every duration factor from 0.1 to 200.
- **`tN` is not built.** With 2 segments the hits of four recorded picker requests moved by +6,006 (hek), -3,724
  (melee), -21,948 (bow) and -1,229 (soma) against `p1` and `t1`, some 2% of what is left, for a second copy of the fight's grid.
- The crit clamp of section 6 is not built: those builds still get no answer.

Before it is switched on:

1. A for claims 1 and 2 is proven in `docs/a1-proof.md`, given that no build of a run is stronger than the one at its on-kill
   caps (B here, A2 there). B is checked at both ends of the stacks (`atFullStacks`), not in between.
2. No forced Gas proc may need a crit (D1 there). In today's data the only forced proc of a mod or an arcane is Hunter
   Munitions' Slash; a data update could change that.
