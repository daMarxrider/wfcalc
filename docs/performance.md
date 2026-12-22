# Performance log

Every speed change gets measured before and after, the same way, and logged here. Reverted ideas are logged too, so nobody tries a dead one again. Correctness comes first: per the project rule, the best brute-force result always beats speed.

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

## #384: the walk stops pricing a build that is sure to miss its list (2026-12-22)

#371 (on-kill stacks from the run's own kills) made the brute force about 3x slower: 12,428 s for the gate's 20 brute forces on the #364 branch, 36,998 s on main after it (different runners). It scores 1.84x the builds (11.4 M to 21.0 M, longer shortlists), and each costs 1.6x to 2x: a run of 10 kills fights at 0, 1, 2... stacks, so a build takes 8 fights, 5.6 resolves and 132 priced steps.

Once a shard's kept list is full, the walk now hands the scorer the worst kept score. The scorer prices the run's best case first (one fight from a full magazine at the most stacks the run can earn) and stops when that, or later the time so far, is too slow (`HitOptions.giveUp`). It covers ttk, kpm and dps, and the GPU search's exact pass too.

The best case is measured, not proven. Over 29,597 random builds on 5 enemies no run's mean fell below 0.961 of it and no single kill below 0.778; the checks allow 0.9 and 0.75.

One shard of the walk (1/512 of the tree, 12 builds kept), both engines alternating in one process, ms per build scored in CPU time, on a busy machine:

| Request | main | #384 |
|---|---|---|
| Hek vs Bombard 150 ttk | 5.33 | 0.85 (6.3x) |
| Tigris Prime vs Bombard 150 ttk | 6.27 | 1.34 (4.7x) |
| Lex Prime vs Heavy Gunner 100 ttk | 10.06 | 0.94 (10.7x) |
| Soma Prime vs Bombard 150 kpm | 9.56 | 1.37 (7.0x) |

The kept builds, element orders and scores are bit-identical. Quality gate on CI: pending (`gate/384`).

## Attempts

| Idea | Baseline → result | Verdict | Why |
|---|---|---|---|
| Re-rank on the warm pool, contiguous slices (#224) | 85.4 → 37.7 s | kept | 62.7 s single-threaded tail gone |
| 8 instead of 16 workers for the re-rank | 13.4 → 12.8 s | kept (cap) | inside noise on time, half the threads: the re-rank is capped at 8 workers |
| Quick search restarts 2 → 3 (#352) | 1.15x evaluations | kept | Tigris Prime ttk 2.77 → 2.67 s; no request worse in the gate |
| WeakMap memo for `hitProfile` per build (#376) | 5.2 → 5.5 s | dropped | the lookup costs more than the profile |
| Best-case fight sharing the run's step cache (#384) | 1e-9 score moves | dropped | a score then depended on whether the list was full, so on the thread count |
| The settled hit as a cheaper best case (#384) | not built | dropped | with Heat the real fight can take 0.31 of its time |
| Per-type Map memo in `procRates` (#376) | no change, inside noise | dropped | each closure is asked for few types |

## Open leads (measured, not yet done)

- After #384 the planning is the biggest part left that is not the walk: Hek vs Bombard 150 ttk at `maxEvaluations: 20_000` on 8 threads took 48 s of planning (322 CPU-seconds of quick searches), 63 s of walk and 4 s of re-rank. The quick search could use the same early stop, but it caches full scores (`scoreCache`), so a stopped one must not land there.
- The early stop does not cover the group, all-rounder and mission objectives, whose scores don't follow from one kill time.
- #352 made each simulated evaluation about 1.55x as expensive (above); #364 won back about 1.25x of it. The kill-time root was 13.5% of a steady estimate before #384; in the walk after it, it is no longer among the 40 most expensive functions (most builds stop before their kill), so only the quick search would still gain from a cheaper one.
- What remains of the slow scenario is the tree walk (about 22 s on 16 workers).
- All-rounder sets (`rerankSet`) still re-rank in-thread.
- PR #225 (#220) adds 18–58 s of single-threaded planning to simulated searches: one anchored quick search per left-out mod. Those searches are independent of each other, so they could go to the same pool.
- `tests/gpu-browser.test.ts` runs its CPU reference with `workers: 1`, so it gains nothing from the pool. Locally it can pass its 15-minute timeout when the machine is busy.
- Exact ties (equal time to kill) can come out in a different order depending on the tree walk's worker count. This happens on main too; it is not a speed problem, but a tie-break by mod names would make results reproducible.
