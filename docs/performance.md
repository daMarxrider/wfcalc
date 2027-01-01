# Performance log

Every speed change gets measured before and after, the same way, and logged here. Reverted ideas are logged too, so nobody tries a dead one again. Correctness comes first: per the project rule, the best brute-force result always beats speed.

Papers, proofs, counterexamples and ideas not built yet are in [performance_research.md](performance_research.md).

Machine for local numbers: AMD Ryzen 9 6900HS (8 cores / 16 threads, laptop), runs capped at 4 GB (`systemd-run --user --scope -p MemoryMax=4G -p MemorySwapMax=0`). CI runners have 4 vCPUs.

## Where the time goes (2026-12-12, main after #219)

| What | Time |
|---|---|
| `tests/bruteforce.test.ts` (local, tests run one after another) | 517 s |
| CI `test (bruteforce)` job | 9m48s |
| CI `test (gpu-browser)` job | 8m10s |
| CI `test (unit)`, every other unit file | 1m53s |

Five tests take 49–88 s each, all simulated brute forces. The slowest one, Soma Prime vs Bombard 150 with `maxEvaluations: 20_000`:

- the 16-worker tree walk finished at 21.8 s;
- the call returned at 85.7 s;
- it averaged 3.9 of 16 cores (user 335 s over 87 s wall);
- CPU profile: 62.7 s in `report → finalOrder → bestOrder`, which simulated 582 fights (200 kept builds × their element orders, about 0.11 s each) one after another on the main thread.

## #223 / PR #224: final simulated re-rank on the worker pool

The single-enemy simulated re-rank (`orderSimulated`) runs as an `order` job on the warm worker pool (`runOnPool`), each worker taking a slice of the builds. In-memory snapshots, `workers: 1`, 8 or fewer kept builds, all-rounder sets and non-simulated searches keep the in-thread path. Small trees (under 2000 leaves) used to stay in one thread; now they start pool threads for the re-rank. The re-rank uses at most 8 workers (`RERANK_WORKERS`: 8 and 16 took the same time, and each thread costs about 80 MB). `result.workers`, behind the UI's "N threads" chip, is the tree walk's count, not the re-rank's. The simulation is deterministic, so scores are bit-identical (checked on 200 builds).

| Measured | main | #224 |
|---|---|---|
| Soma Prime vs Bombard 150, `maxEvaluations: 20_000`, back-to-back A/B | 85.5 s, 85.3 s | 36.7 s, 38.7 s |
| `tests/bruteforce.test.ts` | 517 s | 344 s |
| simulated re-rank 88 s → 42 s, never worse than greedy 86 → 36 s, riven card values 78 → 30 s, player arcanes/buffs 49 → 30 s, arch-gun arcanes 56 → 48 s (`workers: 2`) | | |

The machine was busier during the #224 file run (load 5–10 against about 3), so the file number is probably understated.

The re-rank of 200 builds alone, by worker count:

| Workers | 1 (in-thread) | 4 | 8 | 16 |
|---|---|---|---|---|
| Time | ~65 s | 19.5 s | 12.8 s | 13.4 s |

It levels off at the 8 physical cores, about 5x. A warm pool is only about 10% faster than a cold one (15.6 → 13.4 s), so worker start-up is not the limit.

In the app, this is the minute a simulated brute force sat at 100% before showing results. The GPU path's exact pass (`bruteForceFromCombinations`) gets the same speedup.

## #352: monotone steady estimate (2026-12-21, quality gate on CI)

A correctness change, not a speed-up: a stat that only helps in the game no longer makes the steady estimate worse (fixed time grid, whole DoT ticks, Cold timeline, the kill time solved inside a step), and the quick search restarts its local search 3 times instead of 2 (Tigris Prime's ttk miss). Measured with the quality gate (`tools/quality-gate.ts`, workflow `quality-gate`): 20 requests, quick search and brute force (`maxEvaluations: 200_000`, simulated, kills 10), main and the branch one after the other on the same GitHub runner (4 vCPUs), one runner per request.

| Measured | main | #352 |
|---|---|---|
| Winners vs main, judged by main's simulation | | 0 worse, 1 better (Hek vs Heavy Gunner ttk, quick search, +0.13%), 39 the same |
| Quick search, 20 requests | 48 s | 85 s (1.77x; 1.52x to 2.10x each) |
| Quick search evaluations | 35,645 | 41,113 (1.15x: the third restart) |
| Brute force, 20 requests | 10,419 s | 15,751 s (1.51x; 1.16x to 2.11x each) |
| Brute force evaluations | 12.28 M | 11.37 M |

So each evaluation costs about 1.55x as much: the kill-time root (up to 16 extra tries per kill step) and the Cold timeline. These are CI numbers; local numbers on a faster machine are not comparable with them.

## #364: a run's fights share their work (2026-12-21, quality gate on CI)

A later kill that starts and ends inside one magazine fires every pull at the same time into its fight as the first kill did from a full magazine, so it reuses the first fight. The other fights of the run reuse the first fight's steps before their own first reload, Viral, Magnetic, Heat and Cold share one window per length, and a status with no procs skips the window. The room (mission objective) takes the same shortcut, so asking for the room still changes none of the hit's numbers. Same gate as #352 (20 requests, main then the branch on one 4-vCPU runner per request):

| Measured | main | #364 |
|---|---|---|
| Winners vs main, judged by main's simulation | | 0 worse, 0 better, 40 the same |
| Quick search, 20 requests | 83 s | 62 s (1.34x faster; 1.14x to 1.93x each) |
| Brute force, 20 requests | 15,586 s | 12,428 s (1.25x faster; 1.14x to 1.86x each) |

Numbers move only by float noise: 277 of 360 survey builds are bit-identical, the rest within 8e-8 (the kill root's tolerance). The two steady missionMove pins moved by 4e-11 and 2e-16.

## #367: Shortlist + riven search (2026-12-21, this PC, 28 threads)

`riven: "search"` runs the plain brute force, scores every riven effect group in its winner (the riven picker with `swaps: false`: 29,245 groups, about 43,000 evaluations), then one brute force per chosen riven. Simulated, kills 10, Bombard 150 ttk, `maxEvaluations: 200_000`:

| Measured | Soma Prime (4 runs) | Hek (2 runs) |
|---|---|---|
| Plain brute force | (not recorded) | 234 s |
| Riven scoring | 58 s | 39 s |
| Riven runs | about 15 min in total | 103 s and 360 s |
| Whole search | 1,165 s | 736 s |

The riven picker's element-mod swap made the scoring 602,177 evaluations and 356 s; the brute force picks the mods around the riven anyway, so the search skips it (34 s). Each riven run pays its own planning and simulated re-rank whatever its budget, so the default is 8 runs, not 16.

## #376: less garbage per step (2026-12-21)

Threads that search at the same time slow each other down through the garbage the steady estimate makes: on this PC 8 single-threaded quick searches at once ran each about 3x slower than one alone, though one uses only about 1.2 cores. `hitProfile` now makes no intermediate objects and remembers its last two answers, `procRates` sums forced procs in a loop, and `withSteadyCrit` hands back its last copy when nothing changed. Same arithmetic, identical builds and scores.

| Measured | main | #376 |
|---|---|---|
| Allocated, Hek 3 quick searches (inspector sampling, collected objects included) | 19.1 GB | 16.0 GB |
| Same, one process (this PC) | 5.1-5.5 s | 4.6-5.0 s |
| Same, 8 processes at once, each (this PC) | 14.2-15.4 s | 11.9-12.2 s |
| Quality gate (CI, 4 vCPUs): winners | | 40 of 40 the same |
| Quick search, 20 requests (CI) | 79 s | 73 s (1.08x) |
| Brute force, 20 requests (CI) | 29,173 s | 26,974 s (1.08x; 1.06x to 1.14x each) |

## #374: small nursery for many threads (2026-12-22)

Brute-force threads slow each other down through V8's young generation (16 MB or more per thread, streamed through memory). With 8 or more threads the workers now get `maxYoungGenerationSizeMb: 2`; with fewer they keep V8's default, as before. Only the garbage collector's sizing changes, so builds and scores stay the same (both gate runs: 0 worse, 0 better, 40 the same). A browser's Web Worker ignores the option.

| Measured | default | 2 MB | 8 MB |
|---|---|---|---|
| Hek, 20,000 evaluations, 8 threads (i7-14700KF) | 354-358 s | 225-230 s | 309-312 s |
| Same, 4 threads (i7-14700KF) | 370 s | 338-352 s | 313-316 s |
| Quality gate, 20 brute forces (CI, 4 vCPUs) | 1x | 0.78x (slower) | 0.91x (slower: 36,998 s to 40,647 s) |

CI cannot measure the setting that ships: its runners have 4 vCPUs, where nothing changes.

## #308: the all-rounder re-rank measures each build once (2026-12-22, this PC, 8 threads)

The all-rounder re-rank already ran on the warm pool (since #227; the open lead that said otherwise was out of date). But it simulated a build's best slot order twice on every enemy: once to pick the order, once more for the values. It now keeps the values from the picking. The re-rank also reports the builds it simulates (phase `simulating`), for one enemy and for a set.

The re-rank alone, Soma Prime, 45 builds on 4 enemies (level 100, kills 10), main and the branch in turn, other jobs running on the PC:

| Pair | main: time / CPU | #308: time / CPU | Faster |
|---|---|---|---|
| 1 | 15.2 s / 72 s | 7.1 s / 33 s | 2.2x |
| 2 | 17.1 s / 73 s | 7.1 s / 40 s | 2.4x |
| 3 | 22.8 s / 120 s | 10.3 s / 57 s | 2.2x |

The rows (mods and every enemy's value) are identical. The change halves the simulations at most (a build with one slot order; less for one with several), so what is above 2x here is noise from the other jobs.

The open lead about exact ties was out of date too: equal scores are ordered by mod names since #233. A test now pins the all-rounder list for 1, 2 and 8 workers.

## #351, first stage: give a run of kills up once it is too slow (2026-12-22, this PC)

The walk ranks a build by a run of 10 kills. For ttk and kpm the score is at most kills / seconds, and the seconds only grow, so the run stops as soon as the kills so far take longer than the last build worth keeping allows (`src/engine/pruning.ts`). That needs no claim about any stat, and the kept builds and their scores stay the same (`tests/pruning.test.ts`; `verifyPruning: true` checks a whole search). The shards share the floor: each publishes its ceil(keep / shards)-th best score, and the lowest of those is a floor for all. GitHub Pages cannot share memory between threads, so there each shard prunes by its own builds, which cuts less.

One walk over a 13 or 14 mod tree, keeping 20, pruned and full in the same process (one run each, 10 processes at once on a busy PC):

| Weapon | Given up | ttk | kpm |
|---|---|---|---|
| Hek | 97% | 51.4 s → 7.7 s (6.6x) | 47.2 s → 7.7 s (6.1x) |
| Soma Prime | 97% | 39.0 s → 7.9 s (4.9x) | 37.0 s → 6.5 s (5.7x) |
| Tigris Prime | 95% | 21.7 s → 5.3 s (4.1x) | 20.7 s → 4.6 s (4.5x) |
| Nikana Prime | 95% | 50.2 s → 8.7 s (5.7x) | 47.6 s → 8.3 s (5.7x) |
| Dread | 95% | 16.7 s → 12.3 s (1.35x) | 15.9 s → 10.3 s (1.55x) |

A whole search is cut deeper, because it keeps 800 of many more builds: Hek vs Bombard 150, ttk, `maxEvaluations: 20_000` (the seed mods push it to 743,672 builds), 8 threads, gave up 99.1% of them and took 106 s, 31 s of it planning. The same search on main (before #374's small nursery) had not finished after 9 minutes and was stopped, so there is no exact ratio. With `pool: 17` (39,689 builds, 87.5% given up) both finished: main 19.0 s, this change 10.3 s, the same five builds with the same numbers. On a tree that small the simulated re-rank, which is unchanged, is a large part of the time.

What does not gain: mission objectives (dps does since #417, all-rounder sets since #408 and group since #526, below), one-kill runs, and builds whose arcane, reload, ammo or timed buffs are settled by a trial run. The planning and the simulated re-rank are unchanged.

### Bounds on whole subtrees: measured, not built

#351 also proposed skipping a subtree when a build with every bucket at the best its free slots allow still scores too low. That is only a bound if more of a stat never hurts, and that fails for every stat tried (docs/formulas.md section 14). Measured all the same, on every leaf of a 17-mod tree (Bombard 150, ttk, on-kill stacks at their cap, 60 sampled subtrees per depth; L at the share of builds a real search keeps):

| Mods chosen | Hek: bound / best leaf, median | Hek: bound below the best leaf | Soma Prime: bound / best leaf, median | Soma Prime: leaves skipped (a perfect bound) |
|---|---|---|---|---|
| 1 | 0.88 | 55% | 3.18 | 12% (48%) |
| 2 | 1.18 | 37% | 2.13 | 17% (83%) |
| 3 | 1.23 | 40% | 2.13 | 37% (92%) |
| 4 | 1.01 | 47% | 1.97 | 55% (95%) |
| 5 | 1.51 | 25% | 2.16 | 67% (95%) |

On Hek it is no bound: it fills one element at a time and misses builds with several. On Soma Prime it was never below, which is a sample and not a proof. What it could still save is only the short leaves the cut above leaves behind.

Two other ceilings for one build were tried on random builds. One fight from a full magazine is no bound: another start in the magazine cycle can kill up to 10.3% faster (Kuva Bramma). A gun that never reloads held on 40,670 random builds, but only with reload buffs forced on and Gas priced without its stack cap. It has no proof, does not cover melee, Incarnon forms, group or mission, and is loose (median 1.45x on Soma Prime, 2.31x on Hek) before any free slot is filled.

Ruling mods out before the walk (points 1.1, 1.2, 1.4) gains nothing either. Mods that do nothing: none on Hek, Soma Prime's and Dread's Primed Firestorm, Dread's Split Flights, Nikana Prime's Killing Blow, all outside the shortlist already. Twins: one pair each on Tigris Prime, Hek, Dread and Nikana Prime, never both in the shortlist. Dominance needs proven stats, and there are none. Dropping even a useless mod can change the kept builds, because a full build holding it can beat the same build with a mod that costs status rolls.

## #351, riven layouts: all four, with the early stop (2026-12-22, this PC)

The riven picker scores +2, +2 -1, +3 and +3 -1 rivens (docs/formulas.md section 9), and the negative at both ends of its roll. That is 193,546 rivens in 36,275 effect groups on Soma Prime and Hek (main: 169,344 in 29,245), 50,757 in 14,963 on Nikana Prime (main: 41,990 in 11,432). The early stop pays for it where it applies (ttk, kpm). Riven tab with element-mod swaps, Bombard 150, kills 10, 16 threads, one run each:

| Case | main | all layouts |
|---|---|---|
| ttk, Soma Prime | 279 s (772,412 builds) | 227 s (1,747,483 builds, 93% given up) |
| ttk, Hek | 213 s | 145 s |
| ttk, Nikana Prime | 106 s | 81 s |
| dps, Hek (nothing can be given up) | 222 s | **403 s (1.8x slower)** |

Riven search (`riven: "search"`, 14 threads, Bombard 150 unless named, ttk unless named, one run each; the PC was in use, so times are good to about 20%). Both sides are scored by the same simulation:

| Request | main | all layouts | main | all layouts |
|---|---|---|---|---|
| Soma Prime, pool 17 | 0.6860 s | **0.6475 s** | 98 s | 94 s |
| Hek, pool 17 | 0.5287 s | 0.5287 s | 94 s | 61 s |
| Nikana Prime, pool 17 | 1.1747 s | 1.1747 s | 104 s | 71 s |
| Lex Prime, pool 14 | 1.0580 s | 1.0580 s | 86 s | 65 s |
| Tigris Prime, Heavy Gunner | 0.5487 s | 0.5487 s | 109 s | 86 s |
| Dread, Corpus Tech | 0.3850 s | 0.3850 s | 43 s | 46 s |
| Acceltra, Heavy Gunner | 0.6380 s | 0.6380 s | 75 s | 50 s |
| Kuva Bramma | 0.3730 s | 0.3730 s | 38 s | 34 s |
| Lanka, Corpus Tech | 0.3472 s | 0.3472 s | 25 s | 29 s |
| Orthos Prime, Corpus Tech | 0.3204 s | 0.3204 s | 46 s | 35 s |
| Ignis Wraith, kpm | 69.79 /min | **70.59 /min** | 58 s | 45 s |
| Braton Prime, kpm, Ancient Healer | 0.9602 s | 0.9602 s | 67 s | 39 s |
| Hek, dps | same build | same build | 70 s | **91 s** |
| Soma Prime, mission | score 40.9 | **score 50.0** | 155 s | **239 s** |
| Lex Prime, all-rounder (pool 9, 3 runs) | ratio 1.0413 | ratio 1.0413 | 753 s | **872 s** |

What was learned:

- **One shortlist is not enough.** With the 8 best of all layouts only, new rivens pushed out better ones: Tigris Prime 0.5487 → 0.8111 s, Lanka 0.3472 → 0.5241 s. A riven's score in the plain winner says little about the build that forms around it. So main's list (+3 -1, negative at its largest roll) runs first, and the best of every layout after it.
- **A run leaves out what cannot win.** Its builds must reach the `limit`-th best simulated score so far, divided by the re-rank's margin (#230). That pays for the second list on ttk and kpm. Mission and all-rounder searches have no such bar, so they pay for up to twice the runs.
- **A harmless negative is not always the best one.** -Status Duration beats it on Heat builds: Heat strips armor faster (docs/formulas.md section 14). Dropping every riven whose negative counts would have lost the best riven of most rows above.
- **The best roll can lie inside the range.** Soma Prime's winner with -Status Duration at 74 / 82 / 90%: 0.6605 / 0.6465 / 0.6970 s. Only the two ends are tried.

### One joint walk over mods and rivens: measured, not built

Could one walk hold every mod set x every riven, with one floor, instead of a brute force per riven? Shortlist of 20 mods, 7 slots (77,520 mod sets), 6,000 random pairs per weapon, floor at the best build known (the best case for giving up). A negative that counts makes two variants of its group. CPU time on shared cores, so good to about a factor of 2:

| | Soma Prime | Hek | Nikana Prime |
|---|---|---|---|
| Groups / variants | 36,275 / 67,137 | 36,275 / 67,137 | 14,963 / 27,083 |
| Element orders given up | 96.9% | 97.4% | 96.0% |
| CPU time per pair | 2.8 ms | 1.3 ms | 2.5 ms |
| Projected walk | 4,000 CPU h | 1,900 CPU h | 1,500 CPU h |
| Same on 16 threads | about 10 days | 5 days | 4 days |
| Variants within 80% / 50% of the best, in the best build | 9 / 347 | 49 / 10,884 | 40 / 586 |

Giving up is already near its limit; what is left is the cost of starting each pair (resolving the build, the first kills). A search over all groups is out of reach by about three orders of magnitude, and no bound on a whole subtree is proven (above). Few rivens come near the best in the best build, though, so a second pre-score in the best build found so far, with a brute force for the new rivens at its top, is the cheaper way to look further: the rounds, next section.

## #351, riven rounds (2026-12-22, this PC)

The riven search now repeats: when its runs find a better build, every riven is scored again in that build and the best ones that have not run yet get a brute force, up to `rivenRounds` rounds. The default is 2, because a third never helped. Earlier builds stay in the race. Rounds of 8 + 8 runs against one round (what the search did before), 14 threads, one run each, Bombard 150 and ttk unless named. These runs were made before the riven rules of #399, so they still held rivens that cannot exist; none of the winners below is one:

| Request | One round | Up to 3 rounds | One round | Up to 3 rounds |
|---|---|---|---|---|
| Orthos Prime, Corpus Tech | 0.3204 s | **0.2809 s** | 35 s | **82 s** |
| Hek, dps | 141,684 | **160,034** | 91 s | 82 s |
| Soma Prime, mission | score 50.0 | **score 56.0** | 239 s | **356 s** |
| Soma Prime, pool 17 | 0.6475 s | same | 94 s | 119 s |
| Hek, pool 17 | 0.5287 s | same | 61 s | 77 s |
| Nikana Prime, pool 17 | 1.1747 s | same | 71 s | 100 s |
| Lex Prime | 1.0580 s | same | 65 s | 76 s |
| Tigris Prime, Heavy Gunner | 0.5487 s | same | 86 s | 110 s |
| Dread, Corpus Tech | 0.3850 s | same | 46 s | 67 s |
| Acceltra, Heavy Gunner | 0.6380 s | same | 50 s | 67 s |
| Ignis Wraith, kpm | 70.59 /min | same | 45 s | 64 s |
| Kuva Bramma | 0.3730 s | same | 34 s | 54 s |
| Lanka, Corpus Tech | 0.3472 s | same | 29 s | 40 s |
| Braton Prime, kpm, Ancient Healer | 62.49 /min | same | 39 s | 64 s |

Again on 2026-12-23 with the riven rules of #399 and the fixes #418 and #420, pool 14, 3 threads, two rounds (the best after round one is read from the same run):

| Request | After round 1 | After round 2 | Runs of round 1 / 2 | Whole search |
|---|---|---|---|---|
| Orthos Prime, Corpus Tech 100 | 0.2537 s | **0.2226 s** | 28 / 40 s | 130 s |
| Soma Prime | 1.1727 s | **1.0552 s** | 58 / 26 s | 156 s |
| Hek, dps | 141,684 | **160,034** | 21 / 27 s | 157 s |
| Lex Prime | 1.0580 s | same | 39 / 13 s | 197 s |
| Kuva Bramma | 0.3730 s | same | 18 / 32 s | 89 s |
| Tigris Prime, Heavy Gunner 100 | 0.3237 s | same | 39 / 40 s | 178 s |

The times of the rounds include the speed-ups below and one for the mission that is a change of its own. A second round found a better build in 3 of 14 requests. A third ran only for those three and never helped. The price is 17 to 64% more time on ttk and kpm requests that gain nothing.

What did not work:

- **Fewer runs in the first round** (4 + 4, tried on 5 requests): faster on most, but Lex Prime got worse, 1.0580 → 1.1719 s.
- **Fewer runs in the later rounds** (8 + 8, then 4 + 4): Hek dps reached only 153,702 instead of 160,034, and Soma Prime's mission stayed at 50.0. So every round has 8 + 8.

**The early stop for dps (#417) also cuts the picker.** On one thread its walk over 5,004 builds took 6,132 → 2,526 ms on Hek and 8,158 → 2,240 ms on Soma Prime with identical picks, counts and baseline. The whole Riven tab, Hek dps, 16 threads: 367.5 → 152.0 s in runs right after each other, with the same rows.

**Both shortlists come from one pass.** The +3 -1 list with the negative at its largest roll and the list of every layout were two passes over the rivens; the scores of the first are part of the second. **Missions have the bar too:** a run leaves out builds that cannot enter the best so far, on the mission's own scale.

## #351, mission: no trial fight when nothing depends on it (2026-12-22, this PC)

With the mission objective, `builtUpHit` first priced every build without the mission to learn its kill time, and then again with it. The kill time is only needed for arcanes that build up during the fight and for on-reload buffs. A build with neither is now priced once. In that case the old code always returned the second pricing unchanged, so no result changes.

Checked on the code after #400 (melee swings): random 7-mod builds on 22 gun and melee setups against three enemies, 1,320 estimates and 440 simulations with the room, old and new code in the same process, taking turns to go first. Every result is identical, in every field. Among them were 111 estimates with a reload buff, which still get the trial fight. CPU time of all estimates: 29.7 → 22.6 s (24% less; 17 to 28% per group of setups).

Measured before #400 on one thread, Soma Prime with a riven, pool 14: planning 1,229 → 870 ms, one of six shards of the walk 4,160 → 2,417 ms, and the same hash over the 800 kept builds and their scores. Builds with such an arcane or buff gain nothing.

## #387: the quick searches of the planning give losing swaps up (2026-12-22, this PC)

Planning a simulated brute force was 48 of 115 s for Hek vs Bombard 150 (ttk, `maxEvaluations: 20_000`, 8 threads). CPU time of its parts in one thread:

| Part | Hek | Soma Prime | Nikana Prime |
|---|---|---|---|
| Plain seeds, Exilus and ranking | 2.3 s | 3.3 s | 3.3 s |
| Seeds in the simulated model | 8.3 s | 7.4 s | 8.9 s |
| One search per left-out mod (#220) | 165.5 s (32 searches, 46,825 of 50,186 evaluations) | none at this budget | none at this budget |

Nearly every build a quick search prices is a swap that loses to the build it has. It now gives such a run up once #351's rule proves it cannot win. A promising swap is priced first in each round (the last round's best ones; after a restart the swap that leads back), so the limit is tight from the start. The best three swaps still get full scores, because the restarts begin there. A search for one build no longer prices alternatives.

Both engines alternating in one process, a quarter of each weapon's left-out mods, `maxEvaluations` 20,000 for Hek and 200,000 for the others:

| Searches | before | #387 |
|---|---|---|
| Hek, 8 | 20.2 s | 10.9 s (1.85x) |
| Soma Prime, 7 | 22.7 s | 11.5 s (1.98x) |
| Nikana Prime, 7 | 13.3 s | 8.1 s (1.64x) |

Whole planning on 8 threads of a very busy PC gained less: 1.24x to 1.28x in CPU time (Hek 175.6 to 140.7 s, Soma Prime 164.7 to 128.8 s, Nikana Prime 151.8 to 122.5 s); wall time was too noisy to compare. The plans were identical, and so were the full results of 240 random searches (16 weapons, small budgets, low capacity, arcanes). dps, group and mission searches gain only from the skipped alternatives.

What is left: 86% of a search's time goes to runs that are given up, after 0.5-0.8 ms each. Giving up sooner needs a proven lower bound on the whole run (found in #407, below; it helps the walk, hardly these searches).

### Why the shortlists got longer after #357

The gate's 20 requests planned before #371 and now (`maxEvaluations: 200_000`): the first shortlist is 20 mods in both, but the added mods went from 48 to 79 and the leaves from 8.3 M to 16.9 M. The steady ranking now credits Galvanized mods with the stacks a run earns, so 32 of them are in the first 20s instead of 11. Of the 79 added mods, 30 were added before too, 11 were in the old first 20 and got pushed out, and 38 are new.

The added mods matter: 15 of the 20 winners use at least one (25 of the 79, 5 of them among the 11 pushed out). The other 54 are in no winner. In particular Frail Momentum, Overkill, Atomic Fallout and Sensate Rounds were added 6 or 7 times each and never won.

## #408: early stop for all-rounder sets and for the exact pass (2026-12-23, this PC)

An all-rounder set prices a build on one enemy after the other and stops once the ratios so far use up what the last build worth keeping allows; each enemy's own run of kills gets the seconds that are left (docs/formulas.md section 14). The enemy whose ratio grows fastest per millisecond comes first. The exact pass after a GPU search now uses the shared floor too, and deals its list out in turns, so every thread meets good builds early.

Steady estimate with 10 kills, ttk, weighted mean, level 150, 4 enemies for the sets. One run each, alone on the PC. The parent commit is fdf6c9e. Builds, scores and counts were identical wherever both runs finished:

| Measured | before | #408 |
|---|---|---|
| Hek, set, 28 threads, whole search (enemies' bests given) | 129.3 s | 52.9 s (2.4x) |
| Hek, set, the walk alone (109,440 builds, 96.4% given up) | 113.6 s | 38.6 s (2.9x) |
| Soma Prime, set, 28 threads, whole search | stopped at 150 s, not finished | 62.0 s |
| Hek, exact pass over 20,000 combinations, 14 threads, with the re-rank | 11.4 s | 7.4 s (1.5x) |

Not measured yet: other weapons in the exact pass, the exact pass over a set, and mission sets, where only whole enemies are skipped.

## #407: a hopeless run is given up before its first fight (2026-12-22, this PC)

Giving a run up part-way (#351) still priced 52-68 steps per build, about 1-1.4 ms: a third to two thirds of them in the first fight. Measured on real leaves, most builds are not close: over 90% are more than 1.5 times too slow. A proven minimum for the whole run (docs/formulas.md section 14, "A run that cannot be fast enough") needs one priced hit instead.

Planning and one of 16 shards of the walk, 25 builds kept, one thread, old and new code in one process, CPU time, better of two:

| Request | Walk before | Walk after | |
|---|---|---|---|
| Lanka vs Bombard 150, kpm | 12.4 s | 2.3 s | 5.5x |
| Soma Prime vs Bombard 150, ttk | 15.7 s | 4.1 s | 3.8x |
| Nikana Prime vs Bombard 150, ttk | 18.0 s | 8.0 s | 2.2x |
| Tigris Prime vs Corpus Tech 100, ttk | 3.1 s | 1.4 s | 2.2x |
| Hek vs Bombard 150, ttk | 4.2 s | 2.9 s | 1.4x |

The plans, the kept builds and their scores were identical. Planning did not change measurably (0.88x to 1.21x on a shared PC): its quick searches mostly price swaps close to the best build. Tried against about 30,000 random runs at exactly the time each really took (guns and melee, 22,476 of them Incarnon forms; 6 enemies, 2 to 20 kills, on-kill stacks, head shots, Overguard, arcanes, extreme Status Duration, Tau): none was called too slow.

Quality gate on GitHub (20 requests, quick search and brute force, 4 vCPUs): all 40 results the same, 6,107 s to 2,722 s in total (2.2x).

A cheaper `resolveBuild` was a lead before this; it takes 0.035 ms per build, so it was never the cost.

## Simulator: statuses a build never causes cost nothing (2026-12-23, this PC)

A small search spends most of its time in the simulated re-rank (77% on Soma Prime and Hek, pool 15, one thread), and the simulator kept every status timer and tick line going on every step. They now stay idle until something is put in them, and a step no longer makes a new array for its DoT, a copy of the debuffs, or clears a map only build-up arcanes use. Same arithmetic.

Twelve strong builds per weapon, runs of 10 kills, old and new code taking turns in one process, CPU time, median of 14 to 99 rounds (a busy PC: single rounds from 0.5x to 2.2x):

| Soma Prime | Dread | Ignis Wraith | Lanka | Hek | Tigris Prime | Nikana Prime |
|---|---|---|---|---|---|---|
| 1.14x | 1.14x | 1.19x | 1.20x | 1.09x | 1.10x | 1.26x |

The first numbers logged here (1.06x to 1.26x) were wall time of a prototype. The code as built was compared with main on 4,545 random fights (random weapons, mods, enemies and levels; 1,430 with Overguard, 1,902 with an arcane, 618 in the mission room): every field of every result is identical.

## #414: a slot order that has already lost is stopped (2026-12-23, this PC)

The simulated re-rank played every slot order of a kept build (2 to 3 on average) through its whole run of 10 kills. For ttk and kpm an order now stops between two kills once its kills so far have taken longer, in simulated seconds, than the best order's whole run: the time only grows, so it cannot win. Each build keeps the same order and score (`tests/pruning.test.ts`).

Whole searches, Corrupted Bombard 150, ttk, `--pool 13 --workers 1`, CPU time, main before #413 against #413 and #414 together, two runs each in opposite order:

| Weapon | Before (both runs) | After (both runs) | |
|---|---|---|---|
| Hek | 99.6 s, 134.1 s | 30.3 s, 44.2 s | 3.1x |
| Dread | 126.2 s, 175.1 s | 59.3 s, 44.4 s | 2.9x |
| Tigris Prime | 122.2 s, 154.1 s | 51.0 s, 55.5 s | 2.6x |
| Soma Prime | 111.7 s, 129.1 s | 47.8 s, 67.9 s | 2.1x |
| Lanka | 78.9 s, 109.5 s | 58.6 s, 72.4 s | 1.4x |
| Nikana Prime | 82.0 s, 104.1 s | 73.3 s, 93.5 s | 1.1x |

Builds and scores printed were the same in all twelve pairs. These are small searches, where the re-rank is most of the work; a large one gains less, because its walk is unchanged. Not covered: dps, group, mission, one-kill runs, builds with ammo or timed buffs, and the final order of an all-rounder set.

## #411: an explosion's own hit in the mission room (2026-12-23, this PC, preliminary)

CPU time of one mission evaluation (build and room, 8 layouts of 60 s, steady estimate), old and new taking turns, median of 23 rounds over 4 element sets x Lancer 130 and Crewman 100. Measured on a busy PC; to be repeated with `perf`.

| Weapon | Before | After | | Kills |
|---|---|---|---|---|
| Kuva Bramma | 4.20 ms | 6.29 ms | 1.50x | 1.39x |
| Kuva Zarr | 2.80 ms | 4.46 ms | 1.60x | 1.23x |
| Stahlta, alt-fire | 1.51 ms | 2.12 ms | 1.40x | 2.00x |
| Afentis Prime | 1.69 ms | 2.17 ms | 1.29x | 1.31x |
| Acceltra | 3.62 ms | 5.59 ms | 1.54x | 1.02x |
| Latron Prime, Incarnon form | 2.62 ms | 3.76 ms | 1.44x | 1.12x |
| Braton Prime, Incarnon form | 2.28 ms | 3.25 ms | 1.43x | 1.03x |
| Soma Prime, Braton Prime, Rubico Prime (no explosion) | | | 0.80-0.99x | 1.00x |

Weapons with an explosion cost about 1.5x: neighbours now burn, and every burning enemy that dies is an event. Pricing the explosion itself was about 3% of a profile. The burns got cheaper on the way (room-burn.ts, `diesAt`), which is what the weapons without an explosion gain.

## #417: dps gives slow runs up too (2026-12-23, this PC)

A run of kills reports pools x kills / seconds as its dps, so the seconds bound it as they bound ttk (docs/formulas.md section 14, with the one case that needs a check). The walk, the riven picker and the simulated slot orders (#414) use it. The quick searches of the planning do not yet.

Whole searches, Corrupted Bombard 150, `--objective dps --pool 12 --workers 1`, CPU time, one run each, main (#416) against this change; which went first alternated by weapon:

| Weapon | Before | After | |
|---|---|---|---|
| Soma Prime | 242.7 s | 33.1 s | 7.3x |
| Nikana Prime | 243.7 s | 46.3 s | 5.3x |
| Lanka | 194.7 s | 41.1 s | 4.7x |
| Tigris Prime | 230.1 s | 65.6 s | 3.5x |
| Hek | 120.9 s | 35.2 s | 3.4x |
| Dread | 250.6 s | 73.5 s | 3.4x |

Builds and scores printed were the same for all six. Another job ran on the PC at the same time; the same search has differed by up to 40% in CPU time between runs that way.

## Simulated re-rank: a slot order that cannot win is not stepped at all (2026-12-23, this PC, counts only)

After #414 the other slot orders of a kept build were still stepped until their seconds ran out: on Hek 398 of the 598 orders of the first 200 builds, 71% of all simulated steps. A minimum for the simulated run, read from the simulator's own step at the most every status can reach (docs/formulas.md section 14, "A simulated run that cannot be fast enough"), drops such an order before its first step.

The simulated re-rank of the first 200 kept builds, Corrupted Bombard 150, `--pool 13`, one thread; origin/main (e815233) against this change, steps of `simulateKill` counted in the same process. Every build came out in the same order with the same score (one digest over all 200) in all nine pairs:

| Search | Steps before | Steps after | | Fights simulated |
|---|---|---|---|---|
| Hek, ttk | 15.13 M | 4.40 M | 3.4x | 2,946 → 2,000 |
| Hek, dps | 15.13 M | 4.40 M | 3.4x | 2,946 → 2,000 |
| Tigris Prime, ttk | 17.07 M | 4.87 M | 3.5x | 3,019 → 2,000 |
| Soma Prime, ttk | 17.43 M | 5.07 M | 3.4x | 2,821 → 2,000 |
| Nikana Prime, ttk | 18.53 M | 6.80 M | 2.7x | 3,731 → 2,152 |
| Dread, ttk | 32.52 M | 12.35 M | 2.6x | 3,193 → 2,035 |
| Ignis Wraith, ttk | 9.62 M | 4.60 M | 2.1x | 2,266 → 2,000 |
| Lanka, kpm | 26.98 M | 15.54 M | 1.7x | 2,876 → 2,313 |
| Braton Prime with Primary Merciless, Corpus Tech 100, ttk | 9.92 M | 9.42 M | 1.05x | 3,295 → 3,201 |

2,000 fights are the 200 builds' own orders, ten kills each: where that number is reached no other order was stepped. Merciless counts at its 12 stacks from the first kill on, which a run that starts at none is far from, so little is dropped there. The whole Hek search printed the same builds as before. CPU time is not measured yet: to be done with `perf`.

Not covered: mission (group is since #526), one-kill runs, builds with ammo or timed buffs, and builds whose arcane builds up on procs.

## All-rounder final order: a slot order that cannot beat the build's best is given up (2026-12-23, this PC, counts only)

The final order of an all-rounder search (`setRows`) valued every slot order of every kept build on every enemy, with no floor: #416 and the bound above only reached single-enemy searches. A slot order's values are read only if it wins, and it wins only with a set score above the best order's so far. So every order after the first is valued as the walk values a build (`setValuesAbove`, the `RatioBudget` of #412): each enemy gets the least value the order still needs, a run that is given up proves the order below the best, and the enemies left are not valued. A tie is never given up (the budget has 1e-9 of headroom), so "a tie keeps the first order" holds as before. The first order, and every order of a mission set (a room without a kill is not scored by its ratio), are valued whole as before.

Simulated steps of the final order, 40 kept builds, three enemies (Corrupted Bombard, Corpus Tech, Ancient Healer, level 150), 10 kills, counted with `set-steps.ts` in copies of the tree before and after; the rows (mods and values) had the same digest both times:

| Weapon | Steps before | after | fewer | Fights |
|---|---|---|---|---|
| Hek | 10.25 M | 4.19 M | 2.4x | 3,540 → 1,838 |
| Soma Prime | 9.94 M | 3.56 M | 2.8x | 2,760 → 1,476 |

Without the bound of the section above (only giving up between kills) the saving would be smaller: both act here. `tests/set-rows-order.test.ts` compares the rows with every order valued whole.

## #490: one fight of a run, in the walk and the quick search too (2026-12-27, laptop, one thread)

The riven picker's two bounds from one fight of a run (appendix B of [performance_research.md](performance_research.md)) hold for any run of kills with a time limit, so every such run now asks them: up to two more hits for a run that is not given up by them.

One shard of the tree of 16 or 17 candidates (Bombard 150, 8 slots, 200 kept over all shards), bounds off and on in turns in one process, CPU time, median ratio of 4 to 6 pairs with the spread; hits count the bounds' own. The kept builds and scores were the same everywhere:

| Weapon | ttk: hits | ttk: CPU | dps: CPU | kpm: CPU |
|---|---|---|---|---|
| Hek | 0.55 | 0.78 (0.76-0.79) | 0.80 (0.74-0.82) | 0.79 (0.73-0.81) |
| Nikana Prime | 0.33 | 0.69 (0.57-0.74) | 0.67 (0.58-0.68) | 0.75 (0.67-0.90) |
| Paris Prime | 0.65 | 0.83 (0.75-0.84) | 0.90 (0.72-0.96) | 0.80 (0.70-1.02) |
| Soma Prime | 0.85 | 0.94 (0.71-1.09) | 0.87 (0.80-0.88) | 0.98 (0.80-1.02) |
| Ignis Wraith (Heat) | 0.81 | 0.97 (0.85-1.02) | 0.92 (0.90-0.94) | |
| Tonkor (Blast) | 0.81 | 0.96 (0.76-0.98) | | 0.98 (0.81-0.99) |

- Hek with 20 candidates: 0.82 (0.76-0.85). The CPU falls less than the hits: resolving the builds is 43% of what is left on Hek.
- 12 candidates, 200 kept (walks of 0.3 to 1.1 s): hits 0.79 to 1.00, CPU 0.82 on Nikana Prime and 0.87 to 1.14 on the others, where two runs of the same walk differ by as much.
- An all-rounder set of five enemies: hits 0.96 (Hek) and 0.98 (Soma Prime) on the whole tree; CPU 0.98 on Hek. An enemy's limit is loose there, so most runs are far from it. Asking only once #407's bound reaches half the limit gave 0.96, not worth a rule. For one enemy a rule gave nothing.
- The quick search (`search`, ttk): CPU 0.89 on Hek, 0.98 on Soma Prime, 0.54 on Nikana Prime, 0.75 on Paris Prime, 0.94 on Tonkor; same builds and the same count of evaluations.

Garbage collection takes 5% to 7% of the walk's CPU on one thread, and 13% with the 2 MB nursery that 8 threads and more get (also measured on one thread), so nothing was changed there.

## Three calculations that were repeated (#502)

The same numbers with less work, found while looking for a cheaper run bound:

- `fewestRunSeconds` asks 24 times how many pulls a run needs at least. The answer only moves with the seconds where Heat ticks for longer than its own duration (`fewestPullsAt`), so it is worked out once elsewhere.
- The simulated fight wrote a text key in every step to see whether an arcane's stacks or a reload buff had moved. It now compares the numbers and writes the key only when one did.
- The tie penalty is only worked out for slot orders that are priced.

CPU, new / old, median of 10 pairs in turns, each run alone (control: the same code twice, 1.02): simulated runs of ten kills with Primary Merciless 0.77 (Hek) and 0.81 (Soma Prime), without such an arcane 0.98; walks 0.93 (Nikana Prime), 0.96 (Hek), 0.97 (Soma Prime), 0.98 (Tonkor). The walk figures other than Nikana Prime are within the noise. 744 random fights, simulated and bounded, are the same to the bit.

## #498: a fight's steps are priced from what the whole fight shares (2026-12-28, laptop, one thread)

The steady estimate prices a fight in time steps, and `hitOnce` worked out everything again at each one. During a fight only a few numbers move: the status windows, the crit Puncture and Cold add, armour, Viral and Magnetic, and the share of the ticks that has landed. `StepRates` (`src/engine/step-rates.ts`) works out the rest once for each on-kill stack count of a run. `hitOnce` still prices the steps where more moves: Tau procs, a crit-only proc next to Puncture, damage attenuation, Cascadia Empowered, groups and rooms.

The results are the same to the last bit, because every product and sum is in `hitOnce`'s order. A formula changed in one place only fails `tests/step-rates.test.ts`.

One shard of a walk with 16 mods to choose from (Bombard 150 unless named), before and after in turns in one process, CPU time, median ratio of 8 pairs with the spread. main against a copy of itself: 1.02 (0.92-1.17).

| Weapon | Walk | One riven picker request (2 pairs) |
|---|---|---|
| Paris Prime | 0.75 (0.68-0.89) | 0.94 |
| Nikana Prime | 0.76 (0.58-0.87) | 0.98 |
| Hek | 0.83 (0.73-0.93) | 0.95 |
| Soma Prime | 0.96 (0.79-1.06) | 0.85 |
| Ignis Wraith, dps, Corpus Tech | 0.98 (0.84-1.23) | |
| Tonkor, kills per minute, Charger 100 | 1.03 (0.89-1.32) | |

No gain where few fights are priced: on Soma Prime and Tonkor the steps are only 4% to 5% of the walk, resolving builds 38% and the run bound 21% to 30%. In small searches the simulated final order hides the gain (39% to 45% of all CPU with 15 mods).

The bounds from one fight of a run (#488, #490) ask up to two full hits a run to save steps, and steps are cheaper now. They still pay: walks with them take 0.84 (Hek), 0.86 (Nikana Prime) and 0.75 (Paris Prime) of the CPU of walks without; before this change 0.74, 0.57 and 0.76 (10 pairs each).

Three benchmarks at a time do not work on this laptop: main against its own copy then gave 0.87.

## Crits under 1x get a bound too (2026-12-28, laptop, one thread)

A riven with negative Critical Damage can push the crit multiplier under 1. Such a run had no least time and no fight bounds, so it was priced to the end. Its ceiling is now read with the multiplier at 1 (`cappedBuild`; proof in performance_research.md, appendix B section 6). Runs with on-kill stacks still get none. Results were the same everywhere below.

CPU time, new / main, in turns in one process after a warm-up:

| What | Hek | Paris Prime | Soma Prime | No riven (Hek) |
|---|---|---|---|---|
| One picker request, shortlist (4 pairs) | 0.80 | 0.84 | | |
| One picker request, all rows (4 pairs) | 0.83 | 0.85 | | |
| Walk with one such riven fixed, pool 8 (2 pairs) | 0.80 | | 0.77 | 1.00 |

Before #494 was merged in, the picker requests of Soma Prime and Nikana Prime priced exactly as many hits as main: no gain there.

Whole riven searches gain less. Hek 73.7 to 68.4 s (0.93, two runs each); Paris Prime 187.2 to 186.9 s, Soma Prime 135.1 to 135.2 s and Nikana Prime 135.4 to 135.9 s (one run each) do not gain. On Paris Prime the picker as a whole did not get faster either (27.2 to 27.9 s), although the single request above did; why was not looked into.

## #494: Resolving a build costs less (2026-12-28, laptop, one thread)

`resolveBuild` was 41% to 50% of the walk's CPU after #490. A profile showed work that is the same for every build, and it is no longer repeated: the rules for which mods fit the weapon (worked out once for each mod), the names of the bonus pools (put together for every damage type of every build), the search for the element two others make, and the pairings of a set's elements (now kept by the elements, which are four names and depend on no data). The question whether a run can still be fast enough copied the whole build each time; it now copies it once.

For dps, a build that starts without on-kill stacks is no longer resolved a second time without them.

One shard of the tree of 16 or 17 candidates (Bombard 150, 8 slots), before and after in turns in one process, CPU time, median ratio of 8 pairs with the spread. The kept builds and scores were the same everywhere:

| Weapon | ttk | dps | kpm |
|---|---|---|---|
| Hek | 0.77 (0.74-0.81) | 0.71 (0.64-0.79) | 0.76 (0.73-0.79) |
| Soma Prime | 0.78 (0.75-0.81) | 0.79 (0.64-0.83) | 0.76 (0.64-0.86) |
| Nikana Prime | 0.75 (0.68-0.86) | 0.74 (0.65-0.83) | 0.70 (0.63-0.82) |
| Paris Prime | 0.76 (0.67-0.89) | 0.70 (0.62-0.99) | 0.73 (0.65-0.90) |
| Tonkor (Blast) | 0.76 (0.66-0.92) | | |
| Ignis Wraith (Heat) | | 0.71 (0.60-0.78) | |
| Acceltra Prime, Primary Merciless, stack mode "max" | 0.81 (0.74-0.84) | | |
| Hek, Primary Merciless | 0.80 (0.72-1.02) | | |

All-rounder sets of five enemies gain little, because each build is resolved for all of them and then fought five times: 0.98 (0.94-1.08) on Hek, 1.00 (0.95-1.05) on Soma Prime; with Primary Merciless 0.96 (0.88-1.03) on Acceltra Prime and 0.95 (0.87-1.06) on Hek. All four are inside the noise.

Whole searches on one thread, planning and simulated final order included, gave the same builds and numbers on nine requests (six weapons, Primary Merciless, an Incarnon form, a fixed riven, a riven search, two enemies). Acceltra Prime with Primary Merciless took 0.88 of the CPU (two rounds in turns); the others were timed once each, too few for a ratio.

Passes of `resolveOnce` for each slot order: Hek for dps 4.17 before, 3.27 after. Unchanged for ttk (Hek 3.27, Nikana Prime 1.65, Paris Prime 1.06, Soma Prime 1.04) and for builds without on-kill mods.

Peak memory is the same: 138 and 139 MB for a Hek walk (139 and 140 before), 142 MB for a set (141 before).

## #488: the riven picker gives a run up by one of its fights (2026-12-27, laptop, Ryzen 9 6900HS)

Some fight of a run fires at most the mean number of pulls, and some fight lasts at most the mean time. If that fight
cannot kill, the run is too slow. Each question costs one hit when the run starts (`oneFightTooLong`; proofs in
performance_research.md, appendix B). Only the riven picker asks them.

CPU time of the picker on its own, one thread, off / on / on / off, a Bombard at level 150, 10 kills:

| Weapon | Off | On | On / off |
|---|---|---|---|
| Soma Prime | 45.3, 41.8 s | 18.5, 18.1 s | 0.42 |
| Hek | 29.9, 28.9 s | 22.6, 23.0 s | 0.78 |
| Paris Prime | 10.0, 7.9 s | 7.8, 7.4 s | 0.85 |
| Nikana Prime | 10.8, 8.9 s | 9.0, 8.2 s | 0.87 |

Whole riven searches on six weapons (these four, Tonkor for dps, Ignis Wraith for kills per minute) give the same builds
and the same riven runs as main. Their total CPU time was measured once each, with three searches at a time, and moved
between -13% and +6%, which is inside the noise. The picker is only a part of it.

With a shortlist the picker can return fewer rows than before, all below the last row the riven search reads.

## #492: a mission build whose room cannot score enough is not priced (2026-12-27, laptop, Ryzen 9 6900HS)

The most a room can score is worked out from one hit before any fight is priced (performance_research.md, appendix D). Whole small mission
searches, one thread, two layouts, four or five mods pinned, final order included, CPU time, main and this version in turns (two
runs each, three searches at a time; Amprex four runs each, alone). The builds were the same everywhere:

| Search | Main | Now | Ratio |
|---|---|---|---|
| Hek, Corrupted Heavy Gunner 150 | 53.2 s | 33.5 s | 0.63 |
| Baza Prime, same enemy | 30.5 s | 19.4 s | 0.64 |
| Soma Prime, same enemy | 12.1 s | 9.2 s | 0.76 |
| Soma Prime, Bombard 40 | 8.1 s | 6.6 s | 0.81 |
| Soma Prime, three enemies | 36.0 s | 35.8 s | 0.99 |
| Tonkor (explosion: no bound) | 8.3 s | 8.3 s | 1.00 |
| Amprex, Charger 150 | 9.9 s | 10.2 s | 1.03 |
| Paris Prime, Corpus Tech 150 | 10.2 s | 10.7 s | 1.04 |

- The walk alone gains more: 4.4x to 6.9x less CPU on three pinned trees (one run each). The simulated final order is not helped.
- It gains where most builds cannot keep up (high levels). In easy rooms nothing is given up and asking costs about 3%.
- The first version cost up to 4.8x there: it worked the whole answer out for every build and counted the neighbours of every spot again.

## #507: a slot order is judged by its mods' sums first (2026-12-28, laptop, Ryzen 9 6900HS, one thread)

The walk worked out the exact time limit of every slot order, which needs the whole build resolved, although most orders lose. A cheaper
proven limit now comes first (`src/engine/leaf-ceiling.ts`): it adds up what the mods give and never says more seconds than the run takes.
An order got its exact limit only when the cheap one could still win (since #522 it gets none). Proof: performance_research.md, appendix C.

One shard of a walk (Bombard 150, 10 kills, ttk; Nikana Prime as melee, Paris Prime as bow), before and after in turns in one process,
CPU time, median ratio of 10 pairs with the spread. The kept builds were the same:

| Weapon | New / old |
|---|---|
| Soma Prime | 0.57 (0.47-0.76) |
| Paris Prime | 0.77 (0.58-0.93) |
| Nikana Prime | 0.83 (0.59-1.01) |
| Hek | 0.93 (0.73-1.11) |

Whole small searches (12 mods to choose from) spend most of their time outside the walk (two or three runs each, alone): Hek 13.0 → 12.9 s,
Nikana Prime 17.4 → 17.4 s, Soma Prime 8.1 → 7.6 s. The gain grows with the number of mods to choose from.
Eight whole searches (six weapons, ttk, kpm and dps, two with a riven search) gave the same builds.

- Covered: time to kill and kills per minute over more than one kill, without arcanes, buffs, shards or an Incarnon form (see #512). Anything else
  is searched as before.
- The first version made a small search 5% slower, in code it did not touch: a new object spread for every order went into a shared
  armour function, which then ran slower for every caller. The armour is now worked out once for each search.

## #509: a simulated run steps a repeated fight once (2026-12-28, laptop, Ryzen 9 6900HS, one thread)

The final order simulates ten kills a build, and many of them are the same fight again. A fight reads its trigger only through the
seconds each step fires. So for a later kill at the same stacks only the trigger is replayed (a few operations a step); if every step
fires what an earlier fight fired, that fight's result is taken (`RunFights` in `src/engine/simulate.ts`, reasoning in formulas.md section 14).

`orderSimulated` over the 100 best builds of a small search, Corrupted Bombard 150, 10 kills, CPU time, before and after in turns in one
process, median ratio of 8 pairs with the spread. The output was the same as text:

| Weapon | Before | After | New / old |
|---|---|---|---|
| Nikana Prime | 1,708 ms | 248 ms | 0.15 (0.14-0.24) |
| Ignis Wraith | 1,162 ms | 439 ms | 0.37 (0.36-0.45) |
| Soma Prime | 1,309 ms | 772 ms | 0.60 (0.56-0.72) |
| Hek | 1,151 ms | 837 ms | 0.73 (0.71-0.84) |
| Paris Prime | 2,628 ms | 2,652 ms | 1.01 (0.96-1.04) |

- Whole small searches (12 mods to choose from, two runs each, alone): Nikana Prime 17.4 → 7.1 s, Ignis Wraith 9.3 → 6.7 s, Tonkor
  5.3 → 4.5 s, Hek 12.9 → 11.5 s, Soma Prime on the Steel Path 8.0 → 8.0 s, same builds. Only the final order gains, not the walk.
- Melee never waits, so without on-kill stacks nine of ten kills repeat. A bow reloads after every shot and starts each kill at another
  point of the reload: nothing repeats. Stacks that grow with every kill (Primary Merciless) leave nothing to reuse either.
- 194 random runs (weapons, mods, arcanes, enemies, 2 to 50 kills) and 125 random rooms gave the same result to the bit.
- The first version kept every step of every fight and made the bow 1.7x and Hek 1.3x slower. Steps that fire the same seconds are now
  counted, not listed.

## #515: ranking the candidates with a running floor (2026-12-28, laptop, Ryzen 9 6900HS, one thread)

The ranking values each candidate by its best trial in the greedy builds, and the Exilus pick keeps the best build per mod. The best score so far
is now the scorer's floor (`bestScore`). A trial proven below it returns -Infinity instead of its score, which leaves the maximum the same float.

CPU of the whole planning (Bombard 150, 10 kills, ttk, 16 mods), main and this version in turns in one process, first round left out, means of 4 rounds
(mission: 2, first included). The plans were equal in every row:

| Search | Before | After | Ratios |
|---|---|---|---|
| Hek | 0.51 s | 0.42 s | 0.67 to 1.00 |
| Soma Prime | 1.71 s | 0.84 s | 0.44 to 0.54 |
| Nikana Prime | 0.64 s | 0.48 s | 0.61 to 0.94 |
| Hek, three enemies | 2.16 s | 0.99 s | 0.40 to 0.49 |
| Ignis Wraith, dps | 0.44 s | 0.33 s | 0.62 to 0.89 |
| Soma Prime, mission | 2.28 s | 2.26 s | 0.93, 1.05 |

This is planning only. The walk and the final order take most of a search and do not change, so a whole search gains a few percent at most. When the
search picks its own pool size, the extra greedy searches dominate the planning and the gain is smaller still (not measured here).

## #512: the cheap limit covers arcanes, buffs, shards and Incarnon forms (2026-12-28, laptop, Ryzen 9 6900HS, one thread)

#507 gave no answer when the search's base held anything besides the weapon and a riven. Now it does for 43 of 51 weapon arcanes, all shard
bonuses, most buffs, and Incarnon perks and forms (performance_research.md, appendix C, section 15).

One shard of a walk (Bombard 150, 10 kills, ttk, 16 mods), CPU time, main and this version in turns in one process, median of 6 pairs with the
spread. The kept builds were the same:

| Base | New / old |
|---|---|
| Torid, Incarnon form with two perks | 0.53 (0.50-0.67) |
| Lex Prime, Secondary Merciless at full stacks | 0.62 (0.49-0.74) |
| Hek, three Emerald shards and Roar | 0.82 (0.68-0.98) |
| Soma with two Incarnon perks | 0.94 (0.74-0.98) |
| Soma Prime, Primary Merciless from no stacks | 1.04 (0.95-1.19) |

The last one gains nothing: the limit has to assume full stacks from the first kill, and the run earns them one by one.

Whole searches (12 mods to choose from, one run each, same builds): Soma Prime with Primary Frostbite 32.6 → 23.4 s, a riven search on Torid's
Incarnon form 35.0 → 28.1 s, that form without a riven 5.4 → 4.7 s, Lex Prime with Secondary Merciless 14.6 → 14.2 s, Hek with a shard and Roar
7.9 → 8.2 s. The last two are within the noise.

## #522: no exact limit behind the cheap one (2026-12-29, laptop, Ryzen 9 6900HS, one thread)

An order whose cheap limit came up as the lowest still got its exact limit before it was priced. Of those orders 91% to 97% were priced anyway
(eight weapons), and the scorer starts with the same question, so the build was resolved twice. Now such an order is priced straight away. The
heap that kept the exact limits in order is gone: all limits are known before the first order is priced, so one sorted list does.

Walks (Bombard 150, 10 kills, ttk, 18 mods, 800 kept), CPU time, main and this version in turns in one process, planned by a third copy of the
code. The kept builds were the same in every row:

| Search | New / old |
|---|---|
| Hek, a fifth of the walk | 0.79 (0.78-0.80) |
| Nikana Prime, a quarter | 0.83 (0.76-0.89) |
| Paris Prime, a sixth | 0.91 (0.90-0.92) |
| Soma Prime, a ninth | 0.92 (0.85-0.99) |
| Torid, Incarnon form, 1/23 | 0.79 (0.71-0.83) |
| Soma Prime, default number of mods, 1/414 | 0.91 (0.86-0.94) |
| Hek, default number of mods, 1/455 | 0.97 (0.87-1.04) |
| Soma Prime, Primary Merciless from no stacks, 1/141 | 0.97 (0.83-1.10) |
| Not covered by the cheap limit: Soma Prime with Eclipse, Ignis Wraith dps | 0.97, 0.99 (0.92-1.03) |

Small slices show less, because pricing is most of the work until the list of kept builds is full. Whole small searches: 4.6 → 4.0 s, 23.3 → 22.4 s
and 8.2 → 7.8 s (one run each, same builds).

## The cheap limit also follows Berserker Fury, weak-point mods and the Acuity mods (2026-12-29, laptop)

One mod the leaf ceiling did not follow left every set that held it to the slower exact limit. Now followed: a fire rate that kills raise, on weapons that never reload (Berserker Fury on every melee weapon); weak-point mods in a search that hits the body (Overkill, Crack Shot, Focus Fire); and the multishot lock of the Acuity mods. Proof: `docs/performance_research.md`, appendix C 7.2, 7.3 and 7.15.

Time to kill, Bombard 150, 10 kills, default shortlist, 1/400 of the tree on one thread that did not plan. CPU time, old and new in turns, 4 pairs after a warm-up; the kept builds are the same in every pair:

| Weapon | 800 kept | new / old | 5 kept | new / old |
|---|---|---|---|---|
| Nikana Prime | 3.53 → 2.52 s | 0.71 (0.61-0.78) | 2.03 → 1.18 s | 0.58 (0.52-0.64) |
| Lex Prime | 2.87 → 2.59 s | 0.90 (0.89-0.94) | 1.52 → 1.21 s | 0.80 (0.76-0.87) |
| Hek | 2.88 → 2.71 s | 0.94 (0.87-0.99) | 1.53 → 1.36 s | 0.89 (0.79-0.94) |
| Phenmor | 3.13 → 2.94 s | 0.94 (0.89-1.03) | 1.15 → 0.93 s | 0.81 (0.73-0.92) |
| Torid | 3.51 → 3.40 s | 0.97 (0.85-1.12) | 1.27 → 1.01 s | 0.79 (0.77-0.81) |

A real search keeps 800. Torid and Phenmor are inside the noise there. A shortlist without these mods gains nothing.

## Group objective: builds that cannot win are given up (#526, 2026-12-29, laptop)

A group's clear takes at least one kill, and five when the build spreads no Electricity, Gas or Blast, so the limits for time to kill now hold for the group objective as well. Proof: `docs/performance_research.md`, appendix C, section 16.

The whole tree on one thread that did not plan, Bombard 150, 10 kills, 800 builds kept (as a real search keeps), CPU time, one run of the old code and the mean of two of the new. Kept builds and scores are the same in every row:

| Weapon | Shortlist | Slot orders | Given up | CPU | new / old |
|---|---|---|---|---|---|
| Soma Prime | 17 | 44,157 | 33,179 | 124.9 → 23.3 s | 0.19 |
| Amprex | 16 | 24,400 | 19,363 | 47.5 → 11.0 s | 0.23 |
| Hek | 15 | 17,469 | | 32.8 → 9.9 s | 0.30 |
| Nikana Prime | 17 | 60,072 | 38,818 | 134.7 → 49.1 s | 0.36 |
| Tonkor | 17 | 60,072 | 19,499 | 249.2 → 161.4 s | 0.65 |

Before, no group build was ever given up. Tonkor gains least: many of its builds spread damage, and those only count one kill. Nikana Prime's two new runs were 41.4 and 56.7 s, so its ratio is rough.

## All-rounder: slot orders are skipped by a cheap limit (2026-12-29, laptop)

An all-rounder walk had no limit before pricing: it resolved and priced every slot order, and only gave up between enemies. Now the leaf ceiling of each enemy gives a proven least part of the set's budget. A block is priced in the order of the first enemy's part, and an order whose parts already spend the budget is dropped before its build is resolved. Proof: `docs/performance_research.md`, appendix C, section 17.

One thread that did not plan, 10 kills, 800 builds kept, CPU time, old and new in turns, two rounds after a warm-up. Kept builds and scores are the same in every run:

| Search | Part of the tree | Old | New | new / old |
|---|---|---|---|---|
| Soma Prime, 3 enemies | 1/2 | 28.3 s | 5.7 s | 0.20 |
| Hek, the 9-enemy preset, level 200, Steel Path | 1/40 | 42.7 s | 11.6 s | 0.27 |
| Soma Prime with a riven, 3 enemies | 1/2 | 9.1 s | 3.1 s | 0.34 |
| Nikana Prime, 3 enemies, kills a minute | 1/2 | 20.5 s | 7.5 s | 0.37 |
| Hek, 3 enemies | 1/2 | 11.3 s | 4.3 s | 0.38 |
| Hek, 3 enemies, the worst one counts | 1/2 | 5.1 s | 3.1 s | 0.61 |

The three enemies are Corrupted Bombard, Corpus Tech and Ancient Healer at level 150. Not covered: dps, mission, one kill, and weapons or mods the leaf ceiling does not follow.

## dps: the cheap limit, for builds that are proven to kill (2026-12-29, laptop)

A dps search worked out the exact limit of every slot order, because a build that never kills reports a rate its time limit says nothing about. Now a short test on the order's least numbers proves that it kills, and then the leaf ceiling holds for dps as well. Proof: `docs/performance_research.md`, appendix C, section 18.

Bombard 150, 10 kills, shortlist of 18, the whole tree on one thread that did not plan, 800 builds kept, CPU time, two runs each in turns, same builds kept:

| Weapon | Slot orders | Old | New | new / old |
|---|---|---|---|---|
| Nikana Prime | 86,760 | 10.0 s | 5.5 s | 0.55 |
| Torid | 72,145 | 8.1 s | 4.5 s | 0.55 |
| Soma Prime | 76,200 | 6.9 s | 4.4 s | 0.63 |
| Hek | 72,139 | 10.9 s | 7.1 s | 0.65 |

Small slices show less, because most of their work is filling the list: 1/400 of the default shortlist gave 0.64, 0.90, 1.03 and 0.91.

## Group objective: a sharper limit for builds that spread damage (2026-12-29, laptop)

Builds that spread Electricity, Gas or Blast counted as one kill in the group limit, up to five times too little. Now the limit also asks how much of the neighbours' health a kill of a given length can take at most. And a build that is being priced is given up by the group seconds it has used, no longer by its kill seconds. Proof: `docs/performance_research.md`, appendix C, section 19.

Bombard 150 (the plain one, not Corrupted Bombard), 10 kills, the whole tree on one thread that did not plan, 800 builds kept, CPU time, old and new in turns (old, new, new, old) after a warm-up. Kept builds, scores and the number of slot orders counted are the same in every run:

| Weapon | Shortlist | Slot orders | Given up | Old | New | new / old |
|---|---|---|---|---|---|---|
| Tonkor | 17 | 60,072 | 19,499 → 58,455 | 217.0, 214.9 s | 18.2, 17.0 s | 0.08 |
| Soma Prime | 17 | 44,157 | 33,179 → 42,563 | 32.3, 33.2 s | 8.9, 8.1 s | 0.26 |
| Amprex | 16 | 24,400 | 19,363 → 23,319 | 12.7, 12.5 s | 4.5, 4.2 s | 0.35 |
| Lex Prime with Secondary Merciless | 16 | 26,453 | 17,163 → 24,795 | 92.6, 94.0 s | 36.3, 33.8 s | 0.38 |
| Hek | 15 | 17,469 | 11,479 → 15,878 | 14.2, 13.5 s | 5.8, 5.2 s | 0.40 |

"Given up" counts orders that were never priced and orders stopped part-way. The two changes were not timed apart here. Tonkor gains most: the old limit gave up only a third of its orders. Other objectives do the same work as before, but for a few sums in each limit: 1.7% more CPU for the limit alone in one run of 15,000 sets. Not covered: a kitgun with a residual zone, Exodia Force, and fights of about three minutes and more.

## Searches with Eclipse use the cheap limit (2026-12-29, laptop)

The cheap limit gave no answer when the base had a final multiplier: the Eclipse buff, Melee Careen on a frozen enemy, Secondary Surge. It now multiplies its base damage by it. Proof: `docs/performance_research.md`, appendix C, section 20.

Eclipse on, plain Bombard 150, 10 kills, the whole tree on one thread that did not plan, 800 builds kept, CPU time, old and new in turns (old, new, new, old). Kept builds are identical:

| Weapon | Objective | Shortlist | Old | New | new / old |
|---|---|---|---|---|---|
| Hek | ttk | 18 | 15.5, 14.1 s | 11.8, 9.7 s | 0.73 |
| Soma Prime | ttk | 18 | 6.4, 6.0 s | 4.7, 4.4 s | 0.74 |
| Hek | dps | 18 | 17.4, 16.1 s | 12.4, 10.5 s | 0.68 |
| Soma Prime | group | 17 | 25.2, 23.6 s | 9.6, 8.6 s | 0.37 |

## Searches with a Sensate mod use the cheap limit for every order (2026-12-29, laptop)

The cheap limit gave no answer for a set with a Sensate mod, so each of its slot orders got the exact limit. It now follows Tau from mods, alone and paired into Bind, Marrow or Rend. Proof: `docs/performance_research.md`, appendix C, section 21.

Plain Bombard 150 (not Corrupted Bombard), 10 kills, one thread that did not plan, 800 builds kept, CPU time, old and new in turns (old, new, new, old) after a warm-up. Kept builds and the number of slot orders counted are the same in every run. The first five rows are whole trees, with the weapon's Sensate mod put in the last place of the shortlist, because the best 17 or 18 mods do not include it:

| Weapon | Objective | Shortlist | Slot orders | Old | New | new / old |
|---|---|---|---|---|---|---|
| Burston Prime | ttk | 18 | 67,584 | 5.5, 4.8 s | 4.0, 3.6 s | 0.74 |
| Hek | ttk | 18 | 72,145 | 10.6, 9.7 s | 8.5, 7.4 s | 0.78 |
| Soma Prime | ttk | 18 | 67,584 | 6.2, 5.2 s | 4.7, 4.2 s | 0.78 |
| Kuva Nukor | ttk | 18 | 64,297 | 7.8, 6.9 s | 6.3, 5.1 s | 0.78 |
| Soma Prime | group | 17 | 39,411 | 16.7, 14.8 s | 7.4, 6.4 s | 0.44 |
| Hek, default shortlist, 1/64 of the tree | ttk | 28 | 61,505 | 6.9, 7.0 s | 5.7, 5.4 s | 0.80 |
| Kuva Nukor, default shortlist, 1/64 of the tree | ttk | 28 | 59,047 | 5.6, 5.3 s | 4.9, 4.4 s | 0.85 |

Without a Sensate mod in the shortlist nothing changes: Torid 0.97, and with the shortlist left as it was Soma Prime 0.98, Kuva Nukor 0.99, Burston Prime 1.01, Hek 1.02 (whole trees, shortlist 18, ttk).

## Melee: a build is ruled out by one of its fights before it is resolved (2026-12-29, laptop)

A run is given up when its shortest fight, or the one with the fewest pulls, cannot kill. That was asked after the build was resolved and its first hit priced. Both are now asked about first with the numbers of the cheap limit, which need no resolved build (melee weapons since 2026-12-29, guns since 2026-12-31). Time to kill and kills a minute only. Proof: `docs/performance_research.md`, appendix C, section 22.

Plain enemies at level 150 (Bombard is not Corrupted Bombard), 10 kills, one thread that did not plan, 800 builds kept, CPU time, old and new in turns (old, new, new, old) after a warm-up. Kept builds and the number of slot orders counted are the same in every run. Shortlist 18 is the whole tree:

| Weapon | Enemy | Objective | Shortlist | Slot orders | Old | New | new / old |
|---|---|---|---|---|---|---|---|
| Nikana Prime | Bombard | ttk | 18 | 86,760 | 5.5, 5.4 s | 4.6, 4.5 s | 0.83 |
| Nikana Prime | Bombard | kpm | 18 | 86,760 | 5.6, 5.7 s | 4.6, 4.5 s | 0.80 |
| Glaive Prime | Bombard | ttk | 18 | 86,760 | 5.5, 5.0 s | 4.6, 4.2 s | 0.84 |
| Kronen Prime | Bombard | ttk | 18 | 86,760 | 5.8, 5.1 s | 4.6, 4.1 s | 0.80 |
| Orthos Prime | Bombard | ttk | 18 | 86,760 | 6.3, 5.4 s | 4.8, 4.5 s | 0.80 |
| Nikana Prime | Corpus Tech | ttk | 18 | 91,926 | 4.5, 4.0 s | 3.7, 3.7 s | 0.87 |
| Glaive Prime | Corpus Tech | ttk | 18 | 91,926 | 4.6, 4.0 s | 3.7, 3.5 s | 0.85 |
| Kronen Prime | Corpus Tech | ttk | 18 | 91,926 | 4.7, 4.3 s | 3.8, 3.7 s | 0.83 |
| Orthos Prime | Corpus Tech | ttk | 18 | 91,926 | 4.8, 4.4 s | 3.8, 3.8 s | 0.84 |
| Nikana Prime, default shortlist, 1/16 of the tree | Bombard | ttk | 28 | 250,968 | 17.5, 16.6 s | 11.1, 11.1 s | 0.65 |
| Glaive Prime, default shortlist, 1/16 of the tree | Bombard | kpm | 28 | 269,152 | 16.7, 16.7 s | 11.5, 11.2 s | 0.68 |

On the whole trees it gives up exactly as many orders as before, only sooner. Guns are not asked and did not slow down: Hek 1.00, Soma Prime 0.95 (whole trees, shortlist 18, ttk).

## Group objective: a build that spreads nothing is given up by its kills' share of the time (2026-12-30, laptop)

A group search gives a build up once its clears take too long. The limits that see this early are about kills, not clears: they asked whether the kills left fit in the time the clears have left. A build that spreads no damage to the enemies around its target needs five kills for a group of five, so it was given five times too much time. Now the limits get a fifth of the time for such a build. Proof: `docs/performance_research.md`, appendix C, section 23.

Plain enemies at level 150 (Bombard is not Corrupted Bombard), 10 kills, one thread that did not plan, 800 builds kept, CPU time, old and new in turns (old, new, new, old) after a warm-up. Kept builds, scores and the number of slot orders counted are the same in every run. Shortlists of 17 and 18 are the whole tree:

| Weapon | Enemy | Objective | Shortlist | Slot orders | Given up | Old | New | new / old |
|---|---|---|---|---|---|---|---|---|
| Nikana Prime | Bombard | group | 17 | 60,072 | 57,747 → 57,999 | 19.1, 18.2 s | 12.1, 11.3 s | 0.63 |
| Hek | Bombard | group | 17 | 49,299 | 47,545 → 47,661 | 19.1, 18.0 s | 14.6, 12.8 s | 0.74 |
| Soma Prime | Bombard | group | 17 | 44,157 | 42,563 → 42,812 | 9.3, 8.9 s | 7.5, 6.6 s | 0.78 |
| Lex Prime | Bombard | group | 17 | 39,689 | 37,942 → 37,992 | 18.0, 16.9 s | 15.1, 13.1 s | 0.81 |
| Torid | Bombard | group | 17 | 49,299 | 48,167 → 48,269 | 9.7, 9.3 s | 8.2, 7.4 s | 0.82 |
| Hek | Corpus Tech | group | 17 | 39,689 | 37,970 → 38,114 | 14.6, 13.4 s | 12.3, 10.6 s | 0.82 |
| Hek, default shortlist, 1/256 of the tree | Bombard | group | 29 | 21,124 | 19,591 → 19,678 | 9.5, 9.6 s | 7.1, 6.9 s | 0.74 |
| Soma Prime, default shortlist, 1/256 of the tree | Bombard | group | 28 | 14,197 | 12,987 → 13,061 | 7.6, 7.5 s | 5.9, 6.0 s | 0.79 |
| Lex Prime, default shortlist, 1/256 of the tree | Bombard | group | 28 | 12,803 | 11,523 → 11,595 | 8.6, 8.9 s | 7.0, 6.9 s | 0.80 |
| Nikana Prime, default shortlist, 1/256 of the tree | Bombard | group | 27 | 11,386 | 10,004 → 10,070 | 8.6, 8.5 s | 7.0, 7.0 s | 0.82 |
| Torid, default shortlist, 1/256 of the tree | Bombard | group | 29 | 15,603 | 14,220 → 14,306 | 17.5, 16.6 s | 14.3, 13.6 s | 0.82 |
| Hek | Bombard | ttk | 18 | 72,139 | 70,460 | 7.4, 6.8 s | 7.6, 6.8 s | 1.01 |

The last row is a control: without a group the rule never applies. "Given up" counts orders that were never priced and orders stopped part-way. It rises only a little: most of the gain is that the same builds are given up sooner. Builds that spread damage gain nothing here.

## Group objective: a build that spreads is given up by what each clear takes at least (2026-12-30, laptop)

The rule above gains nothing for builds that spread damage: how many kills a clear takes depends on how much they spread. The leaf ceiling already had a proven limit on that. Now a resolved build is asked the same with the numbers of its own hit, before its first fight and after every kill. Proof: `docs/performance_research.md`, appendix C, section 24.

Bombard at level 150, 10 kills, default shortlist, 1/256 of the tree, one thread that did not plan, 800 builds kept, CPU time, old and new in turns after a warm-up. The copy loaded second runs a few percent slower whatever it is, so each pair ran in both load orders and the ratio is the geometric mean of the two. Kept builds and scores are the same in every run:

| Weapon | Objective | Shortlist | Slot orders | Given up | Old | New | new / old |
|---|---|---|---|---|---|---|---|
| Tonkor | group | 27 | 8,724 | 7,578 → 7,674 | 9.7 s | 7.4 s | 0.78 |
| Torid | group | 29 | 15,603 | 14,306 → 14,339 | 14.1 s | 13.2 s | 0.92 |
| Amprex | group | 27 | 8,167 | 7,103 → 7,114 | 5.8 s | 5.2 s | 0.92 |
| Soma Prime | group | 28 | 14,197 | 13,061 → 13,071 | 6.3 s | 5.6 s | 0.97 |
| Hek | group | 25 | 2,681 | 1,731 | 3.0 s | 2.8 s | 0.96 |
| Soma Prime | ttk | 27 | 9,629 | 8,577 | 3.4 s | 3.3 s | 1.00 |

The seconds are from the run with the old copy loaded first. The last row is a control: without a group the rule never applies. Most of the gain is again that the same builds are given up sooner. Tonkor gains most: its Blast takes so little from the neighbours that a clear is still worth 4.9 of 5 kills.

## Runs with Berserker Fury have the limits of every other run (2026-12-30, laptop)

Berserker Fury raises the attack speed with every kill. The limits on a resolved build needed a fixed fire rate, so a build with the mod had none and was fought until its clears had taken too long. Now the pulls are counted at the fire rate of the full stacks, for weapons that never reload. Proof: `docs/performance_research.md`, appendix C, section 25.

Same method as above (Bombard 150, 10 kills, default shortlist, 1/256 of the tree, 800 builds kept, both load orders, 4 rounds each). Old is `main` with the limit on spreading builds. Kept builds and scores are the same in every run:

| Weapon | Objective | Shortlist | Slot orders | Given up | Old | New | new / old |
|---|---|---|---|---|---|---|---|
| Nikana Prime | group | 27 | 11,386 | 10,107 → 10,133 | 12.8 s | 10.7 s | 0.84 |
| Kronen Prime | group | 27 | 11,276 | 10,026 → 10,049 | 12.7 s | 10.8 s | 0.85 |
| Glaive Prime | group | 27 | 12,156 | 10,976 → 11,000 | 13.5 s | 11.5 s | 0.86 |
| Gram Prime | group | 27 | 11,316 | 9,989 → 10,022 | 12.4 s | 10.7 s | 0.87 |

For time to kill the gain is lost in the noise: 0.96 on Nikana Prime (12 rounds, one load order, single rounds from 0.83 to 1.15). Hek, which cannot have the mod, came out at 0.89 and 0.99 in the two load orders with the same work done, so a few percent mean nothing there.

## GPU pre-filter: fewer orders, an early stop and a smaller shader (2026-12-30)

Three changes to `src/web/gpu-search.js`. None of them changes a score's formula.

- **Three element orders instead of 24.** An order only matters by which elements it pairs up: one way for up to two elements, three ways for three or four (`pairings`). The CPU walk already did this; the shader and its JS copy tried all 6 or 24.
- **A fight too slow for the shortlist is given up** (`kStop`). The kill comes after the time stepped so far, and a later kill never scores higher. So once the score of a kill at that time is under the bar (the shortlist's last score, or this build's best order), the fight ends. It applies only to a pass whose score is the final one, not to a pass that feeds the next (ammo buffs on kill, build-up arcanes, reload buffs), nor to the blended score of a timed buff. The bar is lowered by 0.01% against rounding.
- **A smaller program.** `layerDps` had two call sites, and the compiler copies a function per call site; the settled rates are now turn 0 of the step loop. The share of ticks that land mid-fight was worked out for each of the six status types, though they share three timings. The slot count is now a value, not part of the text, so there is one shader for every search instead of one per slot count.

GPU pass time from timestamp queries, RTX 3050 Ti Mobile, Chromium, 1.6-1.7 GHz, versions in turns (2 rounds). Pools cut to 18 mods (43,758 combinations) with a shortlist of 300, because main would need hours for a whole one (extrapolated from these pools). Default 10 kills unless noted. The shortlists were identical in every case, with scores at most 2.3e-7 apart.

| Search | Orders and early stop | All three |
|---|---|---|
| Hek, Corpus Tech, 1 kill | 0.093 | 0.025 |
| Hek, Corpus Tech | 0.119 | 0.009 |
| Hek, Primary Blight | 0.735 | 0.031 |
| Soma Prime, Bombard, dps | 0.112 | 0.014 |
| Soma Prime, Bombard, group | 0.392 | 0.129 |
| Torid Incarnon, Heavy Gunner | 0.435 | 0.154 |
| Lex Prime, Heavy Gunner | 0.454 | 0.129 |
| Magnus Prime, Heavy Gunner, Secondary Encumber | 0.110 | 0.005 |
| Lex Prime, Heavy Gunner, Arcane Pistoleer, head shots | 0.352 | 0.010 |
| Nikana Prime, Heavy Gunner | 0.814 | 0.286 |

On a pool of 24 mods (735,471 combinations, shortlist 2,000) the third change alone gives 0.050 on Hek and 0.056 on Hek with Primary Blight. Why a smaller program gains this much was not measured; a program that no longer fits the card's instruction cache would explain it.

Whole searches with the new shader (shortlist 20,000), and the CPU search for the same request. Both find the same best build. The GPU search covers every candidate mod, the CPU search its default shortlist of mods. CPU time is user + system over all threads, 3 threads, one run each.

| Search | GPU: combinations | GPU time | Exact pass, CPU time | CPU search: combinations | CPU time |
|---|---|---|---|---|---|
| Hek, Corpus Tech | 377,348,994 | 60.9 s | 26.0 s | 5,476,073 | 409.5 s |
| Soma Prime, Bombard, dps | 215,553,195 | 51.1 s | 44.7 s | 1,715,120 | 167.0 s |
| Torid Incarnon, Heavy Gunner | 260,932,815 | 104.4 s | not measured | not measured | not measured |

The riven picker shares the damage model. On 4,000 rivens spread evenly over all of them, times 8 slots, its GPU time is 0.004 of main's on Soma Prime (17 s to 0.07 s) and 0.006 on Hek (9 s to 0.06 s), with the same slot chosen for every riven. All 130,825 rivens of Soma Prime take 2.0-2.3 s, all 112,828 of Hek 1.5 s.
Compile time with nothing cached (a salted constant), one run each: 137.5 s on main, 139.0 s after the first two changes, 29.8 s after the third.

## GPU all-rounder: old and new shader, and what its shortlists can miss (2026-12-31)

The all-rounder scans once per enemy, so it gains what the single searches gained in #536 to #538. GPU pass time from timestamp queries, RTX 3050 Ti Mobile, versions in turns (2 rounds), the nine default enemies at level 150, pools cut to 18 mods, shortlist of 300. New over old, lowest and highest of the nine enemies:

| Weapon | New / old GPU time |
|---|---|
| Hek | 0.003 to 0.011 |
| Soma Prime | 0.004 to 0.259 |
| Torid Incarnon | 0.003 to 0.199 |
| Nikana Prime | 0.007 to 0.322 |

The same 300 builds were kept in all 36 cases. In three of them some scores differ by 3% to 12%, nearly all from the reload fix (#538): on pools of 16 mods, builds more than 0.01% off the JS copy went from 272 to 3 of about 15,900. Two of those 3 were followed up: a change of the fire rate by 1e-7 in the JS copy gives exactly the shader's score, so they sit on a jump of the firing cycle and single precision lands on its other side. The shader scores all 3 too high, which only puts them on the shortlist; the exact pass then scores them right.

**Can the shortlists miss the best build? (#542)** Only builds on some enemy's shortlist are compared on the whole set. `setMargin` now checks after every search whether that was enough: a build on no list scores at most the last kept score on every enemy, so its mean of best / score is at least the mean of best / last kept score. If a kept build does better than that, the best one is on the lists, by the reduced model.

A trial shader that scores every combination on the whole set (one run each, all mods, 11,111 kept per enemy) found the same best build and the same best 200:

| Weapon | Combinations | Nine scans | Extra scan over the set | Limit for builds outside / best build |
|---|---|---|---|---|
| Hek | 377,348,994 | 775 s | 434 s | 1.89 / 1.20 |
| Soma Prime | 215,553,195 | 645 s | 360 s | not recorded |
| Torid Incarnon | 260,932,815 | 942 s | 448 s | not recorded |

The extra scan is not built: 0.48 to 0.56 of the nine scans on top, for nothing found.

## GPU pre-filter: one call of the fight in the shader (2027-01-01)

`scoreOrder` called `scoreAmmo` in two places: the second one is for a timed buff, which only Athodai's Overdrive is. The compiler copies a function into every place that calls it, so every weapon's shader held the whole fight twice. Now a loop calls it in one place. No formula changes: all shortlists and scores are the same to the last bit.

GPU pass time from timestamp queries, RTX 3050 Ti Mobile, Chromium, versions in turns, 3 rounds, pools cut to 22 to 29 mods, shortlist of 2,000, Bombard or Heavy Gunner at level 150, 10 kills. "Same code" is the old shader measured a second time.

| Search | Combinations | New / old | Same code / old |
|---|---|---|---|
| Soma Prime | 4,292,145 | 0.82 | 0.92 |
| Hek | 1,081,575 | 0.82 | 0.99 |
| Torid Incarnon | 3,108,105 | 0.85 | 0.99 |
| Nikana Prime | 1,562,275 | 0.79 | 1.00 |
| Lex Prime, Arcane Pistoleer | 4,292,145 | 0.57 | not measured |
| Hek, Primary Blight | 735,471 | 0.68 | not measured |
| Latron Prime, Primary Plated Round | 319,770 | 0.61 | not measured |
| Soma Prime, Primary Plated Round | 319,770 | 0.61 | not measured |
| Athodai (Overdrive) | 2,220,075 | 0.48 | not measured |

Compile time with nothing cached, one run each: 35.9 s to 11.9 s. Why a smaller program runs faster was not measured, as with the change of 2026-12-30.

## GPU pre-filter: reload buffs and Overdrive priced once where once is enough (2027-01-01)

With Primary Plated Round or Arcane Awakening the shader prices every slot order four times, because the buff's share of the fight depends on how long the fight is. The first of the four has the buff at its highest, and the buff only raises the damage, so no later one can score more. Now an order whose first fight is under the bar is dropped (rule R), and where Plated Round still covers the whole magazine the later fights are skipped, because they would be the same one (rule S). Athodai's Overdrive blends two fights, and both now stop where the blend can no longer reach the bar (rule T). `src/engine/gpu-limits.ts` checks for each model whether the rules hold; the proofs are in [performance_research.md](performance_research.md), appendix J.

GPU pass time from timestamp queries, RTX 3050 Ti Mobile, versions in turns, 3 rounds, cut pools, shortlist of 2,000, level 150. All lists are the same by mod names; the largest change of a score is 3.3e-7 (Arcane Awakening).

| Search | Combinations | New / main |
|---|---|---|
| Latron Prime, Plated Round, 1 kill | 735,471 | 0.08 |
| Latron Prime, Plated Round, 10 kills | 319,770 | 0.06 |
| Soma Prime, Plated Round, 10 kills | 319,770 | 0.12 |
| Lex Prime, Arcane Awakening (timed) | 735,471 | 0.23 |
| Athodai (Overdrive) | 2,220,075 | 0.12 |

"Main" is the shader before the change above, so both changes are in these numbers; the one above alone gives 0.48 to 0.61. Athodai is the product of two measured ratios (0.48 and 0.25). Searches started at the bar a whole search of the full pool ends with (Latron Prime, no build of the cut pool reaches it): 0.05 for 1 kill, 0.09 for 10 kills. A second session, with the GPU switching between two clock speeds from run to run, gave 0.08, 0.15, 0.16, 0.38 and 0.29 (a smaller Athodai pool).

Searches that use none of this, against the shader with only the change above: Soma Prime 1.02, Hek 1.01, Torid Incarnon 1.04, Nikana Prime 0.99, Lex Prime with Arcane Pistoleer 1.02, Hek with Primary Blight 1.06 (3 rounds). Against main in a later session (4 rounds, noisier): Soma Prime 0.89, Hek 0.88, Torid Incarnon 0.86, Nikana Prime 0.90. So the rules cost the other searches a few percent at most, less than the runs differ.

## GPU pre-filter: no limit for arcanes that add more than damage, and reload rounds as in the exact ranking (#561, 2027-01-01)

Two corrections; the first makes some searches slower.

- **Build-up arcanes.** An order whose fight with full stacks is under the bar was dropped. That is right only where fewer stacks cannot help, so it is now done only for arcanes that add base damage or crit damage (appendix J of [performance_research.md](performance_research.md)).
- **Reload buffs.** The shader priced three rounds after the first fight. The exact ranking stops once the length moves by less than 0.5%, after up to six. The shader and its JS copy now do the same. 300 random builds each, Primary Plated Round, Bombard at level 150, 1 kill: the worst gap to the exact score goes from 20.4% to 0.005% on Latron Prime and from 133% to 0.004% on Soma Prime.

GPU time, RTX 3050 Ti Mobile, versions in turns, 3 rounds, cut pools, shortlist of 2,000. "Before" is the shader with both changes above, "first" the one before all of them.

| Search | New / before | New / first |
|---|---|---|
| Lex Prime, Arcane Velocity | 2.47 | 1.60 |
| Grinlok, Arcane Acceleration | 3.14 | 2.39 |
| Grinlok, Primary Crux | 1.70 | 1.46 |
| Hek, Primary Frostbite | 1.35 | 1.23 |
| Hek, Primary Blight | 1.21 | 1.04 |
| Acceltra, Primary Deadhead (keeps the limit) | 1.07 | not measured |
| Latron Prime, Plated Round, 1 kill | 1.10 | not measured |
| Soma Prime, Spring-Loaded Chamber timed | 0.92 | not measured |

The lists are the same in the first six. With Plated Round 46 of 2,000 builds change, and scores move by up to 6.6%, because of the new rounds. With Spring-Loaded Chamber scores move by up to 0.06%.

## GPU pre-filter: a group search ranks by the group's time (#565, 2027-01-01)

Up to here the shader ranked a group search by the time to kill one enemy, so a build got no credit for the damage it spreads and could miss the shortlist of 20,000. It now divides the kill speed by the kills' worth of time the whole group takes, with Electricity, Gas and Blast. The limits that hold for this score are in appendix J of [performance_research.md](performance_research.md). The other objectives compile the same shader as before.

Place of the exact best build in the shader's order, cut pools of 21 to 22 mods, Bombard at level 150, 10 kills:

| Search | Before | Now |
|---|---|---|
| Latron Prime | 2,779 | 191 |
| Soma Prime | 1,854 | 11 |
| Nikana Prime | 95 | 3 |
| Soma Prime, Primary Merciless | 42 | 148 |
| Hek, Torid Incarnon | 1 | 1 |

Of one fight the score matches the exact ranking to 0.1%. What is left comes from runs of kills, which the model prices as one fight at its mean stacks. With Primary Merciless that is where the place gets worse: the builds above the best one kill up to 1.9 times as fast in the model as in the exact ranking, and some of them spread as well.

The whole Latron Prime search (314 million combinations, 81 s of GPU time): the best build is the same, the second goes from 0.0912 to 0.1055 and the twentieth from 0.0837 to 0.0956 kills a second, as the group search counts them. 29 builds were known to beat the old second and to be missing from the shortlist. All 29 are in it now, the deepest at place 17,099 of 20,000. The margin is thin there, so good builds can still be missing.

GPU time, RTX 3050 Ti Mobile, timestamp queries, versions in turns, 3 rounds, pools of 30 mods, shortlist of 2,000:

| Search | New / old | Control (old / old) | The added arithmetic alone |
|---|---|---|---|
| Latron Prime, group | 1.22 | 0.98 | 1.00 |
| Soma Prime, group | 1.42 | 1.02 | 1.03 |
| Hek, group | 1.54 | 1.02 | 1.03 |

"The added arithmetic alone" is the new shader on a group of one enemy, which has the old list. So the new terms cost up to 3%. The rest is the limits: a build that spreads anything may still gain up to five times its score, so its fight is given up later. On the pools of 21 to 22 mods the ratio is 1.28 to 1.47, and 2.03 on Latron Prime.

Time to kill: 0.99 to 1.00 on Soma Prime, Hek, Torid Incarnon and Nikana Prime, 0.95 on Latron Prime with the control at 0.95 (6 rounds). Same lists, scores to the last bit.

## Attempts

| Idea | Baseline → result | Verdict | Why |
|---|---|---|---|
| Re-rank on the warm pool, contiguous slices (#224) | 85.4 → 37.7 s | kept | 62.7 s single-threaded tail gone |
| 8 instead of 16 workers for the re-rank | 13.4 → 12.8 s | kept (cap) | inside noise on time, half the threads: the re-rank is capped at 8 workers |
| Quick search restarts 2 → 3 (#352) | 1.15x evaluations | kept | Tigris Prime ttk 2.77 → 2.67 s; no request worse in the gate |
| WeakMap memo for `hitProfile` per build (#376) | 5.2 → 5.5 s | dropped | the lookup costs more than the profile |
| Per-type Map memo in `procRates` (#376) | no change, inside noise | dropped | each closure is asked for few types |
| Small nursery on 4 threads or fewer (#374) | CI 0.78x (2 MB), 0.91x (8 MB) | dropped | slower on CI; faster only on this PC |
| Give a run of kills up once too slow (#351) | walks 1.35-6.6x faster | kept | same builds and scores; needs no claim about stats |
| Subtree bound from the best value per stat (#351) | below the real best on Hek in 25-55% of subtrees | not built | no stat is proven to only help |
| All riven layouts in one shortlist of 8 (#351) | Tigris Prime 0.5487 → 0.8111 s | dropped | better rivens were pushed out; two lists now |
| One walk over mods x rivens (#351) | 1,500-4,000 CPU hours projected | not built | too many pairs, even with 96-97% given up |
| Rule mods out before the walk (#351) | 0-2 mods a weapon, none in a shortlist | not built | nothing to gain |
| Kill-time root: bisect after 3 tries without a bracket (2026-12-23) | roots left unsolved after 16 tries 131 → 23 on 1,680 random builds, 3% fewer tries | not built | of the 58 changed builds simulated, 29 came closer to the simulation and 29 moved away |
| Kill-time root: modAB instead of Illinois (2026-12-23) | 3.96 against 4.00 tries on average | dropped | no gain; needed up to 40 tries on roots without a bracket |
| Coarse time steps for the simulated re-rank (2026-12-23) | median error 0.02-0.2% at 4x, but up to 4.0%; up to 13.6% at 8x | not built | where the kill falls near a reload the time jumps, so no small margin is safe |
| Keep the builds a block's slot orders were resolved to until they are priced (2026-12-28) | walk CPU 1.08x (0.92-1.26) on Hek, 1.09x (0.88-1.53) on Nikana Prime, 1.13x (0.93-1.23) on Soma Prime, 6 pairs each | dropped | 3.8 KB for each build and thread, and no gain: most orders are never priced, so most kept builds are not used |
| Share a build's on-kill stack counts between the enemies of a set (2026-12-28) | sets with Primary Merciless: 8% to 16% fewer resolves, CPU 0.98 (0.89-1.06) on Acceltra Prime and 0.98 (0.92-1.11) on Hek, 20 pairs each | dropped | 2%, not worth a class and an option |
| Rule guns out by one fight before the build is resolved, as melee (2026-12-29) | walk CPU 0.96 on Hek, 0.98 on Lex Prime, 0.99 on Soma Prime, 1.00 on Torid, 0.95 on Kohm; without a reload: 1.00 on Lizzie, 0.92 on Epitaph Prime, 1.04 on the arch-melee Centaur and Prisma Veritux (one old, new, new, old each) | melee only then; built for guns on 2026-12-31, see the end of this table | inside the noise. Measured on single shards, whose own floor is far below the one all workers of a search share, and without the fight with the fewest pulls. "Never reloads" describes the gain no better than "melee" does |
| A sharper cheap limit: on-kill stacks by the index of the kill, status stacks that build up in a fight's first 4 s (2026-12-29) | refuses 15% to 46% of the orders that are priced; walk CPU 1.01 on Hek, 1.01 on Soma Prime, 0.97 on Lex Prime, 0.99 on Torid, 1.02 on Nikana Prime, 0.93 on Hek for a group | not built | what it refuses is 8% to 16% of the pricing time: most of that time is spent on orders that fit or miss by under 1.5 times |
| Better give-up tests for time to kill, first as tests that know the answer and cost nothing (2026-12-29) | walk CPU saved on Hek, Soma Prime, Lex Prime, Torid and Nikana Prime: on-kill levels and status ramps in the run limit 0.1-3% on the first three and 4-16% on the last two, every kill left at least as long as the fastest one 7-22%, longest kills first 0.0-0.1% | not built | a perfect refusal before a build is resolved would save 34-45%, but with its real cost no idea was worth it: a miss is mostly its first three or four fights, each at a new stack count |
| A floor for the kills left from one fight at the on-kill caps (2026-12-29) | the proven form saves 0.0-2.6% of a walk and costs 1.5-6.0%; 9.3% for 8.5% on Soma Prime | dropped | without its limits it looks better but is false: a fight that starts late in a magazine can take half as long as one from a full magazine |
| A limit for runs with Berserker Fury, which had none (2026-12-30) | group: 0.84-0.87 of the walk's CPU time on four melee weapons; time to kill: within the noise | kept | for weapons that never reload; a proof with a second reading (appendix C, section 25) |
| GPU pre-filter: add up only the channels some mod moves, about 34 of 194 (2026-12-30) | GPU time 0.94 on Soma Prime (dps) and 0.94 on Hek, pool of 34 mods, one run each; packed four to a read 1.02 and 0.92 | not built | adding the mods is about a quarter of the time on Soma Prime, but reading fewer values wins back little of it |
| GPU all-rounder: one scan that prices each combination on all nine enemies, instead of a scan per enemy (2026-12-31) | GPU time 0.69-0.72 on Soma Prime, 0.86-0.92 on Hek, 1.02 on Torid Incarnon, 1.07 on Nikana Prime (pools of 22 mods, 2 rounds; Soma Prime and Hek also 34); summing the mods again per enemy: 0.75, 1.01, 1.06, 1.10 | not built | same lists where the enemies share the mods' values, but on Nikana Prime one enemy has others and its list came out wrong, so it would need a check; about 80 lines for a gain on some weapons and a loss on others |
| CPU all-rounder: one more greedy search, on the score of the whole set, as a seed for the shortlist of mods (2026-12-31) | the shortlist changed on Hek, Soma Prime, Nikana Prime, Kuva Nukor and Kohm, the best build on none (three enemies) | not built | the extra seed raises the bar for the mods added later, so the shortlist mostly gets shorter |
| A run's equal fights walked once for weapons that never wait: no reload, spool-up or beam ramp, mostly melee (2026-12-31) | time to kill, 10 kills: 0.85 of the walk's CPU time on Orthos Prime, 0.89 on Nikana Prime, 0.96 on Hek, where nothing changes (noise); the same 800 builds in the same order | kept | scores move by up to 8e-16, because the later fights differed by rounding only |
| The cheap limit and the tree walk without their bookkeeping: no text keys, one pair of damage lists for all slot orders of a set, one growing list in the walk (2026-12-31) | time to kill, 10 kills, whole walks of 16 workers: 0.81 of the CPU time on Hek, 0.83 on Soma Prime, 0.78 on Torid Incarnon, 0.73 on Nikana Prime (old, new, new, old; two runs of the same code differ by up to 13%); the same 800 builds and scores to the last bit | kept | the limit is about half the CPU time of such a walk, and more than half of its cost was keys and lists; a few more steps (set bonuses kept by the number of pieces, the element order as a number without a list) would save about 2% more of a walk (estimate) and were left out as harder to read |
| GPU pre-filter: the fight called in one place of the shader instead of two (2027-01-01) | GPU time 0.79 to 0.85 on Soma Prime, Hek, Torid Incarnon and Nikana Prime, 0.48 to 0.68 with a buff that needs several passes; compile 35.9 s to 11.9 s | kept | the compiler copies a function per call; same lists, scores to the last bit |
| GPU pre-filter: the first fight of a reload buff limits the later ones, and both fights of Overdrive stop at what they have to reach (2027-01-01) | GPU time 0.06 to 0.23 of main with Plated Round, Arcane Awakening or Athodai, with the row above | kept | with the buff at its highest the first fight is the best one; same lists |
| Rule S also for an order whose third or fourth fight repeats the first, by keeping the first one's score (2027-01-01) | not measured alone | not built | rare, and the shader has to carry two more values |
| GPU pre-filter: a build-up arcane limits its second fight only if it adds nothing but damage (#561, 2027-01-01) | GPU time 1.2 to 3.1 times as long with Arcane Velocity, Arcane Acceleration, Primary Crux, Primary Frostbite or Primary Blight | kept | with more fire rate a gun can reload before its kill, so the limit lost builds; for status chance and multishot it is not proven |
| GPU pre-filter: a group search ranks by the group's time, with Electricity, Gas and Blast (#565, 2027-01-01) | GPU time of a group search 1.2 to 1.5 times as long, other objectives unchanged; the exact best build of Latron Prime moves from place 2,779 to 191 | kept | builds that spread damage were missing from the shortlist |
| For a group, a sharper limit from the health the target has left (2027-01-01) | GPU time 1.00 to 0.90 of the plain limit | not built | it does not hold for Blast, shields or a first fight that limits later ones, so it needs a check of the whole pool for a small gain |
| Rule guns out by one fight before the build is resolved, the one with the fewest pulls as well as the shortest (2026-12-31) | time to kill, 10 kills, whole walks of 16 workers on one shared floor: 0.83 of the CPU time on Hek, 0.88 on Torid Incarnon, 0.94 on Soma Prime (old, new, new, old; 0.85, 0.90 and 0.93 in eight walks each before the last merge of main). Torid without the form 0.95 and 1.02, in one thread 0.97: no clear change. Builds resolved: -49%, -51%, -32%, -14%. Nikana Prime in one thread: every count the same. The same 800 builds and scores everywhere | kept | a shared floor is high enough for most builds that reach the scorer to be refused before their first fight, and this refuses them without resolving them |

## Open leads (measured, not yet done)

- The planning's searches go to the threads in fixed slices. Handing them out one at a time would cut an estimated 14% of the wait on 8 threads (computed from 20 measured search times), 11% on 4.
- In a run that is about to be given up, the kill-time root is still solved for each kill. The start of the step is already a proven lower limit, so it could be checked first.
- #352 made each simulated evaluation about 1.55x as expensive (above); #364 won back about 1.25x of it. The kill-time root is the next place to look: fewer tries, or skipping it when the kill falls clearly inside a step.
- What remains of the slow scenario is the tree walk (about 22 s on 16 workers).
- PR #225 (#220) adds 18–58 s of single-threaded planning to simulated searches: one anchored quick search per left-out mod. Those searches are independent of each other, so they could go to the same pool.
- `tests/gpu-browser.test.ts` runs its CPU reference with `workers: 1`, so it gains nothing from the pool. Locally it can pass its 15-minute timeout when the machine is busy.
- GPU pre-filter, where the time goes on a whole Soma Prime dps search (51 s of GPU time, 2026-12-30): picking the combination and the filters 8 s, adding up the mods about 15 s, pricing before the first step about 3 s, stepping fights about 26 s. Rejecting every hopeless build before its first step would save at most 51% there and 32% on Hek.
- GPU pre-filter, a limit that rejects a build before its fight is stepped (2026-12-30): the proof exists and had a second reader, who asked for one more guard and a wider rounding margin; the shader version is not written. A stand-in with the same work (one more pricing pass, then every fight dropped) shows the most it can gain: GPU time 0.62 on Soma Prime (dps), 0.79 on Hek, 0.37 on Torid Incarnon, 0.57 on Nikana Prime (pool of 34 mods, 2 rounds). It would add roughly 150 lines to the shader that every change to the damage model has to keep true.
